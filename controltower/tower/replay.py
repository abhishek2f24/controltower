"""Demo replay engine (TRD §3 POST /api/demo/replay + APPFLOW 'Demo choreography').

Plays fixtures/demo_replay.json into the event store + WS fan-out with realistic
delays as an asyncio background task. The 'approval' step creates a REAL pending
approval (so the dashboard's approve/deny buttons hit the real endpoint); if nobody
decides within auto_ms the replay auto-approves — the tower's approval path then
emits the resolution gate_decision (allow + token), and the approve branch resumes.

Delays scale by CT_REPLAY_SPEED (tests use ~0.01).
"""
import asyncio
import json
import uuid

from . import config


def load_fixture() -> dict:
    with open(config.fixture_path(), "r", encoding="utf-8") as f:
        return json.load(f)


def prepare(ingest, resolve_approval, store):
    """Returns (run_ids, coroutine). `ingest(event)` and
    `resolve_approval(approval_id, approve, approver)` are async callables from app.py."""
    fixture = load_fixture()
    stamp = uuid.uuid4().hex[:6]
    run_ids = {alias: f"demo-{stamp}-{alias}" for alias in fixture.get("runs", [])}
    speed = config.replay_speed()
    counter = {"n": 0}

    def build(run_id: str, step: dict) -> dict:
        counter["n"] += 1
        return {
            "event_id": f"{run_id}-e{counter['n']:02d}",
            "run_id": run_id,
            "type": step["type"],
            "agent": step.get("agent", "system"),
            "payload": step.get("payload", {}),
        }

    async def play_steps(steps: list[dict], run_id: str):
        for step in steps:
            await asyncio.sleep(step.get("d", 0) / 1000 * speed)
            await ingest(build(run_id, step))

    async def play():
        for step in fixture.get("steps", []):
            await asyncio.sleep(step.get("d", 0) / 1000 * speed)
            if "approval" in step:
                ap_spec = step["approval"]
                run_id = run_ids.get(ap_spec.get("run"), next(iter(run_ids.values()), "demo"))
                ap = store.create_approval(
                    run_id, ap_spec.get("agent", "system"), ap_spec["tool"], ap_spec.get("args", {}),
                    ap_spec.get("risk_score", 50), ap_spec.get("reasons", []),
                )
                gate_ev = build(run_id, {
                    "type": "gate_decision", "agent": ap_spec.get("agent", "system"),
                    "payload": {"tool": ap_spec["tool"], "decision": "require_approval",
                                "risk_score": ap_spec.get("risk_score", 50),
                                "reasons": ap_spec.get("reasons", []),
                                "approval_id": ap["approval_id"], "args": ap_spec.get("args", {})},
                })
                await ingest(gate_ev)
                # APPFLOW: auto-approve after 8s if the operator hasn't decided.
                # (1s floor so an operator always has a clickable window even when
                # CT_REPLAY_SPEED compresses the schedule.)
                window_s = max(ap_spec.get("auto_ms", 8000) / 1000 * speed, 1.0)
                deadline = asyncio.get_event_loop().time() + window_s
                status = "pending"
                while asyncio.get_event_loop().time() < deadline:
                    current = store.get_approval(ap["approval_id"])
                    status = current["status"] if current else "pending"
                    if status != "pending":
                        break
                    await asyncio.sleep(min(0.25, max(0.01, 0.25 * speed)))
                if status == "pending":
                    await resolve_approval(ap["approval_id"], True, "auto-replay")
                    status = "approved"
                branch = ap_spec.get("approve" if status == "approved" else "deny", [])
                await play_steps(branch, run_id)
            else:
                run_id = run_ids.get(step.get("run"), next(iter(run_ids.values()), "demo"))
                await ingest(build(run_id, step))

    return list(run_ids.values()), play()
