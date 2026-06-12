"use client";

import { RunStatus } from "@/lib/types";

const STYLES: Record<RunStatus, { cls: string; dot: string; label: string; pulse?: boolean }> = {
  running: { cls: "border-accent/50 text-accent bg-accent/10", dot: "bg-accent", label: "running", pulse: true },
  success: { cls: "border-ok/50 text-ok bg-ok/10", dot: "bg-ok", label: "success" },
  failed: { cls: "border-danger/50 text-danger bg-danger/10", dot: "bg-danger", label: "failed" },
  killed: { cls: "border-red-900 text-red-400 bg-red-950/40", dot: "bg-red-500", label: "killed" },
};

export default function StatusPill({ status }: { status: RunStatus }) {
  const s = STYLES[status] ?? STYLES.running;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider ${s.cls} ${s.pulse ? "pill-pulse" : ""}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${s.dot}`} />
      {s.label}
    </span>
  );
}
