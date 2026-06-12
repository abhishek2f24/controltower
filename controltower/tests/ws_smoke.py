"""Manual smoke (not collected by pytest): POST /api/demo/replay must stream the full
APPFLOW choreography to a real WebSocket client. Run with the tower live on :8100.

    .venv/Scripts/python.exe tests/ws_smoke.py
"""
import asyncio
import json
import sys
import urllib.request

import websockets

BASE = "http://localhost:8100"


async def main():
    async with websockets.connect(BASE.replace("http", "ws") + "/ws/stream") as ws:
        with urllib.request.urlopen(urllib.request.Request(f"{BASE}/api/demo/replay", method="POST")) as r:
            body = json.loads(r.read())
        assert body["ok"] is True and len(body["run_ids"]) == 2, body
        replay_ids = set(body["run_ids"])
        print(f"replay started: {body['run_ids']}")
        finished, frames, seen = 0, 0, set()
        while finished < 2:
            ev = json.loads(await asyncio.wait_for(ws.recv(), timeout=30))
            assert isinstance(ev, dict) and {"event_id", "run_id", "ts", "type", "agent", "payload"} <= set(ev)
            if ev["run_id"] not in replay_ids:
                continue  # frames from other concurrent runs
            frames += 1
            seen.add(ev["type"])
            p = ev.get("payload", {})
            if ev["type"] == "gate_decision":
                print(f"  gate_decision {p.get('tool')} -> {p.get('decision')} (risk {p.get('risk_score')})")
            if ev["type"] == "incident":
                print(f"  incident {p.get('kind')}")
            if ev["type"] == "run_finished":
                finished += 1
                print(f"  run_finished {ev['run_id']} status={p.get('status')} confidence={p.get('confidence')}")
        print(f"OK: {frames} frames (one event JSON per message), types seen: {sorted(seen)}")

        for rid in body["run_ids"]:
            with urllib.request.urlopen(f"{BASE}/api/runs/{rid}") as r:
                h = json.loads(r.read())["run"]
            print(f"  {rid}: status={h['status']} cost=${h['cost_usd']} confidence={h['confidence']} "
                  f"risk_max={h['risk_max']}")
        with urllib.request.urlopen(f"{BASE}/api/metrics") as r:
            print(f"  fleet metrics: {json.loads(r.read())}")


if __name__ == "__main__":
    asyncio.run(main())
    sys.exit(0)
