"""Persistent outbound control WebSocket to the live view relay.

The relay is the server's own (deploy/tencent/relay: the server names it when
the device pairs and with each heartbeat), or the Cloudflare Worker for the
hosted service.

- Authenticates with the device's token (from pairing), trusting the
  server's own certificate authority where pairing recorded one.
- Sends heartbeats every 10 s.
- Receives `STREAM_START` / `STREAM_STOP` and starts or stops the camera's
  ingest socket (`ingest_ws`), answering each start with `STREAM_RESULT`.
  A camera the server gave this device's face processing (an AI box's) is
  sent from there, as it sees it; any other from the gateway's own registry.

No inbound LAN port is exposed. Reconnect uses exponential backoff.
"""
from __future__ import annotations

import asyncio
import json
import logging
import ssl
import time
from typing import Any, Callable, Dict, Optional

import websockets

from .. import camera_registry
from . import ingest_ws

logger = logging.getLogger("ayonix.relay.control")

_control_task: Optional[asyncio.Task] = None

# camera_id -> a frame source for a camera the face processing hosts, or None
# (main.py sets it when this device has face processing).
_edge_preview: Optional[Callable[[str], Any]] = None

# Public diagnostic state. Read by the local /relay/status endpoint so the
# operator can tell — without log files — whether the persistent control
# WebSocket is up, why it failed, and when it last connected.
state: Dict[str, Any] = {
    "configured": False,
    "connected": False,
    "worker_url": None,
    "last_connected_at": None,
    "last_error": None,
    "last_error_at": None,
    "reconnect_attempts": 0,
}

# Refused outright (no relay there, or not this device's): try again rarely.
REFUSED_RETRY_SEC = 300.0


def set_edge_preview(fn: Optional[Callable[[str], Any]]) -> None:
    global _edge_preview
    _edge_preview = fn


def ws_url(base: str, path: str) -> str:
    return base.rstrip("/").replace("https://", "wss://", 1).replace("http://", "ws://", 1) + path


def connect_kwargs(url: str, config) -> Dict[str, Any]:
    """TLS for a wss:// address: the server's own authority when pairing
    recorded one, else the system's (websockets' default)."""
    if not url.startswith("wss://"):
        return {}
    verify = config.http_verify() if hasattr(config, "http_verify") else True
    return {"ssl": verify} if isinstance(verify, ssl.SSLContext) else {}


def refused_status(exc: BaseException) -> Optional[int]:
    """The HTTP status a relay refused the socket with (401, 403, 404), if that is what happened."""
    code = getattr(exc, "status_code", None)
    if code is None:
        code = getattr(getattr(exc, "response", None), "status_code", None)
    return code if isinstance(code, int) else None


async def handle_stream_start(params: Dict[str, Any], *, config) -> Dict[str, Any]:
    """Find the camera's frames here and start sending them. RTSP URLs stay in this process."""
    camera_id = params.get("camera_id")
    session_id = params.get("session_id")
    quality = params.get("quality") or "sub"
    if not camera_id or not session_id:
        return {"ok": False, "error": "bad_request", "message": "camera_id and session_id required"}
    source = _edge_preview(camera_id) if _edge_preview else None
    if source is not None and hasattr(source, "set_quality"):
        source.set_quality(quality)
    if source is None:
        # Needs the real RTSP credentials to open the stream.
        cam = camera_registry.get_camera_with_secrets(camera_id)
        if not cam:
            return {"ok": False, "error": "camera_not_found"}
        rtsp = cam.get("substream_url") if quality == "sub" and cam.get("substream_url") else cam.get("rtsp_url")
        if not rtsp:
            return {"ok": False, "error": "no_rtsp_url"}
        source = ingest_ws.FFmpegSource(camera_id, rtsp, quality)
    ingest_ws.start(
        worker_url=config.relay_worker_url,
        gateway_token=config.gateway_token,
        camera_id=camera_id,
        session_id=session_id,
        source=source,
        connect_kwargs=connect_kwargs(ws_url(config.relay_worker_url, ""), config),
    )
    return {"ok": True}


async def handle_stream_stop(params: Dict[str, Any], *, config) -> Dict[str, Any]:
    sid = params.get("session_id")
    if sid:
        ingest_ws.stop(sid)
    return {"ok": True}


async def _start_and_answer(ws, msg: Dict[str, Any], config) -> None:
    try:
        result = await handle_stream_start(msg, config=config)
    except Exception as exc:  # the relay hears of it rather than waiting
        logger.warning(f"Live view start failed for camera {msg.get('camera_id')}: {exc}")
        result = {"ok": False, "error": "start_failed", "message": str(exc)[:200]}
    try:
        await ws.send(json.dumps({
            "type": "STREAM_RESULT",
            "camera_id": msg.get("camera_id"),
            "session_id": msg.get("session_id"),
            **result,
        }))
    except Exception:
        pass


async def _heartbeat_loop(ws, config) -> None:
    while True:
        try:
            await ws.send(json.dumps({
                "type": "heartbeat",
                "version": getattr(config, "VERSION", None) or "",
                "active_streams": len(ingest_ws._active),
                "ts": int(time.time()),
            }))
        except Exception:
            return
        await asyncio.sleep(10)


async def _control_loop(config) -> None:
    state["worker_url"] = config.relay_worker_url
    state["configured"] = bool(config.relay_worker_url and config.gateway_token)
    if not config.relay_worker_url or not config.gateway_token:
        msg = (f"Live view relay control loop skipped "
               f"(relay_url={'set' if config.relay_worker_url else 'MISSING'}, "
               f"gateway_token={'set' if config.gateway_token else 'MISSING'})")
        logger.warning(msg)
        state["last_error"] = msg
        state["last_error_at"] = int(time.time())
        return
    url = ws_url(config.relay_worker_url, f"/v1/gateway/control?token={config.gateway_token}")
    backoff = 1.0
    while True:
        try:
            logger.info(f"Live view relay connecting → {config.relay_worker_url}")
            state["reconnect_attempts"] += 1
            async with websockets.connect(url, ping_interval=20, ping_timeout=20,
                                          **connect_kwargs(url, config)) as ws:
                logger.info("Live view relay connected")
                state["connected"] = True
                state["last_connected_at"] = int(time.time())
                state["last_error"] = None
                backoff = 1.0
                hb = asyncio.create_task(_heartbeat_loop(ws, config))
                try:
                    async for raw in ws:
                        if not isinstance(raw, str):
                            continue
                        try:
                            msg = json.loads(raw)
                        except Exception:
                            continue
                        t = msg.get("type") if isinstance(msg, dict) else None
                        if t == "STREAM_START":
                            asyncio.create_task(_start_and_answer(ws, msg, config))
                        elif t == "STREAM_STOP":
                            asyncio.create_task(handle_stream_stop(msg, config=config))
                finally:
                    hb.cancel()
                    state["connected"] = False
        except asyncio.CancelledError:
            state["connected"] = False
            return
        except Exception as e:
            status = refused_status(e)
            err = f"HTTP {status}" if status else f"{type(e).__name__}: {e}"
            if status in (401, 403, 404):
                # Not a relay, or not this device's: no point in hurrying.
                delay = REFUSED_RETRY_SEC
            else:
                delay, backoff = backoff, min(backoff * 2, 30.0)
            logger.warning(f"Live view relay: {err}; reconnect in {delay:.0f}s")
            state["connected"] = False
            state["last_error"] = err
            state["last_error_at"] = int(time.time())
            await asyncio.sleep(delay)


def start_control_loop(config) -> None:
    global _control_task
    if _control_task and not _control_task.done():
        return
    _control_task = asyncio.create_task(_control_loop(config))


def stop_control_loop() -> None:
    global _control_task
    if _control_task and not _control_task.done():
        _control_task.cancel()
    _control_task = None
    ingest_ws.stop_all()
