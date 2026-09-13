"""Persistent outbound control WebSocket to the Cloudflare Worker.

- Authenticates with `x-gateway-token` (existing `gateway_token` from pairing).
- Sends heartbeats every 10 s.
- Receives `STREAM_START` / `STREAM_STOP` commands and dispatches them to the
  per-camera ingest task (`ingest_ws`).

No inbound LAN port is exposed. Reconnect uses exponential backoff.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Any, Dict, Optional

import websockets

from .. import camera_registry
from . import ingest_ws

logger = logging.getLogger("ayonix.relay.control")

_control_task: Optional[asyncio.Task] = None

# Public diagnostic state. Read by the local /relay/status endpoint so the
# operator can tell — without log files — whether the persistent cloud control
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


async def handle_stream_start(params: Dict[str, Any], *, config) -> Dict[str, Any]:
    """Resolve camera locally → start ingest socket. RTSP URL stays in this process."""
    camera_id = params.get("camera_id")
    session_id = params.get("session_id")
    quality = params.get("quality") or "sub"
    if not camera_id or not session_id:
        return {"ok": False, "error": "camera_id + session_id required"}
    # Needs the real RTSP credentials to open the stream.
    cam = camera_registry.get_camera_with_secrets(camera_id)
    if not cam:
        return {"ok": False, "error": "camera_not_found"}
    rtsp = cam.get("substream_url") if quality == "sub" and cam.get("substream_url") else cam.get("rtsp_url")
    if not rtsp:
        return {"ok": False, "error": "no_rtsp_url"}
    ingest_ws.start(
        worker_url=config.relay_worker_url,
        gateway_token=config.gateway_token,
        camera_id=camera_id, rtsp_url=rtsp,
        session_id=session_id, quality=quality,
    )
    return {"ok": True, "session_id": session_id}


async def handle_stream_stop(params: Dict[str, Any], *, config) -> Dict[str, Any]:
    sid = params.get("session_id")
    if sid:
        ingest_ws.stop(sid)
    return {"ok": True}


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
        msg = (f"Cloud relay control loop skipped "
               f"(worker_url={'set' if config.relay_worker_url else 'MISSING'}, "
               f"gateway_token={'set' if config.gateway_token else 'MISSING'})")
        logger.warning(msg)
        state["last_error"] = msg
        state["last_error_at"] = int(time.time())
        return
    base = config.relay_worker_url.rstrip("/").replace("https://", "wss://").replace("http://", "ws://")
    url = f"{base}/v1/gateway/control?token={config.gateway_token}"
    backoff = 1.0
    while True:
        try:
            logger.info(f"Cloud relay control connecting → {config.relay_worker_url}")
            state["reconnect_attempts"] += 1
            async with websockets.connect(url, ping_interval=20, ping_timeout=20) as ws:
                logger.info("Cloud relay control connected")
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
                        t = msg.get("type")
                        if t == "STREAM_START":
                            asyncio.create_task(handle_stream_start(msg, config=config))
                        elif t == "STREAM_STOP":
                            asyncio.create_task(handle_stream_stop(msg, config=config))
                finally:
                    hb.cancel()
                    state["connected"] = False
        except asyncio.CancelledError:
            ingest_ws.stop_all()
            state["connected"] = False
            return
        except Exception as e:
            err = f"{type(e).__name__}: {e}"
            logger.warning(f"Cloud relay control error: {err}; reconnect in {backoff:.1f}s")
            state["connected"] = False
            state["last_error"] = err
            state["last_error_at"] = int(time.time())
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 30.0)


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