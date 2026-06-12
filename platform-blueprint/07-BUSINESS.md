# 07 — BUSINESS: Cost Model, Pricing, GTM, Roadmap, $10M ARR Arithmetic

---

## 1. Cost-tracking model (the product feature)

Cost is the V1 hook that gets us into every account: agent spend is invisible today and finance is already angry about it.

### 1.1 Metering
- **LLM cost:** every `llm.call` priced from the versioned `price_book` (04 §1.4) at event time — replayable when providers reprice; supports customer-negotiated private rates (tenant price-book overrides) and provisioned-throughput amortization (PTU-hours allocated to runs by token share).
- **Tool cost:** per-tool cost models (fixed per-call, or metered fields in tool result, e.g. `cost_usd` reported by the executor) — captures the paid-API long tail (search, enrichment, OCR).
- **Infra cost (attribution, not measurement):** optional per-agent burn rate (USD/hour while active) configured from the customer's own AKS/VM costs — coarse, clearly labeled as allocation.

### 1.2 Rollups (one fact, five lenses) — grain (tenant, day, dimension) per 04 §`cost_records`
per **agent** (the fleet leaderboard) · per **workflow** (unit economics of a process: "invoice reconciliation costs $0.31/run, down 22% m/m") · per **project/team** (chargeback/showback exports to FinOps tooling) · per **model** (mix-shift analysis) · per **subject** (the customer's customer — "serving ACME costs you $412/mo in agent spend" — nobody else offers this and CFOs love it).

### 1.3 Optimization recommendations (`GET /v1/costs/recommendations`)
Rule-driven, each with estimated monthly savings and confidence:
| Rec | Trigger | Typical claim |
|---|---|---|
| Model right-sizing | task class succeeds ≥98% on cheaper model in shadow eval | "route `classify_ticket` to mini-class: −$1.8k/mo" |
| Cache candidates | ≥30% near-duplicate prompts (simhash) on an agent | "enable prompt caching: −$900/mo" |
| Loop/retry waste | spend inside detected loops & failed-then-retried runs | "12% of spend is retry waste on agent X" |
| Token bloat | p95 prompt tokens ≫ fleet median for task class | "context pruning on researcher: −$650/mo" |
| Zombie agents | active, spending, zero completed tasks 14d | "suspend 7 zombies: −$2.1k/mo" |
| Budget tuning | run budgets ≥10× actual p99 spend | tighten envelopes (risk rec, costed) |
Recommendations are *also* governance: every one of them is enforceable by a one-click policy (budget, model allow-list) — cost tool that can act, not just chart. Self-funding pitch: "we typically find 15–25% waste; the platform pays for itself before the security value."

## 2. Pricing & packaging

### 2.1 Principles
Price V1 (visibility) like observability (volume), V2–V5 (control/evidence) like security (per-protected-agent + platform). Anchor *under* Datadog per-GB pain, *above* LangSmith per-seat toy budgets. The metric customers can predict: **registered active agents** (monthly-active registered agent identities) + **events ingested**. Gates are not metered per-call (metering safety per-decision creates an incentive to bypass safety — pricing is strategy).

### 2.2 Tiers
| | **Dev (free)** | **Team $99/mo** | **Business ~$2k/mo+** | **Enterprise Governance $60k–$400k/yr** |
|---|---|---|---|---|
| Active agents | 3 | 10 incl., +$15/agent | 50 incl., +$25/agent | fleet bands (250/1k/5k+) |
| Events | 1M/mo | 10M incl., +$10/M | 100M incl., +$8/M | pooled, +$5/M |
| Retention (hot/cold) | 7d/— | 30d/90d | 90d/13mo | 90–180d/1–7yr |
| Tracing, DAG, costs | ✓ | ✓ | ✓ | ✓ |
| Gates + policies | 1 policy, fail-open only | 5 policies | full engine, approvals, kill switch | + custom fail postures, judge tuning |
| Audit chain | view | view | chained | **anchored + evidence packs (SOC2/AI-Act)** |
| Scores | — | health | health+security | + Blast Radius, Time-Travel what-ifs |
| Tenancy | shared | shared | dedicated compute (Tier 2) | private data plane (Tier 3), BYOK, residency |
| Support/SLA | community | std | 99.9% telemetry | 99.99% gate SLA, named TAM |

Enterprise composition (list): platform fee $36k (governance core, SSO/SCIM, evidence) + per-agent $180–$420/yr by fleet band + events. Expansion is structural: agent fleets grow, gates spread team-to-team (02 §4.2), evidence retention compounds — model NRR 125–140%.

### 2.3 Anchors sanity-check
- vs **Datadog:** a 200-engineer shop pays Datadog $200k–$500k/yr for infra obs; our $80–150k governance ACV reads as "another Datadog-line item, but it *prevents* the incident" — familiar magnitude, sharper story.
- vs **LangSmith** (~$39/seat + traces; enterprise low-six-figures at best): we don't fight per-seat; agents outnumber seats — our metric rides the growth curve they're missing.
- vs **build-internally:** 6–9 engineers × fully-loaded ≈ $1.2–1.8M/yr to build a worse, un-audited version. Our $120k is a 90% discount on their own plan. This is the actual competitor in most enterprise deals (02 §6).

## 3. GTM

**Wedge motion (PLG-assisted sales, not pure PLG):** free Dev tier + OTel-zero-code ingestion (05 §8) lands developers in a day → first scary moment (cost spike, near-miss action, "what is this agent even doing") converts Team→Business → CISO/GRC discovers the audit chain exists → Enterprise governance deal. Land: platform-eng. Expand: security. Anchor: compliance.

**ICP order:** (1) AI-forward fintech/SaaS 200–2000 employees running ≥20 agents in prod (feel the pain, buy in weeks); (2) regulated mid-enterprise — banks, insurers, healthcare (the governance-tier buyers; longer cycle, 3–8× ACV); (3) agent-product companies (embed our gates; OEM/usage deals). EU deployers facing AI-Act Article 26 (Aug 2027 high-risk deadline) are ICP-2's sharpest edge in 2026–27; India (DPDP + GCC engineering centers, `centralindia` region) is the contrarian beachhead where we have home-field advantage and no incumbent attention.

**Channels:** content moat = the agent-incident database (public, anonymized post-mortems of agent failures — the category's "OWASP for agents", we become the reference); Azure Marketplace (counts toward customers' MACC committed spend — material deal-grease, plus Microsoft co-sell); framework communities via certified adapters; design-partner program (10 logos, 50% discount year 1, public case studies, named in roadmap votes).

**Sales assets that close:** Blast Radius report on the prospect's own fleet from a 2-week POC (06 §8.1 — "your support agent can email PII today"); evidence-pack sample against their next audit's control list; the live attack demo (the prototype's poisoned-vendor-page scene, productized as a guided POC scenario).

## 4. Enterprise roadmap (capability ladder to close the big logos)
Already specced in 03/06: SSO/SCIM (M4) → SOC2 Type I (M6) / Type II (M12) → BYOK + residency pinning (M7) → dedicated compute Tier 2 (M8) → 99.99% gate SLA w/ published chaos evidence (M9) → private data plane Tier 3 via Terraform/managed app (M12) → evidence packs SOC2/AI-Act (M10) → FedRAMP/IRAP: explicitly *not* before $10M ARR (focus discipline).

## 5. 12-month product roadmap (quarters; engineering team grows 6→14)

**Q1 — "Real product, first design partners."** Productionize prototype on AKS (gate service split out, Event Hubs, ClickHouse, Postgres registry); Python SDK GA + adapters: AutoGen, LangGraph, OpenAI Agents SDK; policy YAML v1 + versioning + four-eyes; approvals in dashboard+Slack; per-run audit chains; cost metering + agent/workflow rollups. 10 design partners live. *Exit metric: 1M gated actions/week across partners.*
**Q2 — "Enforcement plane worth paying for."** Gate regional replicas + fail-posture matrix + published p99; capability tokens v2 (Ed25519, redemption); kill switch (agent/workflow/org); DLP on outbound args; injection L1–L3 fused into gate; TS SDK; CrewAI + Semantic Kernel adapters; Team/Business self-serve billing. *Exit: first 5 paid Business, 2 Enterprise pilots, gate p99 < 150ms at 1k rps sustained.*
**Q3 — "Governance tier."** Merkle anchoring (Confidential Ledger) + evidence export v1; Health & Security Scores GA; policy simulation (what-if replay); Time-Travel strict mode; SSO/SCIM + RBAC matrix; BYOK; Foundry adapter + Azure Marketplace listing; SOC2 Type I done. *Exit: 3 Enterprise logos ≥$60k, NRR cohort ≥115%.*
**Q4 — "Category artifacts."** Blast Radius Simulation GA; Time-Travel judge-rerun + policy what-if; async deep detectors (session correlation, fleet campaign signatures); cost recommendations GA; Tier 3 private data plane (first regulated logo); EU AI Act deployer pack; SOC2 Type II underway. *Exit: $2M ARR run-rate, 2 public case studies, first AI-Act-driven deal.*

## 6. The $10M ARR arithmetic

Target: $10M ARR exiting Year 2 (Month 24). Mix:

| Segment | ACV (avg) | Logos | ARR | What the ACV assumes |
|---|---|---|---|---|
| Enterprise Governance (regulated, Tier 3-ish) | $180k | 18 | $3.24M | platform $36k + ~400 agents × $300 + events + evidence/residency uplift |
| Enterprise (standard) | $90k | 30 | $2.70M | platform + ~150 agents + events |
| Business (mid-market) | $30k | 90 | $2.70M | $2k base + ~20 paid agents + overage, grown by NRR through the year |
| Team (self-serve) | $2.4k | 600 | $1.44M | $99–$199/mo blended |
| **Total** | | **738** | **$10.1M** | |

Feasibility checks (the honest part):
- **Funnel:** 600 Team customers from ~6,000 activated free tenants (10% conversion — aggressive but normal for pain-killer devtools) from ~40k signups. Demands the content/community engine of §3 actually working — this is the #1 execution risk, ahead of any technology.
- **Sales capacity:** 48 enterprise logos over ~18 selling months ≈ 2.7/month ≈ 4–5 quota-carrying AEs by Month 18 (at 1 logo/AE/month with founder support early). Hiring plan, not heroics.
- **NRR contribution:** the table assumes in-year expansion is what carries Business from $24k entry to $30k avg — consistent with the 125%+ NRR mechanics in §2.2.
- **Feature gate to the money:** $5.9M of the $10.1M (the two Enterprise rows) is sellable **only** with the governance tier complete — SSO/SCIM, BYOK, Tier 2/3 tenancy, anchored evidence, scores, kill switch, 99.99% gate SLA, SOC2 II. That is why the roadmap (§5) front-loads enforcement and evidence over dashboard polish: **every quarter of governance-tier slip moves ~$1.5M of Year-2 ARR back a quarter.** The $4.2M Team+Business balance needs exactly: OTel ingestion, costs, gates v1, approvals, self-serve billing — all Q1–Q2 items.
- **Capital:** implies roughly $4.5–6M Year-2 opex (14 eng + 5 GTM + infra ~3–5% of revenue per 03 §11) — a Seed/A-funded plan, not a bootstrap.

Kill-criteria honesty (board-grade): if at Month 12 we have <$750k ARR or gate-attach (<30% of paying tenants using enforcement, not just tracing) — the enforcement thesis is failing and we are a worse LangFuse; revisit strategy per 02 §5 rather than spend Year 2 proving it harder.

## 7. Beyond $10M (the shape of $100M)
Per-decision trust economy: insurers underwriting off Security Scores (data partnership revenue); the registry as the enterprise system-of-record for autonomous actors (Okta-of-agents platform fees); marketplace of certified policies and detectors (take rate); OEM gates inside agent-product vendors (usage royalties). Each is a separate memo; all of them require winning the same two assets first — **the execution-path position and the evidence archive** — which is what Years 1–2 are for.
