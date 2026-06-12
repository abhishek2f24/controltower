"use client";

import { store, useStore } from "@/lib/store";
import { RunState } from "@/lib/types";
import { fmtDuration, fmtUsd } from "@/lib/format";
import { useTick } from "@/lib/hooks";
import StatusPill from "./StatusPill";

function Metric({ icon, label, value, cls }: { icon: string; label: string; value: string; cls?: string }) {
  return (
    <div className="flex items-center gap-2">
      <span aria-hidden className="text-sm">
        {icon}
      </span>
      <div>
        <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-dimmer">{label}</div>
        <div key={value} className={`num tick-flash text-lg font-bold leading-tight ${cls ?? "text-slate-100"}`}>
          {value}
        </div>
      </div>
    </div>
  );
}

export default function MetricsStrip({ run }: { run: RunState }) {
  useStore();
  useTick(run.status === "running", 500);
  const riskCls = run.risk_max >= 70 ? "text-danger" : run.risk_max >= 30 ? "text-warn" : "text-ok";
  return (
    <div className="panel flex flex-col gap-3 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        <StatusPill status={run.status} />
        <h1 className="truncate text-base font-semibold text-slate-100" title={run.user_intent}>
          {run.user_intent}
        </h1>
      </div>
      <div className="flex shrink-0 items-center gap-6">
        <Metric icon="💰" label="cost" value={fmtUsd(store.runCost(run))} cls="text-accent" />
        <Metric icon="⏱" label="duration" value={fmtDuration(store.runDuration(run))} />
        <Metric
          icon="🎯"
          label="confidence"
          value={run.confidence != null && run.status !== "running" ? `${run.confidence}%` : "—"}
          cls="text-teal"
        />
        <Metric icon="⚠" label="max risk" value={`${run.risk_max}/100`} cls={riskCls} />
      </div>
    </div>
  );
}
