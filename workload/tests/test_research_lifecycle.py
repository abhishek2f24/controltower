"""Test 1: the research swarm emits the full TRD section 2 event lifecycle."""
import uuid

import run_research

REQUIRED_KEYS = {"event_id", "run_id", "ts", "type", "agent", "payload"}
CHAIN = ["planner", "research", "web", "analysis", "auditor"]


def test_research_emits_full_event_lifecycle(stub_tower):
    assert run_research.main([]) == 0

    events = stub_tower.events
    assert events, "tower received no events"

    # Envelope: every event carries the section-2 keys, one run_id, unique uuid event_ids.
    for event in events:
        assert REQUIRED_KEYS <= set(event), f"missing envelope keys: {event}"
    assert len({e["run_id"] for e in events}) == 1
    event_ids = [e["event_id"] for e in events]
    assert len(set(event_ids)) == len(event_ids)
    for event_id in event_ids:
        uuid.UUID(event_id)

    # Lifecycle: run_started first, run_finished last with confidence 0-100.
    assert events[0]["type"] == "run_started"
    assert events[0]["payload"]["user_intent"] == run_research.DEFAULT_INTENT
    assert events[0]["payload"]["initiated_by"]
    final = events[-1]
    assert final["type"] == "run_finished"
    assert final["payload"]["status"] == "success"
    assert 0 <= final["payload"]["confidence"] <= 100

    # Each of the 5 agents: started -> llm_call -> finished, in that order.
    for agent in CHAIN:
        index_of = {}
        for event_type in ("agent_started", "llm_call", "agent_finished"):
            matches = [i for i, e in enumerate(events) if e["agent"] == agent and e["type"] == event_type]
            assert matches, f"{agent} never emitted {event_type}"
            index_of[event_type] = matches[0]
        assert index_of["agent_started"] < index_of["llm_call"] < index_of["agent_finished"]

    # llm_call events carry the metering payload (drives cost in the tower).
    for event in events:
        if event["type"] == "llm_call":
            payload = event["payload"]
            assert {"model", "tokens_in", "tokens_out", "latency_ms", "purpose"} <= set(payload)
            assert payload["tokens_in"] > 0 and payload["tokens_out"] > 0

    # agent_message edges form exactly the planner -> ... -> auditor pipeline (drives the DAG).
    edges = [(e["agent"], e["payload"]["to_agent"]) for e in events if e["type"] == "agent_message"]
    assert edges == list(zip(CHAIN, CHAIN[1:]))
