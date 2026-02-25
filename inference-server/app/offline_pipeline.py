"""
Offline recognition pipeline — runs face detection + matching on RTSP frames
and pushes results via WebSocket.

Features:
  - Status heartbeats so WS stays open during reconnects
  - Latest-frame-only semantics (no frame backlog)
  - Per-camera state broadcasting
  - Always broadcasts frame results (even 0 faces) so UI can clear stale overlays
  - Persists face thumbnails to disk for event history
"""
import asyncio
import json
import logging
import os
import time
import base64
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Set

import cv2

from .config import settings
from .face_engine import detect_faces_offline, detect_faces, get_last_inference_debug
from .rtsp_stream import stream_manager

logger = logging.getLogger(__name__)

# Thumbnail persistence directory
_EVENTS_DIR = os.environ.get("EVENTS_DIR", "/data/events")


def _crop_face(frame, bbox, pad_pct: float = 0.25):
    """Crop face region from frame with padding. Returns (crop, coords) or (None, None)."""
    if frame is None:
        return None, None
    try:
        h, w = frame.shape[:2]
        raw = [float(v) for v in bbox]
        if len(raw) < 4:
            return None, None
        x1f, y1f, x2f, y2f = raw[0], raw[1], raw[2], raw[3]

        # Detect if coordinates are normalized (all in 0..1)
        all_unit = all(0 <= v <= 1.0 for v in (x1f, y1f, x2f, y2f))

        # If x2/y2 look like width/height rather than absolute x2/y2
        if x2f <= x1f or y2f <= y1f:
            x2f = x1f + max(0.0, x2f)
            y2f = y1f + max(0.0, y2f)

        # Convert normalized → absolute pixels
        if all_unit:
            x1f *= w; x2f *= w; y1f *= h; y2f *= h

        x1 = int(round(max(0.0, x1f)))
        y1 = int(round(max(0.0, y1f)))
        x2 = int(round(min(float(w), x2f)))
        y2 = int(round(min(float(h), y2f)))

        bw = max(1, x2 - x1)
        bh = max(1, y2 - y1)
        pad_x = int(bw * pad_pct)
        pad_y = int(bh * pad_pct)

        x1 = max(0, x1 - pad_x)
        y1 = max(0, y1 - pad_y)
        x2 = min(w, x2 + pad_x)
        y2 = min(h, y2 + pad_y)

        if x2 <= x1 or y2 <= y1:
            return None, None

        crop = frame[y1:y2, x1:x2]
        if crop.size == 0:
            return None, None
        return crop, (x1, y1, x2, y2)
    except Exception:
        return None, None


def _make_face_thumbnail(frame, bbox, size: int = 112, quality: int = 60) -> str | None:
    """Create lightweight JPEG data URL thumbnail from face bbox."""
    crop, _ = _crop_face(frame, bbox)
    if crop is None:
        return None
    try:
        thumb = cv2.resize(crop, (size, size), interpolation=cv2.INTER_AREA)
        ok, enc = cv2.imencode(".jpg", thumb, [cv2.IMWRITE_JPEG_QUALITY, quality])
        if not ok:
            return None
        b64 = base64.b64encode(enc.tobytes()).decode("ascii")
        return f"data:image/jpeg;base64,{b64}"
    except Exception:
        return None


def _persist_face_thumbnail(frame, bbox, tenant_id: str, camera_id: str, event_id: str, quality: int = 80) -> str | None:
    """Save face crop to disk and return the serving URL path."""
    crop, coords = _crop_face(frame, bbox, pad_pct=0.25)
    if crop is None:
        logger.warning(f"[Thumbnail] _crop_face returned None for bbox={bbox} frame_shape={frame.shape if frame is not None else None}")
        return None
    try:
        out_dir = Path(_EVENTS_DIR) / tenant_id / camera_id
        out_dir.mkdir(parents=True, exist_ok=True)
        fpath = out_dir / f"{event_id}.jpg"
        ok, enc = cv2.imencode(".jpg", crop, [cv2.IMWRITE_JPEG_QUALITY, quality])
        if not ok:
            return None
        fpath.write_bytes(enc.tobytes())
        url = f"/api/events/{event_id}/thumbnail"
        logger.info(f"[Thumbnail] Persisted {fpath} ({len(enc.tobytes())} bytes)")
        return url
    except Exception as exc:
        logger.exception(f"[Thumbnail] persist error: {exc}")
        return None

# Connected WebSocket clients per camera
_ws_clients: Dict[str, Set] = {}  # camera_id -> set of websocket objects

# WS broadcast metrics (global + per-camera)
_ws_messages_sent_total = 0
_ws_messages_window_count = 0
_ws_messages_window_start = time.time()
_ws_messages_per_sec = 0.0
_ws_last_message_at: float = 0.0

_ws_per_camera: Dict[str, dict] = {}


def _get_cam_metrics(camera_id: str) -> dict:
    m = _ws_per_camera.get(camera_id)
    if m is None:
        m = {
            "sent_total": 0,
            "window_count": 0,
            "window_start": time.time(),
            "per_sec": 0.0,
            "last_at": 0.0,
        }
        _ws_per_camera[camera_id] = m
    return m


def _update_rate(m: dict, now: float):
    elapsed = now - m["window_start"]
    if elapsed >= 2.0:
        m["per_sec"] = m["window_count"] / elapsed if elapsed > 0 else 0.0
        m["window_count"] = 0
        m["window_start"] = now


def register_ws(camera_id: str, ws):
    _ws_clients.setdefault(camera_id, set()).add(ws)
    logger.info(f"[Pipeline] WS client registered for camera {camera_id} (total: {len(_ws_clients[camera_id])})")


def unregister_ws(camera_id: str, ws):
    s = _ws_clients.get(camera_id)
    if s:
        s.discard(ws)
    logger.info(f"[Pipeline] WS client unregistered for camera {camera_id}")


async def get_ws_stats(camera_id: str | None = None) -> dict:
    """Return WS broadcast statistics (per-camera when camera_id is provided)."""
    if camera_id:
        m = _get_cam_metrics(camera_id)
        clients = len(_ws_clients.get(camera_id, set()))
        last_utc = (
            datetime.fromtimestamp(m["last_at"], tz=timezone.utc).isoformat()
            if m["last_at"]
            else None
        )
        return {
            "wsMessagesSentPerSec": round(m["per_sec"], 2),
            "wsClientsConnected": clients,
            "lastWsMessageAtUtc": last_utc,
        }

    last_utc = None
    if _ws_last_message_at:
        last_utc = datetime.fromtimestamp(_ws_last_message_at, tz=timezone.utc).isoformat()
    return {
        "wsMessagesSentTotal": _ws_messages_sent_total,
        "wsMessagesSentPerSec": round(_ws_messages_per_sec, 2),
        "wsClientsConnected": sum(len(s) for s in _ws_clients.values()),
        "lastWsMessageAtUtc": last_utc,
    }


async def _broadcast(camera_id: str, data: dict):
    global _ws_messages_sent_total, _ws_messages_window_count, _ws_messages_window_start, _ws_messages_per_sec, _ws_last_message_at
    clients = _ws_clients.get(camera_id, set()).copy()
    if not clients:
        return
    msg = json.dumps(data)
    dead = []
    cam_metrics = _get_cam_metrics(camera_id)
    for ws in clients:
        try:
            await ws.send_text(msg)
            now = time.time()
            _ws_messages_sent_total += 1
            _ws_messages_window_count += 1
            _ws_last_message_at = now

            cam_metrics["sent_total"] += 1
            cam_metrics["window_count"] += 1
            cam_metrics["last_at"] = now
        except Exception:
            dead.append(ws)
    for ws in dead:
        _ws_clients.get(camera_id, set()).discard(ws)

    # Update per-sec rate (global + per-camera)
    now = time.time()
    elapsed = now - _ws_messages_window_start
    if elapsed >= 2.0:
        _ws_messages_per_sec = _ws_messages_window_count / elapsed
        _ws_messages_window_count = 0
        _ws_messages_window_start = now
    _update_rate(cam_metrics, now)


async def _broadcast_status(camera_id: str):
    health = stream_manager.get_camera_health(camera_id)
    state = stream_manager.get_camera_state(camera_id)
    await _broadcast(camera_id, {
        "type": "status",
        "camera_id": camera_id,
        "state": state.value,
        "health": health,
    })


async def run_pipeline(db, recognition_fps: int = 5, cooldown_sec: float = 5.0):
    """
    Main recognition loop.
    - Continuously processes latest frame from active RTSP streams.
    - Sends 1s heartbeats for reconnecting/offline streams.
    - Always broadcasts frame_result (even with 0 faces).
    - Inference runs in a thread executor so MJPEG/WS aren't blocked.
    """
    import concurrent.futures
    _infer_pool = concurrent.futures.ThreadPoolExecutor(max_workers=2, thread_name_prefix="infer")
    interval = 1.0 / recognition_fps
    last_match_time: Dict[str, float] = {}
    last_heartbeat: Dict[str, float] = {}
    last_ws_log: float = 0.0

    logger.info(f"[Pipeline] Starting offline recognition loop at {recognition_fps} FPS")

    while True:
        all_camera_ids = stream_manager.all_managed_camera_ids()
        active_camera_ids = stream_manager.active_camera_ids()

        now = time.time()

        # Periodic WS debug log every 5 seconds (per active camera)
        if now - last_ws_log >= 5.0:
            for cid in active_camera_ids:
                m = _get_cam_metrics(cid)
                logger.info(
                    f"[WS] cameraId={cid} clients={len(_ws_clients.get(cid, set()))} "
                    f"sentMsgsPerSec={m['per_sec']:.1f}"
                )
            last_ws_log = now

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

                # Stage: FD/LM/FR — run in thread pool to avoid blocking async loop
                loop = asyncio.get_event_loop()
                try:
                    if settings.offline_mode:
                        faces = await loop.run_in_executor(
                            _infer_pool,
                            lambda: detect_faces_offline(
                                frame,
                                models_dir=settings.models_dir,
                                gpu=settings.gpu_enabled,
                                max_faces=settings.max_faces,
                                threshold=settings.detection_threshold,
                                source=f"rtsp:{camera_id}",
                            ),
                        )
                    else:
                        faces = await loop.run_in_executor(
                            _infer_pool,
                            lambda: detect_faces(
                                frame,
                                max_faces=settings.max_faces,
                                threshold=settings.detection_threshold,
                                source=f"rtsp:{camera_id}",
                            ),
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
                    thumb = _make_face_thumbnail(frame, face["bbox"])

                    result_entry = {
                        "bbox": face["bbox"],
                        "confidence": face["confidence"],
                        "landmarks": face.get("landmarks", []),
                        "match": None,
                        "camera_id": camera_id,
                        "timestamp": time.time(),
                        "inference_ms": round(elapsed_ms, 1),
                        "detected_face_thumbnail": thumb,
                    }

                    matched = False
                    top = None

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
                            matched = True
                            result_entry["match"] = top

                    # Log ALL detections (matched + unknown) with persisted thumbnail
                    # Use per-person cooldown only for matched faces to avoid spam
                    pid = (top["person_id"] if top else None) or f"unknown_{camera_id}"
                    t_now = time.time()
                    if t_now - last_match_time.get(pid, 0) >= cooldown_sec:
                        last_match_time[pid] = t_now
                        import uuid as _uuid
                        event_id = str(_uuid.uuid4())
                        logger.info(f"[Pipeline] Persisting thumbnail: event_id={event_id} bbox={face['bbox']} frame={frame.shape}")
                        thumb_url = _persist_face_thumbnail(frame, face["bbox"], "default", camera_id, event_id)
                        logger.info(f"[Pipeline] Thumbnail result: event_id={event_id} thumb_url={thumb_url}")
                        db.log_verification({
                            "tenant_id": "default",
                            "person_id": top["person_id"] if top else None,
                            "camera_id": camera_id,
                            "confidence": top["confidence"] if top else face["confidence"],
                            "matched": matched,
                            "mode": "identify",
                            "thumbnail_path": thumb_url,
                            "metadata": {
                                "camera_name": camera_id,
                                "source": "onvif",
                                "event_id": event_id,
                            },
                        })

                    results.append(result_entry)

                # ALWAYS broadcast — even with 0 faces so UI clears stale overlays
                ws_faces = []
                for r in results:
                    top = r.get("match")
                    ws_faces.append({
                        "bbox": r.get("bbox", []),
                        "name": (top or {}).get("display_name") if top else "Unknown",
                        "score": float((top or {}).get("confidence", 0.0)) if top else 0.0,
                        "confidence": float(r.get("confidence", 0.0)),
                        "landmarks": r.get("landmarks", []),
                        "match": top,
                        "camera_id": camera_id,
                        "timestamp": r.get("timestamp", time.time()),
                        "inference_ms": r.get("inference_ms", round(elapsed_ms, 1)),
                        "detectedFaceThumbnail": r.get("detected_face_thumbnail"),
                        "detected_face_thumbnail": r.get("detected_face_thumbnail"),
                    })

                payload = {
                    "type": "frame_result",
                    # canonical fields
                    "cameraId": camera_id,
                    "frameWidth": frame_w,
                    "frameHeight": frame_h,
                    "ts": time.time(),
                    "faces": ws_faces,
                    # backward-compatible aliases
                    "camera_id": camera_id,
                    "frame_width": frame_w,
                    "frame_height": frame_h,
                }
                await _broadcast(camera_id, payload)
                logger.info(f"[WS] Emitting recognition result for cameraId={camera_id} faces={len(ws_faces)}")

                # Keep active camera status fresh too (1s cadence)
                if now - last_heartbeat.get(camera_id, 0) >= 1.0:
                    await _broadcast_status(camera_id)
                    last_heartbeat[camera_id] = now

            except Exception as e:
                stream_manager.mark_inference_error(camera_id, "NONE", str(e))
                logger.exception(f"[Pipeline] Error processing camera {camera_id}: {e}")

        await asyncio.sleep(interval)
