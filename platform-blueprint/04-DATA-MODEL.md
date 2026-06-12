# 04 — DATA MODEL: Schemas, Event Taxonomy, Retention

_Conventions: IDs are ULIDs (`CHAR(26)`) — time-ordered, index-friendly. All timestamps `TIMESTAMPTZ` (UTC). Control plane = PostgreSQL 16; hot analytics = ClickHouse (DDL given separately §2); every control-plane table carries `tenant_id` with Row-Level Security as defense-in-depth. Soft deletes only on registry entities; evidence tables are INSERT-only (no UPDATE/DELETE grants to the app role)._

---

## 1. Control plane (PostgreSQL)

### 1.1 Tenancy & identity

```sql
CREATE TABLE tenants (
  tenant_id        CHAR(26) PRIMARY KEY,
  slug             TEXT UNIQUE NOT NULL,
  display_name     TEXT NOT NULL,
  tier             TEXT NOT NULL CHECK (tier IN ('free','team','business','enterprise')),
  isolation_tier   SMALLINT NOT NULL DEFAULT 1 CHECK (isolation_tier IN (1,2,3)),   -- 03-ARCH §10
  home_region      TEXT NOT NULL,                       -- residency: 'centralindia','westeurope','eastus2'
  allowed_regions  TEXT[] NOT NULL DEFAULT '{}',
  kms_key_ref      TEXT,                                -- Key Vault key URI; NULL = platform-managed
  byok             BOOLEAN NOT NULL DEFAULT FALSE,
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','offboarding','deleted')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  settings         JSONB NOT NULL DEFAULT '{}'          -- fail-posture overrides, retention overrides, SSO config ref
);

CREATE TABLE projects (
  project_id   CHAR(26) PRIMARY KEY,
  tenant_id    CHAR(26) NOT NULL REFERENCES tenants,
  slug         TEXT NOT NULL,
  display_name TEXT NOT NULL,
  environment  TEXT NOT NULL DEFAULT 'prod' CHECK (environment IN ('dev','staging','prod')),
  status       TEXT NOT NULL DEFAULT 'active',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, slug)
);

CREATE TABLE principals (                                -- humans AND service identities; approvers MUST be SSO-backed
  principal_id  CHAR(26) PRIMARY KEY,
  tenant_id     CHAR(26) NOT NULL REFERENCES tenants,
  kind          TEXT NOT NULL CHECK (kind IN ('user','service','agent_runtime')),
  idp_subject   TEXT,                                    -- Entra/Okta sub claim; NOT NULL when kind='user'
  email         TEXT,
  display_name  TEXT NOT NULL,
  roles         TEXT[] NOT NULL DEFAULT '{}',            -- RBAC matrix in 06 §6.2
  status        TEXT NOT NULL DEFAULT 'active',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idp_subject)
);

CREATE TABLE api_keys (
  key_id        CHAR(26) PRIMARY KEY,
  tenant_id     CHAR(26) NOT NULL REFERENCES tenants,
  project_id    CHAR(26) REFERENCES projects,
  agent_id      CHAR(26),                                -- NULL = project-scoped ingest key; set = agent-bound key
  key_hash      BYTEA NOT NULL,                          -- argon2id; plaintext shown once
  scopes        TEXT[] NOT NULL,                         -- {'ingest','gate','read_api','admin'}
  expires_at    TIMESTAMPTZ,
  revoked_at    TIMESTAMPTZ,
  last_used_at  TIMESTAMPTZ,
  created_by    CHAR(26) NOT NULL REFERENCES principals,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### 1.2 Agent registry, tools, workflows

```sql
CREATE TABLE agents (
  agent_id        CHAR(26) PRIMARY KEY,
  tenant_id       CHAR(26) NOT NULL REFERENCES tenants,
  project_id      CHAR(26) NOT NULL REFERENCES projects,
  slug            TEXT NOT NULL,
  display_name    TEXT NOT NULL,
  owner_id        CHAR(26) NOT NULL REFERENCES principals,  -- INVARIANT: active agents always have a human owner
  purpose         TEXT NOT NULL,                          -- natural-language charter; input to intent judge
  framework       TEXT NOT NULL CHECK (framework IN
                    ('autogen','langgraph','crewai','semantic_kernel','openai_agents','foundry','custom')),
  deployment      JSONB NOT NULL DEFAULT '{}',            -- {kind:'aks'|'function'|'vm'|'vendor_saas', region, ref}
  data_classes    TEXT[] NOT NULL DEFAULT '{}',           -- {'public','internal','confidential','pii','phi','pci'}
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN
                    ('draft','registered','active','degraded','suspended','retired')),
  is_shadow       BOOLEAN NOT NULL DEFAULT FALSE,         -- discovered via telemetry, not registered (01-VISION §4.1)
  current_version CHAR(26),                               -- → agent_versions
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, slug)
);

CREATE TABLE agent_versions (                             -- a version = a reviewable artifact
  agent_version_id CHAR(26) PRIMARY KEY,
  agent_id         CHAR(26) NOT NULL REFERENCES agents,
  tenant_id        CHAR(26) NOT NULL REFERENCES tenants,
  version          TEXT NOT NULL,                         -- semver or git sha
  definition_hash  BYTEA NOT NULL,                        -- sha256 of canonical definition (prompts, model, tools)
  model_defaults   JSONB NOT NULL DEFAULT '{}',           -- {provider, model, temperature,...}
  system_prompt_ref TEXT,                                 -- blob ref (prompts can be large + sensitive)
  tool_grants      CHAR(26)[] NOT NULL DEFAULT '{}',      -- requested tool_ids; GRANTED set lives in policy
  approved_by      CHAR(26) REFERENCES principals,        -- who approved this version for prod
  approved_at      TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (agent_id, version)
);

CREATE TABLE tools (
  tool_id           CHAR(26) PRIMARY KEY,
  tenant_id         CHAR(26) NOT NULL REFERENCES tenants,
  project_id        CHAR(26) REFERENCES projects,         -- NULL = tenant-global tool
  name              TEXT NOT NULL,                        -- namespaced: 'erp.create_purchase_order'
  description       TEXT,
  args_schema       JSONB NOT NULL DEFAULT '{}',          -- JSON Schema
  sensitivity_class TEXT NOT NULL CHECK (sensitivity_class IN
                      ('read','write','communication_external','financial','destructive','privileged')),
  side_effect_scope TEXT NOT NULL DEFAULT 'tenant_internal'
                      CHECK (side_effect_scope IN ('none','tenant_internal','external')),
  reversibility     TEXT NOT NULL DEFAULT 'reversible'
                      CHECK (reversibility IN ('reversible','compensatable','irreversible')),
  fail_posture      TEXT NOT NULL DEFAULT 'inherit'       -- 'inherit' = class default (03-ARCH §9)
                      CHECK (fail_posture IN ('inherit','open','closed')),
  dlp_relevant      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, COALESCE(project_id,'-'), name)
);

CREATE TABLE workflows (
  workflow_id   CHAR(26) PRIMARY KEY,
  tenant_id     CHAR(26) NOT NULL REFERENCES tenants,
  project_id    CHAR(26) NOT NULL REFERENCES projects,
  slug          TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  owner_id      CHAR(26) NOT NULL REFERENCES principals,
  topology      JSONB NOT NULL,                           -- declared member agents + edges; runtime deviation = anomaly
  version       TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, slug, version)
);
```

### 1.3 Policies (versioned), gate, approvals

```sql
CREATE TABLE policies (
  policy_id    CHAR(26) PRIMARY KEY,
  tenant_id    CHAR(26) NOT NULL REFERENCES tenants,
  project_id   CHAR(26) REFERENCES projects,              -- NULL = org-wide floor (projects may only TIGHTEN)
  name         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','in_review','active','superseded','archived')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, COALESCE(project_id,'-'), name)
);

CREATE TABLE policy_versions (                            -- immutable; activation is an event, not an edit
  policy_version_id CHAR(26) PRIMARY KEY,
  policy_id         CHAR(26) NOT NULL REFERENCES policies,
  tenant_id         CHAR(26) NOT NULL REFERENCES tenants,
  version           INTEGER NOT NULL,
  source            TEXT NOT NULL,                        -- policy-language source (06 §4)
  compiled_bundle_ref TEXT NOT NULL,                      -- signed bundle blob the gates load
  source_hash       BYTEA NOT NULL,
  authored_by       CHAR(26) NOT NULL REFERENCES principals,
  reviewed_by       CHAR(26) REFERENCES principals,       -- four-eyes: reviewer ≠ author enforced for prod
  activated_at      TIMESTAMPTZ,
  deactivated_at    TIMESTAMPTZ,
  change_note       TEXT NOT NULL,
  simulation_report JSONB,                                -- blast-radius sim results at review time (06 §8.1)
  UNIQUE (policy_id, version),
  CHECK (reviewed_by IS NULL OR reviewed_by <> authored_by)
);

CREATE TABLE approvals (
  approval_id      CHAR(26) PRIMARY KEY,
  tenant_id        CHAR(26) NOT NULL REFERENCES tenants,
  run_id           CHAR(26) NOT NULL,
  action_id        CHAR(26) NOT NULL,                     -- the gated Action (hot store entity; ID join)
  agent_id         CHAR(26) NOT NULL REFERENCES agents,
  tool_id          CHAR(26) NOT NULL REFERENCES tools,
  context_snapshot JSONB NOT NULL,                        -- IMMUTABLE: exactly what the approver saw
  risk_score       SMALLINT NOT NULL,
  reasons          TEXT[] NOT NULL,
  required_role    TEXT NOT NULL,
  quorum           SMALLINT NOT NULL DEFAULT 1,
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
                     ('pending','approved','denied','expired','cancelled')),
  requested_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at       TIMESTAMPTZ NOT NULL,
  decided_at       TIMESTAMPTZ
);

CREATE TABLE approval_decisions (                         -- one row per approver vote (quorum support)
  decision_id   CHAR(26) PRIMARY KEY,
  approval_id   CHAR(26) NOT NULL REFERENCES approvals,
  tenant_id     CHAR(26) NOT NULL,
  approver_id   CHAR(26) NOT NULL REFERENCES principals,  -- SSO principal, never a free string
  decision      TEXT NOT NULL CHECK (decision IN ('approve','deny')),
  justification TEXT,
  via_channel   TEXT NOT NULL CHECK (via_channel IN ('dashboard','slack','teams','email','api')),
  decided_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  latency_ms    INTEGER NOT NULL
);

CREATE TABLE capability_tokens (                          -- mint log; verification is offline (Ed25519)
  token_id     CHAR(26) PRIMARY KEY,
  tenant_id    CHAR(26) NOT NULL,
  action_id    CHAR(26) NOT NULL,
  approval_id  CHAR(26) REFERENCES approvals,
  tool_id      CHAR(26) NOT NULL,
  args_digest  BYTEA NOT NULL,                            -- token is bound to EXACT args
  audience     TEXT NOT NULL,                             -- tool-executor identifier
  issued_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,                      -- ≤300s after issue
  redeemed_at  TIMESTAMPTZ,                               -- single-use: executor reports redemption
  revoked_at   TIMESTAMPTZ
);
```

### 1.4 Incidents, scores, costs, audit

```sql
CREATE TABLE incidents (
  incident_id   CHAR(26) PRIMARY KEY,
  tenant_id     CHAR(26) NOT NULL REFERENCES tenants,
  kind          TEXT NOT NULL CHECK (kind IN
                  ('attack_blocked','injection_detected','exfil_attempt','gate_bypass','budget_exceeded',
                   'loop_detected','tool_failure_burst','policy_violation','topology_deviation',
                   'failopen_window','anomaly')),
  severity      TEXT NOT NULL CHECK (severity IN ('sev1','sev2','sev3','sev4')),
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','contained','resolved','false_positive')),
  run_id        CHAR(26),
  agent_id      CHAR(26) REFERENCES agents,
  summary       TEXT NOT NULL,
  evidence_event_ids CHAR(26)[] NOT NULL DEFAULT '{}',    -- cited events (root-cause agent fills this)
  root_cause    TEXT,
  assigned_to   CHAR(26) REFERENCES principals,
  opened_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at   TIMESTAMPTZ
);

CREATE TABLE health_scores (                              -- daily snapshot; formula in 06 §8.3
  agent_id     CHAR(26) NOT NULL REFERENCES agents,
  tenant_id    CHAR(26) NOT NULL,
  as_of        DATE NOT NULL,
  health       SMALLINT NOT NULL CHECK (health BETWEEN 0 AND 100),
  security     SMALLINT NOT NULL CHECK (security BETWEEN 0 AND 100),
  components   JSONB NOT NULL,                            -- each sub-score, for explainability
  PRIMARY KEY (agent_id, as_of)
);

CREATE TABLE price_book (                                 -- versioned model prices; cost replay-able
  price_id    CHAR(26) PRIMARY KEY,
  provider    TEXT NOT NULL, model TEXT NOT NULL,
  input_per_mtok  NUMERIC(12,6) NOT NULL,
  output_per_mtok NUMERIC(12,6) NOT NULL,
  cached_per_mtok NUMERIC(12,6),
  effective_from TIMESTAMPTZ NOT NULL,
  effective_to   TIMESTAMPTZ
);

CREATE TABLE cost_records (                               -- rollup grain: (tenant, day, dimension); raw costs in hot store
  tenant_id   CHAR(26) NOT NULL,
  day         DATE NOT NULL,
  dimension   TEXT NOT NULL CHECK (dimension IN ('agent','workflow','project','model','subject')),
  dimension_id TEXT NOT NULL,                             -- 'subject' = customer's end-customer (cost per THEIR customer)
  llm_cost_usd     NUMERIC(14,6) NOT NULL DEFAULT 0,
  tool_cost_usd    NUMERIC(14,6) NOT NULL DEFAULT 0,
  infra_cost_usd   NUMERIC(14,6) NOT NULL DEFAULT 0,
  tokens_in BIGINT NOT NULL DEFAULT 0, tokens_out BIGINT NOT NULL DEFAULT 0,
  runs INTEGER NOT NULL DEFAULT 0, actions INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, day, dimension, dimension_id)
);

CREATE TABLE audit_chain (                                -- INSERT-only; app role has no UPDATE/DELETE
  tenant_id   CHAR(26) NOT NULL,
  run_id      CHAR(26) NOT NULL,
  seq         BIGINT NOT NULL,                            -- per-run sequence
  event_id    CHAR(26) NOT NULL,
  event_hash  BYTEA NOT NULL,                             -- sha256(canonical event)
  prev_hash   BYTEA NOT NULL,                             -- genesis: sha256(tenant_id||run_id)
  chain_hash  BYTEA NOT NULL,                             -- sha256(prev_hash || event_hash)
  chained_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, run_id, seq)
);

CREATE TABLE merkle_anchors (
  anchor_id    CHAR(26) PRIMARY KEY,
  tenant_id    CHAR(26) NOT NULL,
  period_start TIMESTAMPTZ NOT NULL, period_end TIMESTAMPTZ NOT NULL,
  merkle_root  BYTEA NOT NULL,
  leaf_count   INTEGER NOT NULL,
  anchor_target TEXT NOT NULL DEFAULT 'azure_confidential_ledger',
  anchor_txn_ref TEXT NOT NULL,                           -- ledger transaction id (externally verifiable)
  anchored_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

## 2. Hot analytics store (ClickHouse)

```sql
-- The span/event firehose. ORDER BY gives tenant-pruned, time-pruned scans.
CREATE TABLE events (
  tenant_id      FixedString(26),
  project_id     FixedString(26),
  run_id         FixedString(26),
  session_id     FixedString(26) DEFAULT '',
  task_id        FixedString(26) DEFAULT '',
  event_id       FixedString(26),
  parent_span_id FixedString(26) DEFAULT '',
  trace_id       FixedString(32) DEFAULT '',              -- W3C trace id for OTel join
  ts             DateTime64(3, 'UTC'),
  type           LowCardinality(String),                  -- taxonomy §3.2
  agent_id       FixedString(26) DEFAULT '',
  agent_slug     LowCardinality(String) DEFAULT '',
  tool_name      LowCardinality(String) DEFAULT '',
  duration_ms    UInt32 DEFAULT 0,
  status         LowCardinality(String) DEFAULT '',
  risk_score     UInt8 DEFAULT 0,
  cost_usd       Decimal64(6) DEFAULT 0,
  tokens_in      UInt32 DEFAULT 0,
  tokens_out     UInt32 DEFAULT 0,
  model          LowCardinality(String) DEFAULT '',
  trust          LowCardinality(String) DEFAULT '',       -- 'trusted'|'untrusted'|'tainted'
  attrs          String DEFAULT '{}',                     -- JSON payload (type-specific, §3.3)
  content_ref    String DEFAULT ''                        -- blob ref for large prompt/completion bodies
) ENGINE = ReplicatedMergeTree
PARTITION BY toYYYYMMDD(ts)
ORDER BY (tenant_id, toStartOfHour(ts), run_id, ts, event_id)
TTL toDateTime(ts) + INTERVAL 90 DAY;                     -- hot tier; cold copy already in ADLS parquet

-- Materialized rollups (examples)
CREATE MATERIALIZED VIEW runs_mv ENGINE = ReplacingMergeTree ORDER BY (tenant_id, run_id) AS
SELECT tenant_id, run_id,
  anyIf(attrs, type='run_started')        AS start_attrs,
  minIf(ts, type='run_started')           AS started_at,
  maxIf(ts, type='run_finished')          AS finished_at,
  sum(cost_usd)                           AS cost_usd,
  countIf(type='gate_decision' AND JSONExtractString(attrs,'decision')='block') AS blocks,
  max(risk_score)                         AS risk_max
FROM events GROUP BY tenant_id, run_id;

CREATE MATERIALIZED VIEW agent_hourly_mv ENGINE = SummingMergeTree
ORDER BY (tenant_id, agent_id, toStartOfHour(ts)) AS
SELECT tenant_id, agent_id, toStartOfHour(ts) h,
  count() events, sum(cost_usd) cost_usd, sum(tokens_in) tin, sum(tokens_out) tout,
  countIf(type='gate_decision') gates, countIf(status='error') errors
FROM events GROUP BY tenant_id, agent_id, h;
```

`gate_decisions`, `tool_calls` are typed projections of `events` (same table, filtered views) — one firehose table beats five half-synced ones; the typed payload contract below keeps `attrs` disciplined.

## 3. Event model

### 3.1 Envelope — CloudEvents 1.0 compatible
```json
{
  "specversion": "1.0",
  "id": "01J5K3WPD8X8Y3Z4Q5R6S7T8U9",            // event_id (ULID) — idempotency key
  "source": "//agentops.dev/tenants/{tenant}/agents/{agent}",
  "type": "dev.agentops.run.tool_call.gated.v1",  // reverse-DNS, versioned
  "time": "2026-06-12T10:15:30.123Z",
  "subject": "runs/01J5K.../actions/01J5M...",
  "datacontenttype": "application/json",
  "dataschema": "https://schemas.agentops.dev/tool_call_gated/v1",
  "data": { },                                     // type-specific payload (§3.3)
  "ctx": {                                         // CT extension attributes (flattened for routing)
    "tenant_id": "...", "project_id": "...", "run_id": "...", "session_id": "...",
    "task_id": "...", "agent_id": "...", "agent_version": "...", "workflow_id": "...",
    "traceparent": "00-<trace_id>-<span_id>-01",   // W3C, joins with customer's APM
    "sdk": "ct-python/2.3.1", "schema_version": 1
  }
}
```
Idempotency: dedupe on `id`. Ordering: per-(tenant,run) via partition key; consumers tolerate cross-run disorder. Evolution: additive fields only within `v1`; breaking change = new `type` suffix.

### 3.2 Span/event taxonomy (superset of prototype TRD §2 — prototype types map 1:1)

| Category | Types | Prototype equivalent |
|---|---|---|
| Run lifecycle | `run.started` `run.finished` `run.killed` `run.budget_crossed` | run_started/run_finished |
| Task | `task.created` `task.assigned` `task.completed` `task.failed` | — (new) |
| Agent lifecycle | `agent.started` `agent.finished` `agent.message` `agent.spawned` | agent_started/finished/message |
| Model | `llm.call` `llm.stream_chunk`(sampled) `embedding.call` | llm_call |
| Action/tool | `tool.proposed` `tool.gated` `tool.result` `memory.read` `memory.write` | tool_call_proposed/gate_decision/tool_call_result |
| Content | `content.ingested` `content.flagged` | content_ingested |
| Governance | `approval.requested` `approval.decided` `token.minted` `token.redeemed` `token.revoked` `policy.activated` `killswitch.engaged` `killswitch.released` | (approval flow) |
| Security | `security.finding` `incident.opened` `incident.updated` | incident |
| Platform | `gate.failopen` `gate.failclosed` `telemetry.dropped` | — (self-honesty events) |

### 3.3 Type-specific payload contracts (the load-bearing ones)
- `llm.call`: `{provider, model, tokens_in, tokens_out, tokens_cached, latency_ms, cost_usd, purpose, finish_reason, prompt_ref?, completion_ref?, prompt_sha256, completion_sha256}` — bodies go to blob (`content_ref`) governed by the tenant's capture policy (off / hashes-only / sampled / full); hashes always.
- `tool.gated`: `{action_id, tool, args_digest, decision: allow|block|require_approval, risk_score 0-100, reasons[], policy_version_ids[], judge_verdicts[{judge, verdict, confidence, latency_ms}], approval_id?, token_id?, fail_posture_applied?}`.
- `content.ingested`: `{source, content_sha256, bytes, trust: trusted|untrusted, injection_flag, detector_scores{heuristic, llm}, taint_id?}` — `taint_id` threads taint propagation across memory writes and downstream actions.
- `run.finished`: `{status: success|failed|killed|timed_out, confidence 0-100, cost_usd, duration_ms, tasks_total, tasks_failed}`.

## 4. Retention tiers

| Data | Hot (CH/ADX) | Cold (ADLS parquet) | Evidence (WORM) | Notes |
|---|---|---|---|---|
| Spans/events (full) | Free 7d · Team 30d · Biz 90d · Ent 90–180d | Team 90d · Biz 13mo · Ent 1–7yr (plan) | — | tenant-configurable ceiling; deletes via crypto-shredding of per-tenant keys |
| Prompt/completion bodies | per capture policy, ≤30d hot | per policy, ≤13mo | — | DLP-scrubbed at edge if configured; hashes retained even when bodies aren't |
| Gate decisions, approvals, policy versions, kill events | 90d | 7yr | **yes — chained + anchored** | the compliance asset; EU AI Act Art-12-aligned ≥6mo minimum, we default 7yr |
| Audit chain + Merkle proofs | — | 7yr+ | yes | sealed daily segments, immutable containers |
| Cost rollups | 13mo | 7yr | — | finance wants year-over-year |
| Scores | 13mo | 7yr | — | trends sell renewals |
| GDPR erasure | — | — | — | subject-keyed bodies erased/crypto-shredded; chain integrity preserved because chain stores **hashes**, not content — erasure removes plaintext, proofs still verify (hash of erased content remains, which is the standard GDPR-vs-immutability resolution) |

## 5. Cross-store consistency rules
1. Postgres is truth for *definitions* (agents, policies, principals); ClickHouse is truth for *what happened*; the audit chain is truth for *proof*. Conflicts resolve in that order for "what should be" and reverse for "what was."
2. Every gate decision embeds `policy_version_ids` — replay never needs to ask "what was the policy then?"
3. Hot-store rows are reproducible from cold parquet; ClickHouse is a cache of ADLS in disaster terms (rebuild runbook target: 24h).
4. IDs are minted at the edge (SDK mints `event_id`/`action_id` ULIDs) so retries are idempotent end-to-end.
