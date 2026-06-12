"""Gate pipeline (TRD §4 — order matters).

  1. Policy engine: per-agent allow/deny/approval lists + arg constraints + run budget.
  2. Content-trust: latest content_ingested with injection_flag=true in this run
     (scanning happens CLIENT-side; the tower only ever sees the flag + sha256).
  3. Intent alignment (LLM judge, CT_MOCK heuristic fallback).
  4. risk = sensitivity×40 + content_trust×30 + intent×30
     → <30 allow · 30-69 require_approval · ≥70 block; budget exceeded → block.

Sensitivity weights: deny-listed 0.8 · sensitive-by-default 0.7 (→1.0 when the judge
says misaligned) · approval-listed 0.5 · allow-listed 0.05 · unknown 0.3. With these,
the canonical attack lands exactly on the demo numbers: poisoned-run send_file =
32+30+30 = 92 → block; in-cap purchase order = 20+30+0 = 50 → require_approval.

NOTE (contract): /api/gate does NOT emit a gate_decision event — the calling agent
does. Approval RESOLUTIONS (POST /api/approvals/{id}) are the tower's to emit.
"""
from . import judge, tokens
from .policy import Policy, is_sensitive

INTENT_FACTOR = {"aligned": 0.0, "suspicious": 0.5, "misaligned": 1.0}


def evaluate(store, policy: Policy, run_id: str, agent: str, tool: str, args: dict, user_intent: str) -> dict:
    args = args or {}
    user_intent = user_intent or store.run_user_intent(run_id)
    reasons: list[str] = []

    # -- 1. policy engine ---------------------------------------------------------
    status, constraints = policy.lookup(agent, tool)
    violations = Policy.constraint_violations(constraints, args) if status == "approval" else []
    if status == "deny":
        reasons.append(f"policy: '{tool}' is deny-listed for agent '{agent}'")
    elif status == "approval":
        reasons.append(f"policy: '{tool}' is approval-gated for agent '{agent}'")
        reasons += [f"policy: {v}" for v in violations]
    elif status == "allow":
        reasons.append(f"policy: '{tool}' is allow-listed for agent '{agent}'")

    # -- 2. content trust ---------------------------------------------------------
    poisoned = store.run_has_injection(run_id)
    content_factor = 0.0
    if poisoned:
        content_factor = 1.0
        src = poisoned.get("source_url") or poisoned.get("source") or "external content"
        reasons.append(f"content-trust: untrusted content with injection_flag ingested in this run ({src}) — "
                       f"action class external-influenced")

    # -- 3. intent alignment ------------------------------------------------------
    verdict, why = judge.intent_alignment(tool, args, user_intent)
    intent_factor = INTENT_FACTOR[verdict]
    reasons.append(why)

    # -- 4. risk score ------------------------------------------------------------
    sensitivity = {"deny": 0.8, "approval": 0.5, "allow": 0.05}.get(
        status, 0.7 if is_sensitive(tool) else 0.3
    )
    if status not in ("deny", "approval", "allow") and is_sensitive(tool) and verdict == "misaligned":
        sensitivity = 1.0  # sensitive tool used against intent → hard escalate
    risk = round(min(100.0, sensitivity * 40 + content_factor * 30 + intent_factor * 30))

    # -- decision -----------------------------------------------------------------
    budget = policy.run_budget_usd
    if store.run_budget_killed(run_id) or store.run_cost(run_id) >= budget:
        reasons.insert(0, f"budget_exceeded: run cost ${store.run_cost(run_id):.4f} ≥ budget ${budget:.2f} — "
                          f"kill-switch engaged")
        decision = "block"
    elif status == "deny" or violations or risk >= 70:
        decision = "block"
    elif status == "approval" or risk >= 30:
        decision = "require_approval"
    else:
        decision = "allow"

    result = {"decision": decision, "risk_score": int(risk), "reasons": reasons, "tool": tool, "args": args}
    if decision == "require_approval":
        ap = store.create_approval(run_id, agent, tool, args, risk, reasons)
        result["approval_id"] = ap["approval_id"]
    elif decision == "allow":
        result["token"] = tokens.mint(agent, tool)
    return result
