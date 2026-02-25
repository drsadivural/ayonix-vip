"""
Production face tracker with IoU + embedding-based multi-object tracking,
static face detection, and event deduplication.

Replaces naive per-frame cooldown with persistent track lifecycle:
  TRACK_CREATED → TRACK_UPDATED → TRACK_CLOSED

One face = one continuous event. No event flooding.
"""
import logging
import time
import uuid
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

import numpy as np

logger = logging.getLogger(__name__)

# ── Configuration ──

@dataclass
class TrackerConfig:
    # IoU threshold for bbox matching
    iou_threshold: float = 0.25
    # Embedding cosine similarity threshold for identity matching
    embedding_sim_threshold: float = 0.55
    # Max frames a track survives without a match before closing
    max_lost_frames: int = 30  # ~6s at 5fps
    # Minimum seconds a face must persist before creating an event
    min_event_duration_sec: float = 1.0
    # Reappearance window: merge with previous event if same identity returns
    reappearance_window_sec: float = 15.0
    # Static face detection: max bbox center movement (normalized coords) across N frames
    static_movement_threshold: float = 0.01  # 1% of frame
    static_frames_threshold: int = 150  # ~30s at 5fps → mark as static
    # Auto-close static events after this many seconds
    static_auto_close_sec: float = 300.0  # 5 minutes
    # Max tracks to prevent memory leaks
    max_active_tracks: int = 100
    # Cleanup interval for closed tracks history
    history_retention_sec: float = 120.0


def _iou(a: Tuple[float, float, float, float], b: Tuple[float, float, float, float]) -> float:
    """Compute IoU between two (x1,y1,x2,y2) bboxes."""
    x1 = max(a[0], b[0])
    y1 = max(a[1], b[1])
    x2 = min(a[2], b[2])
    y2 = min(a[3], b[3])
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    area_a = max(0, a[2] - a[0]) * max(0, a[3] - a[1])
    area_b = max(0, b[2] - b[0]) * max(0, b[3] - b[1])
    union = area_a + area_b - inter
    return inter / union if union > 0 else 0.0


def _cosine_sim(a: np.ndarray, b: np.ndarray) -> float:
    """Cosine similarity between two vectors."""
    na = np.linalg.norm(a)
    nb = np.linalg.norm(b)
    if na == 0 or nb == 0:
        return 0.0
    return float(np.dot(a, b) / (na * nb))


def _bbox_center(bbox: Tuple[float, float, float, float]) -> Tuple[float, float]:
    return ((bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2)


@dataclass
class FaceTrack:
    """Represents a single tracked face across frames."""
    track_id: str
    camera_id: str
    # Current state
    state: str = "active"  # active | lost | closed
    # Identity
    identity_id: Optional[str] = None  # person_id if recognized
    identity_name: Optional[str] = None
    identity_tags: Optional[List[str]] = None
    best_confidence: float = 0.0
    # Latest embedding for re-identification
    embedding: Optional[np.ndarray] = None
    # Bbox history for static detection (normalized coords)
    bbox: Tuple[float, float, float, float] = (0, 0, 0, 0)
    bbox_history: List[Tuple[float, float]] = field(default_factory=list)  # centers
    # Timing
    first_seen: float = 0.0
    last_seen: float = 0.0
    frame_count: int = 0
    lost_frame_count: int = 0
    # Static detection
    is_static: bool = False
    static_frame_count: int = 0
    # Event
    event_id: Optional[str] = None
    event_created: bool = False
    thumbnail_url: Optional[str] = None

    @property
    def duration_sec(self) -> float:
        return self.last_seen - self.first_seen

    @property
    def is_mature(self) -> bool:
        """Has the track persisted long enough to warrant an event?"""
        return self.duration_sec >= 1.0  # configurable via TrackerConfig


@dataclass
class ClosedTrackRecord:
    """Lightweight record of a recently closed track for reappearance matching."""
    track_id: str
    identity_id: Optional[str]
    embedding: Optional[np.ndarray]
    event_id: Optional[str]
    closed_at: float
    camera_id: str


class FaceTracker:
    """
    Multi-camera face tracker with event deduplication.
    
    Per camera, maintains active tracks. Uses IoU for spatial matching
    and embedding cosine similarity for identity continuity.
    """

    def __init__(self, config: TrackerConfig | None = None):
        self.config = config or TrackerConfig()
        # camera_id -> list of active FaceTrack
        self._tracks: Dict[str, List[FaceTrack]] = {}
        # camera_id -> list of recently closed tracks (for reappearance)
        self._closed: Dict[str, List[ClosedTrackRecord]] = {}
        self._last_cleanup: float = time.time()

    def update(
        self,
        camera_id: str,
        detections: List[dict],
        frame_w: int,
        frame_h: int,
    ) -> List[FaceTrack]:
        """
        Process a new frame's detections for a camera.
        
        Each detection dict should have:
          - bbox: [x1,y1,x2,y2] in pixel coords
          - confidence: float
          - embedding: list[float] | None
          - match: {person_id, display_name, confidence, tags} | None
        
        Returns list of active tracks after update.
        """
        now = time.time()
        tracks = self._tracks.setdefault(camera_id, [])
        
        # Normalize bboxes to 0..1
        sw = max(1, frame_w)
        sh = max(1, frame_h)
        norm_dets = []
        for d in detections:
            bbox = d.get("bbox", [0, 0, 0, 0])
            if len(bbox) < 4:
                continue
            x1, y1, x2, y2 = float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3])
            # Convert pixel → normalized if needed
            if x2 > 1.0 or y2 > 1.0:
                x1 /= sw; y1 /= sh; x2 /= sw; y2 /= sh
            emb = d.get("embedding")
            if emb is not None and not isinstance(emb, np.ndarray):
                emb = np.array(emb, dtype=np.float32)
            norm_dets.append({
                "bbox": (x1, y1, x2, y2),
                "confidence": d.get("confidence", 0),
                "embedding": emb,
                "match": d.get("match"),
                "raw": d,
            })

        # ── Hungarian-lite matching: greedy IoU + embedding ──
        matched_track_indices = set()
        matched_det_indices = set()
        assignments: List[Tuple[int, int, float]] = []

        # Score all pairs
        for ti, track in enumerate(tracks):
            if track.state == "closed":
                continue
            for di, det in enumerate(norm_dets):
                iou = _iou(track.bbox, det["bbox"])
                emb_sim = 0.0
                if track.embedding is not None and det["embedding"] is not None:
                    emb_sim = _cosine_sim(track.embedding, det["embedding"])
                # Combined score: IoU + embedding bonus
                score = iou + 0.5 * emb_sim
                if iou >= self.config.iou_threshold or emb_sim >= self.config.embedding_sim_threshold:
                    assignments.append((ti, di, score))

        # Greedy assign by best score
        assignments.sort(key=lambda x: x[2], reverse=True)
        for ti, di, score in assignments:
            if ti in matched_track_indices or di in matched_det_indices:
                continue
            matched_track_indices.add(ti)
            matched_det_indices.add(di)
            det = norm_dets[di]
            track = tracks[ti]
            self._update_track(track, det, now)

        # ── Mark unmatched tracks as lost ──
        for ti, track in enumerate(tracks):
            if ti not in matched_track_indices and track.state == "active":
                track.lost_frame_count += 1
                if track.lost_frame_count >= self.config.max_lost_frames:
                    self._close_track(track, camera_id, now)

        # ── Create new tracks for unmatched detections ──
        for di, det in enumerate(norm_dets):
            if di in matched_det_indices:
                continue
            # Check reappearance against recently closed tracks
            reappeared_track = self._check_reappearance(camera_id, det, now)
            if reappeared_track:
                # Reopen
                reappeared_track.state = "active"
                reappeared_track.lost_frame_count = 0
                self._update_track(reappeared_track, det, now)
                tracks.append(reappeared_track)
                logger.info(f"TRACK_REOPENED track={reappeared_track.track_id[:8]} cam={camera_id[:8]}")
            else:
                new_track = self._create_track(camera_id, det, now)
                if len(tracks) < self.config.max_active_tracks:
                    tracks.append(new_track)

        # ── Static detection ──
        for track in tracks:
            if track.state != "active":
                continue
            self._check_static(track, now)

        # ── Cleanup closed tracks ──
        tracks[:] = [t for t in tracks if t.state != "closed"]
        self._periodic_cleanup(now)

        return list(tracks)

    def _create_track(self, camera_id: str, det: dict, now: float) -> FaceTrack:
        track = FaceTrack(
            track_id=str(uuid.uuid4()),
            camera_id=camera_id,
            bbox=det["bbox"],
            embedding=det["embedding"],
            first_seen=now,
            last_seen=now,
            frame_count=1,
            bbox_history=[_bbox_center(det["bbox"])],
        )
        match = det.get("match")
        if match:
            track.identity_id = match.get("person_id")
            track.identity_name = match.get("display_name")
            track.identity_tags = match.get("tags", [])
            track.best_confidence = match.get("confidence", 0)
        logger.info(f"TRACK_CREATED track={track.track_id[:8]} cam={camera_id[:8]} identity={track.identity_id or 'unknown'}")
        return track

    def _update_track(self, track: FaceTrack, det: dict, now: float):
        track.bbox = det["bbox"]
        track.last_seen = now
        track.frame_count += 1
        track.lost_frame_count = 0
        track.state = "active"
        
        # Update embedding (use latest for better re-id)
        if det["embedding"] is not None:
            track.embedding = det["embedding"]
        
        # Update identity if better match found
        match = det.get("match")
        if match and match.get("confidence", 0) > track.best_confidence:
            track.identity_id = match.get("person_id")
            track.identity_name = match.get("display_name")
            track.identity_tags = match.get("tags", [])
            track.best_confidence = match.get("confidence", 0)

        # Bbox history for static detection (keep last N)
        center = _bbox_center(det["bbox"])
        track.bbox_history.append(center)
        if len(track.bbox_history) > self.config.static_frames_threshold + 10:
            track.bbox_history = track.bbox_history[-self.config.static_frames_threshold:]

    def _close_track(self, track: FaceTrack, camera_id: str, now: float):
        track.state = "closed"
        logger.info(
            f"TRACK_CLOSED track={track.track_id[:8]} cam={camera_id[:8]} "
            f"duration={track.duration_sec:.1f}s frames={track.frame_count} "
            f"identity={track.identity_id or 'unknown'} static={track.is_static}"
        )
        # Save to closed history for reappearance matching
        closed = self._closed.setdefault(camera_id, [])
        closed.append(ClosedTrackRecord(
            track_id=track.track_id,
            identity_id=track.identity_id,
            embedding=track.embedding,
            event_id=track.event_id,
            closed_at=now,
            camera_id=camera_id,
        ))

    def _check_reappearance(self, camera_id: str, det: dict, now: float) -> Optional[FaceTrack]:
        """Check if a detection matches a recently closed track."""
        closed = self._closed.get(camera_id, [])
        if not closed or det["embedding"] is None:
            return None
        
        best_record = None
        best_sim = 0.0
        
        for record in closed:
            if now - record.closed_at > self.config.reappearance_window_sec:
                continue
            if record.embedding is None:
                continue
            sim = _cosine_sim(det["embedding"], record.embedding)
            if sim > best_sim and sim >= self.config.embedding_sim_threshold:
                best_sim = sim
                best_record = record
        
        if best_record:
            # Reconstruct track from closed record
            track = FaceTrack(
                track_id=best_record.track_id,
                camera_id=camera_id,
                identity_id=best_record.identity_id,
                event_id=best_record.event_id,
                event_created=best_record.event_id is not None,
                embedding=best_record.embedding,
                first_seen=now,
                last_seen=now,
                frame_count=1,
                bbox=det["bbox"],
                bbox_history=[_bbox_center(det["bbox"])],
            )
            # Remove from closed
            self._closed[camera_id] = [c for c in closed if c.track_id != best_record.track_id]
            return track
        return None

    def _check_static(self, track: FaceTrack, now: float):
        """Detect if a face is static (poster/photo/standstill)."""
        history = track.bbox_history
        n = self.config.static_frames_threshold
        if len(history) < n:
            return
        
        # Check movement of last N center points
        recent = history[-n:]
        xs = [c[0] for c in recent]
        ys = [c[1] for c in recent]
        x_range = max(xs) - min(xs)
        y_range = max(ys) - min(ys)
        
        if x_range < self.config.static_movement_threshold and y_range < self.config.static_movement_threshold:
            if not track.is_static:
                track.is_static = True
                track.static_frame_count = 0
                logger.info(f"STATIC_FACE_DETECTED track={track.track_id[:8]} cam={track.camera_id[:8]}")
            track.static_frame_count += 1
            
            # Auto-close if static too long
            if track.duration_sec > self.config.static_auto_close_sec:
                self._close_track(track, track.camera_id, now)
        else:
            if track.is_static:
                track.is_static = False
                track.static_frame_count = 0

    def _periodic_cleanup(self, now: float):
        """Remove old closed track records to prevent memory leaks."""
        if now - self._last_cleanup < 30.0:
            return
        self._last_cleanup = now
        
        for cam_id in list(self._closed.keys()):
            records = self._closed[cam_id]
            self._closed[cam_id] = [
                r for r in records
                if now - r.closed_at < self.config.history_retention_sec
            ]
            if not self._closed[cam_id]:
                del self._closed[cam_id]

    def get_tracks(self, camera_id: str) -> List[FaceTrack]:
        return [t for t in self._tracks.get(camera_id, []) if t.state == "active"]

    def close_all(self, camera_id: str):
        """Close all tracks for a camera (e.g., on disconnect)."""
        now = time.time()
        for track in self._tracks.get(camera_id, []):
            if track.state == "active":
                self._close_track(track, camera_id, now)
        self._tracks.pop(camera_id, None)
