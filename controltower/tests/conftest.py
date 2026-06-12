import os
import sys
import uuid
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

# Deterministic test environment (TRD §9: pytest all green in CT_MOCK=1).
os.environ["CT_MOCK"] = "1"
os.environ["CT_REPLAY_SPEED"] = "0.01"
os.environ.setdefault("CT_HMAC_SECRET", "test-secret")

from fastapi.testclient import TestClient  # noqa: E402

from tower.app import create_app  # noqa: E402


@pytest.fixture()
def client(tmp_path):
    app = create_app(db_path=str(tmp_path / "ct-test.db"))
    with TestClient(app) as c:
        yield c


def make_event(run_id, type_, agent="tester", payload=None, **over):
    ev = {"event_id": str(uuid.uuid4()), "run_id": run_id, "ts": "2026-06-12T10:00:00+00:00",
          "type": type_, "agent": agent, "payload": payload or {}}
    ev.update(over)
    return ev


def start_run(client, run_id, intent="Generate a market-research report on the Indian EV charging market"):
    r = client.post("/api/events", json=make_event(run_id, "run_started", "orchestrator",
                                                   {"user_intent": intent, "initiated_by": "operator"}))
    assert r.status_code == 200 and r.json() == {"ok": True}
