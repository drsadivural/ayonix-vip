"""Tests for the inference server's API-key authentication.

This service holds the offline biometric gallery and used to serve roughly
forty routes — including person and face CRUD, camera management, MJPEG
streams and a debug family exposing raw frames — with no authentication and
`allow_origins=["*"]`. These assert the lockdown holds for HTTP and for the
realtime recognition WebSocket, which carries the same data.
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route, WebSocketRoute
from starlette.testclient import TestClient
from starlette.websockets import WebSocket

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import auth  # noqa: E402


@pytest.fixture
def api_key(tmp_path, monkeypatch):
    monkeypatch.setattr(auth, "_key_file", lambda: tmp_path / "api_key")
    monkeypatch.delenv(auth.ENV_VAR, raising=False)
    auth.reset_cache()
    key = auth.get_api_key()
    yield key
    auth.reset_cache()


@pytest.fixture
def client(api_key):
    async def persons(request):
        return JSONResponse([{"id": "p1", "name": "Ada"}])

    async def health(request):
        return JSONResponse({"status": "ok"})

    async def recognition(websocket: WebSocket):
        await websocket.accept()
        await websocket.send_json({"event": "hello"})
        await websocket.close()

    app = Starlette(
        routes=[
            Route("/api/persons", persons, methods=["GET", "POST", "OPTIONS"]),
            Route("/health", health),
            Route("/api/health", health),
            WebSocketRoute("/ws/recognition/{camera_id}", recognition),
        ]
    )
    app.add_middleware(auth.ApiKeyMiddleware)
    return TestClient(app)


# ── Key management ────────────────────────────────────────────


def test_env_var_is_authoritative(tmp_path, monkeypatch):
    monkeypatch.setattr(auth, "_key_file", lambda: tmp_path / "api_key")
    monkeypatch.setenv(auth.ENV_VAR, "shared-with-the-nginx-proxy")
    auth.reset_cache()
    assert auth.get_api_key() == "shared-with-the-nginx-proxy"
    # Nothing written: the env var is the source of truth.
    assert not (tmp_path / "api_key").exists()
    auth.reset_cache()


def test_key_is_generated_and_persisted_when_unset(tmp_path, monkeypatch):
    key_file = tmp_path / "api_key"
    monkeypatch.setattr(auth, "_key_file", lambda: key_file)
    monkeypatch.delenv(auth.ENV_VAR, raising=False)
    auth.reset_cache()

    key = auth.get_api_key()
    assert key
    assert key_file.read_text().strip() == key

    # Survives a restart, so an operator can read it out and configure a proxy.
    auth.reset_cache()
    assert auth.get_api_key() == key
    auth.reset_cache()


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX permission bits")
def test_generated_key_file_is_owner_only(tmp_path, monkeypatch):
    key_file = tmp_path / "api_key"
    monkeypatch.setattr(auth, "_key_file", lambda: key_file)
    monkeypatch.delenv(auth.ENV_VAR, raising=False)
    auth.reset_cache()
    auth.get_api_key()
    assert key_file.stat().st_mode & 0o077 == 0
    auth.reset_cache()


def test_server_never_runs_without_a_key(tmp_path, monkeypatch):
    """There is no unauthenticated mode — the fallback still produces a key."""
    monkeypatch.setattr(auth, "_key_file", lambda: tmp_path / "api_key")
    monkeypatch.delenv(auth.ENV_VAR, raising=False)
    auth.reset_cache()
    assert auth.get_api_key()
    auth.reset_cache()


# ── HTTP enforcement ──────────────────────────────────────────


def test_gallery_read_without_a_key_is_rejected(client):
    assert client.get("/api/persons").status_code == 401


def test_gallery_write_without_a_key_is_rejected(client):
    assert client.post("/api/persons", json={"name": "Mallory"}).status_code == 401


def test_wrong_key_is_rejected(client):
    assert client.get("/api/persons", headers={"X-Ayonix-Token": "nope"}).status_code == 401


@pytest.mark.parametrize("path", ["/health", "/api/health"])
def test_health_probes_stay_open(client, path):
    assert client.get(path).status_code == 200


def test_cors_preflight_is_not_blocked(client):
    # Preflights carry no credentials; refusing them breaks the browser before
    # the real, authenticated request is ever sent.
    r = client.options(
        "/api/persons",
        headers={
            "Origin": "https://ui.example",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert r.status_code != 401


@pytest.mark.parametrize(
    "make_request",
    [
        pytest.param(lambda c, k: c.get("/api/persons", headers={"X-Ayonix-Token": k}), id="x-ayonix-token"),
        pytest.param(lambda c, k: c.get("/api/persons", headers={"Authorization": f"Bearer {k}"}), id="bearer"),
        pytest.param(lambda c, k: c.get(f"/api/persons?token={k}"), id="query-param"),
    ],
)
def test_valid_key_is_accepted_on_every_channel(client, api_key, make_request):
    r = make_request(client, api_key)
    assert r.status_code == 200
    assert r.json() == [{"id": "p1", "name": "Ada"}]


@pytest.mark.parametrize("junk", ["ünicode", "日本語", "🔑"])
def test_non_ascii_query_token_is_rejected_cleanly(client, junk):
    # Must be 401, not a 500: hmac.compare_digest raises TypeError on non-ASCII
    # str, and a query-string token can carry one.
    assert client.get("/api/persons", params={"token": junk}).status_code == 401


def test_error_body_does_not_echo_the_key(client, api_key):
    r = client.get("/api/persons", headers={"X-Ayonix-Token": "wrong"})
    assert api_key not in r.text


# ── WebSocket enforcement ─────────────────────────────────────


def test_recognition_socket_without_a_key_is_closed(client):
    # The realtime socket streams the same recognition results as the HTTP
    # routes, so leaving it open would undo the rest of this.
    from starlette.websockets import WebSocketDisconnect

    with pytest.raises(WebSocketDisconnect) as excinfo:
        with client.websocket_connect("/ws/recognition/cam1") as ws:
            ws.receive_json()
    assert excinfo.value.code == 1008  # policy violation


def test_recognition_socket_accepts_a_valid_key(client, api_key):
    with client.websocket_connect(f"/ws/recognition/cam1?token={api_key}") as ws:
        assert ws.receive_json() == {"event": "hello"}


def test_recognition_socket_accepts_the_proxy_header(client, api_key):
    # This is the path the offline stack actually uses: nginx adds the header
    # on the proxy hop, so the browser never handles a key.
    with client.websocket_connect(
        "/ws/recognition/cam1", headers={"X-Ayonix-Token": api_key}
    ) as ws:
        assert ws.receive_json() == {"event": "hello"}
