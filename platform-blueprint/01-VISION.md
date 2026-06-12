# 01 — VISION: AgentOps Control Tower

_The operating system for enterprise AI agents. Datadog watches. CrowdStrike defends. GitHub records. We do all three — for agents, in the execution path._

---

## 1. The thesis

Between 2025 and 2030, the unit of enterprise software work shifts from "application" to "agent." A Fortune-2000 company that ran 400 SaaS apps will run 400 SaaS apps **plus 5,000–50,000 agent instances**: coding agents, support agents, procurement agents, finance-close agents, security-triage agents, data-pipeline agents. Each one holds credentials, spends money, touches customer data, and acts autonomously at machine speed.

Every prior compute shift produced a control-plane category winner:

| Shift | Chaos created | Category winner | Outcome |
|---|---|---|---|
| Servers → VMs/cloud | Sprawl, cost, visibility | Datadog | $40B+ peak cap |
| Endpoints → attack surface | Malware at machine speed | CrowdStrike | $80B+ peak cap |
| Code → distributed teams | Provenance, review, audit | GitHub | $7.5B acquisition, then platform |
| **Apps → agents** | **Autonomous actions nobody can see, stop, or prove** | **← this company** | |

The agent shift is different in one decisive way: **agents act**. A misbehaving server costs you money; a misbehaving agent *spends* your money, *emails* your customers, *deletes* your records, and *signs* your contracts. Observability (seeing what happened) is necessary but radically insufficient. The category winner must sit **in the execution path** — able to allow, block, escalate, and prove — not beside it.

That is the wedge the existing prototype already demonstrates: an event-sourced control plane where every sensitive tool call passes a **gate** (policy engine + content-trust + LLM intent judge → allow / require_approval / block), approved actions get **HMAC capability tokens** (scope + expiry bound), and everything lands in a **hash-chained audit log** with deterministic replay. The blueprint in these seven documents scales that wedge to 10,000 companies, 1,000,000 registered agents, and billions of executions per month.

## 2. What customers actually buy

Nobody buys "AgentOps." Buyers buy five things. Every module in the platform must map to exactly one primary value (secondary values noted); a module that maps to none gets cut.

| # | Value | The buyer's sentence | Buyer persona | Budget line it comes from |
|---|---|---|---|---|
| V1 | **Visibility** | "Show me every agent we run, what it did, what it cost." | VP Eng / Platform Eng | Observability (Datadog line) |
| V2 | **Control** | "Stop the agent before it wires the money." | CISO / Head of AI Platform | Security (CrowdStrike line) |
| V3 | **Accountability** | "Prove who/what approved that action, after the fact." | GC / Internal Audit | GRC tooling |
| V4 | **Compliance** | "Pass the SOC2/EU-AI-Act/HIPAA audit with agent evidence." | Compliance / CISO | Audit & compliance |
| V5 | **Risk reduction** | "Quantify and shrink the blast radius of agent failure." | CRO / CISO / Board | Cyber-insurance & risk |

### Module → value map (exhaustive — every module in this blueprint)

| Module | Primary value | Secondary |
|---|---|---|
| Agent Registry (fleet inventory, ownership, versioning) | V1 Visibility | V3 |
| Run/Span tracing, live DAG, fleet dashboards | V1 Visibility | — |
| Cost metering & rollups (per agent/customer/workflow) | V1 Visibility | V5 |
| Real-time Gate Service (sync allow/block/escalate) | V2 Control | V5 |
| Capability Tokens (scope+time-bound action credentials) | V2 Control | V3 |
| Agent Kill Switch (agent/workflow/org) | V2 Control | V5 |
| Budget guards & spend kill-switches | V2 Control | V1 |
| Human Approval Service (queues, SLAs, delegation) | V3 Accountability | V2 |
| Hash-chained Audit Service + Merkle anchoring | V3 Accountability | V4 |
| Time-Travel Debugging (deterministic replay) | V3 Accountability | V1 |
| Policy Engine (versioned policies, who-approved-what) | V4 Compliance | V2 |
| Compliance Evidence Packs (SOC2/EU AI Act exports) | V4 Compliance | V3 |
| Data residency & BYOK | V4 Compliance | — |
| Security Engine (injection/exfil/tool-abuse detection) | V5 Risk reduction | V2 |
| Blast Radius Simulation | V5 Risk reduction | V2 |
| Agent Security Score & Health Score | V5 Risk reduction | V1 |
| Incident management & root-cause agent | V5 Risk reduction | V1 |

Pricing follows the values (see 07-BUSINESS.md): V1 is priced like observability (volume), V2–V5 are priced like security/GRC (per-protected-agent + platform fee). V2–V5 carry 5–10× the willingness-to-pay of V1 — which is exactly why pure-tracing competitors are stuck in low-ACV land.

## 3. Product pillars (the three planes)

1. **Telemetry plane (async)** — OTel-compatible ingestion of every agent event; hot analytics + cold archive; dashboards, cost, health. *Latency budget: seconds. Loss budget: ~zero but eventually consistent.*
2. **Enforcement plane (sync)** — the gate: a low-latency RPC in the agent's execution path that returns allow/block/escalate before the side effect happens. *Latency budget: p99 < 150ms. Availability budget: 99.99%, with explicit fail-open/fail-closed per action class.* This plane is the moat (see 02-COMPETITIVE.md).
3. **Evidence plane (durable)** — hash-chained, Merkle-anchored, retention-tiered record of everything, exportable as regulator-grade evidence. *Integrity budget: cryptographic; tamper-evidence externally anchored.*

The architectural crux of the entire company (detailed in 03-ARCHITECTURE.md): **the sync enforcement path and the async telemetry path are separate systems** that share a data model but not a failure domain. Competitors built plane 1 only. Plane 2 is where switching costs live; plane 3 is where data gravity lives.

## 4. Domain model (strict)

These definitions are normative. Every API, schema, and document in this blueprint uses them exactly. Anything ambiguous in code review gets resolved by this section.

### 4.1 Entity definitions

**Tenant** — a paying customer organization. Root of all isolation, billing, and residency. Identity: `tenant_id` (ULID), immutable. Everything else in the system is owned by exactly one tenant.

**Project** — a namespace within a tenant (team, product line, environment grouping). Identity: `project_id`. Policies, agents, and API keys are scoped to a project; tenants set org-wide policy floors that projects cannot relax.

**Agent** — a *registered, versioned definition* of an autonomous AI actor: its purpose, owner, framework, model(s), tool grants, deployment target, and policy bindings. An Agent is a **design-time entity** — the "repo," not the "process."
- Identity: `agent_id` (ULID) + `agent_slug` (human, unique per project). Versions: `agent_version` (semver or content-hash of definition). A new version is a new reviewable artifact; the `agent_id` is stable across versions.
- Identity rule: **an agent is identified by registration, not by self-declaration.** SDK traffic carries an agent API key bound to (`tenant_id`, `project_id`, `agent_id`); an unregistered actor showing up in telemetry creates a `shadow_agent` record flagged for governance (shadow-AI discovery is a feature, not an error).
- Required registry fields: `owner` (human principal — every agent MUST have a named human owner; ownerless agents are auto-quarantined after a grace period), `purpose` (natural-language charter used by the intent-alignment judge), `framework` (autogen|langgraph|crewai|semantic-kernel|openai-agents|foundry|custom), `deployment` (where it runs), `permissions` (tool grants requested vs granted), `data_classes` (what data classes it may touch).
- Lifecycle: `draft → registered → active → degraded → suspended → retired`. Transitions: `suspend` may be triggered by kill switch, health-score floor, security-score floor, or owner action; `retired` is terminal (audit records persist per retention tier).

**Tool** — a *registered capability* an agent can invoke that has effects outside the model context: API call, DB query, email send, file write, code execution, payment. Identity: `tool_id` + `tool_name` (namespaced, e.g. `erp.create_purchase_order`). Each tool carries: `sensitivity_class` (read|write|financial|destructive|communication|privileged), `side_effect_scope` (none|tenant-internal|external), `reversibility` (reversible|compensatable|irreversible), schema for args, and DLP relevance flags. **Gate behavior, fail-open/fail-closed policy, and approval requirements key off the tool's sensitivity class, not its name.**

**Workflow** — a *versioned composition* of agents and control flow (graph/crew/swarm/chain) registered as a deployable unit. Identity: `workflow_id` + version. A workflow declares its member agents and expected communication topology; runtime deviation from the declared topology is itself a detectable anomaly. Kill switch operates at workflow scope (stop all runs of this workflow) as well as agent scope.

**Run** — a *single execution* of a workflow (or standalone agent) triggered by a principal (human, schedule, event, or another run). Identity: `run_id` (ULID, time-ordered). The Run is the **unit of cost attribution, audit chains, replay, and the primary partitioning key** (`tenant_id + run_id`).
- Lifecycle: `queued → running → (waiting_approval ⇄ running) → completed | failed | killed | timed_out`. `killed` is reachable from any non-terminal state via kill switch.
- A Run records: `trigger` (principal + cause), `user_intent` (the charter the intent judge aligns against), budget envelope, policy snapshot reference (the *exact policy versions* in force — required for replay and for "what rules applied" audit answers).

**Task** — a *unit of delegated work inside a Run*, typically "agent X must achieve goal G." Tasks form a tree under the Run (planner creates tasks, assigns to agents, tasks can spawn subtasks). Identity: `task_id`, `parent_task_id`. Tasks are the bridge between business semantics ("reconcile invoice #4411") and telemetry (the spans that served it). Lifecycle: `created → assigned → in_progress → blocked | completed | failed | cancelled`.

**Session** — a *long-lived interaction context* that can span multiple Runs: a support conversation, a multi-day coding engagement, a recurring schedule's lineage. Identity: `session_id`. Sessions exist because (a) memory is scoped to them, (b) compliance questions arrive shaped as "everything the agent did with customer C," and (c) cross-run attacks (slow prompt-injection planted in turn 3, exploited in turn 40) are only visible at session scope. A Run belongs to ≤1 Session; a Session has ≥1 Runs.

**Memory** — a *governed persistent store* an agent reads/writes across runs: vector stores, scratchpads, profile stores, learned preferences. Identity: `memory_id` + scope (`agent|session|tenant`). Memory is a **first-class governed asset** because it is the #1 persistence vector for prompt injection (poisoned memory = persistent compromise). Every memory **write is a gated Action**; every memory read is recorded with provenance (`content_sha256`, trust label, source event). Memory entries carry the trust label of their *least-trusted ancestor* content — taint propagates.

**Action** — the atomic governed unit: *a proposed exercise of a Tool (or memory write, or agent-spawn) by an Agent within a Run.* Identity: `action_id`. **The Action is the entity the gate adjudicates.** Every Action has exactly one terminal `gate_decision` (allow | block | require_approval→approved/denied/expired) and, if executed, exactly one result. Actions are never edited; corrections are new Actions. Lifecycle: `proposed → gated → [pending_approval →] allowed | blocked → executing → succeeded | failed`.
- Identity rule: an executed side effect with no corresponding allowed Action (detected via tool-side attestations or egress logs) is a **bypass incident** — the highest-severity event class in the system.

**Human Approval Event** — a *recorded decision by a human principal* on an Action (or policy change, or kill-switch invocation). Identity: `approval_id`. Fields: the full Action context shown to the approver (immutably snapshotted — "what did the approver actually see" is an audit question), approver identity (SSO principal, not a free string), decision, justification, decision latency, delegation chain, expiry. Approvals are themselves events in the audit chain; an approval grants a **capability token** (scope+time-bound, single-use by default), never a standing permission.

### 4.2 Relationship map

```mermaid
erDiagram
    TENANT ||--o{ PROJECT : owns
    PROJECT ||--o{ AGENT : registers
    PROJECT ||--o{ WORKFLOW : registers
    PROJECT ||--o{ TOOL : registers
    PROJECT ||--o{ POLICY : scopes
    WORKFLOW }o--o{ AGENT : composes
    AGENT }o--o{ TOOL : "is granted"
    SESSION ||--o{ RUN : groups
    WORKFLOW ||--o{ RUN : "executes as"
    RUN ||--o{ TASK : decomposes
    TASK ||--o{ TASK : spawns
    TASK ||--o{ ACTION : performs
    AGENT ||--o{ ACTION : proposes
    ACTION ||--|| GATE_DECISION : "adjudicated by"
    ACTION ||--o| APPROVAL : "may require"
    APPROVAL ||--o| CAPABILITY_TOKEN : grants
    AGENT }o--o{ MEMORY : "reads/writes (gated)"
    RUN ||--o{ EVENT : emits
    EVENT ||--|| AUDIT_LINK : "chained into"
```

Cardinality invariants (enforced in schema, 04-DATA-MODEL.md):
- Every Action belongs to exactly one Run, one Agent, one Tool.
- Every gate decision references the exact `policy_version` set evaluated.
- Every Run references an immutable policy snapshot; replay = events + snapshot + pinned judge versions.
- Every Agent has exactly one current owner (human principal); ownership transfers are audited events.

### 4.3 What is deliberately NOT an entity

- **"Model"** is an attribute of LLM-call events and agent versions, not a governed entity — we govern *actions*, not weights. (Model allow-lists are policy predicates.)
- **"Prompt"** is content with provenance, not an entity — we store hashes + samples per retention/DLP policy.
- **"User" of the customer's product** is a `subject` reference on Sessions/Runs (for "everything that touched customer C" queries), not a principal we manage.

## 5. Product principles (decision rules, not slogans)

1. **Enforcement before analytics.** Any feature conflict resolves in favor of the sync gate path. A dashboard can be 5 minutes late; a gate cannot be 5 seconds late.
2. **Fail posture is per action-class, never global.** Telemetry fails open always. Gates fail open for `read`, fail closed for `financial|destructive|privileged|communication-external`. (Full matrix in 03-ARCHITECTURE.md §9.)
3. **Every autonomous actor has a human owner.** No ownerless agents in `active` state. This single rule does more for enterprise governance than any detector.
4. **Neutral by construction.** First-class adapters for every major framework and model provider, including direct competitors' (Azure AI Foundry, OpenAI Agents SDK). The day we privilege one stack, we lose the Switzerland position (02-COMPETITIVE.md §4).
5. **Evidence-grade or don't bother.** If a record can't survive a hostile auditor (immutable, attributable, externally anchored), it's a log, not evidence — and we charge log prices for it.
6. **The agent is the attacker model.** Design every API assuming a compromised agent holds valid SDK credentials and is trying to exfiltrate, escalate, or spend. Capability tokens, taint propagation, and bypass detection all follow from this.

## 6. Where the prototype already is, and what the platform adds

| Capability | Prototype (shipped) | Platform (this blueprint) |
|---|---|---|
| Event ingestion | FastAPI POST /api/events, SQLite | OTel-GenAI-aligned SDK + collectors, Event Hubs/Kafka, ClickHouse/ADX + parquet (03, 05) |
| Gate | In-process pipeline: policy YAML + content-trust + LLM intent judge, risk 0–100 | Dedicated low-latency Gate Service, OPA-style policy language, regional replicas, fail-posture matrix (03, 06) |
| Capability tokens | HMAC `scope:tool:expiry:sig` | Asymmetric (Ed25519) single-use tokens w/ audience binding + revocation (06) |
| Approvals | Single queue, dashboard cards | Approval service: routing, SLAs, delegation, Slack/Teams surfaces, immutably snapshotted context (03, 05) |
| Audit | Per-run hash chain | Per-tenant chains + hourly Merkle roots anchored externally; evidence pack exports (03, 06) |
| Workload | AutoGen swarm + attack fixture | Framework adapter contract ×7 (05) |
| Replay | Demo fixture replay | Time-Travel Debugging: pinned policy snapshot + judge versions + tool stubs (06) |
| Scores | Per-run risk/confidence | Agent Security Score + Health Score 0–100 with published formulas (06) |
| Business | — | Cost model, pricing, GTM, $10M-ARR arithmetic (07) |

The prototype is not a toy to be discarded; it is the reference implementation of the domain model above, and its event schema is a strict subset of the platform event taxonomy in 04-DATA-MODEL.md.

## 7. Five-year shape of the company

- **Year 1:** land platform-engineering teams on visibility (V1), convert to gates (V2) on the first scary incident. 50–80 customers, ~$1.5–2.5M ARR.
- **Year 2:** governance tier (V3/V4) becomes the deal anchor; EU AI Act enforcement (Aug 2026 GPAI obligations already live; high-risk obligations Aug 2027) turns logging from feature into legal requirement. $8–12M ARR (arithmetic in 07-BUSINESS.md §6).
- **Year 3–5:** the registry becomes the system of record for "what autonomous actors exist in this enterprise" — the AD/Okta of agents. Insurance partnerships price cyber premiums off our Security Score. That is the $1B+ position: not a better dashboard, but the **identity, policy, and evidence layer agents cannot legally run without.**
