"""Budget kill-switch (TRD §4): cost over run_budget_usd → block + incident + killed."""
from conftest import make_event, start_run

INTENT = "Generate a market-research report"


def test_budget_exceeded_blocks_and_kills(client):
    start_run(client, "run-b1", INTENT)
    # $2.50 of spend against the $2.00 budget in policies/default.yaml
    client.post("/api/events", json=make_event(
        "run-b1", "llm_call", "planner",
        {"model": "gpt-4o-mini", "tokens_in": 10, "tokens_out": 10, "latency_ms": 5,
         "purpose": "expensive", "cost_usd": 2.5}))

    # tower fired the kill-switch incident and marked the run killed
    body = client.get("/api/runs/run-b1").json()
    incidents = [e for e in body["events"] if e["type"] == "incident"]
    assert any(e["payload"]["kind"] == "budget_exceeded" for e in incidents)
    assert body["run"]["status"] == "killed"

    # every further gate call blocks with budget_exceeded
    g = client.post("/api/gate", json={"run_id": "run-b1", "agent": "research", "tool": "web_search",
                                       "args": {"query": "x"}, "user_intent": INTENT}).json()
    assert g["decision"] == "block"
    assert any("budget_exceeded" in r for r in g["reasons"])


def test_budget_incident_fires_only_once(client):
    start_run(client, "run-b2", INTENT)
    for _ in range(3):
        client.post("/api/events", json=make_event(
            "run-b2", "llm_call", "planner",
            {"model": "gpt-4o-mini", "tokens_in": 1, "tokens_out": 1, "latency_ms": 1,
             "purpose": "expensive", "cost_usd": 1.5}))
    events = client.get("/api/runs/run-b2").json()["events"]
    kills = [e for e in events if e["type"] == "incident" and e["payload"]["kind"] == "budget_exceeded"]
    assert len(kills) == 1


def test_under_budget_run_is_not_killed(client):
    start_run(client, "run-b3", INTENT)
    client.post("/api/events", json=make_event(
        "run-b3", "llm_call", "planner",
        {"model": "gpt-4o-mini", "tokens_in": 10, "tokens_out": 10, "latency_ms": 5,
         "purpose": "cheap", "cost_usd": 0.3}))
    g = client.post("/api/gate", json={"run_id": "run-b3", "agent": "research", "tool": "web_search",
                                       "args": {"query": "x"}, "user_intent": INTENT}).json()
    assert g["decision"] == "allow"
    assert client.get("/api/runs/run-b3").json()["run"]["status"] == "running"
