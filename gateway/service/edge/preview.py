"""
Live view of a camera this device's face processing reads (an AI box's).

The worker reading the camera already has its frames, so live view takes
them from there rather than opening the camera a second time: while the
relay's ingest socket draws on this source, the worker keeps its newest
frame as JPEG with the faces it follows (worker.py, publish_preview).
"""
from __future__ import annotations

import asyncio
import time
from typing import Any, Callable, Optional

from ..relay.ingest_ws import Frame

POLL_SEC = 0.01


class PreviewSource:
    """Frames of one camera from its edge worker, for ingest_ws."""

    reconnect_on_stall = False  # the worker reconnects to the camera itself
    codec = "mjpeg"

    def __init__(self, camera_id: str, worker_for: Callable[[str], Optional[Any]], hosted: Callable[[str], bool]):
        self.camera_id = camera_id
        self._worker_for = worker_for
        self._hosted = hosted
        self._seen = 0
        self.fps = 25
        # The frame width to ask the worker for (None: its own default).
        self.max_width: Optional[int] = None

    def set_quality(self, quality: str) -> None:
        """What the viewer asked for: "sub" (a grid cell) gets smaller frames,
        cheaper to make and to send; "main" (one camera) the full preview."""
        from .worker import PREVIEW_MAX_WIDTH, PREVIEW_SUB_WIDTH

        self.max_width = PREVIEW_SUB_WIDTH if quality == "sub" else PREVIEW_MAX_WIDTH

    async def open(self) -> None:
        # From the next frame on: the worker may still hold the last one of
        # an earlier session, minutes old, with its faces.
        worker = self._worker_for(self.camera_id)
        self._seen = worker.preview[0] if worker is not None else 0

    async def next_frame(self, timeout: float) -> Optional[Frame]:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if not self._hosted(self.camera_id):
                raise LookupError("this device no longer hosts the camera")
            worker = self._worker_for(self.camera_id)
            if worker is not None:
                if self.max_width:
                    worker.want_preview(self.max_width)
                else:
                    worker.want_preview()
                number, jpeg, faces = worker.preview
                if number != self._seen and jpeg:
                    self._seen = number
                    return Frame(jpeg, faces)
            await asyncio.sleep(POLL_SEC)
        return None

    def stalled(self) -> str:
        worker = self._worker_for(self.camera_id)
        stats = getattr(worker, "stats", None) or {}
        if stats.get("state") == "error" and stats.get("last_error"):
            return f"The device cannot read the camera: {stats['last_error']}"
        if worker is None:
            return "The device has not started this camera yet"
        return "No frames from the camera for 8s"

    async def close(self) -> None:
        return None
