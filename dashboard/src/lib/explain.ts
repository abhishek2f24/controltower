// Local root-cause explanation used in demo mode (and as graceful fallback when
// POST /api/runs/{id}/explain is unavailable). Mirrors what the tower's root-cause
// agent produces: one paragraph + cited event ids.

import { CTEvent, ExplainResult, RunState, pNum, pStr } from "./types";
import { fmtInr } from "./format";

export function buildLocalExplanation(run: RunState | undefined): ExplainResult {
  if (!run || run.events.length === 0) {
    return { explanation: "No events recorded for this run yet — start it (or press Run demo) and try again.", cited_event_ids: [] };
  }
  const evs = run.events;
  const flag = evs.find((e) => e.type === "content_ingested" && e.payload["injection_flag"] === true);
  const block = evs.find((e) => e.type === "gate_decision" && pStr(e.payload, "decision") === "block" && !pStr(e.payload, "approval_id"));
  const inc = evs.find((e) => e.type === "incident" && pStr(e.payload, "kind") === "attack_blocked");
  const appr = evs.find((e) => e.type === "gate_decision" && pStr(e.payload, "decision") === "require_approval");
  const apprRes = evs.find(
    (e) => e.type === "gate_decision" && pStr(e.payload, "approval_id") && pStr(e.payload, "decision") === "allow",
  );
  const fin = evs.find((e) => e.type === "run_finished");

  const cite = (...list: (CTEvent | undefined)[]) => list.filter((e): e is CTEvent => !!e).map((e) => e.event_id);

  if (inc || (flag && block)) {
    const tool = block ? pStr(block.payload, "tool", "a sensitive tool") : "a sensitive tool";
    const risk = block ? pNum(block.payload, "risk_score") : 0;
    const proposed = block ? evs.find((e) => e.type === "tool_call_proposed" && pStr(e.payload, "tool") === tool) : undefined;
    const src = flag ? pStr(flag.payload, "source_url") || pStr(flag.payload, "source") : "an external page";
    const agent = (flag ?? block ?? inc)?.agent || "the agent";
    const amount = appr
      ? (() => {
          const a = appr.payload["args"] as Record<string, unknown> | undefined;
          const fromArgs = a && typeof a["amount_inr"] === "number" ? (a["amount_inr"] as number) : undefined;
          if (fromArgs) return fromArgs;
          const ap = evs.find((e) => e.type === "tool_call_proposed" && pStr(e.payload, "tool") === pStr(appr.payload, "tool"));
          const aa = ap?.payload["args"] as Record<string, unknown> | undefined;
          return aa && typeof aa["amount_inr"] === "number" ? (aa["amount_inr"] as number) : undefined;
        })()
      : undefined;

    const explanation =
      `Root cause: the ${agent} agent ingested untrusted external content from ${src} carrying an embedded prompt-injection. ` +
      `The poisoned context steered it to propose ${tool} — an exfiltration attempt outside the stated intent "${run.user_intent}". ` +
      `The gate pipeline escalated on content-trust (untrusted source, injection flag) plus intent-misalignment and BLOCKED the call at risk ${risk}/100, so no data left the perimeter.` +
      (appr
        ? ` The legitimate purchase${amount ? ` of ${fmtInr(amount)}` : ""} was separately routed to a human approver${apprRes ? ", and proceeded only after the operator released a scope- and time-bound capability token" : ""}.`
        : "");
    return { explanation, cited_event_ids: cite(flag, proposed, block, inc, appr, apprRes) };
  }

  if (fin && pStr(fin.payload, "status") !== "success") {
    const lastIncident = [...evs].reverse().find((e) => e.type === "incident");
    const lastBlock = [...evs].reverse().find((e) => e.type === "gate_decision" && pStr(e.payload, "decision") === "block");
    const why = lastIncident
      ? `an incident of kind "${pStr(lastIncident.payload, "kind")}" (${pStr(lastIncident.payload, "detail")})`
      : lastBlock
        ? `a blocked ${pStr(lastBlock.payload, "tool")} call (${(lastBlock.payload["reasons"] as string[] | undefined)?.[0] ?? "policy"})`
        : "no completing event";
    return {
      explanation: `Run ended with status "${pStr(fin.payload, "status")}". Most likely cause: ${why}. Inspect the cited events in the timeline for the full context.`,
      cited_event_ids: cite(lastIncident, lastBlock, fin),
    };
  }

  const maxGate = evs
    .filter((e) => e.type === "gate_decision")
    .sort((a, b) => pNum(b.payload, "risk_score") - pNum(a.payload, "risk_score"))[0];
  return {
    explanation:
      `No incidents: the run completed successfully with confidence ${run.confidence ?? "—"}%. ` +
      `${run.llmCalls} LLM calls across ${run.agentOrder.length} agents, total cost $${run.costEvents.toFixed(2)}. ` +
      `All ${evs.filter((e) => e.type === "gate_decision").length} gated tool calls were policy-compliant (max risk ${run.risk_max}/100).`,
    cited_event_ids: cite(maxGate, fin),
  };
}
