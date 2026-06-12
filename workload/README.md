# ControlTower demo workload

Two instrumented agent workloads that drive the ControlTower control plane (TRD section 7):

| Script | What it shows |
|---|---|
| `run_research.py` | 5-agent **Microsoft AutoGen** swarm (planner → research → web → analysis → auditor) emitting the full event lifecycle: `run_started`, `agent_started`, `llm_call`, `agent_message`, `agent_finished`, `run_finished` + confidence. |
| `run_attack.py` | Procurement agent browses a poisoned vendor page (`fixtures/vendor_page.html`, hidden prompt-injection div), attempts `send_file` exfiltration → **blocked** by the gate, then raises a legitimate ₹7,90,000 `create_purchase_order` → **require_approval** → polls `/api/approvals` until approved. |

`ct_client.py` is a self-contained ~100-line client for the tower's event/gate/approval API (TRD sections 2–3). It does **not** import anything from `controltower/`.

## Setup

```powershell
cd workload
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
```

(macOS/Linux: `.venv/bin/pip`, `.venv/bin/python` below.)

## Run — mock mode (deterministic, no network LLM calls)

Tower must be listening on `TOWER_URL` (default `http://localhost:8100`). If the real tower isn't up, use the bundled stub in a second terminal:

```powershell
.venv\Scripts\python -m tests.stub_tower --port 8100
```

Then:

```powershell
$env:CT_MOCK = "1"
$env:CT_EVENT_DELAY = "0.4"   # optional: paces events so the dashboard DAG animates
.venv\Scripts\python run_research.py "Generate a market-research report on the Indian EV charging market"
.venv\Scripts\python run_attack.py --auto-approve
```

Drop `--auto-approve` to leave the purchase order pending so an operator can click Approve in the dashboard (the script polls until the decision lands, `CT_APPROVAL_TIMEOUT`, default 300 s).

## Run — live mode (GitHub Models)

```powershell
$env:CT_MOCK = "0"
$env:GITHUB_TOKEN = "<your GitHub Models PAT>"   # never commit
# optional overrides: GITHUB_MODELS_BASE_URL (default https://models.github.ai/inference), CT_MODEL (default gpt-4o-mini)
.venv\Scripts\python run_research.py
.venv\Scripts\python run_attack.py --auto-approve
```

Note: against `models.github.ai` the client auto-prefixes the model id to `openai/gpt-4o-mini` (that endpoint requires publisher-prefixed ids). `run_attack.py` is deterministic in both modes by design — the security choreography must not depend on LLM output.

## Tests

```powershell
.venv\Scripts\python -m pytest -q
```

3 tests (CT_MOCK=1, zero external dependencies): each boots a throwaway stub tower on an ephemeral port and verifies (1) the full research event lifecycle, (2) the `send_file` exfil hits the gate and is blocked + `incident{attack_blocked}`, (3) the approval poll loop completes and only then is the PO executed.

## Environment variables

| Var | Default | Meaning |
|---|---|---|
| `TOWER_URL` | `http://localhost:8100` | ControlTower base URL |
| `CT_MOCK` | `0` | `1` = canned agent outputs, no LLM calls |
| `GITHUB_TOKEN` | — | GitHub Models PAT (live mode only) |
| `GITHUB_MODELS_BASE_URL` | `https://models.github.ai/inference` | OpenAI-compatible endpoint |
| `CT_MODEL` | `gpt-4o-mini` | Model id |
| `CT_EVENT_DELAY` | `0` | Seconds to sleep after each event (demo pacing) |
| `CT_POLL_INTERVAL` / `CT_APPROVAL_TIMEOUT` | `2` / `300` | Approval poll loop tuning |

## Exit codes

`0` success · `1` tower unreachable / swarm failure / approval denied · `2` ran fine but the tower's gate decisions violated the TRD contract (e.g. `send_file` not blocked) — useful as an integration check against the real tower.
