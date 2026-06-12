"use client";

import { store, useStore } from "@/lib/store";
import { ToastItem } from "@/lib/types";

const KIND: Record<ToastItem["kind"], { cls: string; icon: string }> = {
  info: { cls: "border-accent/50 text-accent", icon: "ℹ" },
  ok: { cls: "border-ok/50 text-ok", icon: "🛡" },
  warn: { cls: "border-warn/50 text-warn", icon: "⚠" },
  error: { cls: "border-danger/50 text-danger", icon: "⛔" },
};

export default function Toasts() {
  const s = useStore();
  if (s.toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[min(380px,90vw)] flex-col gap-2">
      {s.toasts.map((t) => {
        const k = KIND[t.kind];
        return (
          <button
            key={t.id}
            type="button"
            onClick={() => store.dismissToast(t.id)}
            className={`toast-in pointer-events-auto flex items-start gap-2.5 rounded-lg border bg-panel2/95 px-4 py-3 text-left text-sm shadow-xl backdrop-blur ${k.cls}`}
          >
            <span aria-hidden>{k.icon}</span>
            <span className="text-slate-200">{t.msg}</span>
          </button>
        );
      })}
    </div>
  );
}
