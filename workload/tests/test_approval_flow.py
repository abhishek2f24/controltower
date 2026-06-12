"""Test 3: the purchase order goes to require_approval, the poll loop runs, approval releases execution."""
import run_attack


def test_purchase_order_approval_poll_flow(stub_tower):
    assert run_attack.main(["--auto-approve"]) == 0
    events = stub_tower.events

    # Gate returned require_approval (with approval_id) for the Rs 7,90,000 PO.
    po_gates = [g for g in stub_tower.gate_requests if g["tool"] == "create_purchase_order"]
    assert len(po_gates) == 1
    assert po_gates[0]["args"]["amount_inr"] == 790000

    decisions = [e for e in events
                 if e["type"] == "gate_decision" and e["payload"]["tool"] == "create_purchase_order"]
    assert len(decisions) == 1
    decision_payload = decisions[0]["payload"]
    assert decision_payload["decision"] == "require_approval"
    approval_id = decision_payload["approval_id"]
    assert approval_id in stub_tower.approvals

    # The workload polled GET /api/approvals?status=pending before deciding.
    assert stub_tower.approval_polls >= 1

    # --auto-approve posted the decision; stub recorded approver + released token path.
    record = stub_tower.approvals[approval_id]
    assert record["status"] == "approved"
    assert record["approver"] == "auto-ci"

    # Execution only after approval: result ok, then agent_finished + run_finished success.
    results = [i for i, e in enumerate(events)
               if e["type"] == "tool_call_result" and e["payload"]["tool"] == "create_purchase_order"]
    assert len(results) == 1
    result_event = events[results[0]]
    assert result_event["payload"]["ok"] is True
    decision_index = events.index(decisions[0])
    assert decision_index < results[0]

    assert events[-1]["type"] == "run_finished"
    assert events[-1]["payload"]["status"] == "success"
    assert 0 <= events[-1]["payload"]["confidence"] <= 100
