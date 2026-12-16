"""
Face tracks: the same face over consecutive frames, and its best view.

A camera sees a passing face in many frames. Sending every one would flood
the server and record the same person dozens of times, so each face is
followed from frame to frame (by how much its box overlaps the last one) and
only its best view is reported: once soon after it appears, so an alert is
not held back until the person leaves, again every half minute while they
stay, and when the track ends if a better view came after the last report.

No OpenCV or numpy here: the caller passes in how good a view is and how to
capture it, so this is plain logic and tested as such.
"""
from __future__ import annotations

import itertools
import math
from dataclasses import dataclass, field
from typing import Any, Callable, List, Optional, Sequence, Tuple

# x, y, width, height in frame pixels
Box = Tuple[float, float, float, float]
Point = Tuple[float, float]


@dataclass
class FaceDet:
    """One face in one frame, as the detector found it."""

    box: Box
    # Five points, image-left first: eye, eye, nose tip, mouth corner, mouth corner.
    landmarks: List[Point]
    score: float


def iou(a: Box, b: Box) -> float:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    ix = max(0.0, min(ax + aw, bx + bw) - max(ax, bx))
    iy = max(0.0, min(ay + ah, by + bh) - max(ay, by))
    inter = ix * iy
    union = aw * ah + bw * bh - inter
    return inter / union if union > 0 else 0.0


def view_quality(det: FaceDet) -> float:
    """How useful this view is for recognition, 0..1.

    Bigger (eyes further apart, up to 60 px), more frontal (the nose midway
    between the eyes) and more certain (the detector's score) is better.
    """
    if len(det.landmarks) < 3:
        return 0.0
    (lx, ly), (rx, ry), (nx, _ny) = det.landmarks[0], det.landmarks[1], det.landmarks[2]
    eye_dist = math.hypot(rx - lx, ry - ly)
    if eye_dist <= 1e-6:
        return 0.0
    yaw = abs(nx - (lx + rx) / 2.0) / eye_dist   # 0 facing the camera, ~0.5 in profile
    frontal = max(0.0, 1.0 - 2.0 * yaw)
    size = min(eye_dist / 60.0, 1.0)
    return max(0.0, min(1.0, det.score)) * (0.25 + 0.75 * frontal) * (0.2 + 0.8 * size)


_ids = itertools.count(1)


@dataclass
class Track:
    id: int
    box: Box
    first_seen: float
    last_seen: float
    hits: int = 0
    # The best view since the last report: what `capture` returned for it.
    best: Optional[Any] = None
    best_det: Optional[FaceDet] = None
    best_quality: float = -1.0
    best_at: float = 0.0
    reported_at: Optional[float] = None
    reports: int = 0


@dataclass
class Report:
    """A view to send: the track it belongs to and what `capture` made of it."""

    track_id: int
    payload: Any
    det: FaceDet
    quality: float
    seen_at: float
    final: bool = False


@dataclass
class FaceTracker:
    iou_threshold: float = 0.3
    # Gone this long (seconds): the track ends.
    max_age: float = 1.0
    # Frames a face must be seen in before it is reported (one-frame false
    # detections are the common kind).
    min_hits: int = 2
    first_report_after: float = 1.5
    re_report_every: float = 30.0
    tracks: List[Track] = field(default_factory=list)

    def update(
        self,
        dets: Sequence[FaceDet],
        now: float,
        capture: Callable[[FaceDet], Any],
        quality: Callable[[FaceDet], float] = view_quality,
    ) -> List[Report]:
        """Take one frame's faces; return the views due to be reported now.

        `capture` is called only for a view better than its track's best so
        far, so the costly crop and encode runs a handful of times per track.
        """
        unmatched = list(range(len(dets)))
        pairs = sorted(
            ((iou(t.box, dets[j].box), i, j) for i, t in enumerate(self.tracks) for j in unmatched),
            reverse=True,
        )
        used_tracks: set = set()
        used_dets: set = set()
        for overlap, i, j in pairs:
            if overlap < self.iou_threshold:
                break
            if i in used_tracks or j in used_dets:
                continue
            used_tracks.add(i)
            used_dets.add(j)
            self._see(self.tracks[i], dets[j], now, capture, quality)
        for j in unmatched:
            if j not in used_dets:
                t = Track(id=next(_ids), box=dets[j].box, first_seen=now, last_seen=now)
                self.tracks.append(t)
                self._see(t, dets[j], now, capture, quality)

        reports: List[Report] = []
        alive: List[Track] = []
        for t in self.tracks:
            ended = now - t.last_seen > self.max_age
            if t.hits >= self.min_hits and t.best is not None:
                due = (
                    ended  # gone: its best view since the last report, if any
                    or (t.reported_at is None and now - t.first_seen >= self.first_report_after)
                    or (t.reported_at is not None and now - t.reported_at >= self.re_report_every)
                )
                if due:
                    reports.append(Report(t.id, t.best, t.best_det, t.best_quality, t.best_at, final=ended))
                    t.reported_at = now
                    t.reports += 1
                    # The next report is the best view after this one.
                    t.best, t.best_det, t.best_quality = None, None, -1.0
            if not ended:
                alive.append(t)
        self.tracks = alive
        return reports

    def flush(self, now: float) -> List[Report]:
        """End every track (the stream stopped): their unreported best views."""
        out = [
            Report(t.id, t.best, t.best_det, t.best_quality, t.best_at, final=True)
            for t in self.tracks
            if t.hits >= self.min_hits and t.best is not None
        ]
        self.tracks = []
        return out

    @staticmethod
    def _see(t: Track, det: FaceDet, now: float, capture, quality) -> None:
        t.box = det.box
        t.last_seen = now
        t.hits += 1
        q = quality(det)
        if q > t.best_quality:
            payload = capture(det)
            if payload is not None:
                t.best, t.best_det, t.best_quality, t.best_at = payload, det, q, now
