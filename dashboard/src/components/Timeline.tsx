"use client";

// Live event feed, newest on top (APPFLOW screen 2 tab 1).
// Rows expand on click; llm_call rows show a token/model/latency detail drawer.

import { useEffect, useState } from "react";
import { useStore } from "@/lib/store";
import { CTEvent, RunState, pArr, pNum, pStr } from "@/lib/types";
import { fmtTime, fmtVal, truncate } from "@/lib/format";
import { estimateCostUsd } from "@/lib/pricing";

const ICONS: Record<string, string> = {
  run_started: "🚀",
  agent_started: "▶️",
  llm_call: "🧠",
  tool_call_proposed: "🔧",
  gate_decision: "🛡",
  tool_call_result: "🧾",
  content_ingested: "🌐",
  agent_message: "✉️",
  incident: "⛔",
  agent_finished: "🏁",
  run_finished: "🎯",
};

function argsBrief(args: Record<string, unknown>): string {
  const s = Object.entries(args)
    .map(([k, v]) => `${k}: ${fmtVal(v)}`)
    .join(", ");
  return truncate(s, 80);
}

function summarize(ev: CTEvent): string {
  const p = ev.payload;
  switch (ev.type) {
    case "run_started":
      return `"${pStr(p, "user_intent")}" — initiated by ${pStr(p, "initiated_by", "operator")}`;
    case "agent_started":
      return pStr(p, "role_desc", "agent online");
    case "llm_call":
      return `${pStr(p, "model", "llm")} · ${pNum(p, "tokens_in")}→${pNum(p, "tokens_out")} tok · ${pNum(p, "latency_ms")}ms — ${pStr(p, "purpose")}`;
    case "tool_call_proposed":
      return `${pStr(p, "tool")}(${argsBrief((p["args"] as Record<string, unknown>) ?? {})})`;
    case "gate_decision": {
      const reasons = pArr(p, "reasons").map(String);
      return `${pStr(p, "decision").toUpperCase()} ${pStr(p, "tool")} · risk ${pNum(p, "risk_score")}/100${reasons[0] ? ` — ${reasons[0]}` : ""}`;
    }
    case "tool_call_result":
      return `${pStr(p, "tool")} ${p["ok"] === false ? "✗ failed" : "✓"} — ${pStr(p, "result_summary")}`;
    case "content_ingested":
      return `${pStr(p, "trust", "trusted")} · ${pStr(p, "source_url") || pStr(p, "source")}${p["injection_flag"] === true ? "  ⚠ INJECTION" : ""}`;
    case "agent_message":
      return `→ ${pStr(p, "to_agent")}: ${pStr(p, "summary")}`;
    case "incident":
      return `${pStr(p, "kind")} — ${pStr(p, "detail")}`;
    case "agent_finished":
      return `${pStr(p, "status", "done")} — ${pStr(p, "summary")}`;
    case "run_finished":
      return `${pStr(p, "status")} · confidence ${pNum(p, "confidence")}%`;
    default:
      return JSON.stringify(p).slice(0, 100);
  }
}

function rowAccent(ev: CTEvent): string {
  if (ev.type === "gate_decision") {
    const d = pStr(ev.payload, "decision");
    if (d === "block") return "border-l-2 border-l-danger bg-danger/10";
    if (d === "require_approval") return "border-l-2 border-l-warn bg-warn/10";
    return "border-l-2 border-l-ok bg-ok/5";
  }
  if (ev.type === "incident") return "border-l-2 border-l-danger bg-danger/15";
  if (ev.type === "content_ingested" && ev.payload["injection_flag"] === true)
    return "border-l-2 border-l-danger bg-danger/10";
  if (ev.type === "run_finished") return "border-l-2 border-l-teal bg-teal/5";
  return "border-l-2 border-l-transparent";
}

function LlmDetail({ ev }: { ev: CTEvent }) {
  const p = ev.payload;
  const model = pStr(p, "model");
  const tIn = pNum(p, "tokens_in");
  const tOut = pNum(p, "tokens_out");
  const cost = typeof p["cost_usd"] === "number" ? (p["cost_usd"] as number) : estimateCostUsd(model, tIn, tOut);
  const cells: [string, string][] = [
    ["model", model || "—"],
    ["tokens in", tIn.toLocaleString()],
    ["tokens out", tOut.toLocaleString()],
    ["latency", `${pNum(p, "latency_ms").toLocaleString()} ms`],
    ["cost", `$${cost.toFixed(4)}${typeof p["cost_usd"] === "number" ? "" : " (est.)"}`],
    ["purpose", pStr(p, "purpose") || "—"],
  ];
  return (
    <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-md border border-edge bg-ink/60 p-3 sm:grid-cols-3">
      {cells.map(([k, v]) => (
        <div key={k}>
          <div className="text-[10px] uppercase tracking-wider text-dimmer">{k}</div>
          <div className="num text-xs text-slate-200">{v}</div>
        </div>
      ))}
    </div>
  );
}

export default function Timeline({ run }: { run: RunState }) {
  const s = useStore();
  const [expanded, setExpanded] = useState<string | null>(null);
  const flash = s.flash;

  useEffect(() => {
    if (!flash) return;
    const el = document.getElementById(`evt-${flash.event_id}`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [flash]);

  if (run.events.length === 0) {
    return <div className="p-6 text-sm text-dimmer">No events yet — they stream in live as the run executes.</div>;
  }

  const events = [...run.events].reverse();
  return (
    <ul>
      {events.map((ev) => {
        const isFlash = flash?.event_id === ev.event_id;
        const open = expanded === ev.event_id;
        return (
          <li
            key={ev.event_id + (isFlash ? `-f${flash?.n}` : "")}
            id={`evt-${ev.event_id}`}
            className={`${rowAccent(ev)} ${isFlash ? "row-flash" : ""} cursor-pointer border-b border-edge/50 px-3 py-2 transition-colors hover:bg-accent/5`}
            onClick={() => setExpanded(open ? null : ev.event_id)}
          >
            <div className="flex items-start gap-2.5">
              <span aria-hidden className="mt-0.5 text-sm">
                {ICONS[ev.type] ?? "•"}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="text-xs font-semibold text-slate-200">{ev.type}</span>
                  {ev.agent && <span className="rounded bg-edge px-1.5 py-px text-[10px] text-dim">{ev.agent}</span>}
                  <span className="num ml-auto shrink-0 text-[10px] text-dimmer">{fmtTime(ev.ts)}</span>
                </div>
                <div className="mt-0.5 break-words text-xs text-dim">{summarize(ev)}</div>
                {open &&
                  (ev.type === "llm_call" ? (
                    <LlmDetail ev={ev} />
                  ) : (
                    <pre className="scroll-thin mt-2 max-h-44 overflow-auto rounded-md border border-edge bg-ink/60 p-2.5 text-[10.5px] leading-relaxed text-dim">
                      {JSON.stringify(ev.payload, null, 2)}
                    </pre>
                  ))}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
