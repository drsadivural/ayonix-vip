"""
Offline recognition pipeline — runs face detection + matching on RTSP frames
and pushes results via WebSocket.
"""
import asyncio
import json
import logging
import time
from typing import Dict, Set

from .config import settings
from .face_engine import detect_faces_offline, detect_faces
from .rtsp_stream import stream_manager

logger = logging.getLogger(__name__)

# Connected WebSocket clients per camera
_ws_clients: Dict[str, Set] = {}  # camera_id -> set of websocket objects


def register_ws(camera_id: str, ws):
    _ws_clients.setdefault(camera_id, set()).add(ws)


def unregister_ws(camera_id: str, ws):
    s = _ws_clients.get(camera_id)
    if s:
        s.discard(ws)


async def _broadcast(camera_id: str, data: dict):
    clients = _ws_clients.get(camera_id, set()).copy()
    msg = json.dumps(data)
    dead = []
    for ws in clients:
        try:
            await ws.send_text(msg)
        except Exception:
            dead.append(ws)
    for ws in dead:
        _ws_clients.get(camera_id, set()).discard(ws)


async def run_pipeline(db, recognition_fps: int = 5, cooldown_sec: float = 5.0):
    """
    Main recognition loop. Runs continuously, processing frames from all active cameras.
    """
    interval = 1.0 / recognition_fps
    last_match_time: Dict[str, float] = {}  # person_id -> last match timestamp

    logger.info(f"[Pipeline] Starting offline recognition loop at {recognition_fps} FPS")

    while True:
        camera_ids = stream_manager.active_camera_ids()

        for camera_id in camera_ids:
            frame = stream_manager.get_frame(camera_id)
            if frame is None:
                continue

            try:
                t0 = time.time()

                # Detect faces
                if settings.offline_mode:
                    faces = detect_faces_offline(
                        frame,
                        models_dir=settings.models_dir,
                        gpu=settings.gpu_enabled,
                        max_faces=settings.max_faces,
                        threshold=settings.detection_threshold,
                    )
                else:
                    faces = detect_faces(
                        frame,
                        max_faces=settings.max_faces,
                        threshold=settings.detection_threshold,
                    )

                elapsed_ms = (time.time() - t0) * 1000

                results = []
                for face in faces:
                    if not face.get("embedding"):
                        continue

                    # Run identification
                    match_result = db.identify(
                        tenant_id="default",
                        embedding=face["embedding"],
                        threshold=settings.recognition_threshold,
                    )

                    top = match_result.get("top_match")

                    # Cooldown check
                    if top:
                        pid = top["person_id"]
                        now = time.time()
                        if now - last_match_time.get(pid, 0) < cooldown_sec:
                            continue
                        last_match_time[pid] = now

                        # Log event
                        db.log_verification({
                            "tenant_id": "default",
                            "person_id": pid,
                            "camera_id": camera_id,
                            "confidence": top["confidence"],
                            "matched": True,
                            "mode": "identify",
                        })

                    results.append({
                        "bbox": face["bbox"],
                        "confidence": face["confidence"],
                        "landmarks": face.get("landmarks", []),
                        "match": top,
                        "camera_id": camera_id,
                        "timestamp": time.time(),
                        "inference_ms": round(elapsed_ms, 1),
                    })

                if results:
                    await _broadcast(camera_id, {
                        "type": "recognition_results",
                        "camera_id": camera_id,
                        "faces": results,
                    })

            except Exception as e:
                logger.error(f"[Pipeline] Error processing camera {camera_id}: {e}")

        await asyncio.sleep(interval)
