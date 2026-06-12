"use client";

import { useEffect, useRef, useState } from "react";
import { store, useStore } from "@/lib/store";
import { RunState } from "@/lib/types";
import Timeline from "./Timeline";
import Approvals from "./Approvals";
import Audit from "./Audit";

type Tab = "timeline" | "approvals" | "audit";

export default function RunTabs({ run }: { run: RunState }) {
  const s = useStore();
  const [tab, setTab] = useState<Tab>("timeline");
  const pending = store.pendingCount(run.run_id);

  // a new approval card slides in → surface the Approvals tab (demo choreography step 7)
  const prevPending = useRef(0);
  useEffect(() => {
    if (pending > prevPending.current) setTab("approvals");
    prevPending.current = pending;
  }, [pending]);

  // an audit citation was clicked → jump to (and flash) the timeline row
  const flashN = s.flash?.n ?? 0;
  const prevFlash = useRef(0);
  useEffect(() => {
    if (flashN !== prevFlash.current) {
      prevFlash.current = flashN;
      setTab("timeline");
    }
  }, [flashN]);

  const TabBtn = ({ id, label }: { id: Tab; label: string }) => (
    <button
      type="button"
      onClick={() => setTab(id)}
      className={`relative flex-1 px-3 py-2.5 text-xs font-semibold uppercase tracking-[0.12em] transition-colors ${
        tab === id ? "border-b-2 border-accent text-accent" : "border-b-2 border-transparent text-dim hover:text-slate-200"
      }`}
    >
      {label}
      {id === "approvals" && pending > 0 && (
        <span className="pill-pulse ml-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warn px-1 text-[10px] font-bold text-ink">
          {pending}
        </span>
      )}
    </button>
  );

  return (
    <div className="panel flex h-[560px] flex-col overflow-hidden">
      <div className="flex border-b border-edge">
        <TabBtn id="timeline" label="Timeline" />
        <TabBtn id="approvals" label="Approvals" />
        <TabBtn id="audit" label="Audit" />
      </div>
      <div className="scroll-thin flex-1 overflow-y-auto">
        {tab === "timeline" && <Timeline run={run} />}
        {tab === "approvals" && <Approvals run={run} />}
        {tab === "audit" && <Audit run={run} />}
      </div>
    </div>
  );
}
