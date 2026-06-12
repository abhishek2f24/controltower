"use client";

// Screen 1 — Fleet view: metric cards + live runs table (APPFLOW.md).

import { useStore } from "@/lib/store";
import MetricCards from "@/components/MetricCards";
import RunsTable from "@/components/RunsTable";
import RunDemoButton from "@/components/RunDemoButton";

export default function FleetPage() {
  const s = useStore();
  const hasRuns = s.runOrder.length > 0;

  return (
    <div className="space-y-4">
      <MetricCards />
      {hasRuns ? (
        <RunsTable />
      ) : (
        <div className="panel flex flex-col items-center gap-4 px-6 py-20 text-center">
          <div className="text-4xl" aria-hidden>
            🛰️
          </div>
          <div>
            <h2 className="text-lg font-semibold text-slate-100">Your fleet is quiet.</h2>
            <p className="mt-1 max-w-md text-sm text-dim">
              Replay the attack scenario — no setup needed. Watch a 5-agent research swarm run clean, then a
              procurement agent survive a prompt-injection attack.
            </p>
          </div>
          <RunDemoButton size="lg" />
          <p className="num text-[11px] text-dimmer">
            {s.mode === "live" ? "tower connected — replay runs on the control plane" : "simulated feed — identical event stream"}
          </p>
        </div>
      )}
    </div>
  );
}
