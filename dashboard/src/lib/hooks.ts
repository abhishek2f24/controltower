"use client";

import { useEffect, useState } from "react";

/** Re-render on an interval while `active` (used for live duration / countdown ticking). */
export function useTick(active: boolean, ms = 1000): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setN((v) => v + 1), ms);
    return () => clearInterval(t);
  }, [active, ms]);
  return n;
}
