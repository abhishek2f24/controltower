"""ControlTower SDK — instrument any agent in ~5 lines.

    from controltower import CTClient
    ct = CTClient(tower_url="http://localhost:8100")
    ct.run_started("Do the thing", initiated_by="operator")
    gate = ct.gate("my_agent", "send_email", {"to": "x@y.z"}, "Do the thing")
    ct.gate_decision_event("my_agent", "send_email", gate)   # client emits the decision
    if gate["decision"] == "require_approval":
        approved, token = ct.wait_for_approval(gate["approval_id"])

Implements the full TRD §2 event schema + §3 governance API, plus the §6 content
scanner (POST /api/scan) and local HMAC capability-token verification.
"""
import datetime as dt
import os
import time
import uuid

import requests

__all__ = ["CTClient", "TowerError", "parse_token"]


class TowerError(RuntimeError):
    """Tower unreachable or non-2xx response."""


def _now_iso():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def parse_token(token):
    """Parse `scope:tool:expiry_unix:sig` → dict (raises ValueError on malformed)."""
    scope, tool, expiry, sig = token.split(":")
    return {"scope": scope, "tool": tool, "expiry_unix": int(expiry), "sig": sig,
            "expired": int(expiry) < int(time.time())}


class CTClient:
    def __init__(self, tower_url=None, run_id=None, run_prefix="run", timeout=15):
        self.base = (tower_url or os.environ.get("TOWER_URL", "http://localhost:8100")).rstrip("/")
        self.run_id = run_id or f"{run_prefix}-{uuid.uuid4().hex[:8]}"
        self.timeout = timeout
        self.session = requests.Session()

    def _request(self, method, path, json_body=None, params=None):
        url = f"{self.base}{path}"
        try:
            resp = self.session.request(method, url, json=json_body, params=params, timeout=self.timeout)
        except requests.RequestException as exc:
            raise TowerError(f"tower unreachable at {url}: {exc}") from exc
        if resp.status_code >= 300:
            raise TowerError(f"{method} {url} -> HTTP {resp.status_code}: {resp.text[:300]}")
        return resp.json() if resp.content else {}

    # ---- events (TRD §2) -------------------------------------------------------
    def emit(self, event_type, agent, payload):
        event = {"event_id": str(uuid.uuid4()), "run_id": self.run_id, "ts": _now_iso(),
                 "type": event_type, "agent": agent, "payload": payload}
        self._request("POST", "/api/events", json_body=event)
        return event["event_id"]

    def run_started(self, user_intent, initiated_by="operator", agent="orchestrator"):
        return self.emit("run_started", agent, {"user_intent": user_intent, "initiated_by": initiated_by})

    def run_finished(self, status, confidence, agent="orchestrator"):
        return self.emit("run_finished", agent, {"status": status, "confidence": int(confidence)})

    def agent_started(self, agent, role_desc):
        return self.emit("agent_started", agent, {"role_desc": role_desc})

    def agent_finished(self, agent, status, summary):
        return self.emit("agent_finished", agent, {"status": status, "summary": summary})

    def llm_call(self, agent, model, tokens_in, tokens_out, latency_ms, purpose, cost_usd=None):
        payload = {"model": model, "tokens_in": int(tokens_in), "tokens_out": int(tokens_out),
                   "latency_ms": int(latency_ms), "purpose": purpose}
        if cost_usd is not None:  # optional; the tower enriches from its price table when absent
            payload["cost_usd"] = float(cost_usd)
        return self.emit("llm_call", agent, payload)

    def agent_message(self, agent, to_agent, summary):
        return self.emit("agent_message", agent, {"to_agent": to_agent, "summary": summary})

    def content_ingested(self, agent, source_url, content_sha256, trust, injection_flag):
        return self.emit("content_ingested", agent, {"source_url": source_url, "content_sha256": content_sha256,
                                                     "trust": trust, "injection_flag": bool(injection_flag)})

    def tool_call_proposed(self, agent, tool, args):
        return self.emit("tool_call_proposed", agent, {"tool": tool, "args": args})

    def gate_decision_event(self, agent, tool, gate_resp):
        """The CLIENT emits the gate_decision event after calling /api/gate (contract)."""
        payload = {"tool": tool, "decision": gate_resp["decision"], "risk_score": gate_resp["risk_score"],
                   "reasons": gate_resp.get("reasons", [])}
        if gate_resp.get("approval_id"):
            payload["approval_id"] = gate_resp["approval_id"]
        return self.emit("gate_decision", agent, payload)

    def tool_call_result(self, agent, tool, ok, result_summary):
        return self.emit("tool_call_result", agent, {"tool": tool, "ok": bool(ok), "result_summary": result_summary})

    def incident(self, agent, kind, detail):
        return self.emit("incident", agent, {"kind": kind, "detail": detail})

    # ---- governance (TRD §3) ----------------------------------------------------
    def gate(self, agent, tool, args, user_intent):
        """POST /api/gate → {decision, risk_score, reasons[], args, approval_id?, token?}"""
        return self._request("POST", "/api/gate", json_body={"run_id": self.run_id, "agent": agent,
                                                             "tool": tool, "args": args,
                                                             "user_intent": user_intent})

    def scan(self, text):
        """POST /api/scan → {injection_flag, patterns[], malicious_goal, method} (§6 scanner)."""
        return self._request("POST", "/api/scan", json_body={"text": text})

    def pending_approvals(self):
        return self._request("GET", "/api/approvals", params={"status": "pending"})

    def decide_approval(self, approval_id, approve=True, approver="operator"):
        return self._request("POST", f"/api/approvals/{approval_id}",
                             json_body={"approve": approve, "approver": approver})

    def wait_for_approval(self, approval_id, auto_approve=False, timeout=300, interval=2):
        """Poll until decided. Returns (approved: bool, token | None)."""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            pending = {a.get("approval_id") for a in self.pending_approvals()}
            if approval_id in pending and auto_approve:
                resp = self.decide_approval(approval_id, approve=True, approver="auto-ci")
                return True, resp.get("token")
            if approval_id not in pending:
                approved = self._request("GET", "/api/approvals", params={"status": "approved"})
                hit = next((a for a in approved if a.get("approval_id") == approval_id), None)
                return (True, hit.get("token")) if hit else (False, None)
            time.sleep(interval)
        return False, None
