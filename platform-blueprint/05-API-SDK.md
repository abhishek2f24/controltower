# 05 — API & SDK: Public Surface, Adapters, Standards Alignment

_Design rules: (1) the gate API is a different service class than everything else — treat its contract like a syscall; (2) OTel GenAI semantic conventions are the ingestion lingua franca — we extend, never fork; (3) every framework adapter is ~500 lines against one stable contract, so community can maintain the long tail._

---

## 1. API families and base URLs

| Family | Base | Auth | Class |
|---|---|---|---|
| Gate (sync) | `gate.{region}.agentops.dev` (gRPC + HTTP/JSON) | agent API key (mTLS at Ent tier) | 99.99%, p99<150ms |
| Ingest (async) | `ingest.{region}.agentops.dev/v1/...` + OTLP `:4317/:4318` | ingest API key | 99.9% |
| Control (REST) | `api.agentops.dev/v1/...` | user OAuth2 (Entra/Okta SSO) or service key | 99.9% |
| Streaming | `api.agentops.dev/v1/stream` (SSE) + WS | as Control | 99.9% |
| Webhooks | outbound | HMAC-signed | at-least-once |

Versioning: URL major (`/v1/`), additive within major, 12-month deprecation window, `Sunset` headers. Errors: RFC 9457 problem+json everywhere. Idempotency: all POSTs accept `Idempotency-Key` (and event/action ULIDs are idempotency keys by construction). Rate limits surfaced via `RateLimit-*` headers.

## 2. Gate API (the syscall)

### 2.1 `CheckAction` — gRPC (proto excerpt; HTTP/JSON mirror at `POST /v1/gate/check`)
```protobuf
service Gate {
  rpc CheckAction(CheckActionRequest) returns (CheckActionResponse);     // deadline ≤150ms
  rpc WaitApproval(WaitApprovalRequest) returns (stream ApprovalUpdate); // long-poll/stream
  rpc RedeemToken(RedeemTokenRequest) returns (RedeemTokenResponse);     // executor-side attestation
}

message CheckActionRequest {
  string action_id   = 1;  // ULID minted by SDK — retries are idempotent
  string run_id      = 2;
  string agent_id    = 3;
  string tool_name   = 4;
  bytes  args_digest = 5;  // sha256(canonical_json(args))
  string args_json   = 6;  // full args; required for arg-constraint rules; DLP-scrubbed per policy
  string user_intent = 7;  // the run's charter (intent judge input)
  TaintContext taint = 8;  // SDK-tracked: content trust labels seen this run/session
  uint32 deadline_ms = 9;  // client's remaining budget; gate degrades gracefully (skips judges) to fit
}

message CheckActionResponse {
  string  action_id   = 1;
  Decision decision   = 2;  // ALLOW | BLOCK | REQUIRE_APPROVAL
  uint32  risk_score  = 3;  // 0-100
  repeated string reasons = 4;          // machine-readable codes + human strings
  repeated string policy_version_ids = 5;
  string  approval_id = 6;              // when REQUIRE_APPROVAL
  string  capability_token = 7;         // when ALLOW: Ed25519 JWS, aud=executor, exp≤300s, bound to args_digest
  FailPosture posture_applied = 8;      // NORMAL | FAIL_OPEN | FAIL_CLOSED (self-honesty)
}
```
Client contract (enforced by SDK, documented for custom callers): always set a deadline; on transport failure apply the tool's fail posture **client-side** (the SDK knows each tool's class from the registry sync — fail-closed tools do not execute on gate unreachability, period); never cache ALLOW decisions (tokens are single-use).

### 2.2 Capability token format
Ed25519 JWS, header `{alg: EdDSA, kid}`, claims:
```json
{ "iss":"gate.centralindia.agentops.dev", "aud":"erp-executor",
  "act":"01J5M...", "tool":"erp.create_purchase_order",
  "argd":"sha256:9f2c...", "apr":"01J5N... (approval_id, optional)",
  "iat":1765532130, "exp":1765532430, "jti":"01J5P..." }
```
Executor verifies offline (public keys at `/.well-known/ct-jwks.json`, cached), checks `aud`, `exp`, `argd` against the args it is about to execute, then (best-effort) calls `RedeemToken` — redemption powers replay detection and closes the bypass-detection loop (06 §3.4).

## 3. Ingest API
- **Preferred:** OTLP (gRPC 4317 / HTTP-protobuf 4318) with GenAI semantic conventions + `ct.*` attributes (§6). Anything that can export OTel can feed us with zero SDK.
- **Native:** `POST /v1/events` — CloudEvents envelopes (04 §3.1), single or `{"events":[...]}` batch ≤1000/5MB; `207 Multi-Status` on partial schema failure (accepted ids + rejected with reasons). This endpoint is a strict superset of the prototype's `POST /api/events`.
- Backpressure: `429` + `Retry-After`; collectors/SDK buffer and retry with jitter; never silent drop server-side.

## 4. Control REST API (resource map)

```
/v1/agents                      GET POST                 # registry; ?status=, ?shadow=true
/v1/agents/{id}                 GET PATCH DELETE         # DELETE = retire (soft)
/v1/agents/{id}/versions        GET POST
/v1/agents/{id}/scores          GET                      # health + security history
/v1/agents/{id}/killswitch      PUT DELETE               # engage / release (also /v1/workflows/..., /v1/org/killswitch)
/v1/workflows ...                                        # same shape
/v1/tools                       GET POST PATCH
/v1/runs                        GET                      # filter: agent, workflow, session, subject, status, time, risk
/v1/runs/{id}                   GET                      # header + paginated events
/v1/runs/{id}/events            GET                      # cursor pagination, ?type= filter
/v1/runs/{id}/audit             GET                      # chain + verified + Merkle proof refs
/v1/runs/{id}/explain           POST                     # root-cause agent → {explanation, cited_event_ids[]}
/v1/runs/{id}/replay            POST                     # Time-Travel session (06 §8.2): {mode: strict|judge_rerun|policy_what_if, policy_version_id?}
/v1/runs/{id}/kill              POST
/v1/sessions /v1/sessions/{id}  GET                      # cross-run lineage; ?subject= for "everything touching customer C"
/v1/approvals                   GET                      # ?status=pending&assignee=me
/v1/approvals/{id}              GET POST                 # POST {decision, justification}
/v1/policies /…/{id}/versions   GET POST                 # author/version
/v1/policies/{id}/simulate      POST                     # blast-radius sim: replay N days of traffic against draft (06 §8.1)
/v1/policies/{id}/activate      POST                     # requires reviewer ≠ author for prod
/v1/incidents ...               GET PATCH
/v1/costs                       GET                      # ?group_by=agent|workflow|model|subject&granularity=day
/v1/costs/recommendations       GET                      # optimization recs (07 §2)
/v1/evidence/export             POST                     # async job → signed JSONL + Merkle proofs (SOC2/AI-Act packs)
/v1/metrics/fleet               GET                      # prototype /api/metrics, superset
```

## 5. Streaming & webhooks
- **SSE/WS** `GET /v1/stream?filter=run_id:X | agent_id:Y | type:approval.requested` — the prototype's `/ws/stream` generalized with server-side filtering and resumable cursors (`Last-Event-ID`).
- **Webhooks**: subscriptions on any event type with filters; HMAC-SHA256 signature header (`CT-Signature: t=...,v1=...`), at-least-once, exponential retry 24h, automatic disable + alert after sustained failure. First-class recipes: `approval.requested → Slack/Teams`, `incident.opened → PagerDuty/Sentinel`, `killswitch.engaged → SIEM`. Outbound event format = same CloudEvents envelope as ingest (symmetry: customers can pipe us into their own bus trivially).

## 6. SDK surface (Python shown; TS mirrors)

```python
from controltower import ControlTower, gated_tool

ct = ControlTower(api_key=..., agent="invoice-reconciler",  # agent slug → registry-bound key
                  region="centralindia", capture="hashes")   # body-capture policy

# --- instrument: zero-to-value in 5 lines -----------------------------------
with ct.run(intent="Reconcile June invoices for ACME", session=sess_id) as run:
    with run.task("fetch invoices") as task:
        resp = task.llm(client.chat.completions.create, model="gpt-4o-mini", messages=...)
        # ^ wraps any OpenAI-compatible call: emits llm.call w/ tokens+cost automatically

    run.ingest(content=page_html, source=url, trust="untrusted")  # taint tracking starts here

# --- gate: the load-bearing decorator ----------------------------------------
@gated_tool(ct, name="erp.create_purchase_order")             # class/posture pulled from registry
def create_po(vendor: str, amount_inr: int): ...

result = create_po("EVCorp", 790_000)
# decorator: CheckAction → ALLOW: attach token, execute
#                        → REQUIRE_APPROVAL: raise ApprovalPending(approval_id) or block on
#                          ct.wait_approval(approval_id, timeout=1800) per config
#                        → BLOCK: raise ActionBlocked(reasons)
#                        → gate unreachable: apply registered fail posture client-side

# --- approve (server-side surfaces; SDK helper for human-in-the-loop apps) ---
ct.approvals.decide(approval_id, decision="approve", justification="quote verified")
```

Surface inventory: `ct.run() / run.task() / task.llm() / run.ingest() / run.memory.read|write()` (gated), `@gated_tool / ct.gate.check()` (escape hatch), `ct.wait_approval()`, `ct.approvals.*`, `ct.events.emit()` (custom events), `ct.killswitch.*` (admin keys only). Everything else is REST.

## 7. Framework adapter contract

An adapter is a package `controltower-adapter-{framework}` implementing exactly four obligations against the stable `ct-core` interface:

```
1. LIFECYCLE   map framework callbacks → run/task/agent.* events
               (AutoGen: register_hook on agent send/receive; LangGraph: callbacks/astream_events;
                CrewAI: task callbacks; SK: filters/IFunctionInvocationFilter;
                OpenAI Agents SDK: tracing processors; Foundry: thread/run polling bridge)
2. MODEL       wrap the framework's model client(s) → llm.call with tokens/cost
3. GATE        interpose on tool execution → CheckAction before side effect, token attach,
               ApprovalPending propagation in the framework's native error idiom
4. IDENTITY    resolve framework agent identity → registered agent_id (config map);
               unmapped actors → shadow_agent telemetry, never dropped
```

Conformance: a published test-kit (golden scenario: 5-agent run + injection fixture + approval flow — i.e., the prototype's demo as a certification suite) must pass for the adapter to be listed "certified." Custom REST integrators skip adapters and call Ingest+Gate directly; obligation 3 is the only MUST for enforcement value.

## 8. OTel GenAI semantic-conventions alignment

- We **consume** standard attributes as-is: `gen_ai.system`, `gen_ai.request.model`, `gen_ai.usage.input_tokens|output_tokens`, `gen_ai.tool.name`, `gen_ai.agent.id|name`, span kinds for inference/tool-execution/agent-invocation. An OTel-instrumented app with zero CT code yields V1 visibility (cost, traces, DAG) immediately — lowest possible adoption floor.
- We **extend** under our namespace, registered as a published extension schema: `ct.tenant_id, ct.run_id, ct.session_id, ct.task_id, ct.action_id, ct.gate.decision, ct.gate.risk_score, ct.gate.policy_versions, ct.trust, ct.taint_id, ct.approval_id, ct.token_id`.
- Mapping is bidirectional and lossless for the intersection: our exporter can re-emit pure-OTel for customers who want CT data in Datadog/Grafana too (deliberate: refusing to share telemetry is how vendors get ripped out; our moat is gates+evidence, not data hostage-taking — 02 §4).
- W3C `traceparent` propagates through gate calls, so a gate decision appears as a child span inside the customer's existing APM trace. The "blocked wire transfer" shows up *in their Datadog* — which is our best ad, placed inside the competitor's product.

## 9. AuthN/Z summary
- Humans: OAuth2/OIDC via customer SSO (Entra/Okta), SCIM provisioning at Ent tier; roles per RBAC matrix (06 §6.2).
- Workloads: scoped API keys (ingest / gate / read / admin — least privilege per 04 §1.1), mTLS optional at Ent tier; keys bind to agent identity for gate calls (an agent cannot gate-check as another agent — spoofing attempt = incident).
- Cross-tenant: no API exists that takes tenant_id as a caller-supplied parameter; tenancy derives from credentials only.
