"""ControlTower configuration (TRD §1).

Env is read lazily so tests can flip CT_MOCK / CT_DB_PATH per test. The .env file
next to the package root is loaded once at import (GITHUB_TOKEN lives there and is
NEVER logged or echoed anywhere in this codebase).
"""
import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent  # controltower/

try:
    from dotenv import load_dotenv

    load_dotenv(BASE_DIR / ".env", override=False)
except ImportError:  # dotenv optional in CI
    pass


def env(key: str, default=None):
    return os.environ.get(key, default)


def is_mock() -> bool:
    """CT_MOCK=1 → deterministic heuristics, zero network calls (TRD §1)."""
    return env("CT_MOCK", "0") == "1"


def github_token():
    return env("GITHUB_TOKEN")


def models_base_url() -> str:
    return env("GITHUB_MODELS_BASE_URL", "https://models.github.ai/inference").rstrip("/")


def model_id() -> str:
    """GitHub Models requires publisher-prefixed ids (openai/gpt-4o-mini)."""
    m = env("CT_MODEL", "gpt-4o-mini")
    return m if "/" in m else f"openai/{m}"


def db_path() -> str:
    return env("CT_DB_PATH", str(BASE_DIR / "data" / "controltower.db"))


def policy_path() -> str:
    return env("CT_POLICY_PATH", str(BASE_DIR / "policies" / "default.yaml"))


def fixture_path() -> str:
    return env("CT_FIXTURE_PATH", str(BASE_DIR / "fixtures" / "demo_replay.json"))


def hmac_secret() -> str:
    # Dev default; set CT_HMAC_SECRET in production (Render env).
    return env("CT_HMAC_SECRET", "controltower-dev-secret-rotate-me")


def replay_speed() -> float:
    """Multiplier on fixture delays (1.0 = APPFLOW pacing; tests use ~0.01)."""
    try:
        return max(0.0, float(env("CT_REPLAY_SPEED", "1.0")))
    except ValueError:
        return 1.0


def token_ttl_s() -> int:
    return int(env("CT_TOKEN_TTL_S", "900"))
