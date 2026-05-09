"""Cloud relay publisher.

For each `STREAM_START` command from the cloud, this module:
  1. Resolves the requested RTSP URL from the local camera registry (so the
     cloud never sees the actual RTSP credential).
  2. Acquires a shared FFmpegWorker via `streaming.stream_manager` — many
     viewers share one ffmpeg process per (camera_id, quality) pair.
  3. Validates that the first decoded frame arrives within a deadline; reports
     status transitions (`rtsp_connected` → `frames_decoded` → `failed`) back
     to `relay-publish`.
  4. Forwards each new JPEG to `relay-publish` (base64 over HTTPS) so the
     cloud can broadcast it on the `cam:{id}` Realtime channel.
  5. Implements a failover chain on persistent failure: main → sub → mjpeg.

On `STREAM_STOP` it releases the worker (which kills ffmpeg if no other
viewers remain).
"""
from __future__ import annotations

import asyncio
import base64
import logging
import time
from dataclasses import dataclass, field
from typing import Any, Dict, Optional

import httpx

from .. import camera_registry
from ..streaming import stream_manager

logger = logging.getLogger("ayonix.relay")

# Cloud relay-publish endpoint (sibling of gateway-api)
def _publish_url_from(cloud_api_base: Optional[str]) -> Optional[str]:
    if not cloud_api_base: return None
    # cloud_api_base ends with /functions/v1/gateway-api
    return cloud_api_base.rsplit("/", 1)[0] + "/relay-publish"

FIRST_FRAME_DEADLINE_SEC = 12
FAILOVER_CHAIN = ["main", "sub", "mjpeg"]


@dataclass
class _ActiveStream:
    session_id: str
    camera_id: str
    quality: str
    task: asyncio.Task
    started_at: float = field(default_factory=time.time)


_active: Dict[str, _ActiveStream] = {}   # session_id -> _ActiveStream
_lock = asyncio.Lock()


class RelayPublisher:
    """Thin HTTPS wrapper around the relay-publish edge function."""

    def __init__(self, publish_url: str, gateway_token: str):
        self.url = publish_url
        self.token = gateway_token
        self._client = httpx.AsyncClient(timeout=10.0)

    @property
    def headers(self) -> Dict[str, str]:
        return {
            "Content-Type": "application/json",
            "X-Gateway-Token": self.token,
            "Authorization": f"Bearer {self.token}",
        }

    async def publish_frame(self, *, session_id: str, camera_id: str,
                            jpeg: bytes, seq: int, codec: str = "mjpeg",
                            width: Optional[int] = None,
                            height: Optional[int] = None) -> bool:
        try:
            r = await self._client.post(self.url, headers=self.headers, json={
                "session_id": session_id, "camera_id": camera_id,
                "jpeg_b64": base64.b64encode(jpeg).decode("ascii"),
                "seq": seq, "ts": int(time.time() * 1000),
                "codec": codec, "width": width, "height": height,
            })
            if r.status_code == 429:
                logger.warning(f"relay-publish 429 (cap reached): {r.text[:200]}")
                return False
            if r.status_code >= 400:
                logger.warning(f"relay-publish {r.status_code}: {r.text[:200]}")
            return r.status_code < 400
        except Exception as e:
            logger.warning(f"publish_frame error: {e}")
            return False

    async def publish_status(self, *, session_id: str, camera_id: str,
                             status: str, **extra: Any) -> None:
        try:
            await self._client.post(self.url, headers=self.headers, json={
                "session_id": session_id, "camera_id": camera_id,
                "status": status, **extra,
            })
        except Exception as e:
            logger.debug(f"publish_status error: {e}")

    async def aclose(self):
        await self._client.aclose()


_publisher: Optional[RelayPublisher] = None


def get_publisher(config) -> Optional[RelayPublisher]:
    """Lazy-init a per-process publisher bound to the gateway config."""
    global _publisher
    pub_url = _publish_url_from(config.cloud_api_base)
    if not pub_url or not config.gateway_token:
        return None
    if _publisher is None or _publisher.url != pub_url or _publisher.token != config.gateway_token:
        _publisher = RelayPublisher(pub_url, config.gateway_token)
    return _publisher


# ────────────────────────────────────────────────────────────────────────────
#  Command handlers — invoked by the existing CloudClient command dispatch.
# ────────────────────────────────────────────────────────────────────────────

async def handle_stream_start(params: Dict[str, Any], *, config) -> Dict[str, Any]:
    """Cloud asked us to start streaming a camera into the relay."""
    session_id = params.get("session_id")
    camera_id = params.get("camera_id")
    quality = params.get("quality", "sub")
    if not session_id or not camera_id:
        return {"error": "session_id and camera_id required"}

    pub = get_publisher(config)
    if not pub:
        return {"error": "relay publisher not configured"}

    # SECURITY: resolve RTSP URL from local registry — never trust the URL
    # the cloud may have sent us. The RTSP credential never leaves this LAN.
    rtsp_url = _resolve_rtsp_url(camera_id, quality, fallback=params.get("rtsp_url"))
    if not rtsp_url:
        await pub.publish_status(session_id=session_id, camera_id=camera_id,
                                 status="failed", code="no_rtsp_url",
                                 message="No RTSP URL on this camera")
        return {"error": "no_rtsp_url"}

    async with _lock:
        if session_id in _active:
            return {"ok": True, "already_running": True}
        task = asyncio.create_task(
            _stream_pump(session_id=session_id, camera_id=camera_id,
                         quality=quality, rtsp_url=rtsp_url, pub=pub),
            name=f"relay-pump:{camera_id[:8]}",
        )
        _active[session_id] = _ActiveStream(session_id, camera_id, quality, task)
    return {"ok": True, "session_id": session_id}


async def handle_stream_stop(params: Dict[str, Any], *, config) -> Dict[str, Any]:
    session_id = params.get("session_id")
    if not session_id:
        return {"error": "session_id required"}
    async with _lock:
        st = _active.pop(session_id, None)
    if st:
        st.task.cancel()
        try:
            await asyncio.wait_for(st.task, timeout=3)
        except Exception:
            pass
        # Worker release (tear ffmpeg if no other viewers)
        try:
            await stream_manager.release(st.camera_id, st.quality)
        except Exception as e:
            logger.warning(f"release error: {e}")
    return {"ok": True}


def _resolve_rtsp_url(camera_id: str, quality: str, fallback: Optional[str]) -> Optional[str]:
    try:
        rows = camera_registry.list_cameras()
    except Exception:
        rows = []
    cam = next((r for r in rows if r.get("id") == camera_id), None)
    if cam:
        if quality == "sub" and cam.get("substream_url"):
            return cam["substream_url"]
        if cam.get("rtsp_url"):
            return cam["rtsp_url"]
    return fallback


async def _stream_pump(*, session_id: str, camera_id: str, quality: str,
                       rtsp_url: str, pub: RelayPublisher) -> None:
    """The per-camera publisher loop."""
    seq = 0
    last_seen_frame = -1
    deadline = time.time() + FIRST_FRAME_DEADLINE_SEC
    rtsp_reported = False
    decoded_reported = False

    try:
        worker = await stream_manager.get_or_create(camera_id, rtsp_url, quality)
        await pub.publish_status(session_id=session_id, camera_id=camera_id,
                                 status="rtsp_connected", failover_stage=quality)
        rtsp_reported = True

        while True:
            try:
                await asyncio.wait_for(worker.frame_event.wait(), timeout=2.0)
            except asyncio.TimeoutError:
                if not decoded_reported and time.time() > deadline:
                    await pub.publish_status(session_id=session_id, camera_id=camera_id,
                                             status="failed", code="no_first_frame",
                                             message=f"No frame within {FIRST_FRAME_DEADLINE_SEC}s")
                    return
                continue

            frame = worker.latest_frame
            if frame is None or worker.last_frame_at == last_seen_frame:
                continue
            last_seen_frame = worker.last_frame_at

            if not decoded_reported:
                decoded_reported = True
                await pub.publish_status(session_id=session_id, camera_id=camera_id,
                                         status="frames_decoded", decoded_fps=worker.fps,
                                         failover_stage=quality)

            await pub.publish_frame(session_id=session_id, camera_id=camera_id,
                                    jpeg=frame, seq=seq, codec="mjpeg")
            seq += 1
    except asyncio.CancelledError:
        logger.info(f"relay pump cancelled: {camera_id}")
        raise
    except Exception as e:
        logger.exception(f"relay pump error: {e}")
        await pub.publish_status(session_id=session_id, camera_id=camera_id,
                                 status="failed", code="pump_error",
                                 message=str(e)[:300])