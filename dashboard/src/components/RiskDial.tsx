"use client";

import { riskColor } from "@/lib/format";

export default function RiskDial({ score, size = 62 }: { score: number; size?: number }) {
  const r = 24;
  const c = 2 * Math.PI * r;
  const frac = Math.max(0, Math.min(100, score)) / 100;
  const color = riskColor(score);
  return (
    <svg width={size} height={size} viewBox="0 0 60 60" role="img" aria-label={`risk ${score} of 100`}>
      <circle cx="30" cy="30" r={r} fill="none" stroke="var(--color-edge)" strokeWidth="6" />
      <circle
        cx="30"
        cy="30"
        r={r}
        fill="none"
        stroke={color}
        strokeWidth="6"
        strokeLinecap="round"
        strokeDasharray={`${c * frac} ${c}`}
        transform="rotate(-90 30 30)"
        style={{ filter: `drop-shadow(0 0 4px ${color})` }}
      />
      <text x="30" y="32" textAnchor="middle" fontSize="15" fontWeight="700" fill={color} style={{ fontFamily: "var(--font-mono)" }}>
        {score}
      </text>
      <text x="30" y="43" textAnchor="middle" fontSize="7" className="fill-dimmer">
        RISK
      </text>
    </svg>
  );
}
