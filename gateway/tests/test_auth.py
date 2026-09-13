"""Tests for the gateway's local API authentication.

The gateway previously served camera credentials, live video and pairing
control to anyone who could reach the port. These assert the lockdown holds:
requests without the key are rejected, the key is accepted through each
supported channel, and camera payloads no longer carry secrets.
"""
from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
SERVICE_DIR = ROOT / "gateway" / "service"

from gateway.service import auth  # noqa: E402  (conftest sets up the package)


def _load_real_module(name: str, filename: str):
    """Import a service module directly, bypassing conftest's stubs.

    Loaded under a `gateway.service.*` name so its relative imports (`.config`)
    still resolve against the real package.
    """
    qualified = f"gateway.service.{name}"
    spec = importlib.util.spec_from_file_location(qualified, SERVICE_DIR / filename)
    module = importlib.util.module_from_spec(spec)
    module.__package__ = "gateway.service"
    sys.modules[qualified] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def api_key(tmp_path, monkeypatch):
    monkeypatch.setattr(auth, "API_KEY_FILE", tmp_path / "api_key")
    monkeypatch.delenv("AYONIX_GATEWAY_API_KEY", raising=False)
    auth.reset_cache()
    key = auth.get_api_key()
    yield key
    auth.reset_cache()


@pytest.fixture
def client(api_key):
    app = FastAPI(dependencies=[Depends(auth.require_api_key)])

    @app.get("/health")
    async def health():
        return {"status": "ok"}

    @app.get("/v1/cameras")
    async def cameras():
        return [{"id": "cam1"}]

    @app.post("/unpair")
    async def unpair():
        return {"ok": True}

    return TestClient(app)


# ── Key generation and storage ────────────────────────────────


def test_key_is_generated_and_persisted(tmp_path, monkeypatch):
    key_file = tmp_path / "api_key"
    monkeypatch.setattr(auth, "API_KEY_FILE", key_file)
    monkeypatch.delenv("AYONIX_GATEWAY_API_KEY", raising=False)
    auth.reset_cache()

    key = auth.get_api_key()
    assert key
    assert key_file.read_text().strip() == key

    # Stable across cache resets — a restart must not invalidate the UI's key.
    auth.reset_cache()
    assert auth.get_api_key() == key


def test_key_file_is_owner_only(tmp_path, monkeypatch):
    key_file = tmp_path / "api_key"
    monkeypatch.setattr(auth, "API_KEY_FILE", key_file)
    monkeypatch.delenv("AYONIX_GATEWAY_API_KEY", raising=False)
    auth.reset_cache()
    auth.get_api_key()

    if sys.platform != "win32":
        assert key_file.stat().st_mode & 0o077 == 0, "key file must not be group/world readable"


def test_env_var_overrides_the_key_file(tmp_path, monkeypatch):
    monkeypatch.setattr(auth, "API_KEY_FILE", tmp_path / "api_key")
    monkeypatch.setenv("AYONIX_GATEWAY_API_KEY", "pinned-by-config-management")
    auth.reset_cache()
    assert auth.get_api_key() == "pinned-by-config-management"


# ── Enforcement ───────────────────────────────────────────────


def test_request_without_a_key_is_rejected(client):
    assert client.get("/v1/cameras").status_code == 401


def test_mutating_request_without_a_key_is_rejected(client):
    # The one that let a stranger drop the gateway's tenant binding.
    assert client.post("/unpair").status_code == 401


def test_wrong_key_is_rejected(client):
    r = client.get("/v1/cameras", headers={"X-Ayonix-Token": "not-the-key"})
    assert r.status_code == 401


def test_health_stays_open_for_liveness_probes(client):
    assert client.get("/health").status_code == 200


@pytest.mark.parametrize(
    "make_request",
    [
        pytest.param(lambda c, k: c.get("/v1/cameras", headers={"X-Ayonix-Token": k}), id="x-ayonix-token"),
        pytest.param(lambda c, k: c.get("/v1/cameras", headers={"Authorization": f"Bearer {k}"}), id="bearer"),
        pytest.param(lambda c, k: c.get(f"/v1/cameras?token={k}"), id="query-param"),
    ],
)
def test_valid_key_is_accepted_on_every_channel(client, api_key, make_request):
    r = make_request(client, api_key)
    assert r.status_code == 200
    assert r.json() == [{"id": "cam1"}]


@pytest.mark.parametrize("junk", ["ünicode-key", "日本語", "🔑", "%00null"])
def test_non_ascii_query_token_is_rejected_cleanly(client, junk):
    """Must be 401, never 500.

    HTTP headers cannot carry non-ASCII, but the `?token=` parameter can — it
    arrives percent-encoded and Starlette hands it over as a str. Passing that
    to `hmac.compare_digest` as a str raises TypeError, so the comparison is
    done on bytes.
    """
    r = client.get("/v1/cameras", params={"token": junk})
    assert r.status_code == 401, f"expected 401, got {r.status_code}"


@pytest.mark.parametrize("junk", ["wrong-key", "x" * 5000, "Bearer "])
def test_junk_header_tokens_are_rejected(client, junk):
    assert client.get("/v1/cameras", headers={"X-Ayonix-Token": junk}).status_code == 401


def test_empty_token_is_rejected(client):
    assert client.get("/v1/cameras", headers={"X-Ayonix-Token": ""}).status_code == 401
    assert client.get("/v1/cameras?token=").status_code == 401


def test_bearer_prefix_is_case_insensitive(client, api_key):
    r = client.get("/v1/cameras", headers={"Authorization": f"bearer {api_key}"})
    assert r.status_code == 200


def test_error_body_does_not_echo_the_key(client, api_key):
    r = client.get("/v1/cameras", headers={"X-Ayonix-Token": "wrong"})
    assert api_key not in r.text


# ── Credential file permissions ───────────────────────────────

pytestmark_posix = pytest.mark.skipif(
    sys.platform == "win32", reason="POSIX permission bits are not meaningful on Windows"
)


@pytest.fixture
def cfg(tmp_path, monkeypatch):
    """The config module pointed at a throwaway config directory."""
    module = _load_real_module("config_real", "config.py")
    monkeypatch.setattr(module, "CONFIG_DIR", tmp_path / "gw")
    monkeypatch.setattr(module, "CONFIG_FILE", tmp_path / "gw" / "config.json")
    return module


@pytestmark_posix
def test_saved_config_is_owner_only(cfg):
    c = cfg.GatewayConfig(gateway_id="gw1", gateway_token="secret-bearer-token")
    c.save()

    assert cfg.CONFIG_FILE.stat().st_mode & 0o077 == 0, "config.json must not be group/world readable"
    assert cfg.CONFIG_DIR.stat().st_mode & 0o077 == 0, "config dir must not be group/world accessible"


@pytestmark_posix
def test_save_repairs_a_world_readable_config_from_an_older_version(cfg):
    cfg.CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    cfg.CONFIG_DIR.chmod(0o755)
    cfg.CONFIG_FILE.write_text("{}")
    cfg.CONFIG_FILE.chmod(0o644)

    cfg.GatewayConfig(gateway_id="gw1", gateway_token="secret").save()

    assert cfg.CONFIG_FILE.stat().st_mode & 0o077 == 0
    assert cfg.CONFIG_DIR.stat().st_mode & 0o077 == 0


def test_saved_config_still_round_trips(cfg):
    cfg.GatewayConfig(gateway_id="gw1", gateway_token="tok", tenant_name="Acme").save()
    loaded = cfg.GatewayConfig.load()
    assert loaded.gateway_id == "gw1"
    assert loaded.gateway_token == "tok"
    assert loaded.tenant_name == "Acme"


def test_clear_removes_the_token_and_still_restricts(cfg):
    c = cfg.GatewayConfig(gateway_id="gw1", gateway_token="tok")
    c.save()
    c.clear()
    assert cfg.GatewayConfig.load().gateway_token is None
    if sys.platform != "win32":
        assert cfg.CONFIG_FILE.stat().st_mode & 0o077 == 0


# ── Loopback detection (gates inlining the key into the served UI) ──


@pytest.mark.parametrize("host", ["127.0.0.1", "127.0.1.1", "::1", "localhost"])
def test_loopback_clients_are_recognised(host):
    assert auth.is_loopback_client({"client": (host, 51000)}) is True


@pytest.mark.parametrize("host", ["192.168.1.50", "10.0.0.7", "203.0.113.9", "testclient"])
def test_remote_clients_are_not_loopback(host):
    assert auth.is_loopback_client({"client": (host, 51000)}) is False


def test_missing_client_is_not_loopback():
    # Fail closed: an unknown peer must not receive the key.
    assert auth.is_loopback_client({}) is False
    assert auth.is_loopback_client({"client": None}) is False


def test_a_hostname_that_merely_starts_with_127_is_not_loopback():
    assert auth.is_loopback_client({"client": ("127.example.com", 80)}) is False


# ── Camera credential redaction ───────────────────────────────


@pytest.fixture(scope="module")
def registry():
    return _load_real_module("_real_camera_registry", "camera_registry.py")


def test_redact_removes_the_onvif_password(registry):
    out = registry.redact({"id": "c1", "onvif_password": "hunter2", "onvif_username": "admin"})
    assert out["onvif_password"] == "__stored__"
    assert "hunter2" not in str(out)
    # The username is not a secret and the UI displays it.
    assert out["onvif_username"] == "admin"


def test_redact_masks_credentials_embedded_in_the_rtsp_url(registry):
    out = registry.redact({"id": "c1", "rtsp_url": "rtsp://admin:hunter2@10.0.0.5:554/Streaming/1"})
    assert out["rtsp_url"] == "rtsp://***:***@10.0.0.5:554/Streaming/1"
    assert "hunter2" not in out["rtsp_url"]


def test_redact_masks_the_substream_url_too(registry):
    out = registry.redact({"id": "c1", "substream_url": "rtsp://u:p@10.0.0.5/sub"})
    assert out["substream_url"] == "rtsp://***:***@10.0.0.5/sub"


def test_redact_leaves_a_credential_free_url_alone(registry):
    url = "rtsp://10.0.0.5:554/Streaming/Channels/101"
    assert registry.redact({"rtsp_url": url})["rtsp_url"] == url


def test_redact_does_not_mistake_an_at_sign_in_the_path(registry):
    url = "rtsp://10.0.0.5:554/live/cam@1"
    assert registry.redact({"rtsp_url": url})["rtsp_url"] == url


def test_redact_reports_absent_passwords_as_none(registry):
    assert registry.redact({"id": "c1", "onvif_password": None})["onvif_password"] is None


def test_redact_handles_none(registry):
    assert registry.redact(None) is None


def test_redact_does_not_mutate_its_input(registry):
    original = {"id": "c1", "onvif_password": "hunter2"}
    registry.redact(original)
    assert original["onvif_password"] == "hunter2"
