"""HMAC capability tokens (TRD §3): `scope:tool:expiry_unix:sig`.

scope = agent name the capability is granted to. The signature is
HMAC-SHA256(secret, "scope:tool:expiry")[:32] — scope+time-bound, single tool.
"""
import hashlib
import hmac
import time

from . import config


def _sig(scope: str, tool: str, expiry: int, secret: str | None = None) -> str:
    secret = secret or config.hmac_secret()
    msg = f"{scope}:{tool}:{expiry}".encode("utf-8")
    return hmac.new(secret.encode("utf-8"), msg, hashlib.sha256).hexdigest()[:32]


def mint(scope: str, tool: str, ttl_s: int | None = None, secret: str | None = None) -> str:
    expiry = int(time.time()) + (ttl_s if ttl_s is not None else config.token_ttl_s())
    return f"{scope}:{tool}:{expiry}:{_sig(scope, tool, expiry, secret)}"


def verify(token: str, secret: str | None = None) -> tuple[bool, str]:
    """Returns (ok, reason). Checks structure, signature and expiry."""
    parts = token.split(":")
    if len(parts) != 4:
        return False, "malformed token (expected scope:tool:expiry:sig)"
    scope, tool, expiry_s, sig = parts
    try:
        expiry = int(expiry_s)
    except ValueError:
        return False, "malformed expiry"
    if not hmac.compare_digest(sig, _sig(scope, tool, expiry, secret)):
        return False, "bad signature"
    if expiry < int(time.time()):
        return False, "token expired"
    return True, f"valid capability for {scope}:{tool}"
