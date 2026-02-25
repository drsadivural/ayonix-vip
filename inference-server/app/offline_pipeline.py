"""
Offline recognition pipeline — runs face detection + matching on RTSP frames
and pushes results via WebSocket.

Features:
  - Status heartbeats so WS stays open during reconnects
  - Latest-frame-only semantics (no frame backlog)
  - Per-camera state broadcasting
  - Unified frame preprocessing before detection
"""
import asyncio
import json
import logging
import time
from typing import Dict, Set

from .config import settings
from .face_engine import detect_faces_offline, detect_faces, get_last_inference_debug
from .rtsp_stream import stream_manager

logger = logging.getLogger(__name__)

# Connected WebSocket clients per camera
_ws_clients: Dict[str, Set] = {}  # camera_id -> set of websocket objects


def register_ws(camera_id: str, ws):
    _ws_clients.setdefault(camera_id, set()).add(ws)
    logger.info(f"[Pipeline] WS client registered for camera {camera_id} (total: {len(_ws_clients[camera_id])})")


def unregister_ws(camera_id: str, ws):
    s = _ws_clients.get(camera_id)
    if s:
        s.discard(ws)
    logger.info(f"[Pipeline] WS client unregistered for camera {camera_id}")



async def _broadcast_status(camera_id: str):
    health = stream_manager.get_camera_health(camera_id)
    state = stream_manager.get_camera_state(camera_id)
    await _broadcast(camera_id, {
        "type": "status",
        "camera_id": camera_id,
        "state": state.value,
        "health": health,
    })


async def get_ws_stats() -> dict:
    """Return WS broadcast statistics."""
    return {
        "wsMessagesSentTotal": _ws_messages_sent_total,
        "wsClientsConnected": sum(len(s) for s in _ws_clients.values()),
    }


_ws_messages_sent_total = 0


async def _broadcast(camera_id: str, data: dict):
    global _ws_messages_sent_total
    clients = _ws_clients.get(camera_id, set()).copy()
    if not clients:
        return
    msg = json.dumps(data)
    dead = []
    for ws in clients:
        try:
            await ws.send_text(msg)
            _ws_messages_sent_total += 1
        except Exception:
            dead.append(ws)
    for ws in dead:
        _ws_clients.get(camera_id, set()).discard(ws)


async def run_pipeline(db, recognition_fps: int = 10, cooldown_sec: float = 5.0):
    """
    Main recognition loop.
    - Continuously processes latest frame from active RTSP streams.
    - Sends 1s heartbeats for reconnecting/offline streams.
    """
    interval = 1.0 / recognition_fps
    last_match_time: Dict[str, float] = {}
    last_heartbeat: Dict[str, float] = {}

    logger.info(f"[Pipeline] Starting offline recognition loop at {recognition_fps} FPS")

    while True:
        all_camera_ids = stream_manager.all_managed_camera_ids()
        active_camera_ids = stream_manager.active_camera_ids()

        now = time.time()

        # Always send heartbeat every 1s for non-active cameras (CONNECTING/RECONNECTING/OFFLINE)
        for camera_id in all_camera_ids:
            if camera_id not in active_camera_ids and now - last_heartbeat.get(camera_id, 0) >= 1.0:
                await _broadcast_status(camera_id)
                last_heartbeat[camera_id] = now

        for camera_id in active_camera_ids:
            frame = stream_manager.get_frame(camera_id)
            if frame is None:
                if now - last_heartbeat.get(camera_id, 0) >= 1.0:
                    await _broadcast_status(camera_id)
                    last_heartbeat[camera_id] = now
                continue

            # Get frame dimensions for coordinate normalization
            frame_h, frame_w = frame.shape[:2]

            try:
                t0 = time.time()
                # Always set stage to FD when we have a frame (not NONE)
                stream_manager.set_last_model_stage(camera_id, "FD")

                # Unified preprocessing now happens inside detect_faces[_offline]
                stream_manager.mark_frame_delivered(camera_id)

                # Stage: FD/LM/FR (inside shared engine)
                try:
                    if settings.offline_mode:
                        faces = detect_faces_offline(
                            frame,
                            models_dir=settings.models_dir,
                            gpu=settings.gpu_enabled,
                            max_faces=settings.max_faces,
                            threshold=settings.detection_threshold,
                            source=f"rtsp:{camera_id}",
                        )
                    else:
                        faces = detect_faces(
                            frame,
                            max_faces=settings.max_faces,
                            threshold=settings.detection_threshold,
                            source=f"rtsp:{camera_id}",
                        )
                except Exception as e:
                    stream_manager.mark_inference_error(camera_id, "FD", str(e))
                    logger.exception(f"[Pipeline] FD stage failed for camera {camera_id}")
                    continue

                debug_info = get_last_inference_debug(f"rtsp:{camera_id}")
                if debug_info:
                    stream_manager.set_last_frame_info(camera_id, debug_info)
                    stream_manager.set_last_model_stage(camera_id, debug_info.get("lastModelStage", "FD"))
                stream_manager.mark_faces_detected(camera_id, len(faces))

                elapsed_ms = (time.time() - t0) * 1000

                results = []
                for face in faces:
                    result_entry = {
                        "bbox": face["bbox"],
                        "confidence": face["confidence"],
                        "landmarks": face.get("landmarks", []),
                        "match": None,
                        "camera_id": camera_id,
                        "timestamp": time.time(),
                        "inference_ms": round(elapsed_ms, 1),
                    }

                    if face.get("embedding"):
                        try:
                            stream_manager.set_last_model_stage(camera_id, "MATCH")
                            match_result = db.identify(
                                tenant_id="default",
                                embedding=face["embedding"],
                                threshold=settings.recognition_threshold,
                            )
                        except Exception as e:
                            stream_manager.mark_inference_error(camera_id, "MATCH", str(e))
                            logger.exception(f"[Pipeline] MATCH stage failed for camera {camera_id}")
                            results.append(result_entry)
                            continue

                        top = match_result.get("top_match")

                        if top:
                            pid = top["person_id"]
                            t_now = time.time()
                            if t_now - last_match_time.get(pid, 0) < cooldown_sec:
                                result_entry["match"] = top
                                results.append(result_entry)
                                continue
                            last_match_time[pid] = t_now

                            db.log_verification({
                                "tenant_id": "default",
                                "person_id": pid,
                                "camera_id": camera_id,
                                "confidence": top["confidence"],
                                "matched": True,
                                "mode": "identify",
                            })

                            result_entry["match"] = top

                    results.append(result_entry)

                # Always broadcast when we have faces (even unrecognized)
                if results:
                    logger.debug(f"[WS] Emitting recognition result for cameraId={camera_id} faces={len(results)}")
                    await _broadcast(camera_id, {
                        "type": "recognition_results",
                        "camera_id": camera_id,
                        "frame_width": frame_w,
                        "frame_height": frame_h,
                        "faces": results,
                    })

                # Keep active camera status fresh too (1s cadence)
                if now - last_heartbeat.get(camera_id, 0) >= 1.0:
                    await _broadcast_status(camera_id)
                    last_heartbeat[camera_id] = now

            except Exception as e:
                stream_manager.mark_inference_error(camera_id, "NONE", str(e))
                logger.exception(f"[Pipeline] Error processing camera {camera_id}: {e}")

        await asyncio.sleep(interval)
