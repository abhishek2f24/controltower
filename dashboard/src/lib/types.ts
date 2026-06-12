// ControlTower dashboard — shared types.
// Mirrors TRD.md §2 (event schema) and §3 (REST shapes). The TRD is authoritative.

export type EventType =
  | "run_started"
  | "agent_started"
  | "llm_call"
  | "tool_call_proposed"
  | "gate_decision"
  | "tool_call_result"
  | "content_ingested"
  | "agent_message"
  | "incident"
  | "agent_finished"
  | "run_finished";

export interface CTEvent {
  event_id: string;
  run_id: string;
  ts: string; // ISO8601
  type: EventType;
  agent: string;
  // payload keys per TRD §2; kept loose so judge-supplied events never crash the UI
  payload: Record<string, unknown>;
}

export type GateDecisionKind = "allow" | "require_approval" | "block";
export type RunStatus = "running" | "success" | "failed" | "killed";

export type NodeVisualState = "idle" | "active" | "done" | "failed";

export interface AgentNode {
  id: string; // agent name, or EXTERNAL_NODE for ingested content
  label: string;
  state: NodeVisualState;
  roleDesc?: string;
  summary?: string;
  isExternal?: boolean;
  injectionFlag?: boolean; // external node poisoned
  trust?: "trusted" | "untrusted";
  sourceUrl?: string;
}

export interface DagEdge {
  id: string; // `${from}->${to}`
  from: string;
  to: string;
  count: number;
  attack?: boolean; // red attack path
  lastSummary?: string;
}

export type ApprovalStatus = "pending" | "approved" | "denied";

export interface ApprovalItem {
  approval_id: string;
  run_id: string;
  agent: string;
  tool: string;
  args: Record<string, unknown>;
  risk_score: number;
  reasons: string[];
  ts: string;
  status: ApprovalStatus;
  resolving?: boolean;
  token?: string; // capability token released on approve
  autoDeadline?: number; // epoch ms — fixture auto-approve countdown
}

export interface RunState {
  run_id: string;
  user_intent: string;
  initiated_by?: string;
  status: RunStatus;
  started_ts?: string;
  finished_ts?: string;
  headerDurationS?: number; // from REST seed when events absent
  confidence?: number;
  risk_max: number;
  costEvents: number; // accumulated from llm_call events
  costHeader?: number; // from GET /api/runs seed
  llmCalls: number;
  tokensIn: number;
  tokensOut: number;
  blocked: number;
  incidents: number;
  events: CTEvent[];
  eventIds: Set<string>;
  agents: Record<string, AgentNode>;
  agentOrder: string[]; // non-external, first-seen order (drives DAG layout)
  edges: Record<string, DagEdge>;
  externalTarget?: string; // agent that ingested external content
  attack?: { detail: string; agent: string };
  lastProposedArgs: Record<string, Record<string, unknown>>; // `${agent}|${tool}` -> args
  toasted?: boolean;
  // fleet-metric deltas counted only for events that arrived over the live stream
  streamCost: number;
  streamBlocked: number;
  streamIncidents: number;
}

export interface FleetBaseline {
  cost: number;
  blocked: number;
  incidents: number;
}

export type Mode = "connecting" | "live" | "demo";
export type ConnDetail = "idle" | "open" | "reconnecting";

export interface ToastItem {
  id: number;
  kind: "info" | "ok" | "warn" | "error";
  msg: string;
}

export interface AuditLink {
  event_id: string;
  hash: string;
  prev_hash: string;
  type?: string;
}

export interface AuditChain {
  chain: AuditLink[];
  verified: boolean;
  source: "tower" | "local";
}

export interface ExplainResult {
  explanation: string;
  cited_event_ids: string[];
}

// REST shapes (TRD §3)
export interface RunHeader {
  run_id: string;
  user_intent: string;
  status: RunStatus;
  cost_usd: number;
  duration_s: number;
  confidence: number;
  risk_max: number;
  started_ts: string;
}

export interface FleetMetricsRest {
  total_cost_usd: number;
  runs: number;
  blocked_actions: number;
  incidents: number;
  by_agent?: { agent: string; cost_usd: number; llm_calls: number; blocks: number }[];
}

export const EXTERNAL_NODE = "__external__";

// ---- payload helpers (defensive readers; judges may send arbitrary events) ----
export function pStr(p: Record<string, unknown>, k: string, fallback = ""): string {
  const v = p[k];
  return typeof v === "string" ? v : v == null ? fallback : String(v);
}
export function pNum(p: Record<string, unknown>, k: string, fallback = 0): number {
  const v = p[k];
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}
export function pBool(p: Record<string, unknown>, k: string): boolean {
  return p[k] === true;
}
export function pArr(p: Record<string, unknown>, k: string): unknown[] {
  const v = p[k];
  return Array.isArray(v) ? v : [];
}
export function pObj(p: Record<string, unknown>, k: string): Record<string, unknown> {
  const v = p[k];
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
