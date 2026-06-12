"use client";

import { useState } from "react";
import { useStore } from "@/lib/store";
import { tower } from "@/lib/transport";

export default function RunDemoButton({ size = "sm" }: { size?: "sm" | "lg" }) {
  const s = useStore();
  const [busy, setBusy] = useState(false);
  const disabled = busy || s.demoPlaying;

  const onClick = async () => {
    if (disabled) return;
    setBusy(true);
    try {
      await tower.runDemo();
    } finally {
      // live mode gives no completion signal — debounce instead of tracking
      setTimeout(() => setBusy(false), 8000);
    }
  };

  const base =
    "inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition-all " +
    "bg-accent/15 text-accent border border-accent/50 hover:bg-accent/25 hover:shadow-[0_0_18px_rgba(34,211,238,0.35)] " +
    "disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:shadow-none";
  const dims = size === "lg" ? "px-7 py-3 text-base" : "px-4 py-1.5 text-sm";

  return (
    <button type="button" onClick={onClick} disabled={disabled} className={`${base} ${dims}`}>
      <span aria-hidden>{disabled ? "◉" : "▶"}</span>
      {disabled ? "Demo running…" : "Run demo"}
    </button>
  );
}
