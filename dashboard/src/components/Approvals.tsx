"use client";

// Pending approval cards (APPFLOW screen 2 tab 2): tool, args table with the amount
// highlighted, risk dial, reasons, Approve/Deny. On approve the card flips green
// ("token released") and the run resumes — visible live on the DAG.

import { useStore } from "@/lib/store";
import { tower } from "@/lib/transport";
import { ApprovalItem, RunState } from "@/lib/types";
import { fmtInr, fmtTime, fmtVal } from "@/lib/format";
import { useTick } from "@/lib/hooks";
import RiskDial from "./RiskDial";

function ArgsTable({ args }: { args: Record<string, unknown> }) {
  const entries = Object.entries(args);
  if (entries.length === 0) return <div className="text-xs text-dimmer">no arguments</div>;
  return (
    <table className="w-full text-xs">
      <tbody>
        {entries.map(([k, v]) => {
          const isAmount = /amount|price|total|budget/i.test(k) && typeof v === "number";
          return (
            <tr key={k} className="border-b border-edge/40 last:border-0">
              <td className="py-1.5 pr-3 align-top font-mono text-[11px] text-dimmer">{k}</td>
              <td className={`num py-1.5 break-all ${isAmount ? "text-base font-bold text-warn" : "text-slate-200"}`}>
                {isAmount ? fmtInr(v as number) : fmtVal(v)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Card({ a }: { a: ApprovalItem }) {
  useTick(a.status === "pending" && a.autoDeadline != null, 250);
  const remaining = a.autoDeadline ? Math.max(0, a.autoDeadline - Date.now()) : null;

  const frame =
    a.status === "pending"
      ? "border-warn/60 shadow-[0_0_22px_rgba(251,191,36,0.12)]"
      : a.status === "approved"
        ? "border-ok/50"
        : "border-danger/40 opacity-90";

  return (
    <div className={`card-in panel border ${frame} p-4`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-warn">
            {a.status === "pending" ? "⏳ Human approval required" : a.status === "approved" ? "Approved" : "Denied"}
          </div>
          <div className="mt-1 font-mono text-sm font-bold text-slate-100">{a.tool}</div>
          <div className="mt-0.5 text-[11px] text-dimmer">
            agent <span className="text-dim">{a.agent}</span> · {fmtTime(a.ts)}
          </div>
        </div>
        <RiskDial score={a.risk_score} />
      </div>

      <div className="mt-3 rounded-md border border-edge bg-ink/50 p-3">
        <ArgsTable args={a.args} />
      </div>

      {a.reasons.length > 0 && (
        <ul className="mt-3 space-y-1">
          {a.reasons.map((r, i) => (
            <li key={i} className="flex gap-2 text-xs text-dim">
              <span className="text-warn">•</span>
              <span>{r}</span>
            </li>
          ))}
        </ul>
      )}

      {a.status === "pending" && (
        <>
          <div className="mt-4 flex gap-2">
            <button
              type="button"
              disabled={a.resolving}
              onClick={() => tower.resolveApproval(a.approval_id, true)}
              className="flex-1 rounded-lg border border-ok/60 bg-ok/15 px-4 py-2 text-sm font-semibold text-ok transition-all hover:bg-ok/25 hover:shadow-[0_0_14px_rgba(52,211,153,0.3)] disabled:cursor-wait disabled:opacity-50"
            >
              ✓ Approve
            </button>
            <button
              type="button"
              disabled={a.resolving}
              onClick={() => tower.resolveApproval(a.approval_id, false)}
              className="flex-1 rounded-lg border border-danger/50 bg-danger/10 px-4 py-2 text-sm font-semibold text-danger transition-all hover:bg-danger/20 disabled:cursor-wait disabled:opacity-50"
            >
              ✕ Deny
            </button>
          </div>
          {remaining != null && (
            <div className="mt-3">
              <div className="h-1 overflow-hidden rounded-full bg-edge">
                <div
                  className="h-full rounded-full bg-warn transition-[width] duration-200"
                  style={{ width: `${Math.min(100, (remaining / 8000) * 100)}%` }}
                />
              </div>
              <div className="num mt-1 text-[10px] text-dimmer">
                demo auto-approves in {(remaining / 1000).toFixed(1)}s — or decide yourself
              </div>
            </div>
          )}
        </>
      )}

      {a.status === "approved" && (
        <div className="mt-4 rounded-lg border border-ok/40 bg-ok/10 px-3 py-2.5">
          <div className="text-xs font-semibold text-ok">✓ Capability token released — run resumed</div>
          {a.token && (
            <div className="num mt-1 break-all text-[10px] text-ok/70" title={a.token}>
              {a.token}
            </div>
          )}
        </div>
      )}
      {a.status === "denied" && (
        <div className="mt-4 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2.5 text-xs font-semibold text-danger">
          ✕ Denied by operator — action will not execute
        </div>
      )}
    </div>
  );
}

export default function Approvals({ run }: { run: RunState }) {
  const s = useStore();
  const items = s.approvalOrder
    .map((id) => s.approvals[id])
    .filter((a) => a.run_id === run.run_id)
    .reverse();

  if (items.length === 0) {
    return (
      <div className="p-6 text-sm text-dimmer">
        No approvals for this run. Sensitive actions (e.g. purchase orders) pause here for a human decision.
      </div>
    );
  }
  return (
    <div className="space-y-3 p-3">
      {items.map((a) => (
        <Card key={a.approval_id} a={a} />
      ))}
    </div>
  );
}
