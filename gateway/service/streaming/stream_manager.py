"""Reference-counted registry of FFmpegWorker instances.

Many viewers can subscribe to the same (camera_id, quality) pair — only one
RTSP pull is opened per channel. When the last viewer disconnects the worker
is killed, freeing memory and CPU.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Dict, Tuple

from .ffmpeg_worker import FFmpegWorker

logger = logging.getLogger("ayonix.streaming.manager")

MAX_WORKERS = 32

_workers: Dict[Tuple[str, str], FFmpegWorker] = {}
_lock = asyncio.Lock()


_FPS_BY_QUALITY = {"sub": 15, "main": 25, "low": 5}
# Live view sizes. main is the camera's own resolution up to 1280 wide: a 4K
# camera's full frames as JPEG are megabytes each, too heavy to play smoothly
# through the relay; smaller cameras are not scaled up.
_SCALE_BY_QUALITY = {"sub": "'min(640,iw)':-2", "main": "'min(1280,iw)':-2", "low": "'min(320,iw)':-2"}


async def get_or_create(camera_id: str, rtsp_url: str, quality: str = "sub") -> FFmpegWorker:
    key = (camera_id, quality)
    async with _lock:
        worker = _workers.get(key)
        if worker is None:
            if len(_workers) >= MAX_WORKERS:
                # Evict an idle worker (refcount==0).
                for k, w in list(_workers.items()):
                    if w.refcount == 0:
                        await w.stop()
                        _workers.pop(k, None)
                        break
                else:
                    raise RuntimeError("Stream worker pool exhausted")
            worker = FFmpegWorker(
                rtsp_url,
                fps=_FPS_BY_QUALITY.get(quality, 10),
                scale=_SCALE_BY_QUALITY.get(quality),
            )
            _workers[key] = worker
            await worker.start()
        worker.refcount += 1
        logger.debug(f"worker {key} refcount={worker.refcount}")
        return worker


async def release(camera_id: str, quality: str = "sub") -> None:
    key = (camera_id, quality)
    async with _lock:
        worker = _workers.get(key)
        if not worker:
            return
        worker.refcount = max(0, worker.refcount - 1)
        if worker.refcount == 0:
            await worker.stop()
            _workers.pop(key, None)
            logger.info(f"worker {key} stopped (no viewers)")


def stats() -> dict:
    return {
        "active": len(_workers),
        "items": [
            {"camera_id": k[0], "quality": k[1], "viewers": w.refcount,
             "last_frame_age_sec": (None if not w.last_frame_at else round(__import__('time').time() - w.last_frame_at, 2))}
            for k, w in _workers.items()
        ],
    }