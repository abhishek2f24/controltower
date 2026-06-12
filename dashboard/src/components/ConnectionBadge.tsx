"use client";

import { TOWER_URL } from "@/lib/config";
import { useStore } from "@/lib/store";

export default function ConnectionBadge() {
  const s = useStore();
  let cls = "border-edge2 text-dim";
  let dot = "bg-dimmer";
  let label = "connecting…";
  let title = `Tower: ${TOWER_URL}`;
  if (s.mode === "live" && s.connDetail === "open") {
    cls = "border-ok/40 text-ok";
    dot = "bg-ok";
    label = "LIVE · tower connected";
  } else if (s.mode === "live") {
    cls = "border-warn/40 text-warn";
    dot = "bg-warn";
    label = "LIVE · reconnecting…";
  } else if (s.mode === "demo") {
    cls = "border-warn/50 text-warn";
    dot = "bg-warn";
    label = "DEMO · simulated feed";
    title = `Tower unreachable or NEXT_PUBLIC_CT_DEMO=1 — bundled fixture drives the stream. (${TOWER_URL})`;
  }
  return (
    <span
      title={title}
      className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium uppercase tracking-wider sm:inline-flex ${cls}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dot} ${s.mode !== "demo" ? "pill-pulse" : ""}`} />
      {label}
    </span>
  );
}
