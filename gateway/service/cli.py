"""
Command line for installers and headless machines: pair, status, unpair.

    AyonixGatewayService pair --code ABCD2345 [--name "Lobby"] [--api URL]
    AyonixGatewayService status [--json]
    AyonixGatewayService unpair

On Linux the installer puts `ayonix-gateway` on PATH, which runs this as the
service account against the service's own state directory. The Windows setup
wizard runs `pair` with --config-dir (the service account's profile) and
--result-file, since the frozen executable has no console to print to.

`pair` and `unpair` only rewrite config.json; the running service notices the
change within a few seconds and connects to (or disconnects from) the cloud on
its own — see `main._watch_config`. No restart is needed.

Exit codes: 0 done · 1 failed · 2 code rejected · 3 cloud unreachable ·
4 already paired · 64 usage error.
"""

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx

from .config import (
    DEFAULT_CLOUD_API_BASE,
    FILE_MODE,
    SERVICE_PORT,
    VERSION,
    GatewayConfig,
    restrict_path,
)
from . import pairing

EXIT_OK = 0
EXIT_FAILED = 1
EXIT_ALREADY_PAIRED = 4
EXIT_USAGE = 64


def default_config_dir() -> Path:
    """The directory the installed service reads.

    AYONIX_GATEWAY_HOME if set (Linux installs). The frozen Windows build runs
    as LocalSystem, whose profile is not the administrator's who runs setup.
    """
    override = os.environ.get("AYONIX_GATEWAY_HOME", "").strip()
    if override:
        return Path(override)
    if sys.platform == "win32" and getattr(sys, "frozen", False):
        system_root = os.environ.get("SystemRoot", r"C:\Windows")
        return Path(system_root) / "System32" / "config" / "systemprofile" / ".ayonix-gateway"
    return Path.home() / ".ayonix-gateway"


def main(argv: Optional[List[str]] = None) -> int:
    parser = _parser()
    try:
        args = parser.parse_args(argv)
    except SystemExit as exc:  # argparse exits 2 on bad usage; keep 2 for "rejected"
        return EXIT_OK if exc.code == 0 else EXIT_USAGE
    config_dir = Path(args.config_dir) if args.config_dir else default_config_dir()
    out = _Output(args.result_file, getattr(args, "json", False))
    try:
        if args.command == "pair":
            return _pair(args, config_dir, out)
        if args.command == "unpair":
            return _unpair(config_dir, out)
        return _status(config_dir, out)
    except pairing.PairingError as exc:
        out.fail(exc.kind, str(exc))
        return exc.exit_code
    except Exception as exc:  # pragma: no cover - last resort for the installer
        out.fail("failed", f"{type(exc).__name__}: {exc}{_unreadable_ca_hint()}")
        return EXIT_FAILED


def _parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--config-dir", help="state directory of the installed service")
    common.add_argument("--result-file", help="also write the outcome to this file as JSON")

    p = argparse.ArgumentParser(
        prog="ayonix-gateway",
        description="Ayonix Camera Gateway — connect this machine's cameras to frs.ayonix.com.",
    )
    sub = p.add_subparsers(dest="command", required=True)

    pp = sub.add_parser("pair", parents=[common], help="connect this gateway to your FRS account")
    pp.add_argument("--code", required=True, help="pairing code from frs.ayonix.com → Settings → Gateways")
    pp.add_argument("--name", default="", help="how this gateway is listed in the console (default: Gateway-<hostname>)")
    pp.add_argument("--api", default="", help=f"cloud API URL (default: {DEFAULT_CLOUD_API_BASE})")
    pp.add_argument("--force", action="store_true", help="replace an existing pairing")

    ps = sub.add_parser("status", parents=[common], help="show pairing, service and camera state")
    ps.add_argument("--json", action="store_true", help="print machine-readable JSON")

    sub.add_parser("unpair", parents=[common], help="disconnect this gateway from its FRS account")
    return p


def _pair(args, config_dir: Path, out: "_Output") -> int:
    cfg = GatewayConfig.load(config_dir)
    if cfg.is_paired and not args.force:
        out.fail(
            "already_paired",
            f"Already paired with {cfg.tenant_name} (gateway {cfg.gateway_id}). "
            "Run `unpair` first, or pass --force to replace it.",
        )
        return EXIT_ALREADY_PAIRED

    api_base = args.api or os.environ.get("CLOUD_API_BASE") or cfg.cloud_api_base or DEFAULT_CLOUD_API_BASE
    api_base = pairing.check_api_base(api_base)
    result = pairing.redeem(api_base, args.code, args.name)
    pairing.apply(cfg, result, api_base)
    cfg.save(config_dir)

    if _service_health() is None:
        follow = "The gateway service is not running yet; it connects as soon as it starts."
    else:
        follow = "The running service connects within a few seconds."
    out.ok(
        f"Paired with {cfg.tenant_name} (gateway {cfg.gateway_id}).\n"
        f"{follow} Next, in frs.ayonix.com → Cameras, use Auto Scan to find the cameras "
        "this gateway can reach and add them; live view then streams through the gateway.",
        gateway_id=cfg.gateway_id,
        tenant_name=cfg.tenant_name,
        cloud_api_base=cfg.cloud_api_base,
    )
    return EXIT_OK


def _unpair(config_dir: Path, out: "_Output") -> int:
    cfg = GatewayConfig.load(config_dir)
    if not cfg.is_paired:
        out.ok("This gateway is not paired.", paired=False)
        return EXIT_OK
    tenant, gid = cfg.tenant_name, cfg.gateway_id
    cfg.clear(config_dir)
    out.ok(
        f"Unpaired from {tenant}. Revoke gateway {gid} in frs.ayonix.com → Settings → Gateways "
        "so its token can no longer be used.",
        paired=False,
    )
    return EXIT_OK


def _status(config_dir: Path, out: "_Output") -> int:
    cfg = GatewayConfig.load(config_dir)
    health = _service_health()
    info: Dict[str, Any] = {
        "version": VERSION,
        "config_dir": str(config_dir),
        "paired": cfg.is_paired,
        "tenant_name": cfg.tenant_name,
        "gateway_id": cfg.gateway_id,
        "cloud_api_base": cfg.cloud_api_base,
        "service_running": health is not None,
        "service_version": (health or {}).get("version"),
    }
    key = _api_key(config_dir)
    if health is not None and key:
        relay = _local_get("/relay/status", key)
        cameras = _local_get("/v1/cameras", key)
        if isinstance(relay, dict):
            info["relay_connected"] = bool((relay.get("control_ws") or {}).get("connected"))
        if isinstance(cameras, list):
            info["cameras"] = len(cameras)
        elif isinstance(cameras, dict) and isinstance(cameras.get("cameras"), list):
            info["cameras"] = len(cameras["cameras"])

    lines = [f"Ayonix Camera Gateway {VERSION}"]
    lines.append(
        f"Paired:   yes — {cfg.tenant_name} (gateway {cfg.gateway_id})" if cfg.is_paired
        else "Paired:   no — run: ayonix-gateway pair --code <code from frs.ayonix.com>"
    )
    lines.append(f"Service:  {'running ' + str(info['service_version']) if health else 'not running'}")
    if "relay_connected" in info:
        lines.append(f"Cloud:    {'connected' if info['relay_connected'] else 'not connected'}")
    if "cameras" in info:
        lines.append(f"Cameras:  {info['cameras']}")
    out.ok("\n".join(lines), **info)
    return EXIT_OK


def _unreadable_ca_hint() -> str:
    """A custom CA bundle the service account cannot read fails every HTTPS
    client with a bare PermissionError; name it. (`sudo` keeps the caller's
    SSL_CERT_FILE while `ayonix-gateway` runs as the service account.)"""
    for var in ("SSL_CERT_FILE", "REQUESTS_CA_BUNDLE"):
        path = os.environ.get(var)
        if path and not os.access(path, os.R_OK):
            return f" — {var}={path} is not readable by this account; make it readable or unset it"
    return ""


def _service_health() -> Optional[Dict[str, Any]]:
    try:
        resp = httpx.get(f"http://127.0.0.1:{SERVICE_PORT}/health", timeout=2.0)
        return resp.json() if resp.status_code == 200 else None
    except (httpx.HTTPError, ValueError):
        return None


def _api_key(config_dir: Path) -> Optional[str]:
    env_key = os.environ.get("AYONIX_GATEWAY_API_KEY", "").strip()
    if env_key:
        return env_key
    try:
        return (config_dir / "api_key").read_text(encoding="utf-8").strip() or None
    except OSError:
        return None


def _local_get(path: str, key: str) -> Any:
    try:
        resp = httpx.get(
            f"http://127.0.0.1:{SERVICE_PORT}{path}", headers={"X-Ayonix-Token": key}, timeout=3.0
        )
        return resp.json() if resp.status_code == 200 else None
    except (httpx.HTTPError, ValueError):
        return None


class _Output:
    """Prints for people, and mirrors the outcome as JSON for the installer."""

    def __init__(self, result_file: Optional[str], as_json: bool):
        self.result_file = result_file
        self.as_json = as_json

    def ok(self, message: str, **data: Any) -> None:
        self._emit({"ok": True, "message": message, **data}, message, sys.stdout)

    def fail(self, kind: str, message: str) -> None:
        self._emit({"ok": False, "error": kind, "message": message}, f"Error: {message}", sys.stderr)

    def _emit(self, payload: Dict[str, Any], text: str, stream) -> None:
        if self.result_file:
            try:
                path = Path(self.result_file)
                path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
                restrict_path(path, FILE_MODE)
            except OSError:
                pass
        # The frozen Windows executable is windowed: no stdout/stderr. Write
        # to the console of whoever started it instead (cmd, PowerShell).
        if stream is None:
            if os.name == "nt":
                try:
                    from build_info import _write_parent_console
                    _write_parent_console(json.dumps(payload, indent=2) if self.as_json else text)
                except Exception:
                    pass
            return
        try:
            print(json.dumps(payload, indent=2) if self.as_json else text, file=stream)
        except (OSError, ValueError):
            pass
