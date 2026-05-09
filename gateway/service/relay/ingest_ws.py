"""Per-camera outbound ingest WebSocket to the Cloudflare relay Durable Object.

Reads JPEG frames from the shared `FFmpegWorker` and pushes them as binary
messages with the wire format documented in `cloudflare/relay-edge/README.md`:

    [u32 ts_ms LE][u32 seq LE][u16 fps LE][u16 codec_len LE][codec][JPEG]

One ingest socket per (camera_id, quality). Closed automatically by the
`session_manager` when no viewer remains.
"""
from __future__ import annotations

import asyncio
import json
import logging
import struct
import time
from typing import Optional

import websockets

from ..streaming import stream_manager

logger = logging.getLogger("ayonix.relay.ingest")

_active: dict[str, asyncio.Task] = {}  # session_id → task


def _frame_envelope(jpeg: bytes, seq: int, fps: int, codec: str = "mjpeg") -> bytes:
    codec_b = codec.encode()
    return (
        struct.pack("<IIHH", int(time.time() * 1000) & 0xFFFFFFFF, seq, fps, len(codec_b))
        + codec_b + jpeg
    )


async def run_ingest(
    *, worker_url: str, gateway_token: str, camera_id: str,
    rtsp_url: str, session_id: str, quality: str = "sub",
) -> None:
    """Open the ingest WSS, attach to the FFmpeg worker, push frames until cancelled."""
    url = (
        f"{worker_url.rstrip('/').replace('https://', 'wss://').replace('http://', 'ws://')}"
        f"/v1/gateway/ingest?camera_id={camera_id}&session_id={session_id}&token={gateway_token}"
    )
    seq = 0
    backoff = 1.0
    fps = 10
    while True:
        try:
            logger.info(f"[{camera_id}] ingest connecting → {worker_url}")
            async with websockets.connect(url, ping_interval=20, ping_timeout=20, max_size=2**22) as ws:
                worker = await stream_manager.get_or_create(camera_id, rtsp_url, quality=quality)
                await ws.send(json.dumps({"type": "status", "status": "rtsp_connected", "codec": "h264"}))
                last_ts = 0.0
                first_frame_sent = False
                backoff = 1.0
                try:
                    while True:
                        try:
                            await asyncio.wait_for(worker.frame_event.wait(), timeout=8.0)
                        except asyncio.TimeoutError:
                            await ws.send(json.dumps({"type": "error", "code": "no_frames",
                                                     "message": "No frames decoded for 8s"}))
                            raise RuntimeError("no_frames_8s")
                        if worker.last_frame_at == last_ts:
                            await asyncio.sleep(0.01); continue
                        last_ts = worker.last_frame_at
                        frame = worker.latest_frame
                        if not frame: continue
                        seq += 1
                        await ws.send(_frame_envelope(frame, seq, fps, "mjpeg"))
                        if not first_frame_sent:
                            first_frame_sent = True
                            await ws.send(json.dumps({
                                "type": "status", "status": "frames_decoded",
                                "codec": "mjpeg", "fps": fps,
                            }))
                            logger.info(f"[{camera_id}] first frame relayed (session={session_id})")
                finally:
                    await stream_manager.release(camera_id, quality=quality)
        except asyncio.CancelledError:
            logger.info(f"[{camera_id}] ingest cancelled")
            return
        except Exception as e:
            logger.warning(f"[{camera_id}] ingest error: {e}; reconnect in {backoff:.1f}s")
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 30.0)


def start(*, worker_url: str, gateway_token: str, camera_id: str,
          rtsp_url: str, session_id: str, quality: str) -> None:
    if session_id in _active:
        return
    task = asyncio.create_task(run_ingest(
        worker_url=worker_url, gateway_token=gateway_token,
        camera_id=camera_id, rtsp_url=rtsp_url,
        session_id=session_id, quality=quality,
    ))
    _active[session_id] = task


def stop(session_id: str) -> None:
    task = _active.pop(session_id, None)
    if task and not task.done():
        task.cancel()


def stop_all() -> None:
    for sid in list(_active.keys()):
        stop(sid)