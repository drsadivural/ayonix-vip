"""
Ayonix Camera Gateway — Local FastAPI Service

Binds 127.0.0.1:17610 by default. Set AYONIX_GATEWAY_HOST=0.0.0.0 to expose it
to the LAN. Every route requires the gateway API key (see service/auth.py)
regardless of the bind address.
"""

import asyncio
import logging
import os
import subprocess
import sys
import traceback
import uuid
from contextlib import asynccontextmanager
from typing import Any, Dict

try:
    from build_info import emit_version_if_requested, identity_dict, identity_line
    if emit_version_if_requested(sys.argv, "AyonixGatewayService"):
        sys.exit(0)
except SystemExit:
    raise
except Exception:
    def identity_dict(executable: str = "AyonixGatewayService") -> dict[str, str]:
        return {"executable": executable, "build_identity": "unavailable"}

    def identity_line(executable: str = "AyonixGatewayService") -> str:
        return f"BUILD_IDENTITY executable={executable} unavailable=true"

from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from starlette.types import ASGIApp, Receive, Scope, Send
from pydantic import BaseModel

from .auth import API_KEY_FILE, get_api_key, is_loopback_client, require_api_key
from .url_guard import UnsafeUrlError, validate_rtsp_url
from .config import (
    GatewayConfig,
    is_loopback_host,
    SERVICE_HOST,
    SERVICE_PORT,
    SERVICE_TLS_PORT,
    SERVICE_TLS_ENABLED,
    VERSION,
    LOG_FILE,
    CONFIG_DIR,
    CONFIG_FILE,
    server_relay_url,
)
from .cloud_client import CloudClient
from .edge.engine_client import EngineClient
from . import pairing
from . import self_update
from . import remote_support
from . import onvif_handler, rtsp_handler, camera_registry
from . import windows_service_manager as wsm
from .discovery import engine as discovery_engine
from .nvr import enumerate_channels as nvr_enumerate_channels
from .streaming import router as streaming_router
from .relay import handle_stream_start, handle_stream_stop, start_control_loop
from .relay.control_ws import set_edge_preview, stop_control_loop


if sys.platform == "win32":
    wsm.install_runtime_service_creation_guard()
    if not wsm.acquire_singleton_mutex():
        try:
            CONFIG_DIR.mkdir(parents=True, exist_ok=True)
            with open(LOG_FILE, "a", encoding="utf-8") as f:
                f.write(
                    "duplicate instance blocked; Duplicate gateway runtime blocked; service.main exiting before "
                    "startup without workers, FFmpeg, ONVIF, or service registration.\n"
                )
        except Exception:
            pass
        sys.exit(0)

# ── Logging ──────────────────────────────────────────────────

CONFIG_DIR.mkdir(parents=True, exist_ok=True)
_log_handlers = [logging.FileHandler(LOG_FILE, encoding="utf-8")]
# Only add stdout handler if stdout is real (frozen --windowed builds set it to None)
if sys.stdout is not None:
    _log_handlers.append(logging.StreamHandler(sys.stdout))
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(name)s] %(levelname)s %(message)s",
    handlers=_log_handlers,
)
logger = logging.getLogger("ayonix.service")


def _ensure_windows_firewall_rules() -> None:
    """Best-effort LAN access rules for the gateway service.

    The installer creates these too, but runtime enforcement fixes machines whose
    active network profile is Public or whose rules were removed after install.

    Only meaningful when the service is actually bound to a routable address.
    On the default loopback bind there is nothing for an inbound rule to admit,
    so opening the port — previously with ``profile=any``, which includes the
    Public profile used on untrusted networks — would widen exposure for no
    functional gain.
    """
    if sys.platform != "win32":
        return
    if is_loopback_host(SERVICE_HOST):
        logger.info(
            "Bound to %s — skipping Windows Firewall rules (no inbound access needed)",
            SERVICE_HOST,
        )
        return
    rules = [
        ("Ayonix Camera Gateway HTTP 17610", "TCP", str(SERVICE_PORT)),
        ("Ayonix Camera Gateway HTTPS 17611", "TCP", str(SERVICE_TLS_PORT)),
        ("Ayonix Gateway WS-Discovery 3702", "UDP", "3702"),
    ]
    for name, protocol, port in rules:
        try:
            subprocess.run(
                ["netsh", "advfirewall", "firewall", "delete", "rule", f"name={name}"],
                check=False,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                [
                    "netsh",
                    "advfirewall",
                    "firewall",
                    "add",
                    "rule",
                    f"name={name}",
                    "dir=in",
                    "action=allow",
                    f"protocol={protocol}",
                    f"localport={port}",
                    # Private/domain networks only — never the Public profile.
                    "profile=private,domain",
                ],
                check=False,
                capture_output=True,
                text=True,
            )
        except Exception as exc:
            logger.warning(f"Unable to ensure Windows Firewall rule {name}: {exc}")

# Install-directory trace log (verbose, rotating). Idempotent if already
# initialized by service_entry.py.
try:
    from .install_logging import setup_install_dir_logging
    _install_log_path = setup_install_dir_logging()
    if _install_log_path is not None:
        logger.info(f"Install-dir trace log active: {_install_log_path}")
except Exception as _ilog_exc:
    logger.warning(f"Install-dir trace logging unavailable: {_ilog_exc}")

# ── State ────────────────────────────────────────────────────

config = GatewayConfig.load()
cloud = CloudClient(config)
# Face processing on this device (AI box): the cameras the server assigns it,
# each with its role (see edge/manager.py). Runs while paired.
engine = EngineClient(config)
try:
    from .edge.manager import EdgeManager
    from .edge.engine_local import LocalEngine
    from .edge.sysinfo import SystemMonitor

    # Without an engine set on the device, its own ArcFace, with the model
    # files the server offers (kept beside its pairing, in its state folder).
    _builtin_engine = LocalEngine(config, models_dir=CONFIG_DIR / "models" / "arcface")
    _sysmon = SystemMonitor(disk_path=str(CONFIG_DIR))
    edge = EdgeManager(config, request=cloud.request, engine_request=engine,
                       builtin_engine=_builtin_engine, system_monitor=_sysmon)
    _edge_missing = None
except ImportError as _edge_exc:  # an install without the edge packages (numpy, OpenCV)
    edge = None
    _edge_missing = f"face processing is not installed on this device ({_edge_exc.name or _edge_exc})"
    try:
        from .edge.sysinfo import SystemMonitor

        _sysmon = SystemMonitor(disk_path=str(CONFIG_DIR))
    except Exception:  # pragma: no cover - the standard library only
        _sysmon = None


def _device_status() -> Dict[str, Any]:
    """What the heartbeat adds: what this device can do and how its cameras run."""
    import platform as _platform

    out: Dict[str, Any] = {"hostname": _platform.node()[:200], "platform": _platform.system()}
    if edge is not None:
        out["capabilities"] = dict(edge.capabilities())
        out["stats"] = edge.stats()
    else:
        out["capabilities"] = {"agent": "ayonix-gateway", "roles": [], "detector": {"ok": False, "detail": _edge_missing}}
        if _sysmon is not None:
            try:
                out["stats"] = {"system": _sysmon.snapshot()}
            except Exception as exc:  # never let it stop the heartbeat
                logger.debug(f"System state unavailable: {exc}")
    # Whether the console's update button can update it, and how an update it
    # asked for is going (self_update.py).
    out["capabilities"]["self_update"] = self_update.supported()
    # What the console may ask of it (remote_support.py).
    out["capabilities"]["remote"] = list(remote_support.SUPPORTED)
    try:
        update = self_update.status()
    except Exception as exc:  # never let it stop the heartbeat
        logger.debug(f"Update state unavailable: {exc}")
        update = None
    if update is not None:
        out.setdefault("stats", {})
        if isinstance(out["stats"], dict):
            out["stats"]["update"] = update
    return out


cloud.status_provider = _device_status


def _on_heartbeat(reply: Dict[str, Any]) -> None:
    """The server's answer to a heartbeat: where its live view relay is.

    Devices paired before the server had one (or with the hosted service's
    Cloudflare relay as their default) move to it here, without pairing
    again; the control socket reconnects there.
    """
    url = server_relay_url(config.cloud_api_base, reply.get("relay_url"))
    if not url or url == config.relay_worker_url:
        return
    logger.info(f"Live view: the server's relay is at {url}")
    config.relay_worker_url = url
    try:
        config.save()
    except Exception as exc:  # it is asked again with the next heartbeat after a restart
        logger.warning(f"Could not save the relay's address: {exc}")
    if config.is_paired:
        stop_control_loop()
        start_control_loop(config)


cloud.on_heartbeat = _on_heartbeat
# Live view of a camera the server gave this device's face processing comes
# from there (edge/preview.py): it reads the camera already.
if edge is not None:
    set_edge_preview(edge.preview_source)

# In-flight local discovery jobs (for async polling from tray UI)
_discovery_jobs: Dict[str, Dict[str, Any]] = {}

# ── Command dispatch ─────────────────────────────────────────

COMMAND_HANDLERS = {
    "ONVIF_DISCOVER": None,  # wrapped below to auto-register + push
    "ONVIF_PROFILES": onvif_handler.get_profiles,
    "ONVIF_STREAM_URI": onvif_handler.get_stream_uri,
    "RTSP_TEST": rtsp_handler.test_rtsp,
    "SNAPSHOT": rtsp_handler.capture_snapshot,
}


async def _discover_and_register(params: Dict[str, Any]) -> Dict[str, Any]:
    """
    Run ONVIF discovery and return the raw device list.

    REGISTRY PROTECTION: Discovered devices are NEVER auto-registered or
    pushed to the cloud. The user must explicitly click "Add Camera" in
    the Auto-Scan results UI for a device to become a registered camera.
    """
    result = await onvif_handler.discover(params)
    if isinstance(result, dict):
        result["registered"] = 0
    return result


async def handle_command(command_type: str, params: Dict[str, Any]) -> Dict[str, Any]:
    if command_type == "ONVIF_DISCOVER":
        return await _discover_and_register(params)
    if command_type == "CAMERA_PROBE":
        # The console's camera check: a snapshot, the frame rate and bitrate.
        from .edge.probe import probe_camera

        return await probe_camera(params, edge)
    if command_type == "HYBRID_SCAN":
        return await _hybrid_scan(params)
    if command_type == "NVR_PROBE":
        # The console's NVR check: its channels over ONVIF, nothing added.
        from .nvr.probe import probe_nvr

        return await probe_nvr(params)
    if command_type == "NVR_ENUMERATE":
        return await _nvr_enumerate_cmd(params)
    if command_type == "NVR_ADD":
        return await _nvr_add_cmd(params)
    if command_type == "STREAM_START":
        return await handle_stream_start(params, config=config)
    if command_type == "STREAM_STOP":
        return await handle_stream_stop(params, config=config)
    if command_type == "AGENT_UPDATE":
        return await _agent_update(params)
    if command_type == "DIAGNOSTICS":
        return _diagnostics()
    if command_type == "COLLECT_LOGS":
        return await remote_support.collect_logs(params)
    handler = COMMAND_HANDLERS.get(command_type)
    if not handler:
        return {"error": f"Unknown command type: {command_type}"}
    return await handler(params)


def _diagnostics() -> Dict[str, Any]:
    """DIAGNOSTICS, from the console's Devices & Health page (remote_support.py)."""
    return remote_support.diagnostics(
        version=VERSION,
        paired=config.is_paired,
        server=config.cloud_api_base,
        relay=bool(config.relay_worker_url),
        system=_sysmon.snapshot if _sysmon is not None else None,
        stats=edge.stats if edge is not None else None,
        edge_missing=None if edge is not None else _edge_missing,
        data_dir=CONFIG_DIR,
    )


async def _agent_update(params: Dict[str, Any]) -> Dict[str, Any]:
    """AGENT_UPDATE, from the console's update button: ask the device's updater
    (self_update.py), then report at once so the console shows it started."""
    result = self_update.request(params)
    if "error" not in result:
        logger.info("Update of the agent requested from the console")
        asyncio.create_task(cloud.heartbeat())
    return result


async def _hybrid_scan(params: Dict[str, Any]) -> Dict[str, Any]:
    """Run the hybrid (ONVIF + Hikvision SADP + Dahua DHIP) scan synchronously
    and return the merged device list."""
    timeout = float(params.get("timeoutSec", 8))
    protocols = params.get("protocols")  # None == all
    job_id = await discovery_engine.run_scan(protocols, timeout)
    # Poll local job until done (bounded by timeout + 5s grace). The engine
    # marks a finished scan "completed" (or "error") with
    # result = {"devices": [...], "count": n}.
    deadline = asyncio.get_event_loop().time() + timeout + 5
    job: Dict[str, Any] = {}
    while asyncio.get_event_loop().time() < deadline:
        job = discovery_engine.get_scan(job_id) or {}
        if job.get("status") in ("completed", "error"):
            break
        await asyncio.sleep(0.4)
    result = job.get("result") or {}
    devices = result.get("devices", []) if isinstance(result, dict) else list(result)
    out: Dict[str, Any] = {"devices": devices, "count": len(devices)}
    if job.get("status") != "completed":
        out["partial"] = True
    if job.get("error"):
        out["scan_error"] = job["error"]
    return out


async def _nvr_enumerate_cmd(params: Dict[str, Any]) -> Dict[str, Any]:
    channels = await nvr_enumerate_channels(
        params["vendor"], params["ip"], int(params.get("port", 80)),
        params["username"], params["password"],
    )
    return {"channels": channels, "count": len(channels)}


async def _nvr_add_cmd(params: Dict[str, Any]) -> Dict[str, Any]:
    channels = await nvr_enumerate_channels(
        params["vendor"], params["ip"], int(params.get("port", 80)),
        params["username"], params["password"],
    )
    nvr_row = camera_registry.add_camera({
        "name": params.get("name") or f"{params['vendor']} NVR {params['ip']}",
        "type": "ONVIF",
        "kind": "NVR",
        "vendor": params["vendor"],
        "model": params.get("model"),
        "mac": params.get("mac"),
        "serial": params.get("serial"),
        "ip": params["ip"],
        "port": int(params.get("port", 80)),
        "onvif_username": params["username"],
        "onvif_password": params["password"],
        "status": "ONLINE",
    })
    children = []
    for ch in channels:
        children.append(camera_registry.add_camera({
            "name": ch["name"],
            "type": "RTSP",
            "kind": "CAMERA",
            "parent_camera_id": nvr_row["id"],
            "ip": params["ip"],
            "port": int(params.get("port", 80)),
            "rtsp_url": ch["rtsp_url"],
            "substream_url": ch.get("substream_url"),
            "channel_number": ch["channel_number"],
            "vendor": params["vendor"],
            "resolution": ch.get("resolution"),
            "fps": ch.get("fps"),
            "status": ch.get("status", "UNKNOWN"),
        }))
    # Push to cloud immediately so the tenant sees the NVR + channels
    if config.is_paired:
        try:
            await cloud.sync_cameras(camera_registry.get_sync_payload())
        except Exception as e:
            logger.warning(f"Post-NVR sync push failed: {e}")
    return {"nvr": nvr_row, "channels": children, "count": len(children)}


# ── App lifecycle ────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info(identity_line("AyonixGatewayService"))
    logger.info(f"Ayonix Camera Gateway v{VERSION}")
    logger.info(f"Listening on http://{SERVICE_HOST}:{SERVICE_PORT}")
    # Touch the key at boot so the file exists before anyone looks for it.
    get_api_key()
    logger.info(f"API key: {API_KEY_FILE}")
    if not is_loopback_host(SERVICE_HOST):
        logger.warning(
            "Bound to %s — this gateway is reachable from the network. Every "
            "route requires the API key, but keep the port off untrusted networks.",
            SERVICE_HOST,
        )
    if config.is_paired:
        logger.info(f"Paired to tenant: {config.tenant_name} (gateway {config.gateway_id})")
        await _start_cloud_session()
    else:
        logger.info("Not paired yet — waiting for a pairing code (web console, tray, or `pair` command)")
    watcher = asyncio.create_task(_watch_config())
    yield
    watcher.cancel()
    _stop_cloud_session()
    await engine.aclose()
    await cloud.close()
    logger.info("Gateway service stopped")


# ── Cloud session ────────────────────────────────────────────
# Everything that runs only while paired: heartbeat, command polling and camera
# sync (CloudClient), the relay control socket that carries live-view stream
# requests, and periodic LAN discovery. Started at boot when already paired,
# and again whenever pairing changes — through POST /pair, or through the
# `pair` / `unpair` command line, which rewrites config.json (see _watch_config).

_discovery_task: "asyncio.Task | None" = None


async def _start_cloud_session() -> None:
    global _discovery_task
    await cloud.start_background_loops(handle_command)
    start_control_loop(config)
    if edge is not None:
        try:
            edge.start()
        except Exception as exc:  # face processing must never keep the gateway offline
            logger.warning(f"Edge processing did not start: {exc}")
    if _discovery_task is None or _discovery_task.done():
        _discovery_task = asyncio.create_task(_auto_discovery_loop())


def _stop_cloud_session() -> None:
    global _discovery_task
    cloud.stop()
    stop_control_loop()
    if edge is not None:
        edge.stop()
    if _discovery_task is not None:
        _discovery_task.cancel()
        _discovery_task = None


CONFIG_WATCH_INTERVAL_SEC = 2.0


def _config_stamp():
    try:
        st = CONFIG_FILE.stat()
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return None


async def _watch_config() -> None:
    """Follow pairing changes made outside this process.

    The installers pair with `AyonixGatewayService pair` (Windows setup
    wizard) or `ayonix-gateway pair` (Linux), which redeem the code and write
    config.json while this service is already running. Without this the
    service would stay disconnected until restarted.
    """
    seen = _config_stamp()
    while True:
        await asyncio.sleep(CONFIG_WATCH_INTERVAL_SEC)
        stamp = _config_stamp()
        if stamp == seen:
            continue
        try:
            fresh = GatewayConfig.load(strict=True)
        except Exception as exc:
            logger.warning(f"config.json changed but could not be read yet ({exc}); retrying")
            continue
        seen = stamp
        if (fresh.gateway_id, fresh.gateway_token) == (config.gateway_id, config.gateway_token):
            # Same pairing: settings that need no reconnect (`ayonix-gateway
            # engine`, a renewed server certificate) apply as they are.
            for field_name in ("engine_url", "engine_token", "ca_file", "kind"):
                setattr(config, field_name, getattr(fresh, field_name))
            continue
        # Update the shared object in place: the cloud client, the relay and
        # the stream handlers all hold this same instance.
        was_paired = config.is_paired
        if was_paired:
            _stop_cloud_session()
        for field_name in GatewayConfig.__dataclass_fields__:
            setattr(config, field_name, getattr(fresh, field_name))
        if config.is_paired:
            logger.info(f"Paired to tenant: {config.tenant_name} (gateway {config.gateway_id}) — connecting")
            await _start_cloud_session()
        elif was_paired:
            logger.info("Unpaired — disconnected from the cloud")


AUTO_DISCOVERY_INTERVAL_SEC = 600  # 10 minutes


async def _auto_discovery_loop():
    """Periodically rescan the LAN for new ONVIF cameras and auto-report to FRSHUB."""
    # Initial short delay so the service is fully up.
    await asyncio.sleep(15)
    while True:
        try:
            await _discover_and_register({"timeoutSec": 8})
        except Exception as e:
            logger.warning(f"Auto-discovery loop error: {e}")
        await asyncio.sleep(AUTO_DISCOVERY_INTERVAL_SEC)


app = FastAPI(
    title="Ayonix Camera Gateway",
    version=VERSION,
    lifespan=lifespan,
    # Every route is key-protected. Routes that must stay open are listed in
    # auth.PUBLIC_PATHS and short-circuit inside the dependency.
    dependencies=[Depends(require_api_key)],
)

# The bundled UI is same-origin, so no cross-origin access is required at all.
# A wildcard here previously let any page the operator visited read camera
# credentials off this service. Keep the local dev server working and nothing
# else.
_DEV_UI_ORIGINS = [
    "http://127.0.0.1:3100",
    "http://localhost:3100",
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_DEV_UI_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(streaming_router)


# ── /api alias middleware ───────────────────────────────────
# The bundled gateway UI calls every endpoint under `/api/...` (Vite dev proxy
# convention). In production the FastAPI service serves both the UI and the
# API on the same port, so transparently strip the `/api` prefix before
# routing. Direct calls to `/health`, `/status`, `/v1/...` still work.
@app.middleware("http")
async def _strip_api_prefix(request, call_next):
    scope = request.scope
    path = scope.get("path", "")
    if path == "/api" or path.startswith("/api/"):
        new_path = path[4:] or "/"
        scope["path"] = new_path
        raw = scope.get("raw_path")
        if isinstance(raw, (bytes, bytearray)):
            try:
                scope["raw_path"] = raw[4:] or b"/"
            except Exception:
                pass
    return await call_next(request)


# ── Pydantic models ─────────────────────────────────────────

class PairRequest(BaseModel):
    pairing_code: str
    # How the gateway is listed in the console; defaults to Gateway-<hostname>.
    name: str = ""


class DiscoverRequest(BaseModel):
    timeoutSec: int = 10


class ProfilesRequest(BaseModel):
    xaddr: str
    username: str = ""
    password: str = ""


class StreamUriRequest(BaseModel):
    xaddr: str
    username: str = ""
    password: str = ""
    profileToken: str = ""


class RtspTestRequest(BaseModel):
    rtspUrl: str
    timeoutSec: int = 8


class SnapshotRequest(BaseModel):
    rtspUrl: str
    width: int = 1280
    timeoutSec: int = 15


# ── Health / Status ──────────────────────────────────────────

@app.get("/health")
async def health():
    return {"status": "ok", "version": VERSION, "build": identity_dict("AyonixGatewayService")}


@app.get("/status")
async def status():
    return {
        "version": VERSION,
        "paired": config.is_paired,
        "gateway_id": config.gateway_id,
        "tenant_name": config.tenant_name,
        "cloud_api_base": config.cloud_api_base,
        "build": identity_dict("AyonixGatewayService"),
    }


@app.get("/relay/status")
async def relay_status():
    """Diagnostic snapshot of the persistent cloud relay control WebSocket.

    Use this when the cloud UI shows "Camera offline" but the gateway is
    visibly online — it tells you exactly why STREAM_START commands cannot
    reach this gateway (worker URL missing, token missing, TLS failure, etc.).
    """
    from .relay import control_ws as _cws  # local import to avoid cycle at boot
    return {
        "version": VERSION,
        "gateway_id": config.gateway_id,
        "relay_worker_url": config.relay_worker_url,
        "control_ws": _cws.state,
    }


@app.get("/edge/status")
async def edge_status():
    """The cameras the server gave this device's face processing (an AI box's),
    and how each runs: what `ayonix-gateway status` shows."""
    if edge is None:
        return {"available": False, "detail": _edge_missing, "cameras": []}
    cams = []
    for cid, st in (edge.stats().get("cameras") or {}).items():
        cams.append({
            "id": cid,
            "name": (edge.cameras.get(cid) or {}).get("name"),
            "role": st.get("role"),
            "state": st.get("state"),
            "fps": st.get("fps"),
            "last_error": st.get("last_error"),
        })
    return {"available": True, "cameras": cams}


# ── Pairing ──────────────────────────────────────────────────

@app.post("/pair")
async def pair(req: PairRequest):
    """Exchange a pairing code for gateway credentials."""
    if not req.pairing_code:
        raise HTTPException(400, "pairing_code required")

    # We need a cloud_api_base to pair — user must configure it
    # or it can be hardcoded / discovered. For now, check env or use stored.
    api_base = os.environ.get("CLOUD_API_BASE") or config.cloud_api_base
    if not api_base:
        raise HTTPException(400, "CLOUD_API_BASE not configured. Set it as an environment variable.")

    try:
        result = await asyncio.to_thread(pairing.redeem, api_base, req.pairing_code, req.name)
    except pairing.PairingError as e:
        raise HTTPException(400, f"Pairing failed: {e}")

    if config.is_paired:
        _stop_cloud_session()
    pairing.apply(config, result, api_base)
    config.save()
    await _start_cloud_session()

    logger.info(f"Paired to tenant: {config.tenant_name}")
    return {"ok": True, "tenant_name": config.tenant_name, "gateway_id": config.gateway_id}


@app.post("/unpair")
async def unpair():
    """Unpair from current tenant."""
    _stop_cloud_session()
    config.clear()
    logger.info("Unpaired from tenant")
    return {"ok": True}


# ── ONVIF Endpoints (local) ─────────────────────────────────

@app.post("/v1/onvif/discover")
async def onvif_discover(req: DiscoverRequest):
    """Start async ONVIF WS-Discovery scan."""
    job_id = str(uuid.uuid4())
    _discovery_jobs[job_id] = {"status": "running", "result": None}

    async def _run():
        result = await _discover_and_register({"timeoutSec": req.timeoutSec})
        _discovery_jobs[job_id] = {"status": "done", "result": result}

    asyncio.create_task(_run())
    return {"jobId": job_id}


@app.get("/v1/onvif/discover/{job_id}")
async def onvif_discover_result(job_id: str):
    """Poll discovery job status."""
    job = _discovery_jobs.get(job_id)
    if not job:
        raise HTTPException(404, "Job not found")
    return job


@app.post("/v1/onvif/profiles")
async def onvif_profiles(req: ProfilesRequest):
    return await onvif_handler.get_profiles(req.model_dump())


@app.post("/v1/onvif/stream-uri")
async def onvif_stream_uri(req: StreamUriRequest):
    return await onvif_handler.get_stream_uri(req.model_dump())


# ── RTSP Endpoints (local) ──────────────────────────────────

@app.post("/v1/rtsp/test")
async def rtsp_test(req: RtspTestRequest):
    return await rtsp_handler.test_rtsp(req.model_dump())


@app.post("/v1/rtsp/snapshot")
async def rtsp_snapshot(req: SnapshotRequest):
    return await rtsp_handler.capture_snapshot(req.model_dump())


# ── Camera Registry Endpoints (local SQLite) ────────────────

class CameraCreateRequest(BaseModel):
    name: str
    type: str = "RTSP"
    ip: str | None = None
    port: int = 80
    rtsp_url: str | None = None
    onvif_username: str | None = None
    onvif_password: str | None = None
    xaddr: str | None = None
    status: str = "UNKNOWN"
    resolution: str | None = None
    fps: int | None = None
    location: str | None = None
    tags: str | None = None


class CameraUpdateRequest(BaseModel):
    name: str | None = None
    status: str | None = None
    enabled: bool | None = None
    location: str | None = None
    tags: str | None = None


@app.get("/v1/cameras")
async def list_cameras_endpoint():
    return camera_registry.list_cameras()


def _reject_unsafe_camera_urls(payload: Dict[str, Any]) -> None:
    """Validate any stream URL in a camera payload, as a 400 rather than a
    stream that fails obscurely later. ffmpeg_worker re-checks before exec."""
    for field in ("rtsp_url", "substream_url"):
        value = payload.get(field)
        if value:
            try:
                validate_rtsp_url(value)
            except UnsafeUrlError as exc:
                raise HTTPException(400, f"{field}: {exc}") from exc


@app.post("/v1/cameras")
async def create_camera(req: CameraCreateRequest):
    payload = req.model_dump()
    _reject_unsafe_camera_urls(payload)
    return camera_registry.add_camera(payload)


@app.patch("/v1/cameras/{camera_id}")
async def patch_camera(camera_id: str, req: CameraUpdateRequest):
    updates = {k: v for k, v in req.model_dump().items() if v is not None}
    _reject_unsafe_camera_urls(updates)
    cam = camera_registry.update_camera(camera_id, updates)
    if not cam:
        raise HTTPException(404, "Camera not found")
    return cam


@app.delete("/v1/cameras/{camera_id}")
async def remove_camera(camera_id: str):
    if not camera_registry.delete_camera(camera_id):
        raise HTTPException(404, "Camera not found")
    return {"ok": True}


@app.post("/v1/cameras/sync")
async def sync_cameras_to_frs():
    if not config.is_paired:
        raise HTTPException(400, "Gateway not paired")
    payload = camera_registry.get_sync_payload()
    return await cloud.sync_cameras(payload)


# ── Hybrid Discovery (ONVIF + Hikvision SADP + Dahua DHIP) ──

class HybridDiscoverRequest(BaseModel):
    timeoutSec: int = 8
    protocols: list[str] | None = None  # default: all


@app.post("/v1/discovery/scan")
async def discovery_scan(req: HybridDiscoverRequest):
    job_id = await discovery_engine.run_scan(req.protocols, float(req.timeoutSec))
    return {"jobId": job_id}


@app.get("/v1/discovery/scan/{job_id}")
async def discovery_scan_result(job_id: str):
    job = discovery_engine.get_scan(job_id)
    if not job:
        raise HTTPException(404, "Job not found")
    return job


# ── NVR channel enumeration ─────────────────────────────────

class NvrEnumerateRequest(BaseModel):
    vendor: str
    ip: str
    port: int = 80
    username: str
    password: str


@app.post("/v1/nvr/enumerate")
async def nvr_enumerate(req: NvrEnumerateRequest):
    try:
        channels = await nvr_enumerate_channels(
            req.vendor, req.ip, req.port, req.username, req.password,
        )
        return {"channels": channels, "count": len(channels)}
    except Exception as e:
        logger.exception("NVR enumerate failed")
        raise HTTPException(502, f"Enumerate failed: {e}")


class NvrAddRequest(NvrEnumerateRequest):
    name: str
    model: str | None = None
    serial: str | None = None
    mac: str | None = None


@app.post("/v1/nvr/add")
async def nvr_add(req: NvrAddRequest):
    """Enumerate the NVR's channels and persist NVR + child cameras locally."""
    channels = await nvr_enumerate_channels(
        req.vendor, req.ip, req.port, req.username, req.password,
    )
    nvr_row = camera_registry.add_camera({
        "name": req.name,
        "type": "ONVIF",
        "kind": "NVR",
        "vendor": req.vendor,
        "model": req.model,
        "mac": req.mac,
        "serial": req.serial,
        "ip": req.ip,
        "port": req.port,
        "onvif_username": req.username,
        "onvif_password": req.password,
        "status": "ONLINE",
    })
    children = []
    for ch in channels:
        child = camera_registry.add_camera({
            "name": ch["name"],
            "type": "RTSP",
            "kind": "CAMERA",
            "parent_camera_id": nvr_row["id"],
            "ip": req.ip,
            "port": req.port,
            "rtsp_url": ch["rtsp_url"],
            "substream_url": ch.get("substream_url"),
            "channel_number": ch["channel_number"],
            "vendor": req.vendor,
            "resolution": ch.get("resolution"),
            "fps": ch.get("fps"),
            "status": ch.get("status", "UNKNOWN"),
        })
        children.append(child)
    return {"nvr": nvr_row, "channels": children, "count": len(children)}


@app.get("/v1/logs")
async def stream_logs(lines: int = 200):
    try:
        with open(LOG_FILE, "r") as f:
            all_lines = f.readlines()
        return all_lines[-lines:]
    except FileNotFoundError:
        return []


# ── Service Manager diagnostics (Windows-focused) ────────────

@app.get("/v1/service-manager/status")
async def service_manager_status():
    return wsm.status_snapshot()


@app.post("/v1/service-manager/cleanup")
async def service_manager_cleanup():
    return wsm.cleanup_duplicate_services()


@app.get("/v1/service-manager/logs/export")
async def service_manager_export_logs():
    from fastapi.responses import FileResponse
    zip_path = wsm.export_logs(CONFIG_DIR)
    return FileResponse(
        path=str(zip_path),
        media_type="application/zip",
        filename=zip_path.name,
    )


# ── In-app updater ───────────────────────────────────────────

from . import updater as _updater


@app.get("/v1/update/check")
async def update_check():
    """Query the cloud release manifest and compare with current version."""
    try:
        return await _updater.check_for_update(VERSION, config.cloud_api_base)
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Update check failed: {e}")


class ApplyUpdateRequest(BaseModel):
    version: str | None = None  # optional pin; otherwise uses latest


@app.post("/v1/update/apply")
async def update_apply(req: ApplyUpdateRequest):
    """Download the latest installer, verify SHA256, and launch it silently.
    On Windows the Inno Setup installer is run with /VERYSILENT /SUPPRESSMSGBOXES /NORESTART
    so the service is upgraded in place. Pairing/credentials in ~/.ayonix-gateway are preserved.
    """
    try:
        info = await _updater.check_for_update(VERSION, config.cloud_api_base)
        if not info.get("update_available") and not req.version:
            return {"status": "up_to_date", "current": VERSION, "latest": info.get("latest")}
        result = await _updater.download_and_launch(info, CONFIG_DIR)
        return result
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Update apply failed")
        raise HTTPException(status_code=500, detail=f"Update failed: {e}")


# ── Entry point ──────────────────────────────────────────────

# ── Bundled Web UI ───────────────────────────────────────────
# The packaged React UI (gateway/ui/dist) is mounted at "/" so that
# http://127.0.0.1:17610 serves the management console directly. In dev
# (running from source without a build) this gracefully degrades to a
# small landing page that links to the API.

async def _read_response_body(response) -> "bytes | None":
    """Pull the bytes out of either a plain or a streaming static-file response."""
    body = getattr(response, "body", None)
    if isinstance(body, (bytes, bytearray)):
        return bytes(body)
    path = getattr(response, "path", None)
    if path:
        try:
            with open(path, "rb") as fh:
                return fh.read()
        except OSError:
            return None
    return None


def _resolve_ui_dir() -> "os.PathLike | None":
    candidates = []
    env_dir = os.environ.get("AYONIX_GATEWAY_UI_DIR")
    if env_dir:
        candidates.append(env_dir)
    if getattr(sys, "frozen", False):
        base = getattr(sys, "_MEIPASS", os.path.dirname(sys.executable))
        exe_dir = os.path.dirname(sys.executable)
        candidates += [
            os.path.join(base, "ui"),
            os.path.join(exe_dir, "ui"),
        ]
    here = os.path.dirname(os.path.abspath(__file__))
    candidates += [
        os.path.join(here, "..", "ui", "dist"),
        os.path.join(here, "..", "..", "gateway", "ui", "dist"),
    ]
    for c in candidates:
        try:
            if c and os.path.isdir(c) and os.path.isfile(os.path.join(c, "index.html")):
                return c
        except Exception:
            continue
    return None


_ui_dir = _resolve_ui_dir()
if _ui_dir:
    class _SpaStaticFiles(StaticFiles):
        """Serves the bundled UI and hands it the API key.

        The UI is same-origin, so a cross-origin page cannot read this HTML and
        therefore cannot lift the key — which is what stops a website the
        operator visits from driving the gateway on their behalf.
        """

        async def get_response(self, path: str, scope):
            try:
                response = await super().get_response(path, scope)
            except Exception:
                # SPA fallback to index.html for client-side routes
                response = await super().get_response("index.html", scope)
            # Only hand the key to a caller on this machine. A local user can
            # already read the key file; a remote one must supply the key
            # themselves, so a LAN-bound gateway never gives it away.
            if not is_loopback_client(scope):
                return response
            return await self._inject_token(response)

        async def _inject_token(self, response):
            if getattr(response, "status_code", 200) != 200:
                return response
            media_type = (response.headers.get("content-type") or "")
            if not media_type.startswith("text/html"):
                return response

            body = await _read_response_body(response)
            if body is None:
                return response

            try:
                html = body.decode("utf-8")
            except UnicodeDecodeError:
                return response

            token = get_api_key().replace("\\", "\\\\").replace('"', '\\"').replace("<", "\\u003c")
            snippet = f'<script>window.__AYONIX_GATEWAY_TOKEN__="{token}";</script>'
            if "<head>" in html:
                html = html.replace("<head>", "<head>" + snippet, 1)
            else:
                html = snippet + html

            encoded = html.encode("utf-8")
            headers = dict(response.headers)
            headers.pop("content-length", None)
            # The page now embeds a per-install secret — never let a proxy or
            # the browser cache keep a copy.
            headers["cache-control"] = "no-store"
            return HTMLResponse(content=encoded, status_code=200, headers=headers)
    try:
        app.mount("/", _SpaStaticFiles(directory=str(_ui_dir), html=True), name="ui")
        logger.info(f"Web UI mounted from {_ui_dir}")
    except Exception as e:
        logger.warning(f"Failed to mount Web UI from {_ui_dir}: {e}")
else:
    @app.get("/", response_class=HTMLResponse)
    async def _root_landing():
        return (
            "<!doctype html><meta charset=utf-8>"
            "<title>Ayonix Camera Gateway</title>"
            "<style>body{font-family:system-ui;background:#0B0B0C;color:#eee;"
            "padding:48px;max-width:640px;margin:auto}a{color:#D4AF37}</style>"
            "<h1>Ayonix Camera Gateway</h1>"
            f"<p>Service is running on port {SERVICE_PORT} (HTTP) and "
            f"port {SERVICE_TLS_PORT} (HTTPS, self-signed). "
            "Web UI bundle was not found in this build.</p>"
            "<p><strong>For the cloud web app at frs.ayonix.com</strong>, paste the HTTPS URL "
            f"into the camera preview's Gateway LAN URL field, e.g. "
            f"<code>https://&lt;this-machine-lan-ip&gt;:{SERVICE_TLS_PORT}</code>. "
            "Visit that URL once in a new tab and accept the self-signed certificate.</p>"
            "<p>API: <a href='/health'>/health</a> · <a href='/status'>/status</a></p>"
        )


def run():
    import uvicorn
    import threading

    # Apply firewall rules in the background — netsh calls can take several
    # seconds each and have caused Windows SCM start timeouts (60s) when run
    # synchronously before uvicorn binds the listener.
    if sys.platform == "win32":
        threading.Thread(
            target=_ensure_windows_firewall_rules,
            name="ayonix-firewall-init",
            daemon=True,
        ).start()

    if SERVICE_TLS_ENABLED:
        try:
            from .tls import ensure_self_signed_cert
            cert_path, key_path = ensure_self_signed_cert()

            def _run_tls():
                try:
                    uvicorn.run(
                        app,
                        host=SERVICE_HOST,
                        port=SERVICE_TLS_PORT,
                        log_level="info",
                        ssl_certfile=str(cert_path),
                        ssl_keyfile=str(key_path),
                    )
                except Exception as exc:
                    logger.error(f"HTTPS listener crashed on port {SERVICE_TLS_PORT}: {exc}")

            t = threading.Thread(target=_run_tls, name="ayonix-https", daemon=True)
            t.start()
            logger.info(f"HTTPS listener starting on {SERVICE_HOST}:{SERVICE_TLS_PORT}")
        except Exception as exc:
            logger.error(f"Failed to start HTTPS listener: {exc}")

    uvicorn.run(app, host=SERVICE_HOST, port=SERVICE_PORT, log_level="info")


if __name__ == "__main__":
    try:
        run()
    except Exception as e:
        # Last-resort crash logger — make sure failures aren't silent in frozen builds
        try:
            CONFIG_DIR.mkdir(parents=True, exist_ok=True)
            with open(CONFIG_DIR / "service-crash.log", "a", encoding="utf-8") as f:
                f.write(f"[{__import__('time').strftime('%Y-%m-%d %H:%M:%S')}] {e}\n{traceback.format_exc()}\n")
        except Exception:
            pass
        raise
