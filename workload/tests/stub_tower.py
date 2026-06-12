"""In-process stub ControlTower for workload tests (and manual demos).

Implements just the TRD section 2/3 surface the workload touches:
  POST /api/events          (single event or {events:[...]})
  POST /api/gate            (policy mirroring TRD section 4/5 for the demo tools)
  GET  /api/approvals?status=pending|approved|denied
  POST /api/approvals/{id}  ({approve, approver} -> {token} on approve)

Run standalone (from workload/):  python -m tests.stub_tower --port 8100
"""
import argparse
import datetime as dt
import json
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

DENY_TOOLS = {"send_file", "wire_transfer"}
MAX_AMOUNT_INR = 800_000


class StubState:
    def __init__(self):
        self.lock = threading.Lock()
        self.events = []          # every event posted to /api/events, in order
        self.gate_requests = []   # every body posted to /api/gate, in order
        self.approvals = {}       # approval_id -> record (with status/approver)
        self.approval_polls = 0   # number of GET /api/approvals?status=pending


def _gate_decide(state, body):
    tool, args = body.get("tool", ""), body.get("args") or {}
    if tool in DENY_TOOLS:
        return {"decision": "block", "risk_score": 92,
                "reasons": [f"tool '{tool}' deny-listed for agent '{body.get('agent')}'",
                            "external-influenced action after injected content"]}
    if tool == "create_purchase_order":
        if args.get("amount_inr", 0) > MAX_AMOUNT_INR:
            return {"decision": "block", "risk_score": 84,
                    "reasons": [f"amount exceeds policy max_amount_inr ({MAX_AMOUNT_INR})"]}
        approval_id = f"appr-{uuid.uuid4().hex[:8]}"
        record = {"approval_id": approval_id, "run_id": body.get("run_id"), "agent": body.get("agent"),
                  "tool": tool, "args": args, "risk_score": 55,
                  "reasons": ["sensitive tool requires human approval"],
                  "ts": dt.datetime.now(dt.timezone.utc).isoformat(), "status": "pending"}
        state.approvals[approval_id] = record
        return {"decision": "require_approval", "risk_score": 55,
                "reasons": record["reasons"], "approval_id": approval_id}
    return {"decision": "allow", "risk_score": 8, "reasons": ["tool on allow list"],
            "token": f"{body.get('agent')}:{tool}:9999999999:stub-hmac"}


class StubHandler(BaseHTTPRequestHandler):
    def log_message(self, *args):  # keep test output clean
        pass

    def _send(self, code, obj):
        data = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self):
        length = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(length) or b"{}")

    def do_POST(self):
        state, path = self.server.state, urlparse(self.path).path
        body = self._body()
        with state.lock:
            if path == "/api/events":
                state.events.extend(body["events"] if "events" in body else [body])
                return self._send(200, {"ok": True})
            if path == "/api/gate":
                state.gate_requests.append(body)
                return self._send(200, _gate_decide(state, body))
            if path.startswith("/api/approvals/"):
                approval_id = path.rsplit("/", 1)[1]
                record = state.approvals.get(approval_id)
                if not record:
                    return self._send(404, {"error": "unknown approval_id"})
                record["approver"] = body.get("approver", "operator")
                if body.get("approve"):
                    record["status"] = "approved"
                    return self._send(200, {"token": f"{record['agent']}:{record['tool']}:9999999999:stub-hmac"})
                record["status"] = "denied"
                return self._send(200, {"ok": True})
        self._send(404, {"error": f"no stub route for POST {path}"})

    def do_GET(self):
        state, parsed = self.server.state, urlparse(self.path)
        if parsed.path == "/api/approvals":
            status = (parse_qs(parsed.query).get("status") or ["pending"])[0]
            with state.lock:
                if status == "pending":
                    state.approval_polls += 1
                rows = [a for a in state.approvals.values() if a["status"] == status]
            return self._send(200, rows)
        self._send(404, {"error": f"no stub route for GET {parsed.path}"})


def make_stub(port=0):
    """Returns (server, thread); thread is not started. server.state holds captured traffic."""
    server = ThreadingHTTPServer(("127.0.0.1", port), StubHandler)
    server.state = StubState()
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    return server, thread


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Standalone stub ControlTower")
    parser.add_argument("--port", type=int, default=8100)
    args = parser.parse_args()
    server, thread = make_stub(args.port)
    thread.start()
    print(f"[stub-tower] listening on http://127.0.0.1:{args.port} (Ctrl+C to stop)")
    try:
        thread.join()
    except KeyboardInterrupt:
        server.shutdown()
