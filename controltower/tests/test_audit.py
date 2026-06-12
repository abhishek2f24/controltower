"""Hash-chained audit log (TRD §3): chain shape, verification, tamper detection."""
import json
import sqlite3

from conftest import make_event, start_run

from tower.store import GENESIS


def seed(client, run_id="run-au1"):
    start_run(client, run_id)
    client.post("/api/events", json={"events": [
        make_event(run_id, "agent_started", "planner", {"role_desc": "plans"}),
        make_event(run_id, "llm_call", "planner",
                   {"model": "gpt-4o-mini", "tokens_in": 10, "tokens_out": 5, "latency_ms": 9,
                    "purpose": "p", "cost_usd": 0.01}),
        make_event(run_id, "run_finished", "orchestrator", {"status": "success", "confidence": 90}),
    ]})
    return run_id


def test_chain_verifies_and_links(client):
    run_id = seed(client)
    audit = client.get(f"/api/runs/{run_id}/audit").json()
    assert audit["verified"] is True
    chain = audit["chain"]
    assert len(chain) == 4
    assert chain[0]["prev_hash"] == GENESIS
    for prev, cur in zip(chain, chain[1:]):
        assert cur["prev_hash"] == prev["hash"]
    assert all(set(link) >= {"event_id", "hash", "prev_hash"} for link in chain)


def test_tampered_payload_breaks_verification(client, tmp_path):
    run_id = seed(client)
    db = str(tmp_path / "ct-test.db")
    cx = sqlite3.connect(db)
    payload = json.dumps({"status": "success", "confidence": 99})  # forge the confidence
    cx.execute("UPDATE events SET payload=? WHERE run_id=? AND type='run_finished'", (payload, run_id))
    cx.commit()
    cx.close()
    audit = client.get(f"/api/runs/{run_id}/audit").json()
    assert audit["verified"] is False


def test_audit_unknown_run_404(client):
    assert client.get("/api/runs/ghost/audit").status_code == 404
