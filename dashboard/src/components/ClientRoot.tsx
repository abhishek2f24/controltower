"use client";

// Boots the transport (WS or fixture), auto-navigates to runs spawned by the
// "Run demo" button, and hosts the toast layer. Rendered once from the layout.

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { store, useStore } from "@/lib/store";
import { tower } from "@/lib/transport";
import { fixturePlayer } from "@/lib/fixture";
import Toasts from "./Toasts";

export default function ClientRoot() {
  const s = useStore();
  const router = useRouter();
  const lastSeen = useRef(0);

  useEffect(() => {
    tower.start();
    // console-debug handle (also handy for judges poking around)
    (window as unknown as Record<string, unknown>).__ct = { store, tower, fixturePlayer };
  }, []);

  useEffect(() => {
    const l = s.lastRunStarted;
    if (l && l.n !== lastSeen.current) {
      lastSeen.current = l.n;
      if (store.consumeFollow()) {
        router.push(`/run/${encodeURIComponent(l.run_id)}`);
      }
    }
  }, [s.lastRunStarted, router]);

  return <Toasts />;
}
