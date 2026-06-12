// Environment config (TRD §1). NEXT_PUBLIC_* values are inlined at build time.

export const TOWER_URL = (process.env.NEXT_PUBLIC_TOWER_URL || "http://localhost:8100").replace(/\/+$/, "");

export const FORCE_DEMO = process.env.NEXT_PUBLIC_CT_DEMO === "1";

export function wsUrl(): string {
  return TOWER_URL.replace(/^http/i, "ws") + "/ws/stream";
}

export const CONNECT_TIMEOUT_MS = 2500;
export const RECONNECT_INTERVAL_MS = 3000;
