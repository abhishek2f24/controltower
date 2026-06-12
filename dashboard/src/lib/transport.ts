"use client";

// Tower transport manager.
//   live  — WebSocket /ws/stream + REST (TRD §3) against NEXT_PUBLIC_TOWER_URL
//   demo  — bundled fixture player (NEXT_PUBLIC_CT_DEMO=1, or auto-fallback when
//           the tower is unreachable / a live call fails)
// Components only ever talk to `tower`; they never know which source feeds them.

import { CONNECT_TIMEOUT_MS, FORCE_DEMO, RECONNECT_INTERVAL_MS, TOWER_URL, wsUrl } from "./config";
import { store } from "./store";
import { fixturePlayer } from "./fixture";
import { computeLocalChain } from "./audit";
import { buildLocalExplanation } from "./explain";
import { AuditChain, CTEvent, ExplainResult, FleetMetricsRest, RunHeader } from "./types";

async function jsonFetch<T>(url: string, init?: RequestInit, timeoutMs = 6000): Promise<T> {
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(to);
  }
}

class TowerManager {
  private started = false;
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private detailSeeded = new Set<string>();

  /** Idempotent; called once from the client root. */
  start() {
    if (this.started || typeof window === "undefined") return;
    this.started = true;
    if (FORCE_DEMO) {
      store.setMode("demo", "idle");
      return;
    }
    this.connect(false);
  }

  // ---------------- connection ----------------

  private connect(isReconnect: boolean) {
    if (!isReconnect) store.setMode("connecting");
    let settled = false;
    let sock: WebSocket;
    const fail = () => {
      if (settled) return;
      settled = true;
      try {
        sock?.close();
      } catch {
        /* noop */
      }
      if (isReconnect) {
        this.scheduleReconnect();
      } else {
        this.switchToDemo("Tower unreachable — simulated demo feed active. Refresh to retry live mode.");
      }
    };
    const timeout = setTimeout(fail, CONNECT_TIMEOUT_MS);
    try {
      sock = new WebSocket(wsUrl());
    } catch {
      clearTimeout(timeout);
      fail();
      return;
    }
    this.ws = sock;
    sock.onopen = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      store.setMode("live", "open");
      void this.seedAll();
    };
    sock.onmessage = (m) => {
      try {
        const j = JSON.parse(typeof m.data === "string" ? m.data : "");
        if (Array.isArray(j)) store.ingestMany(j as CTEvent[], "stream");
        else if (j && Array.isArray(j.events)) store.ingestMany(j.events as CTEvent[], "stream");
        else if (j) store.ingest(j as CTEvent, "stream");
      } catch {
        /* ignore malformed frames */
      }
    };
    sock.onerror = () => {
      if (!settled) {
        clearTimeout(timeout);
        fail();
      }
    };
    sock.onclose = () => {
      if (!settled) {
        clearTimeout(timeout);
        fail();
        return;
      }
      // connection drop after a successful open: keep live mode, retry quietly
      if (store.state.mode === "live") {
        store.setConnDetail("reconnecting");
        this.scheduleReconnect();
      }
    };
  }

  private scheduleReconnect() {
    if (this.reconnectTimer || store.state.mode !== "live") return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (store.state.mode === "live") this.connect(true);
    }, RECONNECT_INTERVAL_MS);
  }

  private switchToDemo(toastMsg?: string) {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    try {
      this.ws?.close();
    } catch {
      /* noop */
    }
    this.ws = null;
    store.setMode("demo", "idle");
    if (toastMsg) store.toast("warn", toastMsg);
  }

  // ---------------- REST seeds (live mode; initial load only, per APPFLOW) ----------------

  private async seedAll() {
    await Promise.allSettled([
      jsonFetch<RunHeader[]>(`${TOWER_URL}/api/runs`).then((rs) => {
        if (Array.isArray(rs)) store.seedRunHeaders(rs);
      }),
      jsonFetch<FleetMetricsRest>(`${TOWER_URL}/api/metrics`).then((m) => {
        if (m && typeof m === "object") store.seedMetricsBaseline(m);
      }),
      jsonFetch<unknown[]>(`${TOWER_URL}/api/approvals?status=pending`).then((a) => {
        if (Array.isArray(a)) store.seedApprovals(a as never[]);
      }),
    ]);
  }

  /** Seed the full ordered event list for one run (run page initial load, live mode). */
  async seedRunDetail(runId: string) {
    if (store.state.mode !== "live" || this.detailSeeded.has(runId)) return;
    this.detailSeeded.add(runId);
    try {
      const j = await jsonFetch<Record<string, unknown>>(`${TOWER_URL}/api/runs/${encodeURIComponent(runId)}`);
      const events = Array.isArray(j) ? j : ((j["events"] ?? j["event_list"] ?? []) as CTEvent[]);
      if (Array.isArray(events) && events.length) store.ingestMany(events, "seed");
      const header = (j["run"] ?? j["header"] ?? j) as RunHeader;
      if (header && typeof header === "object" && header.run_id) store.seedRunHeaders([header]);
    } catch {
      this.detailSeeded.delete(runId); // allow retry on next visit
    }
  }

  // ---------------- commands ----------------

  /** "Run demo" button. Never fails on stage: tower replay, else bundled fixture. */
  async runDemo(): Promise<void> {
    store.armFollow(2);
    if (store.state.mode === "live") {
      try {
        const res = await fetch(`${TOWER_URL}/api/demo/replay`, { method: "POST" });
        if (!res.ok) throw new Error(`replay ${res.status}`);
        store.toast("info", "Demo replay started on the tower.");
        return;
      } catch {
        this.switchToDemo("Tower replay unavailable — playing the bundled fixture instead.");
      }
    }
    if (store.state.mode !== "live") {
      if (fixturePlayer.play()) store.toast("info", "Replaying the attack scenario — no setup needed.");
      else store.toast("warn", "A demo replay is already in progress.");
    }
  }

  async resolveApproval(approvalId: string, approve: boolean): Promise<void> {
    store.markApprovalResolving(approvalId, true);
    if (store.state.mode === "live") {
      try {
        const j = await jsonFetch<{ token?: string }>(`${TOWER_URL}/api/approvals/${encodeURIComponent(approvalId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ approve, approver: "operator" }),
        });
        if (j?.token) store.setApprovalToken(approvalId, j.token);
        // the resulting gate_decision event arrives over WS and resolves the card
      } catch (e) {
        store.markApprovalResolving(approvalId, false);
        store.toast("error", `Approval call failed: ${e instanceof Error ? e.message : "network error"}`);
      }
      return;
    }
    try {
      fixturePlayer.resolveApproval(approvalId, approve);
    } catch (e) {
      store.markApprovalResolving(approvalId, false);
      store.toast("warn", e instanceof Error ? e.message : "Approval is no longer active.");
    }
  }

  async fetchAudit(runId: string): Promise<AuditChain> {
    if (store.state.mode === "live") {
      try {
        const j = await jsonFetch<{ chain?: AuditChain["chain"]; verified?: boolean }>(
          `${TOWER_URL}/api/runs/${encodeURIComponent(runId)}/audit`,
        );
        if (j && Array.isArray(j.chain)) return { chain: j.chain, verified: !!j.verified, source: "tower" };
      } catch {
        /* fall through to local computation */
      }
    }
    const run = store.getRun(runId);
    return computeLocalChain(run?.events ?? []);
  }

  async explain(runId: string): Promise<ExplainResult & { source: "tower" | "local" }> {
    if (store.state.mode === "live") {
      try {
        const j = await jsonFetch<ExplainResult>(`${TOWER_URL}/api/runs/${encodeURIComponent(runId)}/explain`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }, 20000);
        if (j && typeof j.explanation === "string") {
          return { explanation: j.explanation, cited_event_ids: j.cited_event_ids ?? [], source: "tower" };
        }
      } catch {
        /* fall through to local computation */
      }
    }
    return { ...buildLocalExplanation(store.getRun(runId)), source: "local" };
  }
}

export const tower = new TowerManager();
