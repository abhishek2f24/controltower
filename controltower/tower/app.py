"""ControlTower control plane — FastAPI app (TRD §3).

Run:  uvicorn tower.app:app --host 0.0.0.0 --port 8100

Endpoints: /api/events · /ws/stream · /api/gate · /api/approvals · /api/runs ·
/api/runs/{id}/audit · /api/runs/{id}/explain · /api/metrics · /api/scan ·
/api/demo/replay. CORS open (hackathon judge access). One event JSON per WS frame.
"""
import asyncio

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from . import config, gate, judge, replay, tokens
from .policy import Policy
from .store import Store


class Hub:
    """WS fan-out: every ingested event is pushed to every connected client."""

    def __init__(self):
        self.clients: set[asyncio.Queue] = set()

    def attach(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=2000)
        self.clients.add(q)
        return q

    def detach(self, q: asyncio.Queue):
        self.clients.discard(q)

    def broadcast(self, event: dict):
        for q in list(self.clients):
            try:
                q.put_nowait(event)
            except asyncio.QueueFull:
                self.detach(q)  # drop unresponsive client


def create_app(db_path: str | None = None) -> FastAPI:
    app = FastAPI(title="ControlTower", description="Mission control + governance for AI agent fleets")
    app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

    policy = Policy.load(config.policy_path())
    store = Store(db_path or config.db_path(), run_budget_usd=policy.run_budget_usd)
    hub = Hub()
    app.state.store, app.state.policy, app.state.hub = store, policy, hub

    # ------------------------------------------------------------- core ingest
    async def ingest(raw: dict) -> dict | None:
        """Normalize+enrich → hash-chain store → WS broadcast → cascade derived incidents."""
        stored, derived = store.ingest(raw)
        if stored:
            hub.broadcast(stored)
        for d in derived:
            await ingest(d)
        return stored

    async def resolve_approval(approval_id: str, approve: bool, approver: str) -> dict:
        """Decide a pending approval; the TOWER emits the resolution gate_decision event
        carrying {tool, decision, risk_score, reasons, approval_id, args, token?}."""
        ap = store.get_approval(approval_id)
        if not ap:
            raise HTTPException(404, f"unknown approval_id {approval_id!r}")
        if ap["status"] != "pending":
            if approve and ap["status"] == "approved":  # idempotent re-approve
                return {"ok": True, "status": "approved", "token": ap["token"], "already_decided": True}
            if not approve and ap["status"] == "denied":
                return {"ok": True, "status": "denied", "already_decided": True}
            raise HTTPException(409, f"approval already {ap['status']}")
        token = tokens.mint(ap["agent"], ap["tool"]) if approve else None
        ap = store.decide_approval(approval_id, "approved" if approve else "denied", approver, token)
        payload = {
            "tool": ap["tool"],
            "decision": "allow" if approve else "block",
            "risk_score": ap["risk_score"],
            "reasons": [f"{'approved' if approve else 'denied'} by {approver}"
                        + (" — capability token released" if approve else "")],
            "approval_id": approval_id,
            "args": ap["args"],
        }
        if token:
            payload["token"] = token
        await ingest({"run_id": ap["run_id"], "type": "gate_decision", "agent": ap["agent"], "payload": payload})
        result = {"ok": True, "status": ap["status"]}
        if token:
            result["token"] = token
        return result

    app.state.ingest, app.state.resolve_approval = ingest, resolve_approval

    # ------------------------------------------------------------------ routes
    @app.get("/")
    async def root():
        return {"ok": True, "service": "controltower", "mock": config.is_mock(),
                "endpoints": ["/api/events", "/ws/stream", "/api/gate", "/api/approvals", "/api/runs",
                              "/api/metrics", "/api/scan", "/api/demo/replay"]}

    @app.post("/api/events")
    async def post_events(request: Request):
        body = await request.json()
        events = body.get("events") if isinstance(body, dict) and isinstance(body.get("events"), list) else [body]
        try:
            for ev in events:
                await ingest(ev)
        except ValueError as exc:
            raise HTTPException(422, str(exc))
        return {"ok": True}

    @app.websocket("/ws/stream")
    async def ws_stream(ws: WebSocket):
        await ws.accept()
        q = hub.attach()
        recv = asyncio.create_task(ws.receive_text())  # completes on client disconnect
        try:
            while True:
                getter = asyncio.create_task(q.get())
                done, _ = await asyncio.wait({getter, recv}, return_when=asyncio.FIRST_COMPLETED)
                if recv in done:
                    getter.cancel()
                    break
                await ws.send_json(getter.result())  # one event JSON per message
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            recv.cancel()
            hub.detach(q)

    @app.post("/api/gate")
    async def post_gate(request: Request):
        body = await request.json()
        for field in ("run_id", "agent", "tool"):
            if not body.get(field):
                raise HTTPException(422, f"gate request requires {field}")
        return await asyncio.to_thread(
            gate.evaluate, store, policy, str(body["run_id"]), str(body["agent"]), str(body["tool"]),
            body.get("args") or {}, str(body.get("user_intent") or ""),
        )

    @app.get("/api/approvals")
    async def get_approvals(status: str | None = None):
        return store.list_approvals(status)

    @app.post("/api/approvals/{approval_id}")
    async def post_approval(approval_id: str, request: Request):
        body = await request.json()
        return await resolve_approval(approval_id, bool(body.get("approve")), str(body.get("approver") or "operator"))

    @app.get("/api/runs")
    async def get_runs():
        return store.list_runs()

    @app.get("/api/runs/{run_id}")
    async def get_run(run_id: str):
        header = store.run_header(run_id)
        if not header:
            raise HTTPException(404, f"unknown run {run_id!r}")
        return {"run": header, "events": store.run_events(run_id)}

    @app.get("/api/runs/{run_id}/audit")
    async def get_audit(run_id: str):
        if not store.run_exists(run_id):
            raise HTTPException(404, f"unknown run {run_id!r}")
        return store.audit_chain(run_id)

    @app.post("/api/runs/{run_id}/explain")
    async def post_explain(run_id: str):
        header = store.run_header(run_id)
        if not header:
            raise HTTPException(404, f"unknown run {run_id!r}")
        explanation, cited = await asyncio.to_thread(judge.explain_run, header, store.run_events(run_id))
        return {"explanation": explanation, "cited_event_ids": cited}

    @app.get("/api/metrics")
    async def get_metrics():
        return store.metrics()

    @app.post("/api/scan")
    async def post_scan(request: Request):
        body = await request.json()
        text = body.get("text")
        if not isinstance(text, str):
            raise HTTPException(422, "scan request requires {text: str}")
        return await asyncio.to_thread(judge.scan_content, text)

    @app.post("/api/demo/replay")
    async def demo_replay():
        run_ids, coro = replay.prepare(ingest, resolve_approval, store)
        task = asyncio.create_task(coro)
        app.state.replay_task = task  # keep a reference; let it run to completion
        return {"ok": True, "run_ids": run_ids}

    return app


app = create_app()
