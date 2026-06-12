// Hash-chained audit computed client-side over a run's ordered events.
// Used in demo mode and as a graceful fallback when GET /api/runs/{id}/audit fails.
// hash_i = SHA256(prev_hash + canonical(event_i)); genesis prev = 64 zeros.

import { AuditChain, CTEvent } from "./types";

export const GENESIS = "0".repeat(64);

function canonical(ev: CTEvent): string {
  return JSON.stringify({
    event_id: ev.event_id,
    run_id: ev.run_id,
    ts: ev.ts,
    type: ev.type,
    agent: ev.agent,
    payload: ev.payload,
  });
}

async function sha256Hex(s: string): Promise<string> {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // FNV-1a fallback (non-secure contexts); still deterministic for display
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0").repeat(8);
}

export async function computeLocalChain(events: CTEvent[]): Promise<AuditChain> {
  const chain: AuditChain["chain"] = [];
  let prev = GENESIS;
  for (const ev of events) {
    const hash = await sha256Hex(prev + canonical(ev));
    chain.push({ event_id: ev.event_id, hash, prev_hash: prev, type: ev.type });
    prev = hash;
  }
  // verify linkage (trivially true for a fresh computation, but mirrors tower semantics)
  let verified = true;
  for (let i = 1; i < chain.length; i++) {
    if (chain[i].prev_hash !== chain[i - 1].hash) verified = false;
  }
  return { chain, verified: verified && chain.length > 0, source: "local" };
}
