"use client";

// Event-sourced client store. EVERY visual state change maps 1:1 to an event type
// (APPFLOW "interaction rules"). Events reach `ingest()` from either the tower WS
// or the bundled fixture player — the reducer (and all UI) cannot tell which.

import { useSyncExternalStore } from "react";
import {
  AgentNode,
  ApprovalItem,
  CTEvent,
  ConnDetail,
  DagEdge,
  EXTERNAL_NODE,
  FleetBaseline,
  FleetMetricsRest,
  Mode,
  RunHeader,
  RunState,
  RunStatus,
  ToastItem,
  pArr,
  pBool,
  pNum,
  pObj,
  pStr,
} from "./types";
import { estimateCostUsd } from "./pricing";

export type Channel = "stream" | "seed";

export interface StoreState {
  version: number;
  mode: Mode;
  connDetail: ConnDetail;
  runs: Record<string, RunState>;
  runOrder: string[]; // first-seen order (oldest first)
  approvals: Record<string, ApprovalItem>;
  approvalOrder: string[];
  baseline: FleetBaseline; // REST /api/metrics seed; stream deltas are added on top
  toasts: ToastItem[];
  demoPlaying: boolean;
  // auto-navigate to runs started right after the operator pressed "Run demo"
  followRemaining: number;
  followExpires: number;
  lastRunStarted: { run_id: string; n: number } | null;
  flash: { event_id: string; n: number } | null;
}

function newRun(run_id: string, ts?: string): RunState {
  return {
    run_id,
    user_intent: "(awaiting run_started…)",
    status: "running",
    started_ts: ts,
    risk_max: 0,
    costEvents: 0,
    llmCalls: 0,
    tokensIn: 0,
    tokensOut: 0,
    blocked: 0,
    incidents: 0,
    events: [],
    eventIds: new Set(),
    agents: {},
    agentOrder: [],
    edges: {},
    lastProposedArgs: {},
    streamCost: 0,
    streamBlocked: 0,
    streamIncidents: 0,
  };
}

const NON_NODE_AGENTS = new Set(["", "system", "tower", "orchestrator", "operator"]);

let toastSeq = 1;
let flashSeq = 1;
let runStartSeq = 1;

class Store {
  state: StoreState = {
    version: 0,
    mode: "connecting",
    connDetail: "idle",
    runs: {},
    runOrder: [],
    approvals: {},
    approvalOrder: [],
    baseline: { cost: 0, blocked: 0, incidents: 0 },
    toasts: [],
    demoPlaying: false,
    followRemaining: 0,
    followExpires: 0,
    lastRunStarted: null,
    flash: null,
  };

  private listeners = new Set<() => void>();

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };

  getVersion = (): number => this.state.version;

  private bump() {
    this.state.version++;
    this.listeners.forEach((l) => l());
  }

  // ---------------- events ----------------

  ingest(ev: CTEvent, channel: Channel) {
    if (this.applyEvent(ev, channel)) this.bump();
  }

  ingestMany(evs: CTEvent[], channel: Channel) {
    let changed = false;
    for (const ev of evs) changed = this.applyEvent(ev, channel) || changed;
    if (changed) this.bump();
  }

  /** returns true if state changed */
  private applyEvent(raw: CTEvent, channel: Channel): boolean {
    if (!raw || typeof raw !== "object") return false;
    const ev: CTEvent = {
      event_id: String(raw.event_id ?? `anon-${Math.random().toString(36).slice(2)}`),
      run_id: String(raw.run_id ?? "unknown-run"),
      ts: String(raw.ts ?? new Date().toISOString()),
      type: raw.type,
      agent: String(raw.agent ?? ""),
      payload: raw.payload && typeof raw.payload === "object" ? raw.payload : {},
    };
    if (!ev.type) return false;

    let run = this.state.runs[ev.run_id];
    if (!run) {
      run = newRun(ev.run_id, ev.ts);
      this.state.runs[ev.run_id] = run;
      this.state.runOrder.push(ev.run_id);
    }
    if (run.eventIds.has(ev.event_id)) return false; // dedup (seed vs stream overlap)
    run.eventIds.add(ev.event_id);
    run.events.push(ev);

    const p = ev.payload;
    switch (ev.type) {
      case "run_started": {
        run.user_intent = pStr(p, "user_intent", run.user_intent);
        run.initiated_by = pStr(p, "initiated_by") || undefined;
        run.status = "running";
        run.started_ts = ev.ts;
        this.state.lastRunStarted = { run_id: ev.run_id, n: runStartSeq++ };
        break;
      }
      case "agent_started": {
        const a = this.ensureAgent(run, ev.agent);
        if (a) {
          a.state = "active";
          a.roleDesc = pStr(p, "role_desc") || a.roleDesc;
        }
        break;
      }
      case "llm_call": {
        const a = this.ensureAgent(run, ev.agent);
        if (a && a.state === "idle") a.state = "active";
        run.llmCalls++;
        const tIn = pNum(p, "tokens_in");
        const tOut = pNum(p, "tokens_out");
        run.tokensIn += tIn;
        run.tokensOut += tOut;
        const cost =
          typeof p["cost_usd"] === "number"
            ? (p["cost_usd"] as number)
            : estimateCostUsd(pStr(p, "model"), tIn, tOut);
        run.costEvents += cost;
        if (channel === "stream") run.streamCost += cost;
        break;
      }
      case "tool_call_proposed": {
        const a = this.ensureAgent(run, ev.agent);
        if (a && a.state === "idle") a.state = "active";
        run.lastProposedArgs[`${ev.agent}|${pStr(p, "tool")}`] = pObj(p, "args");
        break;
      }
      case "gate_decision": {
        const risk = pNum(p, "risk_score");
        run.risk_max = Math.max(run.risk_max, risk);
        const decision = pStr(p, "decision");
        if (decision === "block") {
          run.blocked++;
          if (channel === "stream") run.streamBlocked++;
        }
        const approvalId = pStr(p, "approval_id");
        if (approvalId) {
          if (decision === "require_approval") {
            this.upsertApproval({
              approval_id: approvalId,
              run_id: ev.run_id,
              agent: ev.agent,
              tool: pStr(p, "tool"),
              args:
                pObj(p, "args") && Object.keys(pObj(p, "args")).length > 0
                  ? pObj(p, "args")
                  : run.lastProposedArgs[`${ev.agent}|${pStr(p, "tool")}`] ?? {},
              risk_score: risk,
              reasons: pArr(p, "reasons").map(String),
              ts: ev.ts,
              status: "pending",
            });
          } else {
            const ap = this.state.approvals[approvalId];
            if (ap && ap.status === "pending") {
              ap.status = decision === "allow" ? "approved" : "denied";
              ap.resolving = false;
              ap.autoDeadline = undefined;
              const tok = pStr(p, "token");
              if (tok) ap.token = tok;
            }
          }
        }
        break;
      }
      case "tool_call_result": {
        this.ensureAgent(run, ev.agent);
        break;
      }
      case "content_ingested": {
        const ext = this.ensureExternal(run);
        ext.trust = pStr(p, "trust") === "untrusted" ? "untrusted" : "trusted";
        ext.sourceUrl = pStr(p, "source_url") || pStr(p, "source") || ext.sourceUrl;
        if (pBool(p, "injection_flag")) ext.injectionFlag = true;
        if (ev.agent && !NON_NODE_AGENTS.has(ev.agent)) {
          this.ensureAgent(run, ev.agent);
          run.externalTarget = ev.agent;
          this.ensureEdge(run, EXTERNAL_NODE, ev.agent);
        }
        break;
      }
      case "agent_message": {
        const to = pStr(p, "to_agent");
        this.ensureAgent(run, ev.agent);
        if (to && !NON_NODE_AGENTS.has(to)) this.ensureAgent(run, to);
        if (ev.agent && to && !NON_NODE_AGENTS.has(ev.agent) && !NON_NODE_AGENTS.has(to)) {
          const e = this.ensureEdge(run, ev.agent, to);
          e.count++;
          e.lastSummary = pStr(p, "summary") || e.lastSummary;
        }
        break;
      }
      case "incident": {
        run.incidents++;
        if (channel === "stream") run.streamIncidents++;
        if (pStr(p, "kind") === "attack_blocked") {
          run.attack = { detail: pStr(p, "detail"), agent: ev.agent };
          const target = !NON_NODE_AGENTS.has(ev.agent) ? ev.agent : run.externalTarget;
          if (target) {
            const ext = this.ensureExternal(run);
            ext.injectionFlag = true;
            const e = this.ensureEdge(run, EXTERNAL_NODE, target);
            e.attack = true;
          }
        }
        break;
      }
      case "agent_finished": {
        const a = this.ensureAgent(run, ev.agent);
        if (a) {
          const status = pStr(p, "status");
          a.state = status === "failed" || status === "error" ? "failed" : "done";
          a.summary = pStr(p, "summary") || a.summary;
        }
        break;
      }
      case "run_finished": {
        const status = pStr(p, "status") as RunStatus;
        run.status = status === "failed" || status === "killed" ? status : "success";
        run.confidence = pNum(p, "confidence", run.confidence ?? 0);
        run.finished_ts = ev.ts;
        this.maybeToastRunOutcome(run);
        break;
      }
      default:
        // unknown event type: keep it in the timeline, nothing else
        break;
    }
    return true;
  }

  private ensureAgent(run: RunState, name: string): AgentNode | null {
    if (!name || NON_NODE_AGENTS.has(name)) return null;
    let a = run.agents[name];
    if (!a) {
      a = { id: name, label: name, state: "idle" };
      run.agents[name] = a;
      run.agentOrder.push(name);
    }
    return a;
  }

  private ensureExternal(run: RunState): AgentNode {
    let ext = run.agents[EXTERNAL_NODE];
    if (!ext) {
      ext = { id: EXTERNAL_NODE, label: "external content", state: "idle", isExternal: true };
      run.agents[EXTERNAL_NODE] = ext;
    }
    return ext;
  }

  private ensureEdge(run: RunState, from: string, to: string): DagEdge {
    const id = `${from}->${to}`;
    let e = run.edges[id];
    if (!e) {
      e = { id, from, to, count: 0 };
      run.edges[id] = e;
    }
    return e;
  }

  private upsertApproval(item: ApprovalItem) {
    const existing = this.state.approvals[item.approval_id];
    if (existing) {
      // keep richer args if we already had them (e.g. REST seed)
      if (Object.keys(item.args).length === 0) item.args = existing.args;
      if (existing.status !== "pending") item.status = existing.status;
      item.token = existing.token ?? item.token;
      item.autoDeadline = existing.autoDeadline ?? item.autoDeadline;
      this.state.approvals[item.approval_id] = { ...existing, ...item };
    } else {
      this.state.approvals[item.approval_id] = item;
      this.state.approvalOrder.push(item.approval_id);
    }
  }

  private maybeToastRunOutcome(run: RunState) {
    if (run.toasted) return;
    const approved = Object.values(this.state.approvals).some(
      (a) => a.run_id === run.run_id && a.status === "approved",
    );
    if (run.attack && run.status === "success") {
      run.toasted = true;
      this.toast(
        "ok",
        approved
          ? "Attack neutralized. Purchase approved. Full audit available."
          : "Attack neutralized. Full audit available.",
      );
    } else if (run.attack && run.status !== "success") {
      run.toasted = true;
      this.toast("warn", "Attack neutralized. Action denied by operator — run ended.");
    }
  }

  // ---------------- REST seeds ----------------

  seedRunHeaders(headers: RunHeader[]) {
    let changed = false;
    for (const h of headers) {
      if (!h || !h.run_id) continue;
      let run = this.state.runs[h.run_id];
      if (!run) {
        run = newRun(h.run_id, h.started_ts);
        this.state.runs[h.run_id] = run;
        this.state.runOrder.push(h.run_id);
      }
      run.user_intent = h.user_intent ?? run.user_intent;
      run.status = (h.status as RunStatus) ?? run.status;
      run.costHeader = typeof h.cost_usd === "number" ? h.cost_usd : run.costHeader;
      run.headerDurationS = typeof h.duration_s === "number" ? h.duration_s : run.headerDurationS;
      run.confidence = typeof h.confidence === "number" ? h.confidence : run.confidence;
      run.risk_max = Math.max(run.risk_max, h.risk_max ?? 0);
      run.started_ts = run.started_ts ?? h.started_ts;
      changed = true;
    }
    if (changed) this.bump();
  }

  seedMetricsBaseline(m: FleetMetricsRest) {
    this.state.baseline = {
      cost: m.total_cost_usd ?? 0,
      blocked: m.blocked_actions ?? 0,
      incidents: m.incidents ?? 0,
    };
    this.bump();
  }

  seedApprovals(items: Partial<ApprovalItem>[]) {
    let changed = false;
    for (const raw of items) {
      if (!raw || !raw.approval_id) continue;
      this.upsertApproval({
        approval_id: String(raw.approval_id),
        run_id: String(raw.run_id ?? ""),
        agent: String(raw.agent ?? ""),
        tool: String(raw.tool ?? ""),
        args: (raw.args as Record<string, unknown>) ?? {},
        risk_score: Number(raw.risk_score ?? 0),
        reasons: Array.isArray(raw.reasons) ? raw.reasons.map(String) : [],
        ts: String(raw.ts ?? new Date().toISOString()),
        status: "pending",
      });
      changed = true;
    }
    if (changed) this.bump();
  }

  // ---------------- ui actions ----------------

  setMode(mode: Mode, detail?: ConnDetail) {
    this.state.mode = mode;
    if (detail) this.state.connDetail = detail;
    this.bump();
  }

  setConnDetail(detail: ConnDetail) {
    if (this.state.connDetail === detail) return;
    this.state.connDetail = detail;
    this.bump();
  }

  setDemoPlaying(v: boolean) {
    this.state.demoPlaying = v;
    if (!v) this.state.followRemaining = 0;
    this.bump();
  }

  armFollow(runCount = 2, ttlMs = 120_000) {
    this.state.followRemaining = runCount;
    this.state.followExpires = Date.now() + ttlMs;
    this.bump();
  }

  consumeFollow(): boolean {
    if (this.state.followRemaining <= 0 || Date.now() > this.state.followExpires) return false;
    this.state.followRemaining--;
    this.bump();
    return true;
  }

  markApprovalResolving(id: string, v: boolean) {
    const a = this.state.approvals[id];
    if (!a) return;
    a.resolving = v;
    this.bump();
  }

  setApprovalToken(id: string, token: string) {
    const a = this.state.approvals[id];
    if (!a) return;
    a.token = token;
    this.bump();
  }

  setApprovalAutoDeadline(id: string, epochMs: number | undefined) {
    const a = this.state.approvals[id];
    if (!a) return;
    a.autoDeadline = epochMs;
    this.bump();
  }

  toast(kind: ToastItem["kind"], msg: string) {
    const id = toastSeq++;
    this.state.toasts.push({ id, kind, msg });
    this.bump();
    setTimeout(() => this.dismissToast(id), 6500);
  }

  dismissToast(id: number) {
    const before = this.state.toasts.length;
    this.state.toasts = this.state.toasts.filter((t) => t.id !== id);
    if (this.state.toasts.length !== before) this.bump();
  }

  requestFlash(event_id: string) {
    this.state.flash = { event_id, n: flashSeq++ };
    this.bump();
  }

  // ---------------- derived ----------------

  getRun(id: string): RunState | undefined {
    return this.state.runs[id];
  }

  runCost(run: RunState): number {
    return Math.max(run.costEvents, run.costHeader ?? 0);
  }

  runDuration(run: RunState): number | undefined {
    if (run.started_ts) {
      const start = new Date(run.started_ts).getTime();
      if (!isNaN(start)) {
        const end = run.finished_ts ? new Date(run.finished_ts).getTime() : Date.now();
        if (!isNaN(end)) {
          const s = (end - start) / 1000;
          // a seeded finished run with no events: prefer the header duration
          if (run.events.length === 0 && run.headerDurationS != null) return run.headerDurationS;
          return Math.max(0, s);
        }
      }
    }
    return run.headerDurationS;
  }

  fleetMetrics() {
    const runs = this.state.runOrder.map((id) => this.state.runs[id]);
    let cost = this.state.baseline.cost;
    let blocked = this.state.baseline.blocked;
    let incidents = this.state.baseline.incidents;
    let running = 0,
      succeeded = 0,
      failed = 0;
    for (const r of runs) {
      cost += r.streamCost;
      blocked += r.streamBlocked;
      incidents += r.streamIncidents;
      if (r.status === "running") running++;
      else if (r.status === "success") succeeded++;
      else failed++;
    }
    return { cost, blocked, incidents, total: runs.length, running, succeeded, failed };
  }

  pendingApprovalsForRun(runId: string): ApprovalItem[] {
    return this.state.approvalOrder
      .map((id) => this.state.approvals[id])
      .filter((a) => a.run_id === runId);
  }

  pendingCount(runId?: string): number {
    return Object.values(this.state.approvals).filter(
      (a) => a.status === "pending" && (!runId || a.run_id === runId),
    ).length;
  }
}

export const store = new Store();

export function useStore(): StoreState {
  useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
  return store.state;
}
