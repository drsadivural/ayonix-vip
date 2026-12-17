"""
Pairing from the command line — what the Windows setup wizard and the Linux
installer run to connect a gateway to frs.ayonix.com.

The cloud side is a real HTTP server on loopback speaking the same contract as
supabase/functions/gateway-api (see fake_cloud.py), so these exercise the
actual request the gateway sends, not a mock of the client.
"""
from __future__ import annotations

import json
import re
import stat
import sys
from pathlib import Path

import httpx
import pytest

from gateway.service import cli, pairing
from gateway.service.config import GatewayConfig
from gateway.tests.fake_cloud import VALID_CODE, VALID_KEY, FakeCloud

GATEWAY_DIR = Path(__file__).resolve().parents[1]


@pytest.fixture
def cloud():
    c = FakeCloud().start()
    yield c
    c.close()


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.delenv("CLOUD_API_BASE", raising=False)
    monkeypatch.delenv("AYONIX_GATEWAY_HOME", raising=False)
    # No gateway service in tests: point the liveness probe at a closed port.
    monkeypatch.setattr(cli, "SERVICE_PORT", 1)
    return tmp_path / "state"


def run(*args: str) -> int:
    return cli.main(list(args))


# ── pairing ──────────────────────────────────────────────────────────────

def test_pair_stores_credentials_and_reports_without_the_token(cloud, home, tmp_path, capsys):
    result_file = tmp_path / "result.json"
    code = run("pair", "--code", "abcd-2345", "--name", "Lobby PC", "--api", cloud.api_base,
               "--config-dir", str(home), "--result-file", str(result_file))
    assert code == 0

    sent = cloud.requests[0]["body"]
    assert sent["code"] == VALID_CODE          # typed with a dash, in lower case
    assert sent["name"] == "Lobby PC"
    assert sent["os"] and sent["version"]

    cfg = GatewayConfig.load(home)
    assert (cfg.gateway_id, cfg.gateway_token, cfg.tenant_name) == ("gw-123", "secret-token", "Acme Corp")
    assert cfg.cloud_api_base == cloud.api_base

    result = json.loads(result_file.read_text())
    assert result["ok"] is True and result["tenant_name"] == "Acme Corp"
    everything_printed = capsys.readouterr().out + result_file.read_text()
    assert "secret-token" not in everything_printed
    assert VALID_CODE not in (home / "config.json").read_text()


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX modes")
def test_saved_credentials_are_owner_only(cloud, home):
    assert run("pair", "--code", VALID_CODE, "--api", cloud.api_base, "--config-dir", str(home)) == 0
    assert stat.S_IMODE((home / "config.json").stat().st_mode) == 0o600
    assert stat.S_IMODE(home.stat().st_mode) == 0o700
    assert not list(home.glob(".config.json.*.tmp"))


def test_a_rejected_code_is_exit_2_and_changes_nothing(cloud, home, tmp_path):
    result_file = tmp_path / "result.json"
    code = run("pair", "--code", "ZZZZ9999", "--api", cloud.api_base,
               "--config-dir", str(home), "--result-file", str(result_file))
    assert code == 2
    assert json.loads(result_file.read_text())["error"] == "rejected"
    assert not GatewayConfig.load(home).is_paired


def test_a_used_code_is_rejected_the_second_time(cloud, home, tmp_path):
    assert run("pair", "--code", VALID_CODE, "--api", cloud.api_base, "--config-dir", str(home)) == 0
    other = tmp_path / "other"
    assert run("pair", "--code", VALID_CODE, "--api", cloud.api_base, "--config-dir", str(other)) == 2


def test_an_unreachable_cloud_is_exit_3(home, tmp_path):
    result_file = tmp_path / "result.json"
    code = run("pair", "--code", VALID_CODE, "--api", "http://127.0.0.1:1/functions/v1/gateway-api",
               "--config-dir", str(home), "--result-file", str(result_file))
    assert code == 3
    assert json.loads(result_file.read_text())["error"] == "unreachable"


def test_a_server_error_is_exit_1_with_the_reason(cloud, home, tmp_path, capsys):
    cloud.status_override = 500
    assert run("pair", "--code", VALID_CODE, "--api", cloud.api_base, "--config-dir", str(home)) == 1
    assert "HTTP 500" in capsys.readouterr().err


def test_already_paired_is_exit_4_unless_forced(cloud, home):
    GatewayConfig(gateway_id="old", gateway_token="old-token", tenant_name="Old Co").save(home)
    assert run("pair", "--code", VALID_CODE, "--api", cloud.api_base, "--config-dir", str(home)) == 4
    assert cloud.requests == []                 # the code is not spent
    assert GatewayConfig.load(home).gateway_id == "old"

    assert run("pair", "--code", VALID_CODE, "--api", cloud.api_base, "--config-dir", str(home), "--force") == 0
    assert GatewayConfig.load(home).gateway_id == "gw-123"


def test_plain_http_to_a_remote_host_is_refused_before_sending_the_code(home):
    assert run("pair", "--code", VALID_CODE, "--api", "http://example.com/x", "--config-dir", str(home)) == 1


def test_something_that_is_not_a_code_is_rejected_locally(cloud, home):
    assert run("pair", "--code", "!!", "--api", cloud.api_base, "--config-dir", str(home)) == 2
    assert cloud.requests == []


def test_the_default_name_is_the_hostname(cloud, home):
    assert run("pair", "--code", VALID_CODE, "--api", cloud.api_base, "--config-dir", str(home)) == 0
    assert cloud.requests[0]["body"]["name"].startswith("Gateway-")


def test_the_api_comes_from_the_environment_when_not_given(cloud, home, monkeypatch):
    monkeypatch.setenv("CLOUD_API_BASE", cloud.api_base)
    assert run("pair", "--code", VALID_CODE, "--config-dir", str(home)) == 0


# ── the console's Add NVR / AI box command ───────────────────────────────

def _a_real_certificate() -> bytes:
    import certifi  # httpx's own CA bundle: any one of its certificates will do

    text = Path(certifi.where()).read_text(encoding="ascii")
    start = text.index("-----BEGIN CERTIFICATE-----")
    end = text.index("-----END CERTIFICATE-----", start) + len("-----END CERTIFICATE-----")
    return (text[start:end] + "\n").encode("ascii")


PEM = _a_real_certificate()


def test_pair_with_a_connection_key_from_the_environment(cloud, home, monkeypatch, capsys):
    monkeypatch.setenv("AYX_KEY", VALID_KEY)
    assert run("pair", "--api", cloud.api_base, "--kind", "aibox", "--name", "Gate 3",
               "--config-dir", str(home)) == 0
    sent = cloud.requests[0]["body"]
    assert sent["key"] == VALID_KEY and "code" not in sent
    assert sent["kind"] == "aibox" and sent["name"] == "Gate 3"
    assert sent["platform"] and sent["hostname"]
    cfg = GatewayConfig.load(home)
    assert cfg.is_paired and cfg.kind == "aibox"
    printed = capsys.readouterr().out
    assert VALID_KEY not in printed and VALID_KEY not in (home / "config.json").read_text()
    assert "scan this device's network" in printed


def test_a_code_and_a_key_together_is_a_usage_error(cloud, home):
    assert run("pair", "--code", VALID_CODE, "--key", VALID_KEY, "--api", cloud.api_base,
               "--config-dir", str(home)) == 64
    assert cloud.requests == []


def test_something_that_is_not_a_key_is_rejected_locally(cloud, home):
    assert run("pair", "--key", "ayx_short", "--api", cloud.api_base, "--config-dir", str(home)) == 2
    assert cloud.requests == []


def test_the_server_certificate_is_kept_in_the_state_directory(cloud, home, tmp_path):
    ca = tmp_path / "downloaded-ca.crt"
    ca.write_bytes(PEM)
    assert run("pair", "--key", VALID_KEY, "--api", cloud.api_base, "--ca-file", str(ca),
               "--config-dir", str(home)) == 0
    cfg = GatewayConfig.load(home)
    assert cfg.ca_file == str(home / "server-ca.pem")
    assert (home / "server-ca.pem").read_bytes() == PEM
    assert cfg.http_verify() is cfg.http_verify()      # one context, reused by the clients
    assert not isinstance(cfg.http_verify(), bool)


def test_a_file_that_is_not_a_certificate_is_refused(cloud, home, tmp_path):
    bad = tmp_path / "ca.crt"
    bad.write_text("<html>login</html>")
    assert run("pair", "--key", VALID_KEY, "--api", cloud.api_base, "--ca-file", str(bad),
               "--config-dir", str(home)) == 1
    assert cloud.requests == []


def test_the_address_that_worked_is_kept_when_the_server_names_another_host(cloud, home):
    cloud.offered_base = "https://frs.internal.example/functions/v1/gateway-api"
    assert run("pair", "--key", VALID_KEY, "--api", cloud.api_base, "--config-dir", str(home)) == 0
    assert GatewayConfig.load(home).cloud_api_base == cloud.api_base


def test_engine_is_set_shown_and_removed(home, tmp_path, capsys):
    token = tmp_path / "engine.key"
    token.write_text("engine-secret\n")
    assert run("engine", "--url", "http://127.0.0.1:1/", "--token-file", str(token), "--config-dir", str(home)) == 0
    cfg = GatewayConfig.load(home)
    assert (cfg.engine_url, cfg.engine_token) == ("http://127.0.0.1:1", "engine-secret")
    assert "did not answer" in capsys.readouterr().out
    assert run("engine", "--config-dir", str(home), "--json") == 0
    shown = json.loads(capsys.readouterr().out)
    assert shown["engine_url"] == "http://127.0.0.1:1" and shown["has_token"] is True
    assert "engine-secret" not in json.dumps(shown)
    assert run("engine", "--off", "--config-dir", str(home)) == 0
    cfg = GatewayConfig.load(home)
    assert cfg.engine_url is None and cfg.engine_token is None


def test_engine_needs_an_http_address(home):
    assert run("engine", "--url", "127.0.0.1:8100", "--config-dir", str(home)) == 64


# ── unpair / status / usage ──────────────────────────────────────────────

def test_unpair_clears_the_credentials(cloud, home):
    assert run("pair", "--code", VALID_CODE, "--api", cloud.api_base, "--config-dir", str(home)) == 0
    assert run("unpair", "--config-dir", str(home)) == 0
    cfg = GatewayConfig.load(home)
    assert not cfg.is_paired and cfg.gateway_token is None


def test_status_reports_pairing_and_a_stopped_service(cloud, home, capsys):
    assert run("status", "--config-dir", str(home), "--json") == 0
    assert json.loads(capsys.readouterr().out)["paired"] is False
    assert run("pair", "--code", VALID_CODE, "--api", cloud.api_base, "--config-dir", str(home)) == 0
    capsys.readouterr()
    assert run("status", "--config-dir", str(home), "--json") == 0
    info = json.loads(capsys.readouterr().out)
    assert info["paired"] is True and info["tenant_name"] == "Acme Corp"
    assert info["service_running"] is False
    assert "gateway_token" not in info


def test_status_counts_the_cameras_the_server_gave_an_ai_box(cloud, home, monkeypatch, capsys):
    """An AI box's cameras come from the server: "Cameras: 0" (the gateway's
    own list) read as if it had none."""
    assert run("pair", "--key", VALID_KEY, "--api", cloud.api_base, "--config-dir", str(home), "--kind", "aibox") == 0
    capsys.readouterr()
    answers = {
        "/relay/status": {"control_ws": {"connected": True}},
        "/v1/cameras": [],
        "/edge/status": {"available": True, "cameras": [
            {"name": "Door", "role": "detection", "state": "running", "fps": 4.5},
            {"name": "Yard", "role": "recognition", "state": "error", "last_error": "could not open the stream"},
        ]},
    }
    monkeypatch.setattr(cli, "_service_health", lambda: {"version": "t"})
    monkeypatch.setattr(cli, "_api_key", lambda d: "k")
    monkeypatch.setattr(cli, "_local_get", lambda path, key: answers.get(path))
    assert run("status", "--config-dir", str(home)) == 0
    out = capsys.readouterr().out
    assert "Cameras:  2 from the server, 1 running" in out
    assert "Door: running, 4.5 fps (face detection)" in out
    assert "Yard: error: could not open the stream (recognition)" in out
    # None yet: say where they come from.
    answers["/edge/status"] = {"available": True, "cameras": []}
    assert run("status", "--config-dir", str(home)) == 0
    assert "Cameras:  none yet (add them in the console → Gateways)" in capsys.readouterr().out


def test_bad_usage_is_64_not_2(home):
    # argparse's own exit code is 2, which would read as "code rejected".
    assert run("pair", "--config-dir", str(home)) == 64
    assert run("frobnicate") == 64


def test_config_dir_follows_ayonix_gateway_home(monkeypatch, tmp_path):
    monkeypatch.setenv("AYONIX_GATEWAY_HOME", str(tmp_path / "lib"))
    assert cli.default_config_dir() == tmp_path / "lib"


# ── the pairing helper the local API shares ──────────────────────────────

def test_redeem_maps_responses_to_errors():
    def reply(status, payload):
        return httpx.MockTransport(lambda req: httpx.Response(status, json=payload))

    ok = pairing.redeem("https://api.test/x", VALID_CODE, transport=reply(200, {"gateway_id": "g", "gateway_token": "t"}))
    assert ok["gateway_id"] == "g"
    with pytest.raises(pairing.PairingRejected):
        pairing.redeem("https://api.test/x", VALID_CODE, transport=reply(401, {"error": "Invalid or expired pairing code"}))
    with pytest.raises(pairing.PairingError) as missing:
        pairing.redeem("https://api.test/x", VALID_CODE, transport=reply(200, {"gateway_id": "g"}))
    assert "credentials" in str(missing.value)


@pytest.mark.parametrize("typed", ["abcd2345", " ABCD-2345 ", "abcd 2345"])
def test_codes_are_normalized(typed):
    assert pairing.normalize_code(typed) == VALID_CODE


# ── the executable runs these while the service is up ────────────────────

def test_the_runtime_hook_and_the_entry_point_agree_on_the_commands():
    def commands(path):
        text = (GATEWAY_DIR / path).read_text(encoding="utf-8")
        return re.search(r"CLI_COMMANDS = \(([^)]*)\)", text).group(1)

    assert commands("service_entry.py") == commands("packaging/pyinstaller/runtime_hook_service_singleton.py")
    parser_commands = set(cli._parser()._subparsers._group_actions[0].choices)
    assert set(re.findall(r'"(\w+)"', commands("service_entry.py"))) == parser_commands


def test_cli_dispatch_comes_before_the_service_mutex():
    entry = (GATEWAY_DIR / "service_entry.py").read_text(encoding="utf-8")
    assert entry.index("_cli_main(sys.argv[1:])") < entry.index("_acquire_process_singleton_first_line()")
    hook = (GATEWAY_DIR / "packaging/pyinstaller/runtime_hook_service_singleton.py").read_text(encoding="utf-8")
    assert 'if sys.platform == "win32" and not _is_cli:' in hook


# ── the cloud session can be stopped and restarted cleanly ───────────────

async def test_stopping_the_cloud_client_cancels_its_loops(monkeypatch):
    import asyncio

    from gateway.service.cloud_client import CloudClient

    cfg = GatewayConfig(gateway_id="g", gateway_token="t")
    client = CloudClient(cfg)
    beats = []

    async def heartbeat():
        beats.append(1)

    monkeypatch.setattr(client, "heartbeat", heartbeat)
    monkeypatch.setattr(client, "pull_commands", lambda: asyncio.sleep(0, result=[]))

    async def handler(*_):
        return {}

    await client.start_background_loops(handler)
    first = list(client._tasks)
    await client.start_background_loops(handler)       # second start is a no-op
    assert client._tasks == first
    await asyncio.sleep(0.05)                          # let the loops reach their sleep
    assert beats
    client.stop()
    await asyncio.sleep(0)
    # A loop that is only told to stop would sleep on and wake later; it must end now.
    assert all(t.done() for t in first)
    await client.start_background_loops(handler)       # restart after unpair → pair
    assert len(client._tasks) == 3 and not set(client._tasks) & set(first)
    client.stop()
