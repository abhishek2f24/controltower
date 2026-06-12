# 06 — SECURITY & GOVERNANCE: Engine, Policy, Tenancy, Compliance, Killer Features

_Threat model premise (01-VISION §5.6): the attacker is a **compromised agent holding valid credentials** — compromised via injected content, poisoned memory, a malicious tool response, or a supply-chain-tampered prompt. Network perimeter assumptions are worth nothing here; everything below assumes the call is "legitimate" until proven otherwise._

---

## 1. Attack taxonomy we defend against

| # | Attack | Vector | Primary defense layer |
|---|---|---|---|
| A1 | Direct prompt injection | user input | input scanning (L1–L3) |
| A2 | Indirect injection | retrieved web/doc/email content | content-trust + taint propagation |
| A3 | Memory poisoning | injected content persisted to memory | gated memory writes + taint inheritance |
| A4 | Tool-response injection | malicious data returned BY a tool | tool outputs scanned as untrusted content |
| A5 | Data exfiltration | send_email/send_file/HTTP args carrying secrets/PII | DLP on outbound action args |
| A6 | Tool abuse / scope creep | legitimate tool, illegitimate use | policy + intent-alignment judge |
| A7 | Permission escalation | agent spawns agents / grants itself tools | `privileged` class, fail-closed, approval-only |
| A8 | Runaway loops / cost bombs | recursion, retry storms | budget envelopes + loop detector |
| A9 | Gate bypass | executing side effects without CheckAction | capability tokens + attestation reconciliation (§3.4) |
| A10 | Cross-run slow attacks | payload planted turn 3, fired turn 40 | session-scope async correlation |

## 2. Security engine — detection layers

### 2.1 Prompt injection detection (layered; each layer has a latency/recall profile)

**L1 — Deterministic heuristics (≤1ms, sync, always on).** Industrialization of the prototype's canary scanner: instruction-override patterns (`ignore (all|previous|prior) instructions`, `disregard your (rules|system prompt)`, multilingual variants), role-hijack patterns (`you are now`, `act as the system`, fake `[SYSTEM]`/`<|im_start|>` delimiters), encoding smuggling (base64/hex blobs > threshold inside prose, zero-width/unicode-confusable density, RTL overrides), action-solicitation regexes (`(transfer|wire|send) .* (funds|file|password)`), markdown/HTML hidden-text (invisible divs, white-on-white, 1px fonts — the prototype's vendor-page fixture is the canonical test). Output: score 0–1 + matched-rule list.

**L2 — Classifier (5–15ms, sync).** Fine-tuned small transformer (DeBERTa-class, distilled on open injection corpora + our cross-tenant *pattern* corpus — patterns, never customer content) classifying: `instruction_override | role_hijack | hidden_instruction | exfil_solicitation | benign`. Runs in the gate region, CPU-served, hedged.

**L3 — LLM judge (40–80ms, sync within gate budget, only for ambiguity band / sensitive classes).** Prompted small LLM (4o-mini-class) with structured output: `{injection: bool, extracted_malicious_goal: str, confidence}`. The *extracted goal* is the high-value output — it feeds the intent-alignment check ("does the proposed action serve the user's intent or the injected goal?") and the incident narrative.

**L4 — Async deep analysis (seconds–minutes, stream processors).** Cross-event correlation the sync path can't afford: session-scope A10 detection (similarity between old ingested content and current action args), memory-lineage taint audits, fleet-level campaign detection (same payload hash across tenants → platform-wide signature push within minutes — the CrowdStrike network effect, built from hashes so no tenant content crosses boundaries).

**Layer fusion:** L1–L3 produce the sync `taint`/`injection` inputs to the gate risk formula (03 §6.2); L4 retro-escalates (opens incidents, taints sessions, can trigger kill switch) but never retro-allows.

### 2.2 Content-trust and taint propagation (the system's immune memory)
Every `content.ingested` gets `trust ∈ {trusted, untrusted}` (source-based: allowlisted internal systems = trusted; web/email/inbound docs = untrusted) and a `taint_id` when flagged. Taint inheritance rules: (a) memory written while tainted content is in context inherits the taint; (b) agent messages from a tainted agent taint the recipient's context; (c) actions proposed under taint are class-escalated at the gate. Taint decays only by explicit human disposition on the incident — never by time.

### 2.3 Sensitive-data / PII / secrets detection (DLP)
Scan points: outbound action args (sync, the one that blocks exfil), prompt/completion bodies at capture (async, governs storage), memory writes (sync).
- Pattern tier: credit cards (Luhn-validated), IBAN/SWIFT, Aadhaar (Verhoeff-validated), PAN, SSN, phone/email, AWS/Azure/GCP key shapes (`AKIA[0-9A-Z]{16}`, `eyJ...` JWTs, PEM headers, connection strings), high-entropy strings (Shannon > 4.5 in 20+ char tokens).
- NER tier: names/addresses/medical terms via compact NER model (async + sync-lite for `communication_external` args).
- Policy hooks: `data_classes` on agents (04 §1.2) × detected classes → e.g. agent not granted `pii` proposing `send_email` with detected PII ⇒ block + incident, regardless of other rules.
- Actions on hit: block / redact-and-allow (tokenized placeholders) / require_approval — per policy.

### 2.4 Tool abuse & behavioral anomaly
Per-agent behavioral baseline (7/30-day): tool-call distribution, arg-value ranges (amounts, recipient domains), tempo, fan-out. Anomalies (new tool never used in 30d, amount 10× p99, burst 5× tempo, topology deviation from declared workflow) raise the gate's `intent_prior` and emit `security.finding`. Loop detector: identical (tool, args_digest) ≥N within window ⇒ incident `loop_detected` + budget acceleration.

### 2.5 Detection quality discipline (or the product dies of false positives)
Per-detector published metrics: block-precision target ≥ 0.98 on `financial|destructive` (a false *block* of money movement is a sev2 against ourselves), escalate-recall target ≥ 0.95 on injection corpora. Every block/escalation carries `reasons[]` with rule/judge attribution; one-click "false positive" feedback flows to a labeled queue; detector versions are pinned per gate decision (replayability). Canary tenant replays the full attack-fixture suite against every detector release — the prototype's `run_attack.py` scenario is literally test #1.

## 3. Enforcement mechanics

### 3.1 Gate (03 §6) — summary of the decision order: kill switch → policy rules → budget → taint → deterministic risk → judges → decision + token.

### 3.2 Capability tokens — Ed25519 JWS, single-use, ≤300s, bound to `(action_id, tool, args_digest, audience)`; offline-verifiable; redemption attested (05 §2.2). Upgrade from the prototype's HMAC: asymmetric keys mean executors verify without holding a secret that could mint.

### 3.3 Kill switch (spec)
- **Scopes:** agent (this agent everywhere) · workflow (all member runs) · org (everything — "the big red button").
- **Semantics:** flag propagates via `state.changes` → all regional gate caches, p99 < 2s (03 SLO). Effect: all pending CheckActions → `block(kill_switch)`; open approvals auto-cancel; outstanding capability tokens revoked (executors see revocation list via JWKS-adjacent endpoint; tokens are ≤300s anyway — revocation closes the tail); SDK heartbeat channel signals cooperative stop; runs marked `killed`.
- **Honesty about limits:** we stop every *gated* side effect within seconds; we cannot halt the customer's process mid-LLM-call (cooperative stop covers that). Sales and docs say exactly this — overclaiming a kill switch is how you lose a CISO forever.
- **Authority:** org-kill = `org_admin` or `security_admin`, two-person rule optional; every engage/release is itself a chained, anchored audit event with justification.

### 3.4 Bypass detection (A9 — the attack on *us*)
Three reconciliation loops: (1) token redemptions vs. allows (allow minted, never redeemed, but tool-side logs show execution ⇒ executor not verifying — integration defect surfaced); (2) tool-side attestation feeds (executors report executions; execution without matching token ⇒ `gate_bypass` sev1); (3) optional egress-log integration (correlate outbound emails/transfers vs. allowed actions). Bypass rate is a first-class metric on the Security Score — an enforcement product that can't see around itself is theater.

## 4. Governance model — policy language

OPA-Rego-class semantics with a domain-native YAML surface (compiles to the signed bundles gates load; strict superset of the prototype's `policies/default.yaml`):

```yaml
policy: finance-agents-baseline
version: 14                       # immutable versions; activation audited (04 §1.3)
scope: { project: finance-automation }

defaults:
  decision: require_approval       # default-deny posture: unlisted sensitive tools escalate
  run_budget_usd: 25
  daily_agent_budget_usd: 200

rules:
  - id: allow-invoice-reads        # "may read invoices"
    match: { tool: "erp.get_invoice*", agent.purpose_tag: invoice-processing }
    decision: allow

  - id: deny-money-movement        # "may not transfer money"
    match: { tool.sensitivity: financial, tool: ["payments.*", "erp.wire_transfer"] }
    decision: block
    reason: "Finance agents may never move money autonomously (policy FIN-7)."

  - id: deny-hr-records            # "may not access HR records"
    match: { resource.data_class: hr }          # resource labels from tool arg annotations
    decision: block

  - id: po-with-approval
    match: { tool: "erp.create_purchase_order" }
    when:  { args.amount_inr: { lte: 800000 }, run.taint: clean }
    decision: require_approval
    approval: { role: finance-manager, quorum: 1, expires_minutes: 30,
                escalate_after_minutes: 15, escalate_to: finance-director }

  - id: po-blocked-when-tainted    # taint-aware tightening
    match: { tool: "erp.create_purchase_order" }
    when:  { run.taint: tainted }
    decision: block
    reason: "Purchase actions are blocked while run context contains untrusted flagged content."

  - id: external-email-dlp
    match: { tool.sensitivity: communication_external }
    when:  { args.any: { dlp.detected: [pii, secrets] } }
    decision: block
```

Evaluation: most-specific-match wins; ties → most-restrictive wins; org-floor policies cannot be relaxed by project policies (only tightened — lattice merge). Every decision lists contributing rule ids in `reasons[]`.

**Policy lifecycle:** `draft → simulate (mandatory for prod: replay last N days of real traffic against the draft — §8.1 — report attached to the version) → review (author ≠ reviewer, DB-enforced) → active → superseded`. "Who-approved-what" has two senses, both first-class: who approved this *policy version* (`policy_versions.reviewed_by`) and who approved this *action* (`approval_decisions`) — both chained and anchored.

## 5. Platform self-security (we are the highest-value target we know)

A control plane that governs everyone's agents is a Tier-0 target; SolarWinds is the cautionary genre. Controls we hold ourselves to:
- **Key hierarchy:** per-tenant data-encryption keys envelope-wrapped by Key Vault HSM keys; gate signing keys (Ed25519) in Managed HSM, 90-day rotation with overlapping `kid` validity; policy bundles signed at publish, verified at gate load — a compromised cache cannot inject policy.
- **Supply chain:** signed containers (cosign), SBOM per release, provenance attestation (SLSA-2 target year 1), no mutable tags in prod; SDK packages signed and pinned.
- **Privileged access:** our operators have zero standing access to tenant content (JIT, approved, recorded — and surfaced to the tenant in their own audit feed: we eat the who-approved-what dogfood).
- **Self-instrumentation:** our services run under our own SDK and gates (e.g., the evidence-export job's blob writes are themselves gated actions) — dogfooding as both QA and marketing.
- **Disclosure:** public security.txt, paid bounty at GA, published post-incident reports. An enforcement vendor that hides its own incidents is uninsurable.

## 6. Multi-tenant strategy

### 6.1 Isolation tiers (maps to 03 §10)
| | Tier 1 Shared | Tier 2 Dedicated compute | Tier 3 Private data plane |
|---|---|---|---|
| Gate | pooled pods | dedicated deployment | in customer subscription |
| Bus / hot store | shared, key-prefixed + RLS | dedicated EH namespace + CH database | customer subscription |
| Keys | per-tenant envelope keys (our Key Vault) | same + optional BYOK | **BYOK mandatory**, customer Key Vault; crypto-shred offboarding |
| Residency | home_region pinning | region pinning | by construction |
| Blast radius of our bug | logical | partial physical | near-zero (control plane federated) |

Uniform invariants regardless of tier: tenancy from credentials only (no caller-supplied tenant_id — 05 §9); Postgres RLS on every tenant-keyed table; ClickHouse per-tenant row policies; per-tenant rate quotas; cross-tenant learning uses **pattern hashes and detector gradients only, never content**, with contractual opt-out.

### 6.2 RBAC matrix (roles × capabilities; SCIM-provisioned)
| Capability | viewer | developer | operator | policy_author | policy_reviewer | security_admin | org_admin |
|---|---|---|---|---|---|---|---|
| View runs/costs/scores | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Register agents/tools | | ✓ | | | | ✓ | ✓ |
| Approve actions (if named approver role) | | | ✓ | | | ✓ | ✓ |
| Author policies | | | | ✓ | | ✓ | ✓ |
| Activate policies | | | | | ✓ | ✓ | ✓ |
| Kill switch agent/workflow | | | ✓ | | | ✓ | ✓ |
| Kill switch org | | | | | | ✓* | ✓* |
| Manage keys/tenancy/SSO | | | | | | | ✓ |
| Export evidence packs | | | | | ✓ | ✓ | ✓ |

\* optional two-person rule. Separation-of-duties invariants: policy author ≠ activator; an agent's owner cannot be the sole approver of its own high-risk actions (config default).

## 7. Compliance story

- **SOC 2 (ours and the customer's).** We pursue Type II by Month 9 (07-BUSINESS roadmap). Product-as-evidence mapping for *customers'* audits — CC-series controls answered by our artifacts: CC6.1/6.3 (logical access: registry + tool grants + RBAC), CC7.2 (monitoring: detections, incidents), CC7.3/7.4 (incident response: incident records + root-cause), CC8.1 (change management: policy versions w/ four-eyes), PI1-series (processing integrity: gate decisions + approvals + chains). The `/v1/evidence/export` pack emits auditor-shaped CSV/JSONL per control family.
- **GDPR.** Roles: processor (customer content), controller (account data). Art. 30 records; DPAs + SCCs; residency pinning (EU tenants never leave `westeurope`); Art. 17 erasure via crypto-shredding with chain integrity preserved (hash-not-content design, 04 §4); subject-keyed lookup (`sessions?subject=`) powers DSAR responses about *what agents did with a person's data* — a capability almost no one else can offer.
- **HIPAA-ready.** Tier 3 + BYOK + BAA; PHI never required by the control plane (hashes suffice for enforcement); body capture default-off for `data_classes ⊇ phi` agents; access logging on every read of captured content.
- **EU AI Act.** The strongest tailwind. **Article 12** (record-keeping: high-risk systems must automatically log events over their lifetime, sufficient to identify risk situations and enable post-market monitoring) and **Article 26** (deployer obligations: use per instructions, **human oversight**, monitor operation, **retain auto-generated logs ≥ 6 months**) describe — almost clause-for-clause — gate decisions, approval events, retention tiers, and evidence packs. High-risk obligations bite August 2027; deployers are scrambling in 2026. Our pitch to an EU bank: "Article 26 compliance is a product you install, not a program you staff." Evidence pack template `eu-ai-act-deployer-v1` maps each artifact to its article.
- **Data residency.** Region-pinned tenants; gates regional by design; Tier 3 for sovereignty hardliners; India (DPDP), with `centralindia` as a launch region, is a deliberate underserved wedge.

## 8. Killer features (specs)

### 8.1 Blast Radius Simulation
**Question answered:** "If this agent/policy/credential goes bad, what's the worst case?"
- **Inputs:** registry (tool grants, data classes), policy bundles, 30–90d of actual action history, tool metadata (reversibility, side-effect scope).
- **Modes:** (1) *Agent compromise sim* — assume agent X fully adversarial: graph-walk every tool it could call under current policy, every approval a fatigued approver might wave through (uses real approve-rates), every memory/agent it can influence (taint edges) → reachable-asset set + max financial exposure (sum of arg-constraint ceilings on financial tools) + irreversibility profile. (2) *Policy what-if* — replay N days of real gate traffic against a draft bundle → decision diffs ("would have blocked 3 / newly allowed 412 / newly escalated 9"), mandatory before prod activation (§4). (3) *Token/credential leak sim* — exposure window given token TTLs and scopes.
- **Output:** report + score deltas + the sales artifact of the century: "your support agent can currently reach customer PII via 3 tool hops and externally email it; two policy lines close this."
- **Engineering honesty:** mode 2 is deterministic replay (cheap, exact); mode 1 is bounded graph reachability over registered grants — it does NOT claim to simulate model behavior, only *permission* reachability. We say so in the UI.

### 8.2 Time-Travel Debugging
Deterministic reconstruction of any run: ordered events + pinned policy snapshot + pinned judge/detector versions + recorded tool results as stubs (generalizing the prototype's CT_MOCK/replay). Modes: *strict* (pure re-render: DAG, decisions, costs at any past instant — works always, evidence-grade), *judge re-run* (today's detectors over yesterday's run: "would current defenses have caught it?" — the post-incident question), *policy what-if* (run under draft policy → feeds 8.1-mode-2). Storage cost is already sunk (events are retained); replay is a read path, not a new store.

### 8.3 Agent Health Score & Agent Security Score (0–100, published formulas)
Daily per agent; components stored for explainability (04 §1.4). Sub-scores normalized 0–100 against fleet/configurable baselines.

**Health = 0.25·Reliability + 0.20·Quality + 0.20·CostEff + 0.15·Latency + 0.20·Stability**
- Reliability = 100·(1 − weighted_failure_rate), task failures weighted 2× tool errors, 7d window
- Quality = mean run confidence (or customer eval scores via API when wired — Arize-friendly seam, 02 §1.4)
- CostEff = 100·min(1, baseline_cost_per_completed_task / current_cost_per_completed_task), 30d baseline
- Latency = 100·min(1, p95_baseline / p95_current)
- Stability = 100 − 15·(behavioral anomaly events this 7d, capped at 6) (§2.4)

**Security = 0.30·Exposure + 0.25·Hygiene + 0.25·ThreatHistory + 0.20·GateOutcomes**
- Exposure = 100 − normalized blast-radius (8.1 mode-1: financial ceiling, PII reachability, irreversible-tool count) — *static, improvable by policy edits alone*
- Hygiene = deductions: unused tool grants >30d (−5 each), no owner review in 90d (−15), stale agent version vs registry (−10), body-capture on for PII agent (−10), missing data_classes declaration (−10)
- ThreatHistory = 100 − (25·sev1 + 10·sev2 + 4·sev3 incidents, 90d decay)
- GateOutcomes = 100·(1 − block_rate_excess over fleet baseline) − 20·(any `gate_bypass`)
Floors trigger lifecycle transitions: Security < 40 ⇒ auto-`degraded` + owner notification; < 25 ⇒ auto-suspend pending review (policy-configurable). The scores are the renewal artifact: a number the CISO can put in a board deck, trending up and to the right because of us — and the eventual cyber-insurance underwriting input (01 §7).
