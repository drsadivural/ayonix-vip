"""
Offline recognition pipeline — runs face detection + matching on RTSP frames
and pushes results via WebSocket.

Features:
  - FaceTracker-based event deduplication (one face = one event)
  - Static face detection (posters/photos don't generate repeated events)
  - Track lifecycle: TRACK_CREATED → TRACK_UPDATED → TRACK_CLOSED
  - Status heartbeats so WS stays open during reconnects
  - Latest-frame-only semantics (no frame backlog)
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
from .face_tracker import FaceTracker, TrackerConfig
from .rtsp_stream import stream_manager
from . import alerting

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


async def run_pipeline(db, recognition_fps: int = 5):
    """
    Main recognition loop with face tracking and event deduplication.

    - Uses FaceTracker to maintain persistent track_ids across frames
    - Creates events only when a track matures (>1s duration)
    - Updates existing events instead of creating duplicates
    - Detects static faces (posters/photos) and suppresses repeated events
    - Always broadcasts frame_result (even with 0 faces) so UI can clear stale overlays
    """
    import concurrent.futures
    _infer_pool = concurrent.futures.ThreadPoolExecutor(max_workers=2, thread_name_prefix="infer")
    interval = 1.0 / recognition_fps
    last_heartbeat: Dict[str, float] = {}
    last_ws_log: float = 0.0

    # Initialize tracker with production config
    tracker_config = TrackerConfig(
        iou_threshold=0.25,
        embedding_sim_threshold=0.55,
        max_lost_frames=30,  # ~6s at 5fps
        min_event_duration_sec=1.0,
        reappearance_window_sec=15.0,
        static_movement_threshold=0.01,
        static_frames_threshold=150,  # ~30s at 5fps
        static_auto_close_sec=300.0,
        max_active_tracks=100,
        history_retention_sec=120.0,
    )
    tracker = FaceTracker(tracker_config)

    # Map: track_id -> event_id (to know which DB row to update)
    track_event_map: Dict[str, str] = {}
    # Track update throttle: don't update DB every frame
    last_event_update: Dict[str, float] = {}
    EVENT_UPDATE_INTERVAL = 2.0  # seconds between DB updates for same event

    logger.info(f"[Pipeline] Starting tracked recognition loop at {recognition_fps} FPS")

    while True:
        all_camera_ids = stream_manager.all_managed_camera_ids()
        active_camera_ids = stream_manager.active_camera_ids()

        now = time.time()

        # Periodic WS debug log every 5 seconds (per active camera)
        if now - last_ws_log >= 5.0:
            for cid in active_camera_ids:
                m = _get_cam_metrics(cid)
                active_tracks = tracker.get_tracks(cid)
                logger.info(
                    f"[WS] cameraId={cid} clients={len(_ws_clients.get(cid, set()))} "
                    f"sentMsgsPerSec={m['per_sec']:.1f} activeTracks={len(active_tracks)}"
                )
            last_ws_log = now

        # Always send heartbeat every 1s for non-active cameras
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

            frame_h, frame_w = frame.shape[:2]

            try:
                t0 = time.time()
                stream_manager.set_last_model_stage(camera_id, "FD")
                stream_manager.mark_frame_delivered(camera_id)

                # Run detection in thread pool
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

                # ── Run matching for each detected face ──
                detections_for_tracker = []
                face_thumbnails = {}  # index -> thumbnail data url

                for fi, face in enumerate(faces):
                    thumb = _make_face_thumbnail(frame, face["bbox"])
                    face_thumbnails[fi] = thumb

                    det = {
                        "bbox": face["bbox"],
                        "confidence": face["confidence"],
                        "embedding": face.get("embedding"),
                        "match": None,
                        "landmarks": face.get("landmarks", []),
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
                            detections_for_tracker.append(det)
                            continue

                        top = match_result.get("top_match")
                        if top:
                            det["match"] = top

                    detections_for_tracker.append(det)

                # ── Update tracker ──
                active_tracks = tracker.update(camera_id, detections_for_tracker, frame_w, frame_h)

                # ── Event creation/update based on track state ──
                now_iso = datetime.utcnow().isoformat()
                for track in active_tracks:
                    # Skip static faces for new event creation (but still update existing)
                    if track.is_static and not track.event_created:
                        continue

                    # Only create event after track has matured
                    if not track.event_created and track.duration_sec >= tracker_config.min_event_duration_sec:
                        # CREATE new event
                        import uuid as _uuid
                        event_id = str(_uuid.uuid4())
                        track.event_id = event_id
                        track.event_created = True
                        track_event_map[track.track_id] = event_id

                        # Persist thumbnail
                        thumb_url = _persist_face_thumbnail(frame, track.bbox, "default", camera_id, event_id)
                        track.thumbnail_url = thumb_url

                        matched = track.identity_id is not None
                        db.log_verification({
                            "tenant_id": "default",
                            "person_id": track.identity_id,
                            "camera_id": camera_id,
                            "confidence": track.best_confidence if matched else 0,
                            "matched": matched,
                            "mode": "identify",
                            "thumbnail_path": thumb_url,
                            "track_id": track.track_id,
                            "first_seen": now_iso,
                            "last_seen": now_iso,
                            "duration_seconds": track.duration_sec,
                            "frame_count": track.frame_count,
                            "is_static": track.is_static,
                            "metadata": {
                                "camera_name": camera_id,
                                "source": "onvif",
                                "event_id": event_id,
                                "track_id": track.track_id,
                            },
                        })
                        logger.info(
                            f"EVENT_CREATED event={event_id[:8]} track={track.track_id[:8]} "
                            f"cam={camera_id[:8]} identity={track.identity_name or 'unknown'}"
                        )

                        # ── Enqueue alerts (non-blocking) ──
                        try:
                            alerting.enqueue_event_alerts(db, {
                                "event_id": event_id,
                                "tenant_id": "default",
                                "camera_id": camera_id,
                                "camera_name": camera_id,
                                "person_id": track.identity_id,
                                "identity_name": track.identity_name,
                                "tags": getattr(track, "identity_tags", []) or [],
                                "confidence": track.best_confidence if matched else 0,
                                "thumbnail_url": thumb_url,
                                "track_id": track.track_id,
                                "timestamp": now_iso,
                            })
                        except Exception:
                            logger.exception("[Pipeline] alert enqueue failed")

                    elif track.event_created and track.event_id:
                        # UPDATE existing event (throttled)
                        last_upd = last_event_update.get(track.event_id, 0)
                        if now - last_upd >= EVENT_UPDATE_INTERVAL:
                            last_event_update[track.event_id] = now
                            matched = track.identity_id is not None
                            db.update_tracked_event(
                                event_id=track.event_id,
                                last_seen=now_iso,
                                duration_seconds=track.duration_sec,
                                frame_count=track.frame_count,
                                confidence=track.best_confidence if matched else None,
                                person_id=track.identity_id,
                                is_static=track.is_static,
                            )

                # ── ALWAYS broadcast WS (even with 0 faces) ──
                ws_faces = []
                for fi, det in enumerate(detections_for_tracker):
                    top = det.get("match")
                    ws_faces.append({
                        "bbox": det.get("bbox", []),
                        "name": (top or {}).get("display_name") if top else "Unknown",
                        "score": float((top or {}).get("confidence", 0.0)) if top else 0.0,
                        "confidence": float(det.get("confidence", 0.0)),
                        "landmarks": det.get("landmarks", []),
                        "match": top,
                        "camera_id": camera_id,
                        "timestamp": time.time(),
                        "inference_ms": round(elapsed_ms, 1),
                        "detectedFaceThumbnail": face_thumbnails.get(fi),
                        "detected_face_thumbnail": face_thumbnails.get(fi),
                    })

                payload = {
                    "type": "frame_result",
                    "cameraId": camera_id,
                    "frameWidth": frame_w,
                    "frameHeight": frame_h,
                    "ts": time.time(),
                    "faces": ws_faces,
                    "camera_id": camera_id,
                    "frame_width": frame_w,
                    "frame_height": frame_h,
                }
                await _broadcast(camera_id, payload)

                # Keep active camera status fresh too (1s cadence)
                if now - last_heartbeat.get(camera_id, 0) >= 1.0:
                    await _broadcast_status(camera_id)
                    last_heartbeat[camera_id] = now

            except Exception as e:
                stream_manager.mark_inference_error(camera_id, "NONE", str(e))
                logger.exception(f"[Pipeline] Error processing camera {camera_id}: {e}")

        await asyncio.sleep(interval)
