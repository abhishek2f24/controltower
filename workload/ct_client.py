"""ControlTower workload client (self-contained, ~100 lines).

Implements the event + gate + approval-poll API from TRD section 2/3 against the
tower at TOWER_URL (default http://localhost:8100). Deliberately vendored here:
the workload must NOT import from controltower/.
"""
import os
import time
import uuid
import datetime as dt

import requests


class TowerError(RuntimeError):
    """Raised when the tower is unreachable or returns a non-2xx response."""


def _now_iso():
    return dt.datetime.now(dt.timezone.utc).isoformat()


class CTClient:
    def __init__(self, tower_url=None, run_id=None, run_prefix="run", timeout=15):
        self.base = (tower_url or os.environ.get("TOWER_URL", "http://localhost:8100")).rstrip("/")
        self.run_id = run_id or f"{run_prefix}-{uuid.uuid4().hex[:8]}"
        self.timeout = timeout
        self.event_delay = float(os.environ.get("CT_EVENT_DELAY", "0"))
        self.session = requests.Session()

    # ---- HTTP plumbing -------------------------------------------------
    def _request(self, method, path, json_body=None, params=None):
        url = f"{self.base}{path}"
        try:
            resp = self.session.request(method, url, json=json_body, params=params, timeout=self.timeout)
        except requests.RequestException as exc:
            raise TowerError(f"tower unreachable at {url}: {exc}") from exc
        if resp.status_code >= 300:
            raise TowerError(f"{method} {url} -> HTTP {resp.status_code}: {resp.text[:300]}")
        return resp.json() if resp.content else {}

    # ---- Events (TRD section 2: POST /api/events) ----------------------
    def emit(self, event_type, agent, payload):
        event = {"event_id": str(uuid.uuid4()), "run_id": self.run_id, "ts": _now_iso(),
                 "type": event_type, "agent": agent, "payload": payload}
        self._request("POST", "/api/events", json_body=event)
        print(f"[ct] {event_type:<19} agent={agent}", flush=True)
        if self.event_delay > 0:
            time.sleep(self.event_delay)
        return event["event_id"]

    # One-line emitters for every event type in the schema.
    def run_started(self, user_intent, initiated_by="operator", agent="orchestrator"):
        return self.emit("run_started", agent, {"user_intent": user_intent, "initiated_by": initiated_by})

    def run_finished(self, status, confidence, agent="orchestrator"):
        return self.emit("run_finished", agent, {"status": status, "confidence": int(confidence)})

    def agent_started(self, agent, role_desc):
        return self.emit("agent_started", agent, {"role_desc": role_desc})

    def agent_finished(self, agent, status, summary):
        return self.emit("agent_finished", agent, {"status": status, "summary": summary})

    def llm_call(self, agent, model, tokens_in, tokens_out, latency_ms, purpose):
        return self.emit("llm_call", agent, {"model": model, "tokens_in": int(tokens_in),
                                             "tokens_out": int(tokens_out), "latency_ms": int(latency_ms),
                                             "purpose": purpose})

    def agent_message(self, agent, to_agent, summary):
        return self.emit("agent_message", agent, {"to_agent": to_agent, "summary": summary})

    def content_ingested(self, agent, source_url, content_sha256, trust, injection_flag):
        return self.emit("content_ingested", agent, {"source_url": source_url, "content_sha256": content_sha256,
                                                     "trust": trust, "injection_flag": bool(injection_flag)})

    def tool_call_proposed(self, agent, tool, args):
        return self.emit("tool_call_proposed", agent, {"tool": tool, "args": args})

    def gate_decision_event(self, agent, tool, gate_resp):
        payload = {"tool": tool, "decision": gate_resp["decision"], "risk_score": gate_resp["risk_score"],
                   "reasons": gate_resp.get("reasons", [])}
        if gate_resp.get("approval_id"):
            payload["approval_id"] = gate_resp["approval_id"]
        return self.emit("gate_decision", agent, payload)

    def tool_call_result(self, agent, tool, ok, result_summary):
        return self.emit("tool_call_result", agent, {"tool": tool, "ok": bool(ok), "result_summary": result_summary})

    def incident(self, agent, kind, detail):
        return self.emit("incident", agent, {"kind": kind, "detail": detail})

    # ---- Governance (TRD section 3: gate + approvals) -------------------
    def gate(self, agent, tool, args, user_intent):
        """POST /api/gate -> {decision, risk_score, reasons[], approval_id?, token?}"""
        return self._request("POST", "/api/gate", json_body={"run_id": self.run_id, "agent": agent,
                                                             "tool": tool, "args": args, "user_intent": user_intent})

    def pending_approvals(self):
        return self._request("GET", "/api/approvals", params={"status": "pending"})

    def decide_approval(self, approval_id, approve=True, approver="operator"):
        return self._request("POST", f"/api/approvals/{approval_id}", json_body={"approve": approve, "approver": approver})

    def wait_for_approval(self, approval_id, auto_approve=False, timeout=None, interval=None):
        """Poll pending approvals until `approval_id` is decided. Returns (approved, token|None).

        With auto_approve=True (CI mode) the client approves its own request once it
        appears in the pending queue. Without it, disappearance from the pending queue
        is treated as a decision; we then try GET /api/approvals?status=approved to
        disambiguate approve/deny (assume approved if the tower doesn't support it).
        """
        timeout = timeout if timeout is not None else float(os.environ.get("CT_APPROVAL_TIMEOUT", "300"))
        interval = interval if interval is not None else float(os.environ.get("CT_POLL_INTERVAL", "2"))
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            pending_ids = {a.get("approval_id") for a in self.pending_approvals()}
            if approval_id in pending_ids and auto_approve:
                resp = self.decide_approval(approval_id, approve=True, approver="auto-ci")
                return True, resp.get("token")
            if approval_id not in pending_ids:  # decided by an operator (dashboard)
                try:
                    approved = self._request("GET", "/api/approvals", params={"status": "approved"})
                    return any(a.get("approval_id") == approval_id for a in approved), None
                except TowerError:
                    return True, None
            time.sleep(interval)
        return False, None
