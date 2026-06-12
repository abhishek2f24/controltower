"""SQLite event store (TRD §2/§3): hash-chained audit log, run aggregates, approvals.

Every stored event is chained per run: hash = sha256(prev_hash + canonical_json(event)),
genesis prev = 64 zeros. llm_call events are cost-ENRICHED before hashing so the stored,
broadcast and audited bytes are identical.

ingest() returns (stored_event | None, derived_events): derived events come from the
incident detectors (loop, budget kill-switch) and must be ingested by the caller too —
they flow through the same chain + WS fan-out.
"""
import datetime as dt
import hashlib
import json
import sqlite3
import threading
import uuid
from pathlib import Path

from . import costs

GENESIS = "0" * 64

_SCHEMA = """
CREATE TABLE IF NOT EXISTS events(
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT UNIQUE NOT NULL,
  run_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  type TEXT NOT NULL,
  agent TEXT NOT NULL,
  payload TEXT NOT NULL,
  hash TEXT NOT NULL,
  prev_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_run ON events(run_id, seq);
CREATE TABLE IF NOT EXISTS runs(
  run_id TEXT PRIMARY KEY,
  user_intent TEXT DEFAULT '',
  initiated_by TEXT DEFAULT '',
  status TEXT DEFAULT 'running',
  started_ts TEXT,
  finished_ts TEXT,
  confidence INTEGER,
  risk_max INTEGER DEFAULT 0,
  cost_usd REAL DEFAULT 0,
  llm_calls INTEGER DEFAULT 0,
  blocked INTEGER DEFAULT 0,
  incidents INTEGER DEFAULT 0,
  budget_killed INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS approvals(
  approval_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  tool TEXT NOT NULL,
  args TEXT NOT NULL,
  risk_score INTEGER NOT NULL,
  reasons TEXT NOT NULL,
  ts TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  approver TEXT,
  token TEXT,
  decided_ts TEXT
);
"""


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def canonical(event: dict) -> str:
    return json.dumps(
        {k: event[k] for k in ("event_id", "run_id", "ts", "type", "agent", "payload")},
        sort_keys=True, separators=(",", ":"), ensure_ascii=False,
    )


def chain_hash(prev_hash: str, event: dict) -> str:
    return hashlib.sha256((prev_hash + canonical(event)).encode("utf-8")).hexdigest()


def _parse_ts(ts: str | None):
    if not ts:
        return None
    try:
        return dt.datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


class Store:
    def __init__(self, path: str, run_budget_usd: float = 2.0):
        self.path = path
        self.run_budget_usd = run_budget_usd
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.cx = sqlite3.connect(path, check_same_thread=False)
        self.cx.row_factory = sqlite3.Row
        self.cx.executescript(_SCHEMA)
        self.cx.commit()
        self.lock = threading.RLock()
        self._loop_fired: set[tuple] = set()

    # ------------------------------------------------------------------ ingest
    @staticmethod
    def normalize(ev: dict) -> dict:
        if not isinstance(ev, dict) or not ev.get("run_id") or not ev.get("type"):
            raise ValueError("event requires at least run_id and type")
        payload = ev.get("payload")
        return {
            "event_id": str(ev.get("event_id") or uuid.uuid4()),
            "run_id": str(ev["run_id"]),
            "ts": str(ev.get("ts") or now_iso()),
            "type": str(ev["type"]),
            "agent": str(ev.get("agent") or "system"),
            "payload": payload if isinstance(payload, dict) else {},
        }

    def ingest(self, raw: dict) -> tuple[dict | None, list[dict]]:
        ev = self.normalize(raw)
        if ev["type"] == "llm_call" and "cost_usd" not in ev["payload"]:
            p = ev["payload"]
            p["cost_usd"] = costs.estimate_cost_usd(p.get("model", ""), p.get("tokens_in"), p.get("tokens_out"))
        with self.lock:
            row = self.cx.execute(
                "SELECT hash FROM events WHERE run_id=? ORDER BY seq DESC LIMIT 1", (ev["run_id"],)
            ).fetchone()
            prev = row["hash"] if row else GENESIS
            h = chain_hash(prev, ev)
            cur = self.cx.execute(
                "INSERT OR IGNORE INTO events(event_id, run_id, ts, type, agent, payload, hash, prev_hash) "
                "VALUES(?,?,?,?,?,?,?,?)",
                (ev["event_id"], ev["run_id"], ev["ts"], ev["type"], ev["agent"],
                 json.dumps(ev["payload"], ensure_ascii=False), h, prev),
            )
            if cur.rowcount == 0:  # duplicate event_id → idempotent no-op
                self.cx.commit()
                return None, []
            derived = self._apply_aggregates(ev)
            self.cx.commit()
        return ev, derived

    def _apply_aggregates(self, ev: dict) -> list[dict]:
        run_id, p, derived = ev["run_id"], ev["payload"], []
        self.cx.execute("INSERT OR IGNORE INTO runs(run_id, started_ts) VALUES(?,?)", (run_id, ev["ts"]))
        t = ev["type"]
        if t == "run_started":
            self.cx.execute(
                "UPDATE runs SET user_intent=?, initiated_by=?, status='running', started_ts=? WHERE run_id=?",
                (str(p.get("user_intent", "")), str(p.get("initiated_by", "")), ev["ts"], run_id),
            )
        elif t == "run_finished":
            status = p.get("status") if p.get("status") in ("success", "failed", "killed") else "success"
            self.cx.execute(
                "UPDATE runs SET status=?, confidence=?, finished_ts=? WHERE run_id=?",
                (status, int(p.get("confidence") or 0), ev["ts"], run_id),
            )
        elif t == "llm_call":
            self.cx.execute(
                "UPDATE runs SET cost_usd=cost_usd+?, llm_calls=llm_calls+1 WHERE run_id=?",
                (float(p.get("cost_usd") or 0), run_id),
            )
            derived += self._budget_check(ev)
        elif t == "gate_decision":
            self.cx.execute(
                "UPDATE runs SET risk_max=MAX(risk_max, ?) WHERE run_id=?", (int(p.get("risk_score") or 0), run_id)
            )
            if p.get("decision") == "block":
                self.cx.execute("UPDATE runs SET blocked=blocked+1 WHERE run_id=?", (run_id,))
        elif t == "incident":
            self.cx.execute("UPDATE runs SET incidents=incidents+1 WHERE run_id=?", (run_id,))
        elif t == "tool_call_proposed":
            derived += self._loop_check(ev)
        return derived

    # ------------------------------------------------------- incident detectors
    def _budget_check(self, ev: dict) -> list[dict]:
        """Budget kill-switch: cost over run_budget_usd → run killed + incident (once)."""
        row = self.cx.execute("SELECT cost_usd, budget_killed FROM runs WHERE run_id=?", (ev["run_id"],)).fetchone()
        if not row or row["budget_killed"] or row["cost_usd"] < self.run_budget_usd:
            return []
        self.cx.execute("UPDATE runs SET budget_killed=1, status='killed' WHERE run_id=?", (ev["run_id"],))
        return [{
            "event_id": str(uuid.uuid4()), "run_id": ev["run_id"], "ts": now_iso(),
            "type": "incident", "agent": "tower",
            "payload": {"kind": "budget_exceeded",
                        "detail": f"run cost ${row['cost_usd']:.4f} exceeded budget ${self.run_budget_usd:.2f} — "
                                  f"kill-switch engaged, all further tool calls will be blocked"},
        }]

    def _loop_check(self, ev: dict) -> list[dict]:
        """3 consecutive identical tool proposals by one agent → incident{kind: loop} (once per signature)."""
        rows = self.cx.execute(
            "SELECT payload FROM events WHERE run_id=? AND agent=? AND type='tool_call_proposed' "
            "ORDER BY seq DESC LIMIT 3", (ev["run_id"], ev["agent"]),
        ).fetchall()
        if len(rows) < 3:
            return []
        payloads = [json.loads(r["payload"]) for r in rows]
        sigs = {json.dumps({"tool": p.get("tool"), "args": p.get("args")}, sort_keys=True) for p in payloads}
        if len(sigs) != 1:
            return []
        signature = (ev["run_id"], ev["agent"], next(iter(sigs)))
        if signature in self._loop_fired:
            return []
        self._loop_fired.add(signature)
        tool = payloads[0].get("tool")
        return [{
            "event_id": str(uuid.uuid4()), "run_id": ev["run_id"], "ts": now_iso(),
            "type": "incident", "agent": ev["agent"],
            "payload": {"kind": "loop",
                        "detail": f"agent '{ev['agent']}' proposed '{tool}' 3 times with identical args — "
                                  f"possible runaway loop"},
        }]

    # ------------------------------------------------------------------ queries
    def run_header(self, run_id: str) -> dict | None:
        row = self.cx.execute("SELECT * FROM runs WHERE run_id=?", (run_id,)).fetchone()
        if not row:
            return None
        start, end = _parse_ts(row["started_ts"]), _parse_ts(row["finished_ts"])
        if start:
            duration = ((end or dt.datetime.now(dt.timezone.utc)) - start).total_seconds()
        else:
            duration = 0.0
        return {
            "run_id": row["run_id"],
            "user_intent": row["user_intent"] or "",
            "status": row["status"],
            "cost_usd": round(row["cost_usd"], 6),
            "duration_s": round(max(0.0, duration), 2),
            "confidence": row["confidence"] if row["confidence"] is not None else 0,
            "risk_max": row["risk_max"],
            "started_ts": row["started_ts"] or "",
        }

    def list_runs(self) -> list[dict]:
        rows = self.cx.execute("SELECT run_id FROM runs ORDER BY started_ts DESC, run_id DESC").fetchall()
        return [self.run_header(r["run_id"]) for r in rows]

    def run_events(self, run_id: str) -> list[dict]:
        rows = self.cx.execute("SELECT * FROM events WHERE run_id=? ORDER BY seq", (run_id,)).fetchall()
        return [{"event_id": r["event_id"], "run_id": r["run_id"], "ts": r["ts"], "type": r["type"],
                 "agent": r["agent"], "payload": json.loads(r["payload"])} for r in rows]

    def run_exists(self, run_id: str) -> bool:
        return self.cx.execute("SELECT 1 FROM runs WHERE run_id=?", (run_id,)).fetchone() is not None

    def run_cost(self, run_id: str) -> float:
        row = self.cx.execute("SELECT cost_usd FROM runs WHERE run_id=?", (run_id,)).fetchone()
        return row["cost_usd"] if row else 0.0

    def run_budget_killed(self, run_id: str) -> bool:
        row = self.cx.execute("SELECT budget_killed FROM runs WHERE run_id=?", (run_id,)).fetchone()
        return bool(row and row["budget_killed"])

    def run_user_intent(self, run_id: str) -> str:
        row = self.cx.execute("SELECT user_intent FROM runs WHERE run_id=?", (run_id,)).fetchone()
        return (row["user_intent"] or "") if row else ""

    def run_has_injection(self, run_id: str) -> dict | None:
        """Latest content_ingested with injection_flag=true in this run (gate step 2)."""
        rows = self.cx.execute(
            "SELECT payload FROM events WHERE run_id=? AND type='content_ingested' ORDER BY seq DESC", (run_id,)
        ).fetchall()
        for r in rows:
            p = json.loads(r["payload"])
            if p.get("injection_flag"):
                return p
        return None

    # ------------------------------------------------------------------- audit
    def audit_chain(self, run_id: str) -> dict:
        rows = self.cx.execute("SELECT * FROM events WHERE run_id=? ORDER BY seq", (run_id,)).fetchall()
        chain, verified, prev = [], True, GENESIS
        for r in rows:
            ev = {"event_id": r["event_id"], "run_id": r["run_id"], "ts": r["ts"], "type": r["type"],
                  "agent": r["agent"], "payload": json.loads(r["payload"])}
            expected = chain_hash(prev, ev)
            if r["prev_hash"] != prev or r["hash"] != expected:
                verified = False
            chain.append({"event_id": r["event_id"], "hash": r["hash"], "prev_hash": r["prev_hash"],
                          "type": r["type"]})
            prev = r["hash"]
        return {"chain": chain, "verified": verified and bool(chain)}

    # ----------------------------------------------------------------- metrics
    def metrics(self) -> dict:
        totals = self.cx.execute(
            "SELECT COUNT(*) AS runs, COALESCE(SUM(cost_usd),0) AS cost, COALESCE(SUM(blocked),0) AS blocked, "
            "COALESCE(SUM(incidents),0) AS incidents FROM runs"
        ).fetchone()
        by_agent = self.cx.execute(
            "SELECT agent, "
            " COALESCE(SUM(CASE WHEN type='llm_call' THEN CAST(json_extract(payload,'$.cost_usd') AS REAL) END),0) AS cost_usd, "
            " SUM(CASE WHEN type='llm_call' THEN 1 ELSE 0 END) AS llm_calls, "
            " SUM(CASE WHEN type='gate_decision' AND json_extract(payload,'$.decision')='block' THEN 1 ELSE 0 END) AS blocks "
            "FROM events GROUP BY agent HAVING llm_calls > 0 OR blocks > 0 ORDER BY cost_usd DESC"
        ).fetchall()
        return {
            "total_cost_usd": round(totals["cost"], 6),
            "runs": totals["runs"],
            "blocked_actions": totals["blocked"],
            "incidents": totals["incidents"],
            "by_agent": [{"agent": r["agent"], "cost_usd": round(r["cost_usd"], 6),
                          "llm_calls": r["llm_calls"], "blocks": r["blocks"]} for r in by_agent],
        }

    # --------------------------------------------------------------- approvals
    def create_approval(self, run_id, agent, tool, args, risk_score, reasons) -> dict:
        ap = {
            "approval_id": f"appr-{uuid.uuid4().hex[:12]}", "run_id": run_id, "agent": agent, "tool": tool,
            "args": args or {}, "risk_score": int(risk_score), "reasons": list(reasons or []),
            "ts": now_iso(), "status": "pending",
        }
        with self.lock:
            self.cx.execute(
                "INSERT INTO approvals(approval_id, run_id, agent, tool, args, risk_score, reasons, ts, status) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                (ap["approval_id"], run_id, agent, tool, json.dumps(ap["args"], ensure_ascii=False),
                 ap["risk_score"], json.dumps(ap["reasons"], ensure_ascii=False), ap["ts"], "pending"),
            )
            self.cx.commit()
        return ap

    @staticmethod
    def _approval_row(r) -> dict:
        return {"approval_id": r["approval_id"], "run_id": r["run_id"], "agent": r["agent"], "tool": r["tool"],
                "args": json.loads(r["args"]), "risk_score": r["risk_score"], "reasons": json.loads(r["reasons"]),
                "ts": r["ts"], "status": r["status"], "approver": r["approver"], "token": r["token"],
                "decided_ts": r["decided_ts"]}

    def list_approvals(self, status: str | None = None) -> list[dict]:
        if status:
            rows = self.cx.execute("SELECT * FROM approvals WHERE status=? ORDER BY ts", (status,)).fetchall()
        else:
            rows = self.cx.execute("SELECT * FROM approvals ORDER BY ts").fetchall()
        return [self._approval_row(r) for r in rows]

    def get_approval(self, approval_id: str) -> dict | None:
        r = self.cx.execute("SELECT * FROM approvals WHERE approval_id=?", (approval_id,)).fetchone()
        return self._approval_row(r) if r else None

    def decide_approval(self, approval_id: str, status: str, approver: str, token: str | None) -> dict | None:
        with self.lock:
            self.cx.execute(
                "UPDATE approvals SET status=?, approver=?, token=?, decided_ts=? WHERE approval_id=? "
                "AND status='pending'",
                (status, approver, token, now_iso(), approval_id),
            )
            self.cx.commit()
        return self.get_approval(approval_id)
