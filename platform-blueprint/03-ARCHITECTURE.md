# 03 — ARCHITECTURE: Azure-Native Platform on AKS

_Design targets: 10,000 tenants · 1,000,000 registered agents · 3B executions/month (~10B spans/month, ~120k events/sec peak ingest) · gate p99 < 150ms · 99.99% gate availability · 99.9% ingest availability._

---

## 1. The one architectural idea that matters

**Two paths, two physics, one data model.**

- The **sync gate path** is a request/response decision service in the customer's execution flow. It must answer in milliseconds, degrade predictably, and never depend on the analytics stack being healthy.
- The **async telemetry path** is a firehose. It must absorb bursts, tolerate minutes of lag, and never push backpressure into the customer's agent.

Every architecture failure mode in this category comes from coupling these (e.g., "the gate queries ClickHouse" or "telemetry ingestion blocks the agent"). They share schemas and IDs; they share **no runtime dependency**. The gate's view of state (policies, budgets, taint, kill switches) is maintained by its own materializer from the same event stream, cached locally, and consultable in microseconds.

## 2. System overview

```mermaid
flowchart TB
    subgraph CUST["Customer environment"]
        A1["Agents<br/>(AutoGen · LangGraph · CrewAI · SK ·<br/>OpenAI Agents · Foundry · custom REST)"]
        SDK["CT SDK + framework adapters<br/>(OTel-GenAI-compatible)"]
        COL["CT Collector (optional, OTel collector<br/>distro w/ CT processor) — batch, buffer, scrub"]
        A1 --> SDK
        SDK -->|"async spans/events (OTLP)"| COL
    end

    subgraph EDGE["Ingestion edge (per region, AKS)"]
        ING["Ingest Gateway<br/>(authN, schema validate,<br/>tenant rate limits, dedupe)"]
    end
    COL -->|OTLP/HTTP+protobuf| ING

    subgraph GATEP["SYNC ENFORCEMENT PLANE (per region, AKS, isolated node pools)"]
        GW2["Gate Front (mTLS, authZ)"]
        GS["Gate Service<br/>policy eval (OPA-style) ·<br/>taint check · budget check ·<br/>risk scoring"]
        JUD["LLM Judge pool<br/>(small models, strict timeouts,<br/>advisory beyond deadline)"]
        PCACHE[("Policy/State Cache<br/>(in-pod + Redis Enterprise)<br/>policies · budgets · taint ·<br/>kill-switch flags")]
        GW2 --> GS --> PCACHE
        GS -.->|"≤80ms budget, else skip"| JUD
    end
    SDK ==>|"SYNC gate RPC (gRPC/HTTP)"| GW2

    subgraph BUS["Event backbone"]
        EH[["Azure Event Hubs (Kafka API)<br/>partitioned by hash(tenant_id, run_id)"]]
    end
    ING --> EH
    GS -->|"gate_decision events"| EH

    subgraph STREAM["Stream processing (AKS, Flink on Azure HDInsight/Flink-operator)"]
        SP1["Sessionizer/Run assembler"]
        SP2["Cost meter"]
        SP3["Security detectors (async deep scan)"]
        SP4["Health/Security score updater"]
        SP5["Audit chain builder"]
        SP6["State materializer → gate caches"]
    end
    EH --> SP1 & SP2 & SP3 & SP4 & SP5 & SP6
    SP6 --> PCACHE

    subgraph STORES["Storage"]
        HOT[("HOT: ClickHouse on AKS<br/>(or Azure Data Explorer)<br/>spans/events/metrics, 30–90d")]
        OLTP[("CONTROL: Azure PostgreSQL<br/>Flexible Server —<br/>registry, policies, approvals,<br/>incidents, tenants")]
        COLD[("COLD: ADLS Gen2<br/>parquet, lifecycle-tiered, 1–7yr")]
        CHAIN[("EVIDENCE: append-only audit<br/>chain store (Postgres + ADLS WORM<br/>immutability policy)")]
    end
    SP1 --> HOT
    SP1 -->|hourly compaction| COLD
    SP5 --> CHAIN
    CHAIN -->|"hourly Merkle root"| ANCHOR["External anchor:<br/>Azure Confidential Ledger<br/>(+ optional public chain)"]

    subgraph APPS["Application plane (AKS)"]
        API["Public API (REST + SSE/WS)"]
        APR["Approval Service<br/>(routing, SLA, Slack/Teams,<br/>capability-token mint)"]
        POL["Policy Service (author, version,<br/>simulate, publish)"]
        DASH["Dashboards (Next.js)"]
        ALERT["Alerting/Webhooks"]
    end
    HOT --> API --> DASH
    OLTP --> API
    APR <--> GS
    POL -->|"signed policy bundles"| PCACHE
    EH --> ALERT
```

## 3. Ingestion edge

### 3.1 SDK and collectors
- **SDK** (Python/TS first; Java/Go later): emits OTel spans using GenAI semantic conventions + CT extension attributes (04-DATA-MODEL.md §3). Two transports: direct OTLP to our edge, or to the customer's existing OTel Collector with our exporter. In-process ring buffer (default 10k spans), batch 512/200ms, gzip; **drops-oldest on overflow — telemetry never blocks the agent** (counter `ct.dropped_spans` reported so we can see our own loss).
- **CT Collector distro**: upstream OTel Collector + CT processors: tenant auth injection, PII pre-scrubbing at the customer edge (regex+ML scrub before data leaves their VPC — a compliance selling point), disk buffer (survives our edge being down for hours), retry with jitter.
- **Framework adapters** (contract in 05-API-SDK.md): AutoGen, LangGraph, CrewAI, Semantic Kernel, OpenAI Agents SDK, Azure AI Foundry Agents, plain REST. Adapters translate framework callbacks → CT span taxonomy and (critically) wrap tool executors with the **gate client**.

### 3.2 Ingest Gateway (stateless, AKS, HPA on CPU+queue depth)
Responsibilities, in order: mTLS/API-key auth → tenant resolution → schema validation (reject early, 4xx with reason) → per-tenant token-bucket rate limit (default 5k events/s, burst 20k; over-limit → 429 + Retry-After, **never silent drop**) → idempotency dedupe on `event_id` (Redis bloom + 24h exact set) → write to Event Hubs with `partition_key = hash(tenant_id, run_id)`.
- Sizing: one pod ≈ 8k events/s validated; 120k/s peak → ~15 pods/region + 50% headroom = 24. Trivial.

### 3.3 Event backbone — Azure Event Hubs (Kafka protocol)
- **Why Event Hubs over self-run Kafka:** managed, Kafka-API-compatible (zero lock-in at the protocol level — we can move to Confluent/MSK if multi-cloud demands), capacity via Premium/Dedicated units, integrated capture to ADLS as a free second copy.
- Topology per region: `events.raw` (32→256 partitions as we grow; key = tenant+run keeps a run's events ordered within a partition — required by the audit chain builder), `events.gate` (gate decisions, high priority), `events.dlq`, `state.changes` (policy/kill-switch/budget updates fanned to gate caches), `notifications`.
- Retention on the bus: 72h (replayable buffer for stream-processor recovery; long-term storage is the stores' job).
- Very large tenants (>10k events/s sustained) get **dedicated partitions or a dedicated namespace** — noisy-neighbor isolation by configuration, not architecture change.

## 4. Stream processing (Flink)

All processors are Flink jobs (exactly-once via Kafka transactions where needed; at-least-once + idempotent sinks elsewhere). Keyed by `(tenant_id, run_id)` so per-run state is local.

| Job | State | Output | Notes |
|---|---|---|---|
| Run assembler | run header, open spans, watermark 60s | HOT store rows; `run_finished` synthesis on 15-min inactivity timeout | also detects topology deviation vs. declared workflow |
| Cost meter | per-run/agent/tenant counters | `cost_records`; budget threshold crossings → `state.changes` (gate sees budget exhaustion <2s after the spend that caused it) | price book per model versioned (04 §`price_book`) |
| Async security detectors | per-session taint graph | `security_findings`; taint markers → `state.changes` | the *deep* scans too slow for sync path: cross-event correlation, exfil-pattern-over-time, memory-poison lineage |
| Score updater | rolling 7/30-day aggregates | `health_scores`, `security_scores` (formulas in 06 §8) | windowed, emits on change >2 points |
| Audit chain builder | last hash per (tenant, run) | `audit_chain` rows; hourly Merkle roots → Confidential Ledger | requires per-partition ordering (guaranteed by partition key) |
| State materializer | none (stateless transform) | compacted `state.changes` → Redis gate caches | the ONLY writer to gate caches besides Policy Service publishes |

Backpressure doctrine: Flink lag is allowed (dashboards go stale, alert at >5 min lag); the bus absorbs; the SDK never blocks. The one latency-sensitive consumer is the State materializer — it runs as a separate, tiny, over-provisioned job so a backlog of span analytics never delays a kill-switch reaching the gates (target: state change → all regional gate caches < 2s p99).

## 5. Storage

| Store | Tech | Content | Scale math | Why |
|---|---|---|---|---|
| HOT | **ClickHouse** on AKS (Altinity operator), 3 shards × 2 replicas to start | spans/events 30–90d, materialized rollups | 10B spans/mo × ~1.5KB avg → ~15TB/mo raw, ~2TB/mo compressed (10:1 ZSTD typical for telemetry); 90d hot ≈ 6TB compressed/region — small for CH | best-in-class for high-cardinality telemetry analytics; ORDER BY (tenant_id, run_ts, run_id) gives tenant-pruned scans. **ADX (Kusto) is the managed alternative** — keep the query layer behind a DAO so regulated customers can choose ADX in their own subscription |
| COLD | ADLS Gen2, parquet, partitioned `tenant_id/date/` | full-fidelity events 1–7yr, lifecycle Hot→Cool(30d)→Archive(365d) | 24TB/yr compressed → at Archive ~$0.002/GB-mo ≈ $50/mo per PB-month region — negligible | Synapse/ADX external tables + DuckDB for rehydrated investigations |
| CONTROL | Azure Database for PostgreSQL Flexible Server (zone-redundant HA) | tenants, projects, registry, policies, approvals, incidents, tokens | low-thousands TPS; <500GB for years | transactional truth; RLS as defense-in-depth (04 §1) |
| EVIDENCE | Postgres append-only tables + daily sealed segments to ADLS **immutable (WORM) containers**; Merkle roots → **Azure Confidential Ledger** | audit chain | chain rows ~300B × 3B/mo ≈ 900GB/mo, sealed+compressed to ADLS | tamper-evidence must survive *us* being the adversary; Confidential Ledger gives an externally verifiable anchor without blockchain theater |
| CACHE | Azure Redis Enterprise (active geo-replication) | policy bundles, budgets, taint flags, kill switches, dedupe sets | <50GB | the gate's only runtime dependency |

## 6. THE GATE — sync enforcement plane (the crux)

### 6.1 Request flow and latency budget (p99 = 150ms total)

```mermaid
sequenceDiagram
    participant AG as Agent process (SDK gate client)
    participant GF as Gate Front (regional)
    participant GS as Gate Service
    participant C as Policy/State Cache
    participant J as LLM Judge pool
    participant EH as Event Hubs (async)

    AG->>GF: CheckAction{tenant, agent, run, tool, args_digest, intent, taint_ctx} (deadline 150ms)
    GF->>GS: authZ + route (5ms)
    GS->>C: policies + budget + taint + kill flags (local pod cache hit ~0.1ms; Redis miss ~2ms)
    GS->>GS: deterministic eval: policy rules, arg constraints, budget, sensitivity, taint (≤10ms)
    alt risk band ambiguous AND tool class warrants
        GS->>J: intent-alignment + injection judge (budget 80ms, hedged 2x after 40ms)
        J-->>GS: verdict or DEADLINE_EXCEEDED
    end
    GS->>GS: risk score + decision (+ mint capability token if allow)
    GS-->>AG: {decision, risk, reasons[], token?, approval_id?} (p50 ~15ms no-judge, ~95ms with judge)
    GS--)EH: gate_decision event (fire-and-forget, local disk spool on bus outage)
```

Budget allocation: network in-region 10ms + front 5ms + cache 2ms + deterministic eval 10ms + judge 80ms (only when invoked; ~20–30% of sensitive calls) + margin 43ms. **Judges never get a latency veto:** past 80ms the deterministic decision stands and the judge verdict lands async (can retro-escalate to incident, can't retro-allow).

### 6.2 Decision logic (order is normative — matches and extends the prototype's pipeline)
1. **Kill switch check** (org/workflow/agent flags) → immediate `block(kill_switch)`.
2. **Policy rules** (OPA-style compiled bundles, signed by Policy Service; 06 §4 for language): explicit deny → block; arg constraints (e.g. `amount_inr <= 800000`); explicit allow for read-class may short-circuit to allow.
3. **Budget check**: run/agent/tenant spend envelopes → exceeded ⇒ `block(budget_exceeded)`.
4. **Taint check**: untrusted-content markers on this run/session since last gate (set by sync pre-scan or async detectors) escalate the action class ("external-influenced").
5. **Deterministic risk score** = sensitivity(tool)×0.4 + taint×0.3 + intent_prior×0.3 (prototype formula, kept) → bands: <30 allow, 30–69 require_approval, ≥70 block.
6. **LLM judges** (only in ambiguity band or for `financial|destructive|privileged` classes): intent-alignment(intent, tool, args) and injection-likelihood; verdict shifts the score ±25.
7. **Decision + capability token**: allow ⇒ mint Ed25519-signed single-use token bound to (action_id, tool, args_digest, expiry≤300s, audience=tool-executor) — the executor verifies offline with our public key; **possession of an allowed decision without the token is worthless**, which is what makes gate-bypass detectable (06 §3.4).

### 6.3 Deployment & scaling
- Dedicated AKS node pools (taints/tolerations) — gate pods never share nodes with batch/analytics. Priority class highest; PDBs; topology-spread across 3 AZs.
- Stateless pods + read-only local policy cache (refreshed by signed bundle push + 30s poll fallback). One pod ≈ 2k checks/s deterministic; judge throughput is the scaling driver → judge pool autoscaled separately (KEDA on queue depth), small models (4o-mini-class / Phi-class fine-tune) with provisioned throughput.
- **Regional replicas**: gates run in every region customers run agents (start: Central India, West Europe, East US 2). Gate state (policies/budgets/kill) geo-replicated via Redis Enterprise active-active; conflict resolution: kill-switch=OR (any region's kill wins), budget=approximate with 5% over-admission tolerance (exact settlement async; we accept ≤5% budget overshoot in a partition rather than cross-region sync latency).
- Capacity at target scale: 3B executions/mo with ~30% gated-sensitive ≈ 350 checks/s average, ~3.5k/s peak → a handful of pods per region. **The gate is small; it's the SLA that's expensive, not the compute.**

### 6.4 SLOs (published, contractual at enterprise tier)
| Path | SLI | SLO |
|---|---|---|
| Gate | p99 latency (no-judge) | < 30ms in-region |
| Gate | p99 latency (with judge) | < 150ms |
| Gate | availability | 99.99% (≤4.4 min/mo) |
| Gate | decision correctness vs. policy | 100% (deterministic layer is testable; judge layer measured by FP/FN, 06 §2.5) |
| Ingest | availability | 99.9% |
| Telemetry | event → dashboard p95 | < 15s |
| State | kill-switch → all-region gate effect p99 | < 2s |
| Audit | event → chained p95 | < 60s; anchored ≤ 1h |

## 7. Approval service
- Consumes `require_approval` decisions; routes by policy (`approver_role`, escalation chain, quorum N-of-M for high-value); SLA timers (default expiry 30 min → action auto-denied, configurable per tool class); surfaces: dashboard, Slack/Teams interactive cards, email magic-link, mobile push (later).
- The approver sees an **immutable context snapshot** (action args, agent purpose, run intent, risk reasons, taint evidence) — stored as shown, because "what did the approver know" is an audit question.
- On approve: requests capability token from Gate Service mint (approval_id binds into token), emits `approval_decided` event. Agent SDK long-polls/streams `WaitForApproval(approval_id)` (05-API-SDK.md).
- Anti-fatigue: approval-rate analytics per policy rule; rules with >95% approve-rate over 30d are flagged "candidate for auto-allow with audit" — governance that tightens *and loosens* on evidence keeps humans meaningful.

## 8. Audit chain service
- Per-(tenant, run) hash chain: `hash_i = SHA256(hash_{i-1} ‖ canonical_json(event_i))` — exactly the prototype's scheme, industrialized: built by the Flink job from the ordered partition stream.
- Hourly: per-tenant Merkle tree over the hour's chain heads → root written to **Azure Confidential Ledger** (and optionally a public anchor for customers who want it). Verification API returns inclusion proofs; an exported evidence pack (signed JSONL + proofs) verifies with an OSS CLI we publish — evidence portability is a trust feature (02 §4.3).
- Daily sealed segments → ADLS immutable (time-based WORM) containers per retention tier.

## 9. Failure modes & fail-open/fail-closed doctrine

**The most important table in this document.** Posture is per action sensitivity class, configurable per tenant, with our defaults:

| Action class | Gate unreachable / deadline exceeded | Rationale |
|---|---|---|
| `read` (search, fetch, query non-sensitive) | **fail-open** (allow, log `gate_bypassed_failopen`, retro-scan) | availability > marginal risk |
| `write` (tenant-internal mutations) | **fail-open with cap** (allow ≤N actions/run while degraded, then closed) | bounded blast radius |
| `communication-external` (email/post/message to outsiders) | **fail-closed** (block, queue for retry) | reputational irreversibility |
| `financial` (PO, payment, wire) | **fail-closed**, no cap, no override below org-admin | money is the headline risk |
| `destructive` (delete, drop, revoke) | **fail-closed** | irreversible |
| `privileged` (spawn agent, change own permissions, write memory marked trusted) | **fail-closed** | escalation vector |
| Telemetry emission | always fail-open (buffer + drop-oldest) | never block the agent |

Failure scenarios and designed behavior:
- **Region loss:** SDK gate client has ordered regional endpoints + circuit breaker; fails over <5s; budgets reconcile async (≤5% overshoot accepted). Telemetry: collector disk-buffers (hours).
- **Redis cache loss:** pods serve from last-good in-pod bundle (policies are signed and TTL-stamped, stale ≤15 min allowed for deterministic rules); judge band falls back to *more* conservative thresholds while stale.
- **Event Hubs outage:** gate decisions spool to local disk (the gate **never** refuses to decide because the bus is down); ingest gateway returns 503 → collectors buffer; Flink resumes from offsets.
- **ClickHouse down:** dashboards degrade; zero impact on gates (no runtime dependency — the design's whole point).
- **LLM judge provider outage:** deterministic path unaffected; ambiguity band defaults shift one band stricter (allow→require_approval) — "dumber but safer."
- **Poison-pill events:** schema-versioned envelopes; non-conforming → DLQ + alert; processors never crash-loop on data.
- **Hot tenant / hot run:** partition-level rate limiting + per-tenant quotas at the gateway; dedicated namespaces for whales (§3.3).

## 10. Multi-tenancy & deployment tiers (detail in 06 §6)
- **Tier 1 Shared (Free/Team):** pooled everything; isolation = tenant_id in every key + Postgres RLS + per-tenant encryption keys (envelope, Key Vault).
- **Tier 2 Dedicated compute (Business):** dedicated Event Hubs namespace + ClickHouse database + gate deployment; shared control plane.
- **Tier 3 Private (Enterprise/regulated):** entire data plane (gates, bus, stores) in **customer's own Azure subscription** via managed app / our Terraform, control plane federated, BYOK everywhere; satisfies data-residency by construction (gates and data live where the customer's law lives). The gate's separation from analytics is what makes this tier cheap to operate: the heavy shared machinery (our multi-tenant analytics) is optional for them.

## 11. Azure service bill-of-materials
AKS (3 regional clusters; node pools: `system`, `gate` (tainted), `stream`, `clickhouse`, `apps`) · Event Hubs Premium→Dedicated · Azure Database for PostgreSQL Flexible · Azure Redis Enterprise (active-active) · ADLS Gen2 (+ immutable containers) · Azure Confidential Ledger · Key Vault (per-tenant keys, BYOK) · Entra ID (SSO/SCIM) · Azure Front Door + WAF · Container Registry · Azure Monitor + self-instrumentation (we dogfood our own SDK on our own services) · GitHub Actions → Flux CD (GitOps) · Azure OpenAI / GitHub Models for judge pool (provisioned throughput, regional).

Estimated COGS at 10k-tenant scale: ~$45–70k/mo/region dominated by Event Hubs Dedicated (~$20k), AKS compute (~$15k), Redis Enterprise (~$8k), ClickHouse nodes (~$10k) — ≈3–5% of revenue at the 07-BUSINESS.md pricing, healthy SaaS gross margin.
