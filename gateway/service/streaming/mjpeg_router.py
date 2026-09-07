"""HTTP MJPEG endpoint for the gateway.

`GET /v1/stream/{camera_id}/mjpeg?quality=sub|main|low`

Looks up the camera's RTSP URL from the local SQLite registry, opens (or
reuses) a shared FFmpeg worker, and streams MJPEG to the browser <img>.
"""
from __future__ import annotations

import asyncio
import logging
from typing import AsyncIterator

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

from .. import camera_registry
from . import stream_manager

logger = logging.getLogger("ayonix.streaming.router")

router = APIRouter(prefix="/v1/stream", tags=["streaming"])

_BOUNDARY = "ayonixframe"


@router.get("/stats")
async def stats():
    return stream_manager.stats()


@router.get("/{camera_id}/mjpeg")
async def mjpeg(camera_id: str, request: Request, quality: str = "sub"):
    # Needs the real RTSP credentials to open the stream.
    cam = camera_registry.get_camera_with_secrets(camera_id)
    if not cam:
        raise HTTPException(404, "camera not found")
    rtsp = cam.get("substream_url") if quality == "sub" and cam.get("substream_url") else cam.get("rtsp_url")
    if not rtsp:
        raise HTTPException(400, "camera has no rtsp_url")

    worker = await stream_manager.get_or_create(camera_id, rtsp, quality=quality)

    async def gen() -> AsyncIterator[bytes]:
        try:
            last_sent_at = 0.0
            while True:
                if await request.is_disconnected():
                    return
                try:
                    await asyncio.wait_for(worker.frame_event.wait(), timeout=2.0)
                except asyncio.TimeoutError:
                    # Re-emit last frame so the client doesn't time-out.
                    pass
                frame = worker.latest_frame
                if frame and worker.last_frame_at != last_sent_at:
                    last_sent_at = worker.last_frame_at
                    yield (
                        b"--" + _BOUNDARY.encode() + b"\r\n"
                        b"Content-Type: image/jpeg\r\n"
                        b"Content-Length: " + str(len(frame)).encode() + b"\r\n\r\n"
                        + frame + b"\r\n"
                    )
        finally:
            await stream_manager.release(camera_id, quality=quality)

    return StreamingResponse(
        gen(),
        media_type=f"multipart/x-mixed-replace; boundary={_BOUNDARY}",
        headers={"Cache-Control": "no-cache, private", "Pragma": "no-cache"},
    )