"use client";

import Link from "next/link";
import ConnectionBadge from "./ConnectionBadge";
import RunDemoButton from "./RunDemoButton";

export default function Header() {
  return (
    <header className="sticky top-0 z-40 border-b border-edge bg-ink/85 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-3 px-4">
        <Link href="/" className="group flex items-baseline gap-2.5">
          <span className="text-lg text-accent" aria-hidden>
            ▣
          </span>
          <span className="text-lg font-bold tracking-tight text-slate-100 group-hover:text-accent">
            ControlTower
          </span>
          <span className="hidden text-xs text-dim md:inline">Govern your agent fleet</span>
        </Link>
        <div className="flex items-center gap-3">
          <ConnectionBadge />
          <RunDemoButton />
        </div>
      </div>
    </header>
  );
}
