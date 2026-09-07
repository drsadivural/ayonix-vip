"""API-key authentication for the inference server.

This service holds the offline biometric gallery. Before this module it was
served with no authentication at all and ``allow_origins=["*"]``: roughly forty
routes including ``/register``, ``/identify``, ``/api/persons`` (GET, POST,
PATCH, DELETE), camera management, MJPEG streams and a debug family exposing
raw frames were reachable by anything that could open a socket to the port.

The offline stack puts nginx in front of the server and proxies ``/api/`` and
``/ws/`` to it, so the key travels on the proxy hop and the browser never sees
or needs one. Direct callers must present it themselves.

Accepted as ``X-Ayonix-Token``, ``Authorization: Bearer <key>``, or a ``token``
query parameter — the last for WebSocket clients that cannot set headers when
they are not going through the proxy.
"""
from __future__ import annotations

import hmac
import logging
import os
import secrets
import stat
from pathlib import Path
from typing import Optional
from urllib.parse import parse_qs

from .config import settings

logger = logging.getLogger("ayonix.auth")

ENV_VAR = "AYONIX_API_KEY"

# Reachable without a key. Both spellings of the health probe are here because
# nginx only forwards /api/ and /ws/, so container healthchecks hitting the
# server directly use /health while the UI uses /api/health. Neither returns
# tenant data. CORS preflights are also exempt — they carry no credentials by
# definition and blocking them breaks the browser before the real request.
PUBLIC_PATHS = frozenset({"/health", "/api/health"})

_cached_key: Optional[str] = None


def _key_file() -> Path:
    """Sits beside the offline database, so it persists on the same volume."""
    return Path(settings.db_path).expanduser().resolve().parent / "api_key"


def _restrict(path: Path, mode: int) -> None:
    try:
        os.chmod(path, mode)
    except (OSError, NotImplementedError):  # pragma: no cover - platform dependent
        logger.debug("Could not set permissions on %s", path)


def get_api_key() -> str:
    """Return the configured key, generating and persisting one if unset.

    An explicit ``AYONIX_API_KEY`` always wins — that is how the offline
    compose stack keeps nginx and the server in agreement. The generated
    fallback exists so the server is never unauthenticated, but a deployment
    relying on it has to read the key out of the log or the key file to
    configure its proxy.
    """
    global _cached_key
    if _cached_key:
        return _cached_key

    env_key = os.environ.get(ENV_VAR, "").strip()
    if env_key:
        _cached_key = env_key
        return _cached_key

    key_file = _key_file()
    try:
        if key_file.exists():
            existing = key_file.read_text(encoding="utf-8").strip()
            if existing:
                _restrict(key_file, stat.S_IRUSR | stat.S_IWUSR)
                _cached_key = existing
                return _cached_key
    except OSError as exc:
        logger.warning("Could not read %s (%s) — generating a fresh key", key_file, exc)

    key = secrets.token_urlsafe(32)
    try:
        key_file.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(key_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, stat.S_IRUSR | stat.S_IWUSR)
        with os.fdopen(fd, "w") as fh:
            fh.write(key)
        _restrict(key_file, stat.S_IRUSR | stat.S_IWUSR)
        logger.warning(
            "%s is not set. Generated an API key and stored it at %s. "
            "Set %s on both this service and the UI proxy instead.",
            ENV_VAR, key_file, ENV_VAR,
        )
    except OSError as exc:
        # Fail closed: keep an in-memory key rather than serving unauthenticated.
        logger.error("Could not persist the API key to %s (%s) — using an in-memory key", key_file, exc)

    _cached_key = key
    return _cached_key


def reset_cache() -> None:
    """Drop the memoized key. Used by tests."""
    global _cached_key
    _cached_key = None


def _header(scope, name: bytes) -> Optional[str]:
    for key, value in scope.get("headers") or []:
        if key.lower() == name:
            return value.decode("latin-1")
    return None


def extract_token(scope) -> Optional[str]:
    token = _header(scope, b"x-ayonix-token")
    if token:
        return token.strip()

    authorization = _header(scope, b"authorization") or ""
    if authorization.lower().startswith("bearer "):
        return authorization[7:].strip()

    raw_query = scope.get("query_string") or b""
    if raw_query:
        values = parse_qs(raw_query.decode("latin-1")).get("token")
        if values and values[0]:
            return values[0].strip()

    return None


def is_authorized(scope) -> bool:
    """True when the request may proceed, either exempt or correctly keyed."""
    path = scope.get("path", "")
    if path in PUBLIC_PATHS:
        return True
    # Preflights never carry credentials; rejecting them breaks CORS entirely.
    if scope.get("type") == "http" and scope.get("method") == "OPTIONS":
        return True

    presented = extract_token(scope)
    if not presented:
        return False
    # Compared as bytes: hmac.compare_digest raises TypeError on non-ASCII str,
    # which a query-string token can carry, and that would surface as a 500
    # rather than a clean rejection.
    return hmac.compare_digest(presented.encode("utf-8"), get_api_key().encode("utf-8"))


class ApiKeyMiddleware:
    """Pure ASGI middleware so HTTP routes and WebSockets are both covered.

    A route dependency would not do: raising HTTPException from a WebSocket
    dependency is not how Starlette signals refusal, and the realtime
    recognition socket carries the same recognition data as the HTTP routes.
    """

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] not in ("http", "websocket") or is_authorized(scope):
            await self.app(scope, receive, send)
            return

        if scope["type"] == "websocket":
            # 1008 = policy violation.
            await send({"type": "websocket.close", "code": 1008})
            return

        body = (
            b'{"detail":"Missing or invalid API key. Present it as an X-Ayonix-Token '
            b'header, an Authorization: Bearer value, or a token query parameter."}'
        )
        await send({
            "type": "http.response.start",
            "status": 401,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode("latin-1")),
            ],
        })
        await send({"type": "http.response.body", "body": body})
