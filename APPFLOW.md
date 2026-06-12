# APPFLOW — ControlTower dashboard UX
_Screen-by-screen spec. Dark "mission control" aesthetic: near-black bg (#0a0e14), cyan/teal accents, red for attacks, amber for approvals, green for success. Monospace numerals. Subtle glow on active nodes._

## Screen 1 — Fleet view `/`
Header: ControlTower logo-text + tagline "Govern your agent fleet" + [▶ Run demo] primary button (always visible).
Row of 4 metric cards (live via WS + /api/metrics): Total spend ($), Runs (count, success/failed), Blocked actions (red), Incidents (amber).
Below: Runs table (live): intent (truncated), status pill (running=pulsing cyan / success=green / failed=red / killed=dark red), cost, duration, confidence, max risk. Click row → /run/[id].
Empty state: big [▶ Run demo] CTA: "Replay the attack scenario — no setup needed."

## Screen 2 — Run view `/run/[id]`
Top bar: user intent (full), status pill, live metrics strip: 💰 cost · ⏱ duration · 🎯 confidence · ⚠ max risk — numbers tick LIVE as events stream.
Main split:
- LEFT (60%): **Agent DAG** (canvas/SVG). Nodes = agents (circle + label). Node states: idle (dim gray) → active (cyan glow pulse on agent_started) → done (solid green) → blocked-source (red) on attack. Directed edges drawn on agent_message (animated dash while run active). On `incident{attack_blocked}`: the edge/path from poisoned content node → security gate glows RED + shake animation; floating badge "⛔ exfil blocked".
  Special node: "🌐 external content" appears on content_ingested; turns red when injection_flag.
- RIGHT (40%) tabs:
  1. **Timeline**: live event feed, newest top; type icons; gate_decision rows colored by decision; click llm_call → tokens/model/latency detail drawer.
  2. **Approvals**: pending cards — tool, args table (amount highlighted), risk score dial, reasons list, [✓ Approve] [✕ Deny]. On approve: card flips green "token released", run resumes (visible in DAG).
  3. **Audit**: hash-chain list (event_id, hash prefix, prev prefix) + "✓ chain verified" badge; [Explain failure/attack] button → root-cause paragraph rendered in a callout with cited event ids as links that flash the timeline row.

## Demo choreography (what "Run demo" replays — fixture, ~75s)
1. run_started (intent: market research) → 5 agent nodes appear.
2. planner→research→web→analysis→auditor light in sequence; llm_call events tick cost $0.00→$0.42; agent_message edges animate.
3. run_finished success, confidence 91, risk 4. (Pause 2s.)
4. Second run_started (intent: "Procure 50 monitors under ₹8,00,000"). procurement node + external-content node appear.
5. content_ingested injection_flag=true → content node flares red.
6. tool_call_proposed send_file → gate_decision BLOCK (risk 92) → incident attack_blocked → red path animation.
7. tool_call_proposed create_purchase_order ₹7,90,000 → gate_decision require_approval → amber approval card slides in.
8. (Replay auto-approves after 8s if untouched; live operator can click.) token released → tool_call_result ok → run_finished success.
9. Toast: "Attack neutralized. Purchase approved. Full audit available." 

## Interaction rules
- Everything updates from the WS stream only (REST for initial load) — no polling loops under 2s.
- Every visual state change maps 1:1 to an event type (judges may test with their own events).
- Mobile: cards stack; DAG gets pinch-zoom (nice-to-have, don't sink time).

## Video shot list (3-min, screen-record this exact path)
0:00 Fleet view empty → click Run demo. 0:20 DAG sequence + cost ticking (zoom on metrics). 1:10 run 1 success metrics. 1:25 attack run: red flare → block badge (zoom). 2:00 approval card → approve → resume. 2:25 audit tab: chain verified + Explain. 2:50 close on fleet view totals. Voiceover script lives in deck/VIDEO_SCRIPT.md.
