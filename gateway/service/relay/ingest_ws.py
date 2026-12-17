"""Per-camera outbound ingest WebSocket to the live view relay.

Takes frames from a source and pushes them as binary messages, in the wire
format documented in `cloudflare/relay-edge/README.md`:

    [u32 ts_ms LE][u32 seq LE][u16 fps LE][u16 codec_len LE][codec][JPEG]

Two sources: the gateway's own `FFmpegWorker` for a camera in its registry
(`FFmpegSource`), and for a camera the face processing hosts (an AI box's),
the frames it already reads (edge/preview.py), with the faces it found: a
`{"type": "faces", "seq": n, ...}` message goes ahead of frame n, for the
console to draw.

One ingest socket per session; the relay's `STREAM_STOP` ends it. So does
the relay closing it as replaced (4000), unwatched (4001) or revoked (4003),
or refusing it: those are final, and the relay asks again if it wants more.
"""
from __future__ import annotations

import asyncio
import json
import logging
import struct
import time
from dataclasses import dataclass
from typing import Any, Dict, Optional

import websockets

logger = logging.getLogger("ayonix.relay.ingest")

_active: Dict[str, asyncio.Task] = {}  # session_id → task

FINAL_CLOSE_CODES = (4000, 4001, 4003)
NO_FRAMES_SEC = 8.0


def _frame_envelope(jpeg: bytes, seq: int, fps: int, codec: str = "mjpeg") -> bytes:
    codec_b = codec.encode()
    return (
        struct.pack("<IIHH", int(time.time() * 1000) & 0xFFFFFFFF, seq & 0xFFFFFFFF, max(0, min(fps, 65535)), len(codec_b))
        + codec_b + jpeg
    )


@dataclass
class Frame:
    jpeg: bytes
    # What to draw on it (the faces found), or None.
    faces: Optional[Dict[str, Any]] = None


class FFmpegSource:
    """A camera from the gateway's own registry, through the shared FFmpeg worker."""

    reconnect_on_stall = True
    codec = "mjpeg"
    fps = 10

    def __init__(self, camera_id: str, rtsp_url: str, quality: str = "sub"):
        self.camera_id = camera_id
        self._url = rtsp_url
        self._quality = quality
        self._worker = None
        self._last = 0.0

    async def open(self) -> None:
        from ..streaming import stream_manager

        self._worker = await stream_manager.get_or_create(self.camera_id, self._url, quality=self._quality)

    async def next_frame(self, timeout: float) -> Optional[Frame]:
        worker = self._worker
        deadline = time.monotonic() + timeout
        while True:
            left = deadline - time.monotonic()
            if left <= 0:
                return None
            try:
                await asyncio.wait_for(worker.frame_event.wait(), timeout=left)
            except asyncio.TimeoutError:
                return None
            if worker.last_frame_at == self._last:
                await asyncio.sleep(0.01)
                continue
            self._last = worker.last_frame_at
            if worker.latest_frame:
                return Frame(worker.latest_frame)

    def stalled(self) -> str:
        return "No frames decoded for 8s"

    async def close(self) -> None:
        if self._worker is not None:
            from ..streaming import stream_manager

            self._worker = None
            await stream_manager.release(self.camera_id, quality=self._quality)


async def run_ingest(
    *, worker_url: str, gateway_token: str, camera_id: str, session_id: str,
    source, connect_kwargs: Optional[Dict[str, Any]] = None,
) -> None:
    """Open the ingest socket and push the source's frames until stopped."""
    url = (
        f"{worker_url.rstrip('/').replace('https://', 'wss://', 1).replace('http://', 'ws://', 1)}"
        f"/v1/gateway/ingest?camera_id={camera_id}&session_id={session_id}&token={gateway_token}"
    )
    seq = 0
    backoff = 1.0
    while True:
        try:
            logger.info(f"[{camera_id}] live view: connecting")
            async with websockets.connect(url, ping_interval=20, ping_timeout=20, max_size=2**22,
                                          **(connect_kwargs or {})) as ws:
                await source.open()
                # The relay closing it (nobody watches any more, say) ends the
                # wait for the next frame at once.
                closed = asyncio.ensure_future(ws.wait_closed())
                nxt = None
                try:
                    if getattr(source, "reconnect_on_stall", False):
                        await ws.send(json.dumps({"type": "status", "status": "rtsp_connected", "codec": "h264"}))
                    first = True
                    backoff = 1.0
                    while True:
                        nxt = asyncio.ensure_future(source.next_frame(NO_FRAMES_SEC))
                        await asyncio.wait({nxt, closed}, return_when=asyncio.FIRST_COMPLETED)
                        if closed.done():
                            nxt.cancel()
                            if ws.close_code in FINAL_CLOSE_CODES:
                                logger.info(f"[{camera_id}] live view: the relay ended it ({ws.close_code})")
                                return
                            raise ConnectionError(f"the relay closed the connection ({ws.close_code})")
                        frame = nxt.result()
                        if frame is None:
                            await ws.send(json.dumps({"type": "error", "code": "no_frames", "message": source.stalled()}))
                            if getattr(source, "reconnect_on_stall", False):
                                raise RuntimeError("no_frames_8s")
                            continue
                        seq += 1
                        if frame.faces is not None:
                            await ws.send(json.dumps({"type": "faces", "seq": seq & 0xFFFFFFFF, **frame.faces}))
                        await ws.send(_frame_envelope(frame.jpeg, seq, int(getattr(source, "fps", 10)), source.codec))
                        if first:
                            first = False
                            await ws.send(json.dumps({
                                "type": "status", "status": "frames_decoded",
                                "codec": source.codec, "fps": int(getattr(source, "fps", 10)),
                            }))
                            logger.info(f"[{camera_id}] live view: first frame sent (session={session_id})")
                finally:
                    # Stopped while waiting for a frame: the wait ends too (it
                    # would keep the camera's preview on).
                    if nxt is not None:
                        nxt.cancel()
                    closed.cancel()
                    await source.close()
        except asyncio.CancelledError:
            logger.info(f"[{camera_id}] live view: stopped")
            return
        except websockets.exceptions.ConnectionClosed as e:
            code = getattr(getattr(e, "rcvd", None), "code", None)
            if code in FINAL_CLOSE_CODES:
                logger.info(f"[{camera_id}] live view: the relay ended it ({code})")
                return
            logger.warning(f"[{camera_id}] live view: connection lost ({code}); reconnect in {backoff:.1f}s")
        except Exception as e:
            status = getattr(e, "status_code", None) or getattr(getattr(e, "response", None), "status_code", None)
            if status in (400, 401, 403, 404):
                logger.warning(f"[{camera_id}] live view: the relay refused it (HTTP {status})")
                return
            logger.warning(f"[{camera_id}] live view: {e}; reconnect in {backoff:.1f}s")
        await asyncio.sleep(backoff)
        backoff = min(backoff * 2, 30.0)


def start(*, worker_url: str, gateway_token: str, camera_id: str, session_id: str,
          source, connect_kwargs: Optional[Dict[str, Any]] = None) -> None:
    if session_id in _active:
        return
    task = asyncio.create_task(run_ingest(
        worker_url=worker_url, gateway_token=gateway_token,
        camera_id=camera_id, session_id=session_id,
        source=source, connect_kwargs=connect_kwargs,
    ))
    _active[session_id] = task
    # Ended by itself (refused, or the relay closed it for good): the relay
    # may ask again with the same session.
    task.add_done_callback(lambda t, sid=session_id: _active.pop(sid, None) if _active.get(sid) is t else None)


def stop(session_id: str) -> None:
    task = _active.pop(session_id, None)
    if task and not task.done():
        task.cancel()


def stop_all() -> None:
    for sid in list(_active.keys()):
        stop(sid)
