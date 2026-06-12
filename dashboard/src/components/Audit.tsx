"use client";

// Audit tab (APPFLOW screen 2 tab 3): hash-chain list + "chain verified" badge +
// Explain button → root-cause paragraph with cited event ids that flash the timeline.

import { useCallback, useEffect, useState } from "react";
import { store, useStore } from "@/lib/store";
import { tower } from "@/lib/transport";
import { AuditChain, ExplainResult, RunState } from "@/lib/types";
import { shortId } from "@/lib/format";

export default function Audit({ run }: { run: RunState }) {
  useStore();
  const [chain, setChain] = useState<AuditChain | null>(null);
  const [loading, setLoading] = useState(false);
  const [explanation, setExplanation] = useState<(ExplainResult & { source: string }) | null>(null);
  const [explaining, setExplaining] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setChain(await tower.fetchAudit(run.run_id));
    } finally {
      setLoading(false);
    }
  }, [run.run_id]);

  // initial load + refresh when the run reaches a terminal state
  useEffect(() => {
    void load();
  }, [load, run.status]);

  const explain = async () => {
    setExplaining(true);
    try {
      setExplanation(await tower.explain(run.run_id));
    } finally {
      setExplaining(false);
    }
  };

  const eventIndex = (id: string) => run.events.findIndex((e) => e.event_id === id);
  const hasTrouble = !!run.attack || run.status === "failed" || run.status === "killed" || run.incidents > 0;

  return (
    <div className="p-3">
      <div className="mb-3 flex items-center justify-between gap-2">
        {chain ? (
          chain.verified ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-ok/50 bg-ok/10 px-2.5 py-1 text-[11px] font-semibold text-ok">
              ✓ chain verified
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-danger/50 bg-danger/10 px-2.5 py-1 text-[11px] font-semibold text-danger">
              ✗ chain broken — events were tampered
            </span>
          )
        ) : (
          <span className="text-[11px] text-dimmer">{loading ? "computing chain…" : "no audit data"}</span>
        )}
        <div className="flex items-center gap-2">
          {chain?.source === "local" && (
            <span className="text-[10px] text-dimmer" title="Computed in the browser over the streamed events">
              client-side
            </span>
          )}
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="rounded-md border border-edge2 px-2 py-1 text-[11px] text-dim hover:border-accent/50 hover:text-accent disabled:opacity-50"
          >
            ↻ refresh
          </button>
        </div>
      </div>

      <button
        type="button"
        onClick={() => void explain()}
        disabled={explaining || run.events.length === 0}
        className="mb-3 w-full rounded-lg border border-accent/50 bg-accent/10 px-4 py-2 text-sm font-semibold text-accent transition-all hover:bg-accent/20 hover:shadow-[0_0_14px_rgba(34,211,238,0.25)] disabled:opacity-50"
      >
        {explaining ? "Analyzing trace…" : hasTrouble ? "✨ Explain the attack / failure" : "✨ Explain this run"}
      </button>

      {explanation && (
        <div className="mb-4 rounded-lg border border-accent/40 bg-accent/5 p-3.5">
          <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-accent">
            Root cause {explanation.source === "local" ? "· trace analysis" : "· tower analysis"}
          </div>
          <p className="mt-1.5 text-[13px] leading-relaxed text-slate-200">{explanation.explanation}</p>
          {explanation.cited_event_ids.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {explanation.cited_event_ids.map((id) => {
                const idx = eventIndex(id);
                return (
                  <button
                    key={id}
                    type="button"
                    title={id}
                    onClick={() => store.requestFlash(id)}
                    className="num rounded border border-accent/40 bg-ink/60 px-2 py-0.5 text-[10.5px] text-accent hover:bg-accent/15"
                  >
                    {idx >= 0 ? `evt #${idx + 1}` : shortId(id, 10)}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {chain && chain.chain.length > 0 && (
        <ol className="space-y-0">
          {chain.chain.map((link, i) => (
            <li key={link.event_id} className="relative flex gap-3 pb-3 pl-4">
              {i < chain.chain.length - 1 && <span className="absolute left-[5px] top-3 h-full w-px bg-edge2" />}
              <span className="absolute left-0 top-1.5 h-2.5 w-2.5 rounded-full border border-accent/60 bg-ink" />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="num text-[10px] text-dimmer">#{i + 1}</span>
                  <span className="text-[11px] font-semibold text-slate-300">{link.type ?? run.events[i]?.type ?? "event"}</span>
                  <button
                    type="button"
                    onClick={() => store.requestFlash(link.event_id)}
                    title={`flash ${link.event_id} in the timeline`}
                    className="num ml-auto text-[10px] text-dimmer hover:text-accent"
                  >
                    {shortId(link.event_id, 14)}
                  </button>
                </div>
                <div className="num mt-0.5 text-[10.5px]">
                  <span className="text-accent/90">{link.hash.slice(0, 12)}</span>
                  <span className="text-dimmer"> ← prev {link.prev_hash.slice(0, 8)}</span>
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
