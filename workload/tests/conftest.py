import sys
from pathlib import Path

import pytest

WORKLOAD_DIR = Path(__file__).resolve().parents[1]
if str(WORKLOAD_DIR) not in sys.path:
    sys.path.insert(0, str(WORKLOAD_DIR))  # import ct_client / run_research / run_attack

from stub_tower import make_stub  # noqa: E402  (tests/ is on sys.path via pytest)


@pytest.fixture()
def stub_tower(monkeypatch):
    """Boot a fresh stub ControlTower on an ephemeral port; point the workload at it."""
    server, thread = make_stub(port=0)
    thread.start()
    port = server.server_address[1]
    monkeypatch.setenv("TOWER_URL", f"http://127.0.0.1:{port}")
    monkeypatch.setenv("CT_MOCK", "1")            # deterministic, no LLM/network
    monkeypatch.setenv("CT_EVENT_DELAY", "0")     # no demo pacing in tests
    monkeypatch.setenv("CT_POLL_INTERVAL", "0.02")
    monkeypatch.setenv("CT_APPROVAL_TIMEOUT", "10")
    monkeypatch.delenv("GITHUB_TOKEN", raising=False)  # prove no LLM cred is needed
    yield server.state
    server.shutdown()
    server.server_close()
