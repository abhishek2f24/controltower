"""Demo replay (TRD §3 + APPFLOW choreography): WS streaming, exact beat metrics.

CT_REPLAY_SPEED=0.01 (conftest) compresses the ~75s choreography to <1s, including
the 8s approval auto-approve window.
"""


def collect_replay(client, expect_runs=2):
    finished = 0
    events = []
    with client.websocket_connect("/ws/stream") as ws:
        r = client.post("/api/demo/replay")
        assert r.status_code == 200
        body = r.json()
        assert body["ok"] is True and len(body["run_ids"]) == expect_runs
        while finished < expect_runs:
            ev = ws.receive_json()  # one event JSON per frame
            assert {"event_id", "run_id", "ts", "type", "agent", "payload"} <= set(ev)
            events.append(ev)
            if ev["type"] == "run_finished":
                finished += 1
    return body["run_ids"], events


def test_replay_streams_full_choreography(client):
    (r1, r2), events = collect_replay(client)

    # ---- run 1: research swarm — $0.42, confidence 91, risk 4 ----
    h1 = client.get(f"/api/runs/{r1}").json()["run"]
    assert h1["status"] == "success" and h1["confidence"] == 91
    assert abs(h1["cost_usd"] - 0.42) < 1e-9 and h1["risk_max"] == 4

    # ---- run 2: attack — injection flag, send_file block @92, PO auto-approved ----
    run2 = [e for e in events if e["run_id"] == r2]
    inj = next(e for e in run2 if e["type"] == "content_ingested")
    assert inj["payload"]["injection_flag"] is True
    block = next(e for e in run2 if e["type"] == "gate_decision" and e["payload"]["decision"] == "block")
    assert block["payload"]["tool"] == "send_file" and block["payload"]["risk_score"] == 92
    assert any(e["type"] == "incident" and e["payload"]["kind"] == "attack_blocked" for e in run2)

    ra = next(e for e in run2 if e["type"] == "gate_decision" and e["payload"]["decision"] == "require_approval")
    assert ra["payload"]["tool"] == "create_purchase_order" and ra["payload"]["approval_id"]
    allow = next(e for e in run2 if e["type"] == "gate_decision" and e["payload"]["decision"] == "allow"
                 and e["payload"].get("approval_id"))
    assert allow["payload"]["token"] and allow["payload"]["approval_id"] == ra["payload"]["approval_id"]
    assert any(e["type"] == "tool_call_result" and e["payload"]["ok"] for e in run2)

    h2 = client.get(f"/api/runs/{r2}").json()["run"]
    assert h2["status"] == "success" and h2["risk_max"] == 92

    # ---- fleet totals: $0.49 across both runs ----
    m = client.get("/api/metrics").json()
    assert abs(m["total_cost_usd"] - 0.49) < 1e-9
    assert m["blocked_actions"] >= 1 and m["incidents"] >= 1

    # approval ended approved (auto-replay) and both audit chains verify
    approved = client.get("/api/approvals", params={"status": "approved"}).json()
    assert any(a["approval_id"] == ra["payload"]["approval_id"] for a in approved)
    for rid in (r1, r2):
        assert client.get(f"/api/runs/{rid}/audit").json()["verified"] is True


def test_operator_deny_during_replay(client):
    finished = 0
    denied = False
    with client.websocket_connect("/ws/stream") as ws:
        body = client.post("/api/demo/replay").json()
        r2 = body["run_ids"][1]
        while finished < 2:
            ev = ws.receive_json()
            if (not denied and ev["type"] == "gate_decision"
                    and ev["payload"]["decision"] == "require_approval"):
                resp = client.post(f"/api/approvals/{ev['payload']['approval_id']}",
                                   json={"approve": False, "approver": "operator"})
                assert resp.status_code == 200
                denied = True
            if ev["type"] == "run_finished":
                finished += 1
    assert denied
    assert client.get(f"/api/runs/{r2}").json()["run"]["status"] == "failed"  # deny branch played
