"""
Command line for installers and headless machines: pair, status, unpair, engine.

    AyonixGatewayService pair --code ABCD2345 [--name "Lobby"] [--api URL]
    AyonixGatewayService pair --key ayx_… --api URL [--kind aibox] [--ca-file server-ca.pem]
    AyonixGatewayService status [--json]
    AyonixGatewayService unpair
    AyonixGatewayService engine [--url http://127.0.0.1:8100 [--token-file F] | --off]

`--key` is the connection key of the console's Gateways → Add NVR / AI box
command; it can also come from the AYX_KEY environment variable, which other
accounts on the machine cannot read the way they can read a command line.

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
import shutil
import ssl
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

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
        if args.command == "engine":
            return _engine(args, config_dir, out)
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
    pp.add_argument("--code", default="", help="pairing code from frs.ayonix.com → Settings → Gateways")
    pp.add_argument("--key", default="", help="connection key from Gateways → Add NVR / AI box (or set AYX_KEY)")
    pp.add_argument("--name", default="", help="how this gateway is listed in the console (default: Gateway-<hostname>)")
    pp.add_argument("--api", default="", help=f"cloud API URL (default: {DEFAULT_CLOUD_API_BASE})")
    pp.add_argument("--kind", default="", choices=["", "gateway", "aibox", "nvr"],
                    help="what the console lists this device as (default: as the connection code says)")
    pp.add_argument("--ca-file", default="", help="the server's certificate authority, for a server with a self-signed certificate")
    pp.add_argument("--force", action="store_true", help="replace an existing pairing")

    pe = sub.add_parser("engine", parents=[common],
                        help="this device's own recognition engine, for the extraction and recognition roles")
    pe.add_argument("--url", default="", help="the engine's address, e.g. http://127.0.0.1:8100")
    pe.add_argument("--token-file", default="", help="file holding the engine's API key (or set AYONIX_ENGINE_TOKEN)")
    pe.add_argument("--off", action="store_true", help="forget the engine: every camera sends its faces to the server")
    pe.add_argument("--json", action="store_true", help="print machine-readable JSON")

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

    key = (args.key or os.environ.get("AYX_KEY", "")).strip()
    if bool(key) == bool(args.code.strip()):
        out.fail("usage", "Give either --code (a pairing code) or --key (a connection key), not both.")
        return EXIT_USAGE

    api_base = args.api or os.environ.get("CLOUD_API_BASE") or cfg.cloud_api_base or DEFAULT_CLOUD_API_BASE
    api_base = pairing.check_api_base(api_base)
    ca_file = _keep_ca_file(args.ca_file, config_dir) if args.ca_file else None
    verify = ssl.create_default_context(cafile=ca_file) if ca_file else True
    result = pairing.redeem(api_base, args.code or None, args.name, key=key or None,
                            kind=args.kind or None, verify=verify)
    pairing.apply(cfg, result, api_base)
    cfg.ca_file = ca_file
    cfg.save(config_dir)

    if _service_health() is None:
        follow = "The gateway service is not running yet; it connects as soon as it starts."
    else:
        follow = "The running service connects within a few seconds."
    if cfg.kind in ("aibox", "nvr"):
        nxt = ("Next, in the console's Gateways page, scan this device's network for cameras, "
               "add them and choose what it does with each one's faces.")
    else:
        nxt = ("Next, in frs.ayonix.com → Cameras, use Auto Scan to find the cameras "
               "this gateway can reach and add them; live view then streams through the gateway.")
    out.ok(
        f"Paired with {cfg.tenant_name} as \"{result.get('name') or cfg.gateway_id}\" (gateway {cfg.gateway_id}).\n"
        f"{follow} {nxt}",
        gateway_id=cfg.gateway_id,
        tenant_name=cfg.tenant_name,
        cloud_api_base=cfg.cloud_api_base,
        kind=cfg.kind,
    )
    return EXIT_OK


def _keep_ca_file(path: str, config_dir: Path) -> str:
    """Copy the server's CA into the state directory, where the service reads it."""
    src = Path(path)
    try:
        pem = src.read_bytes()
    except OSError as exc:
        raise pairing.PairingError(f"Could not read the server certificate {path}: {exc.strerror or exc}")
    try:
        if b"-----BEGIN CERTIFICATE-----" not in pem:
            raise ValueError("no PEM certificate in it")
        ssl.create_default_context(cadata=pem.decode("ascii"))
    except (ssl.SSLError, ValueError, UnicodeDecodeError) as exc:
        raise pairing.PairingError(f"{path} is not a certificate this machine can use ({exc})")
    config_dir.mkdir(parents=True, exist_ok=True)
    target = config_dir / "server-ca.pem"
    if src.resolve() != target.resolve():
        tmp = config_dir / ".server-ca.pem.tmp"
        tmp.write_bytes(pem)
        restrict_path(tmp, FILE_MODE)
        shutil.move(str(tmp), str(target))
    restrict_path(target, FILE_MODE)
    return str(target)


def _engine(args, config_dir: Path, out: "_Output") -> int:
    cfg = GatewayConfig.load(config_dir)
    if args.off:
        cfg.engine_url = None
        cfg.engine_token = None
        cfg.save(config_dir)
        out.ok("Engine removed: this device's cameras send their faces to the server.", engine_url=None)
        return EXIT_OK
    if not args.url:
        url = cfg.engine_url
        msg = f"Engine: {url}" if url else "Engine: none — every camera sends its faces to the server."
        out.ok(msg, engine_url=url, has_token=bool(cfg.engine_token))
        return EXIT_OK
    url = args.url.strip().rstrip("/")
    if not url.startswith(("http://", "https://")):
        out.fail("usage", "The engine address starts with http:// or https://")
        return EXIT_USAGE
    token = os.environ.get("AYONIX_ENGINE_TOKEN", "").strip()
    if args.token_file:
        try:
            token = Path(args.token_file).read_text(encoding="utf-8").strip()
        except OSError as exc:
            out.fail("failed", f"Could not read {args.token_file}: {exc.strerror or exc}")
            return EXIT_FAILED
    health = _engine_health(url, token)
    cfg.engine_url = url
    cfg.engine_token = token or None
    cfg.save(config_dir)
    rec = (health or {}).get("recognition") if isinstance(health, dict) else None
    if isinstance(rec, dict):
        state = f"{rec.get('engine') or 'engine'} {rec.get('id') or ''} — {rec.get('state')}".strip()
    elif health == 401:
        state = "it refused the key: give it with --token-file"
    else:
        state = "it did not answer yet; the service keeps trying"
    out.ok(f"Engine set to {url} ({state}).", engine_url=url)
    return EXIT_OK


def _engine_health(url: str, token: str) -> Any:
    try:
        resp = httpx.get(f"{url}/health", headers={"X-Ayonix-Token": token} if token else None, timeout=5.0)
    except httpx.HTTPError:
        return None
    if resp.status_code in (401, 403):
        return 401
    try:
        return resp.json() if resp.status_code == 200 else None
    except ValueError:
        return None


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
        "kind": cfg.kind,
        "engine_url": cfg.engine_url,
        "service_running": health is not None,
        "service_version": (health or {}).get("version"),
    }
    key = _api_key(config_dir)
    if health is not None and key:
        relay = _local_get("/relay/status", key)
        cameras = _local_get("/v1/cameras", key)
        edge = _local_get("/edge/status", key)
        if isinstance(relay, dict):
            info["relay_connected"] = bool((relay.get("control_ws") or {}).get("connected"))
        if isinstance(cameras, list):
            info["cameras"] = len(cameras)
        elif isinstance(cameras, dict) and isinstance(cameras.get("cameras"), list):
            info["cameras"] = len(cameras["cameras"])
        if isinstance(edge, dict) and isinstance(edge.get("cameras"), list):
            info["edge_cameras"] = [
                {k: c.get(k) for k in ("name", "role", "state", "fps", "last_error")}
                for c in edge["cameras"] if isinstance(c, dict)
            ]

    lines = [f"Ayonix Camera Gateway {VERSION}"]
    lines.append(
        f"Paired:   yes — {cfg.tenant_name} (gateway {cfg.gateway_id})" if cfg.is_paired
        else "Paired:   no — run: ayonix-gateway pair --code <code from frs.ayonix.com>"
    )
    lines.append(f"Service:  {'running ' + str(info['service_version']) if health else 'not running'}")
    if cfg.is_paired:
        lines.append(f"Server:   {urlparse(cfg.cloud_api_base or '').netloc or cfg.cloud_api_base}")
    if "relay_connected" in info:
        # The live view relay: the server's own (it says where with each
        # heartbeat), or the hosted service's.
        where = urlparse(cfg.relay_worker_url or "").netloc
        lines.append(f"Live view: {'connected' if info['relay_connected'] else 'not connected'}"
                     + (f" ({where})" if where else ""))
    lines += _camera_lines(info, cfg.kind)
    if cfg.engine_url:
        lines.append(f"Engine:   {cfg.engine_url}")
    out.ok("\n".join(lines), **info)
    return EXIT_OK


_ROLE_NAMES = {"detection": "face detection", "extraction": "feature extraction", "recognition": "recognition"}


def _camera_lines(info: Dict[str, Any], kind: Optional[str]) -> List[str]:
    """The cameras: those the server gave this device's face processing (an
    AI box's), each with how it runs, and those the gateway found itself."""
    edge = info.get("edge_cameras")
    found = info.get("cameras")
    if not edge:
        if found:
            return [f"Cameras:  {found} found on this network"]
        if kind in ("aibox", "nvr") or edge is not None:
            return ["Cameras:  none yet (add them in the console → Gateways)"]
        return [f"Cameras:  {found}"] if found is not None else []
    running = sum(1 for c in edge if c.get("state") == "running")
    head = f"Cameras:  {len(edge)} from the server, {running} running"
    if found:
        head += f"; {found} found on this network"
    lines = [head]
    for c in edge[:10]:
        how = c.get("state") or "waiting"
        if c.get("state") == "running" and c.get("fps"):
            how += f", {c['fps']} fps"
        elif c.get("state") == "error" and c.get("last_error"):
            how += f": {c['last_error']}"
        role = _ROLE_NAMES.get(c.get("role") or "", c.get("role") or "")
        lines.append(f"          {c.get('name') or 'camera'}: {how}" + (f" ({role})" if role else ""))
    if len(edge) > 10:
        lines.append(f"          and {len(edge) - 10} more")
    return lines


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
