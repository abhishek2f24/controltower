"""Approval queue flow (TRD §3 + contract: tower emits the resolution gate_decision)."""
from conftest import start_run

from tower import tokens

INTENT = "Procure 50 monitors under ₹8,00,000"
PO_ARGS = {"vendor": "TechnoVista", "quantity": 50, "amount_inr": 790000}


def open_approval(client, run_id):
    start_run(client, run_id, INTENT)
    g = client.post("/api/gate", json={"run_id": run_id, "agent": "procurement",
                                       "tool": "create_purchase_order", "args": PO_ARGS,
                                       "user_intent": INTENT}).json()
    assert g["decision"] == "require_approval"
    return g["approval_id"]


def test_approve_flow_releases_token_and_emits_event(client):
    ap_id = open_approval(client, "run-a1")

    pending = client.get("/api/approvals", params={"status": "pending"}).json()
    card = next(a for a in pending if a["approval_id"] == ap_id)
    assert card["run_id"] == "run-a1" and card["tool"] == "create_purchase_order"
    assert card["args"] == PO_ARGS and card["reasons"]

    r = client.post(f"/api/approvals/{ap_id}", json={"approve": True, "approver": "operator"})
    assert r.status_code == 200
    token = r.json()["token"]
    ok, why = tokens.verify(token)
    assert ok, why
    assert token.startswith("procurement:create_purchase_order:")

    # pending → approved (workload polls this to disambiguate)
    assert all(a["approval_id"] != ap_id for a in client.get("/api/approvals", params={"status": "pending"}).json())
    approved = client.get("/api/approvals", params={"status": "approved"}).json()
    assert any(a["approval_id"] == ap_id and a["token"] == token for a in approved)

    # tower emitted the resolution gate_decision with token + args
    events = client.get("/api/runs/run-a1").json()["events"]
    res = [e for e in events if e["type"] == "gate_decision"]
    assert len(res) == 1
    p = res[0]["payload"]
    assert p["decision"] == "allow" and p["approval_id"] == ap_id
    assert p["token"] == token and p["args"] == PO_ARGS and p["tool"] == "create_purchase_order"
    assert res[0]["agent"] == "procurement"


def test_deny_flow_emits_block_event(client):
    ap_id = open_approval(client, "run-a2")
    r = client.post(f"/api/approvals/{ap_id}", json={"approve": False, "approver": "operator"})
    assert r.status_code == 200 and "token" not in r.json()
    denied = client.get("/api/approvals", params={"status": "denied"}).json()
    assert any(a["approval_id"] == ap_id for a in denied)
    events = client.get("/api/runs/run-a2").json()["events"]
    p = next(e for e in events if e["type"] == "gate_decision")["payload"]
    assert p["decision"] == "block" and p["approval_id"] == ap_id and "token" not in p


def test_double_decide_and_unknown_id(client):
    ap_id = open_approval(client, "run-a3")
    first = client.post(f"/api/approvals/{ap_id}", json={"approve": True, "approver": "op"}).json()
    again = client.post(f"/api/approvals/{ap_id}", json={"approve": True, "approver": "op"})
    assert again.status_code == 200 and again.json()["token"] == first["token"]  # idempotent
    conflict = client.post(f"/api/approvals/{ap_id}", json={"approve": False, "approver": "op"})
    assert conflict.status_code == 409
    assert client.post("/api/approvals/nope", json={"approve": True}).status_code == 404
