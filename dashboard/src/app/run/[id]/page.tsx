"use client";

// Screen 2 — Run view: intent + live metrics strip, agent DAG (60%), tabs (40%).

import { useEffect } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useStore } from "@/lib/store";
import { tower } from "@/lib/transport";
import Dag from "@/components/Dag";
import MetricsStrip from "@/components/MetricsStrip";
import RunTabs from "@/components/RunTabs";
import RunDemoButton from "@/components/RunDemoButton";

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export default function RunPage() {
  const params = useParams<{ id: string }>();
  const id = safeDecode(params.id ?? "");
  const s = useStore();
  const run = s.runs[id];

  // initial load over REST in live mode (thereafter: WS only, per APPFLOW)
  useEffect(() => {
    if (id) void tower.seedRunDetail(id);
  }, [id, s.mode]);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-xs text-dimmer">
        <Link href="/" className="hover:text-accent">
          ← fleet
        </Link>
        <span>/</span>
        <span className="num truncate text-dim">{id}</span>
      </div>

      {!run ? (
        <div className="panel flex flex-col items-center gap-4 px-6 py-20 text-center">
          <div className="text-3xl" aria-hidden>
            📡
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-100">No events for this run yet.</h2>
            <p className="mt-1 text-sm text-dim">
              It appears here the moment the tower streams its first event — or replay the demo scenario.
            </p>
          </div>
          <RunDemoButton />
        </div>
      ) : (
        <>
          <MetricsStrip run={run} />
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
            <div className="xl:col-span-3">
              <Dag run={run} />
            </div>
            <div className="xl:col-span-2">
              <RunTabs run={run} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
