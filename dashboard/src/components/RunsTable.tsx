"use client";

import { useRouter } from "next/navigation";
import { store, useStore } from "@/lib/store";
import { fmtDuration, fmtTime, fmtUsd, truncate } from "@/lib/format";
import { useTick } from "@/lib/hooks";
import StatusPill from "./StatusPill";

export default function RunsTable() {
  const s = useStore();
  const router = useRouter();
  const runs = s.runOrder.map((id) => s.runs[id]).reverse(); // newest first
  useTick(runs.some((r) => r.status === "running"), 1000);

  return (
    <div className="panel overflow-hidden">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-edge text-left text-[11px] uppercase tracking-[0.14em] text-dim">
            <th className="px-4 py-2.5 font-semibold">Intent</th>
            <th className="px-3 py-2.5 font-semibold">Status</th>
            <th className="px-3 py-2.5 text-right font-semibold">Cost</th>
            <th className="px-3 py-2.5 text-right font-semibold">Duration</th>
            <th className="px-3 py-2.5 text-right font-semibold">Confidence</th>
            <th className="px-3 py-2.5 text-right font-semibold">Max risk</th>
            <th className="hidden px-4 py-2.5 text-right font-semibold md:table-cell">Started</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => {
            const riskCls = r.risk_max >= 70 ? "text-danger" : r.risk_max >= 30 ? "text-warn" : "text-ok";
            return (
              <tr
                key={r.run_id}
                onClick={() => router.push(`/run/${encodeURIComponent(r.run_id)}`)}
                className="cursor-pointer border-b border-edge/60 transition-colors last:border-0 hover:bg-accent/5"
              >
                <td className="max-w-[340px] px-4 py-3 text-slate-200" title={r.user_intent}>
                  {truncate(r.user_intent, 64)}
                </td>
                <td className="px-3 py-3">
                  <StatusPill status={r.status} />
                </td>
                <td className="num px-3 py-3 text-right text-accent">{fmtUsd(store.runCost(r))}</td>
                <td className="num px-3 py-3 text-right text-slate-300">{fmtDuration(store.runDuration(r))}</td>
                <td className="num px-3 py-3 text-right text-slate-300">
                  {r.confidence != null && r.status !== "running" ? `${r.confidence}%` : "—"}
                </td>
                <td className={`num px-3 py-3 text-right font-semibold ${riskCls}`}>{r.risk_max}</td>
                <td className="num hidden px-4 py-3 text-right text-dimmer md:table-cell">{fmtTime(r.started_ts)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
