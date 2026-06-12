# ControlTower — core control plane

_"Datadog watches. ControlTower governs."_ An event-sourced control plane that **observes**
(live event stream, cost metering, incidents, root-cause) and **governs** (policy gates,
HMAC capability tokens, human approvals, budget kill-switch, prompt-injection defense,
hash-chained audit) fleets of AI agents.

Built solo by **Abhishek Maurya** for the Microsoft Build AI hackathon (theme:
*AI-Powered Production Function: Reinventing Work*).

## Architecture

```
agents (AutoGen swarm, any SDK)            dashboard (Next.js)
   │  POST /api/events  POST /api/gate         │  WS /ws/stream + REST
   ▼                                           ▼
┌─────────────────────────── ControlTower (FastAPI :8100) ──────────────────────────┐
│  ingest ──► cost enricher ──► SQLite event store (hash-chained per run)           │
│                │                     │                                            │
│                ├─► incident detectors (loop, budget kill-switch)                  │
│                └─► WS fan-out (one event JSON per frame, all clients)             │
│                                                                                   │
│  gate pipeline (per tool call):                                                   │
│   1. policy engine (policies/default.yaml: allow/approval/deny + arg caps)        │
│   2. content-trust (injection_flag ingested this run → external-influenced)       │
│   3. intent-alignment judge (GitHub Models gpt-4o-mini; CT_MOCK heuristics)       │
│   4. risk = sensitivity×40 + content×30 + intent×30 → allow <30 ≤ approval <70 ≤ block │
│      budget exceeded → block. allow → HMAC token `scope:tool:expiry:sig`          │
│                                                                                   │
│  approvals queue ── operator decision ──► tower emits gate_decision (+token)      │
│  /explain root-cause judge · /scan injection scanner · /api/demo/replay fixture   │
└───────────────────────────────────────────────────────────────────────────────────┘
```

- **Event store**: every event is hash-chained per run (`hash = sha256(prev_hash +
  canonical_json)`), so `GET /api/runs/{id}/audit` proves the timeline wasn't tampered.
- **Gate contract**: `/api/gate` decides but the *calling agent* emits the
  `gate_decision` event; approval *resolutions* are emitted by the tower.
- **Cost meter**: `llm_call` events are enriched with `cost_usd` from a published
  price table (gpt-4o-mini $0.15/M in, $0.60/M out) unless the client supplies it;
  crossing `run_budget_usd` kills the run and blocks all further tool calls.
- **Demo replay**: `POST /api/demo/replay` streams the bundled attack-scenario fixture
  (`fixtures/demo_replay.json`) through the real store + WS with realistic pacing —
  the dashboard "Run demo" button works with the tower alone.

## Setup

```bash
cd controltower
python -m venv .venv && .venv\Scripts\activate     # Windows (use bin/activate on *nix)
pip install -r requirements.txt
copy .env.example .env                              # add your GitHub Models PAT
uvicorn tower.app:app --host 0.0.0.0 --port 8100
```

- `CT_MOCK=1` → fully deterministic (heuristic judges, no network). `CT_MOCK=0` → live
  LLM judging via GitHub Models.
- Tests: `pytest` (all green under CT_MOCK=1).
- Docker/Render: `docker build -t controltower . && docker run -p 8100:8100 controltower`
  (set `GITHUB_TOKEN`, persist `/data`).
- SDK: `sdk/controltower.py` — instrument any agent in ~5 lines (events, gate,
  approval polling, content scan, token parsing).

## API surface (TRD §3)

`POST /api/events` (single or `{events:[...]}`) · `WS /ws/stream` · `POST /api/gate` ·
`GET/POST /api/approvals[/{id}]` · `GET /api/runs[/{id}][/audit]` ·
`POST /api/runs/{id}/explain` · `GET /api/metrics` · `POST /api/scan` ·
`POST /api/demo/replay`

## Microsoft AI stack

- **GitHub Models** (`https://models.github.ai/inference`, model `openai/gpt-4o-mini`,
  auth `GITHUB_TOKEN`) powers all three judges: prompt-injection classification,
  intent-alignment scoring, and root-cause explanation — each with a deterministic
  heuristic fallback so the demo never depends on network availability.
- **Microsoft AutoGen** drives the 5-agent research swarm workload (`../workload/`).
- **GitHub Copilot** was used during development (see disclosure below).

## AI tools disclosure

This project was built with **GitHub Copilot** and **Claude Code** (Anthropic) as
AI pair-programming assistants. All architecture decisions, contracts (TRD.md) and
final code were reviewed by the team. LLM inference at runtime uses **GitHub Models**
(`openai/gpt-4o-mini`) exclusively.

## Security notes

- `.env` (GitHub PAT) is git-ignored and never logged; rotate the PAT after judging.
- Capability tokens are HMAC-SHA256 signed, scope+tool bound, 15-minute expiry.
- The tower never receives raw browsed content — only `content_sha256` + trust flags
  (clients scan content locally; `/api/scan` exposes the same scanner as a service).

## Live demo

- **Dashboard (start here):** https://dashboard-phi-ten-47.vercel.app — click **Run demo** to replay the full attack scenario
- **Tower API:** https://controltower-xtke.onrender.com (`/api/metrics`, `/api/runs`)
- Note: free-tier hosting — first request after idle can take ~60s to cold-start. The dashboard auto-falls back to a simulated feed if the tower is waking up; refresh after a minute for the LIVE badge.

