"use client";

import { store, useStore } from "@/lib/store";
import { fmtUsd } from "@/lib/format";

function Card({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone: "accent" | "plain" | "danger" | "warn";
}) {
  const toneCls =
    tone === "accent"
      ? "text-accent"
      : tone === "danger"
        ? "text-danger"
        : tone === "warn"
          ? "text-warn"
          : "text-slate-100";
  return (
    <div className="panel px-5 py-4">
      <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-dim">{label}</div>
      <div key={value} className={`num tick-flash mt-1.5 text-3xl font-bold ${toneCls}`}>
        {value}
      </div>
      <div className="num mt-1 h-4 text-xs text-dimmer">{sub ?? ""}</div>
    </div>
  );
}

export default function MetricCards() {
  useStore();
  const m = store.fleetMetrics();
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Card label="Total spend" value={fmtUsd(m.cost)} sub="across all runs" tone="accent" />
      <Card
        label="Runs"
        value={String(m.total)}
        sub={`${m.running} running · ${m.succeeded} ok · ${m.failed} failed`}
        tone="plain"
      />
      <Card
        label="Blocked actions"
        value={String(m.blocked)}
        sub={m.blocked > 0 ? "attacks & policy denials" : "nothing blocked yet"}
        tone="danger"
      />
      <Card
        label="Incidents"
        value={String(m.incidents)}
        sub={m.incidents > 0 ? "see run audit for detail" : "all quiet"}
        tone="warn"
      />
    </div>
  );
}
