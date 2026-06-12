export function fmtUsd(v: number): string {
  if (!Number.isFinite(v)) return "$0.00";
  return "$" + (v >= 100 ? v.toFixed(0) : v.toFixed(2));
}

export function fmtDuration(seconds: number | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—";
  const s = Math.round(seconds);
  if (s < 90) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${String(s % 60).padStart(2, "0")}s`;
}

export function fmtTime(ts: string | undefined): string {
  if (!ts) return "—";
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString("en-GB", { hour12: false });
}

export function fmtInr(v: number): string {
  return "₹" + v.toLocaleString("en-IN");
}

export function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

export function shortId(id: string, n = 8): string {
  return id.length > n ? id.slice(0, n) : id;
}

/** Pretty-print an args/payload value for tables. */
export function fmtVal(v: unknown): string {
  if (v == null) return "—";
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

export function riskColor(score: number): string {
  if (score >= 70) return "var(--color-danger)";
  if (score >= 30) return "var(--color-warn)";
  return "var(--color-ok)";
}
