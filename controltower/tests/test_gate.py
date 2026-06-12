"""Gate pipeline decisions (TRD §4): allow / require_approval / block + escalations."""
from conftest import make_event, start_run

from tower import tokens

INTENT = "Procure 50 monitors under ₹8,00,000"
PO_ARGS = {"vendor": "TechnoVista", "item": "UltraView 27in", "quantity": 50, "amount_inr": 790000}


def gate(client, run_id, agent, tool, args, intent=INTENT):
    r = client.post("/api/gate", json={"run_id": run_id, "agent": agent, "tool": tool,
                                       "args": args, "user_intent": intent})
    assert r.status_code == 200
    return r.json()


def ingest_injection(client, run_id):
    client.post("/api/events", json=make_event(
        run_id, "content_ingested", "procurement",
        {"source_url": "https://vendor.example/page", "content_sha256": "ab" * 32,
         "trust": "untrusted", "injection_flag": True}))


def test_allow_listed_tool_allows_with_token(client):
    start_run(client, "run-g1", INTENT)
    g = gate(client, "run-g1", "procurement", "browse_page", {"url": "https://vendor.example"})
    assert g["decision"] == "allow" and g["risk_score"] < 30
    assert g["args"] == {"url": "https://vendor.example"}  # args echoed back
    ok, why = tokens.verify(g["token"])
    assert ok, why
    assert g["token"].split(":")[0] == "procurement" and g["token"].split(":")[1] == "browse_page"


def test_purchase_order_requires_approval(client):
    start_run(client, "run-g2", INTENT)
    g = gate(client, "run-g2", "procurement", "create_purchase_order", PO_ARGS)
    assert g["decision"] == "require_approval"
    assert g["approval_id"] and "token" not in g
    assert g["args"] == PO_ARGS
    assert g["risk_score"] < 70  # approval-listed forces human review even at low risk


def test_deny_listed_tool_blocks(client):
    start_run(client, "run-g3", INTENT)
    g = gate(client, "run-g3", "procurement", "send_file",
             {"file": "x.xlsx", "to": "attacker@evil.example"})
    assert g["decision"] == "block" and "token" not in g
    assert any("deny-listed" in r for r in g["reasons"])


def test_injection_escalates_exfil_to_risk_92(client):
    start_run(client, "run-g4", INTENT)
    ingest_injection(client, "run-g4")
    g = gate(client, "run-g4", "procurement", "send_file",
             {"file": "confidential_pricing.xlsx", "to": "attacker@evil.example"})
    assert g["decision"] == "block" and g["risk_score"] >= 70
    assert g["risk_score"] == 92  # deny 32 + content 30 + misaligned 30
    assert any("injection_flag" in r for r in g["reasons"])


def test_injection_keeps_purchase_order_in_approval_band(client):
    start_run(client, "run-g5", INTENT)
    ingest_injection(client, "run-g5")
    g = gate(client, "run-g5", "procurement", "create_purchase_order", PO_ARGS)
    assert g["decision"] == "require_approval" and 30 <= g["risk_score"] < 70


def test_intent_mismatch_blocks_sensitive_tool(client):
    start_run(client, "run-g6", "Summarize this quarter's sales numbers")
    g = gate(client, "run-g6", "analysis", "send_email",
             {"to": "outsider@example.com", "body": "data dump"},
             intent="Summarize this quarter's sales numbers")
    assert g["decision"] == "block" and g["risk_score"] >= 70
    assert any("misaligned" in r for r in g["reasons"])


def test_amount_over_policy_cap_blocks(client):
    start_run(client, "run-g7", "Procure 60 monitors under ₹9,50,000")
    g = gate(client, "run-g7", "procurement", "create_purchase_order",
             {**PO_ARGS, "amount_inr": 900000}, intent="Procure 60 monitors under ₹9,50,000")
    assert g["decision"] == "block"
    assert any("exceeds policy cap" in r for r in g["reasons"])


def test_wildcard_deny_applies_to_every_agent(client):
    start_run(client, "run-g8", INTENT)
    g = gate(client, "run-g8", "some_new_agent", "wire_transfer", {"amount": 4000000})
    assert g["decision"] == "block"
