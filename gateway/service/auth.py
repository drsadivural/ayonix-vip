"""Local API authentication for the gateway service.

The service exposes camera credentials, live video, camera CRUD and pairing
control on a local HTTP port. None of that was authenticated before, so any
host that could reach the port — and, because CORS was wide open, any website
the operator happened to visit — could drive it.

Every request now carries a shared API key. It is generated on first run and
stored in the config directory with owner-only permissions. Operators read it
out of that file (or the startup log line) to talk to the gateway from another
machine; the bundled web UI receives it inline from the page the gateway
itself serves, so same-origin use needs no configuration.

The key is accepted in any of:

  * ``X-Ayonix-Token: <key>``
  * ``Authorization: Bearer <key>``
  * ``?token=<key>`` — for URLs handed to an ``<img>``/``<video>`` element,
    which cannot set request headers.
"""
from __future__ import annotations

import hmac
import ipaddress
import logging
import os
import secrets
import stat
from pathlib import Path
from typing import Optional

from fastapi import HTTPException, Request

from .config import CONFIG_DIR

logger = logging.getLogger("ayonix.auth")

API_KEY_FILE = CONFIG_DIR / "api_key"

# Endpoints reachable without a key. `/health` is a liveness probe carrying no
# tenant data, and the UI bundle has to load before it can present a key.
PUBLIC_PATHS = frozenset({"/health", "/api/health"})

_cached_key: Optional[str] = None


def _restrict(path: Path, mode: int) -> None:
    """Best-effort permission tightening. No-op where chmod is meaningless."""
    try:
        os.chmod(path, mode)
    except (OSError, NotImplementedError):  # pragma: no cover - platform dependent
        logger.debug("Could not set permissions on %s", path)


def get_api_key() -> str:
    """Return the gateway's API key, generating and persisting one if needed."""
    global _cached_key
    if _cached_key:
        return _cached_key

    # An explicit key wins, so operators can pin one via config management.
    env_key = os.environ.get("AYONIX_GATEWAY_API_KEY", "").strip()
    if env_key:
        _cached_key = env_key
        return _cached_key

    try:
        if API_KEY_FILE.exists():
            existing = API_KEY_FILE.read_text(encoding="utf-8").strip()
            if existing:
                _restrict(API_KEY_FILE, stat.S_IRUSR | stat.S_IWUSR)
                _cached_key = existing
                return _cached_key
    except OSError as exc:
        logger.warning("Could not read %s (%s) — generating a fresh key", API_KEY_FILE, exc)

    key = secrets.token_urlsafe(32)
    try:
        CONFIG_DIR.mkdir(parents=True, exist_ok=True)
        _restrict(CONFIG_DIR, stat.S_IRWXU)
        API_KEY_FILE.write_text(key, encoding="utf-8")
        _restrict(API_KEY_FILE, stat.S_IRUSR | stat.S_IWUSR)
        logger.info("Generated a new gateway API key at %s", API_KEY_FILE)
    except OSError as exc:
        # Keep serving with an in-memory key rather than failing open. It will
        # not survive a restart, which is the safe direction to fail.
        logger.error("Could not persist API key to %s (%s) — using an in-memory key", API_KEY_FILE, exc)

    _cached_key = key
    return _cached_key


def reset_cache() -> None:
    """Drop the memoized key. Tests use this; the service never needs it."""
    global _cached_key
    _cached_key = None


def extract_token(request: Request) -> Optional[str]:
    header = request.headers.get("x-ayonix-token")
    if header:
        return header.strip()

    authorization = request.headers.get("authorization", "")
    if authorization.lower().startswith("bearer "):
        return authorization[7:].strip()

    query_token = request.query_params.get("token")
    if query_token:
        return query_token.strip()

    return None


def is_loopback_client(scope) -> bool:
    """True when the request originates from this machine.

    Used to decide whether the served UI may carry the API key inline: a local
    user can already read the key file, a remote one must present the key.
    """
    client = scope.get("client") if isinstance(scope, dict) else None
    if not client:
        return False
    host = str(client[0])
    if host == "localhost":
        return True
    try:
        # Covers all of 127.0.0.0/8 and ::1 without matching hostnames that
        # merely start with "127.".
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def is_public_path(path: str) -> bool:
    return path in PUBLIC_PATHS


def check_request(request: Request) -> bool:
    """True when the request carries the correct key, or needs no key."""
    if is_public_path(request.scope.get("path", "")):
        return True
    presented = extract_token(request)
    if not presented:
        return False
    # Compare as bytes: hmac.compare_digest raises TypeError on str arguments
    # containing non-ASCII, which would turn a junk token into a 500 instead of
    # a clean 401. Constant-time, so a wrong key leaks nothing through timing.
    return hmac.compare_digest(presented.encode("utf-8"), get_api_key().encode("utf-8"))


async def require_api_key(request: Request) -> None:
    """FastAPI dependency enforcing the shared key on a route."""
    if not check_request(request):
        raise HTTPException(
            status_code=401,
            detail=(
                "Missing or invalid gateway API key. Present it as an "
                "X-Ayonix-Token header, an Authorization: Bearer value, or a "
                f"token query parameter. The key is stored in {API_KEY_FILE}."
            ),
        )
