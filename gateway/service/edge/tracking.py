"""
Face tracks: the same face over consecutive frames, where it is between
detections, and its best view.

A camera sees a passing face in many frames. Sending every one would flood
the server and record the same person dozens of times, so each face is
followed from frame to frame and only its best view is reported: as soon as a
good one is seen (or after `first_report_after` with the best so far), so an
alert is not held back until the person leaves; again while nobody has
recognised it and a clearly better view comes; every half minute while they
stay; and when the track ends if a better view came after the last report.

Following a face is what makes the rest work, and on a slow device (a
Raspberry Pi searches a few frames a second) a walking face moves most of its
own width between two searches. So each track has:

  * Motion: a constant-velocity Kalman filter on the box's centre and size.
    It smooths the detector's jitter, and says where the face should be now:
    that is where a new detection is looked for, and where live view draws
    the box between searches.
  * Assignment: faces go to tracks by the best overall pairing (Hungarian
    method), on how much each face overlaps where a track is expected, or,
    for a face that moved further than that, how near its centre is.
  * Two passes, as ByteTrack does: detections the detector is sure of
    (`high_score`) first; then the less sure ones, only to keep an existing
    track going through blur or partial cover. Only a sure detection starts a
    track or gives a view to report.
  * Confirmation: a track counts once seen `min_hits` times (a face seen in
    one frame is usually not a face). Unconfirmed, it ends at its first
    longer gap; confirmed, it is kept `max_age` seconds without a sighting,
    so a face that is briefly hidden comes back as the same track.

Each track also keeps its best few views (`max_views`), each of them a
different moment and pose: the server fuses them into one template, which
matches far more surely than any single view of a face that is blurred, turned
or badly lit (see edge/vision.py for how a view is measured).

A face that comes back is the same track (`relink_*`): when a face that
starts a new track is where a track ended a moment ago ("near"), or looks like
the person of a track that ended a while ago by what they wear ("look": hair
or hat and clothes, see vision.person_look; clearly more like that one than
any other), it takes that track's id again. A "near" return is the person for
sure and keeps their name; a "look" return is only a lead, so the caller is
told (`relinked`) and drops the name until the face is recognised again.

No OpenCV or numpy here: the caller passes in how good a view is and how to
capture it, so this is plain logic and tested as such.
"""
from __future__ import annotations

import itertools
import math
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

# x, y, width, height in frame pixels
Box = Tuple[float, float, float, float]
Point = Tuple[float, float]
# A person's looks: colour histograms of the regions seen ("head", "torso"),
# each 16 shares summing to 1 (vision.person_look).
Look = Dict[str, List[float]]

LOOK_WEIGHT = {"head": 0.2, "torso": 0.55, "legs": 0.25}


def look_similarity(a: Optional[Look], b: Optional[Look]) -> Optional[float]:
    """How alike two people look, 0 to 1 (Bhattacharyya coefficient per region,
    the upper body counting most); None without both upper bodies."""
    if not a or not b or "torso" not in a or "torso" not in b:
        return None
    total = weight = 0.0
    for region, w in LOOK_WEIGHT.items():
        pa, pb = a.get(region), b.get(region)
        if not pa or not pb:
            continue
        total += w * min(1.0, sum(math.sqrt(max(0.0, x) * max(0.0, y)) for x, y in zip(pa, pb)))
        weight += w
    return total / weight if weight else None


def blend_looks(old: Optional[Look], new: Optional[Look], rate: float = 0.3) -> Optional[Look]:
    """`old` moved towards `new` by `rate`."""
    if not old:
        return new
    if not new:
        return old
    out: Look = {}
    for region in set(old) | set(new):
        a, b = old.get(region), new.get(region)
        if a and b:
            m = [x * (1 - rate) + y * rate for x, y in zip(a, b)]
            s = sum(m) or 1.0
            out[region] = [v / s for v in m]
        else:
            out[region] = list(a or b or [])
    return out


@dataclass
class FaceDet:
    """One face in one frame, as the detector found it."""

    box: Box
    # Five points, image-left first: eye, eye, nose tip, mouth corner, mouth corner.
    landmarks: List[Point]
    score: float
    # What the face's pixels say (edge/vision.py, face_metrics): sharpness,
    # brightness, clipped and dark shares. Measured only for a face that may
    # become a view; None until then (and on devices that do not measure).
    metrics: Optional[Dict[str, float]] = field(default=None, compare=False)


def iou(a: Box, b: Box) -> float:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    ix = max(0.0, min(ax + aw, bx + bw) - max(ax, bx))
    iy = max(0.0, min(ay + ah, by + bh) - max(ay, by))
    inter = ix * iy
    union = aw * ah + bw * bh - inter
    return inter / union if union > 0 else 0.0


# Head pose from the five landmarks. Pitch: where the nose tip falls between
# the eyes and the mouth, along the face's own up-down line; about this far
# down when the face looks straight at the camera (YuNet's points), further
# when it looks down, less when it looks up.
PITCH_FRONTAL = 0.57
# Sharpness (edge/vision.py): the face's fine detail at the engine's own scale,
# relative to its contrast. A blurred face measures about 0.5, a sharp one 1.5
# or more; the score runs from SHARP_BLURRED (none) to SHARP_SHARP (full).
SHARP_BLURRED = 0.3
SHARP_SHARP = 1.5


def face_pose(det: FaceDet) -> Optional[Tuple[float, float, float]]:
    """(yaw, pitch, eye distance) from the landmarks, or None.

    Yaw: how far the nose tip is from midway between the eyes, along the eye
    line, in eye distances (signed: 0 facing the camera, about +-0.5 in
    profile). Pitch: how far it is from where a face looking at the camera has
    it, along the face's up-down line, in eye-to-mouth distances (positive:
    looking down)."""
    if len(det.landmarks) < 5:
        if len(det.landmarks) < 3:
            return None
        (lx, ly), (rx, ry), (nx, ny) = det.landmarks[0], det.landmarks[1], det.landmarks[2]
        ed = math.hypot(rx - lx, ry - ly)
        if ed <= 1e-6:
            return None
        yaw = ((nx - (lx + rx) / 2.0) * (rx - lx) + (ny - (ly + ry) / 2.0) * (ry - ly)) / (ed * ed)
        return yaw, 0.0, ed
    (lx, ly), (rx, ry), (nx, ny), (ax, ay), (bx, by) = det.landmarks[:5]
    ed = math.hypot(rx - lx, ry - ly)
    if ed <= 1e-6:
        return None
    ex, ey = (lx + rx) / 2.0, (ly + ry) / 2.0
    yaw = ((nx - ex) * (rx - lx) + (ny - ey) * (ry - ly)) / (ed * ed)
    mx, my = (ax + bx) / 2.0, (ay + by) / 2.0
    em2 = (mx - ex) ** 2 + (my - ey) ** 2
    pitch = (((nx - ex) * (mx - ex) + (ny - ey) * (my - ey)) / em2 - PITCH_FRONTAL) if em2 > 1e-6 else 0.0
    return yaw, pitch, ed


def view_quality(det: FaceDet) -> float:
    """How useful this view is for recognition, 0..1.

    Bigger (eyes further apart, up to 60 px), more frontal (turned and tilted
    less), more certain (the detector's score), sharper and better lit is
    better. Sharpness and light come from the face's pixels (`det.metrics`);
    without them only the landmarks count, as on devices that do not measure.
    """
    pose = face_pose(det)
    if pose is None:
        return 0.0
    yaw, pitch, eye_dist = pose
    frontal = max(0.0, 1.0 - 2.0 * abs(yaw))
    level = max(0.0, 1.0 - max(0.0, abs(pitch) - 0.03) / 0.2)
    size = min(eye_dist / 60.0, 1.0)
    q = (max(0.0, min(1.0, det.score)) * (0.25 + 0.75 * frontal) * (0.5 + 0.5 * level)
         * (0.2 + 0.8 * size))
    m = det.metrics or {}
    sharp = m.get("sharpness")
    if isinstance(sharp, (int, float)) and sharp >= 0:
        s = math.log(max(sharp, 1e-6) / SHARP_BLURRED) / math.log(SHARP_SHARP / SHARP_BLURRED)
        q *= 0.3 + 0.7 * max(0.0, min(1.0, s))
    clipped, dark = m.get("clipped"), m.get("dark")
    if isinstance(clipped, (int, float)) and isinstance(dark, (int, float)):
        # Washed out or in shadow: the engine still often reads it, so less, not nothing.
        q *= max(0.35, 1.0 - 0.6 * max(0.0, clipped) - 0.6 * max(0.0, dark))
    return max(0.0, min(1.0, q))


# ── motion ────────────────────────────────────────────────────────────────

class Motion:
    """A box's centre and size, each followed by a constant-velocity Kalman
    filter of its own (position and velocity), in seconds rather than frames:
    a device searches at an uneven rate.

    The noise is relative to the face's size, so the same settings hold for a
    face 30 px wide and one 300 px wide.

    It adapts: while sightings land where the face was expected, its motion
    is taken to be steady and the detector's jitter is smoothed out; one far
    from it (the face started, stopped or turned) lets the motion change
    freely at once, and calm returns gradually.
    """

    # Detector jitter, as a share of the face's size: centre, then size.
    MEASURE_CENTRE = 0.06
    MEASURE_SIZE = 0.08
    # How freely the motion may change (white-noise acceleration, in face
    # sizes per second squared): from steady to changing course; a face's
    # size changes more slowly.
    ACCEL_STEADY = 0.25
    ACCEL_TURNING = 4.0
    ACCEL_SIZE = 0.6
    # A new track's speed is unknown: up to about this many face sizes a second.
    INITIAL_SPEED = 2.0
    # Extrapolate at most this far past a sighting (dt is capped too).
    MAX_DT = 2.0

    def __init__(self, box: Box, at: float):
        x, y, w, h = box
        self.t = at
        self.x = [x + w / 2.0, y + h / 2.0, max(w, 1.0), max(h, 1.0)]
        self.v = [0.0, 0.0, 0.0, 0.0]
        # 0: moving steadily (smooth hard) .. 1: changing course (follow).
        self.agility = 1.0
        s = self._size()
        self.p = []  # per coordinate: [pp, pv, vv]
        for i in range(4):
            m = (self.MEASURE_CENTRE if i < 2 else self.MEASURE_SIZE) * s
            self.p.append([m * m, 0.0, (self.INITIAL_SPEED * s) ** 2])
        # What other threads read (live view): replaced whole, never mutated.
        self.snapshot: Tuple[float, Tuple[float, ...], Tuple[float, ...]] = (self.t, tuple(self.x), tuple(self.v))

    def _size(self) -> float:
        return max(self.x[2], self.x[3], 1.0)

    def _advance(self, at: float) -> None:
        dt = min(max(0.0, at - self.t), self.MAX_DT)
        if dt > 0:
            s = self._size()
            accel = self.ACCEL_STEADY + (self.ACCEL_TURNING - self.ACCEL_STEADY) * self.agility
            for i in range(4):
                q = ((accel if i < 2 else self.ACCEL_SIZE) * s) ** 2
                pp, pv, vv = self.p[i]
                self.x[i] += self.v[i] * dt
                self.p[i] = [
                    pp + 2.0 * dt * pv + dt * dt * vv + q * dt ** 3 / 3.0,
                    pv + dt * vv + q * dt * dt / 2.0,
                    vv + q * dt,
                ]
            self.x[2] = max(self.x[2], 1.0)
            self.x[3] = max(self.x[3], 1.0)
        self.t = max(self.t, at)

    def update(self, box: Box, at: float) -> Box:
        """A sighting at `at`: move the estimate towards it. Returns the smoothed box."""
        self._advance(at)
        x, y, w, h = box
        z = (x + w / 2.0, y + h / 2.0, max(w, 1.0), max(h, 1.0))
        s = max(self._size(), z[2], z[3])
        surprise = 0.0  # how far from expected, in standard deviations squared (centre)
        for i in range(4):
            r = ((self.MEASURE_CENTRE if i < 2 else self.MEASURE_SIZE) * s) ** 2
            pp, pv, vv = self.p[i]
            denom = pp + r
            kp, kv = pp / denom, pv / denom
            err = z[i] - self.x[i]
            if i < 2:
                surprise += err * err / denom
            self.x[i] += kp * err
            self.v[i] += kv * err
            self.p[i] = [(1.0 - kp) * pp, (1.0 - kp) * pv, vv - kv * pv]
        # About 1 per coordinate when the motion is as expected; much more
        # when it changed. Follow a change at once; calm down gradually.
        target = min(1.0, max(0.0, (surprise / 2.0 - 1.0) / 6.0))
        self.agility = target if target > self.agility else 0.6 * self.agility + 0.4 * target
        self.x[2] = max(self.x[2], 1.0)
        self.x[3] = max(self.x[3], 1.0)
        self.snapshot = (self.t, tuple(self.x), tuple(self.v))
        return self.box()

    def box(self) -> Box:
        cx, cy, w, h = self.x
        return (cx - w / 2.0, cy - h / 2.0, w, h)

    def distance(self, box: Box, at: float) -> float:
        """How far `box`'s centre is from where this face is expected at `at`,
        in standard deviations squared (two degrees of freedom): the longer
        since the last sighting, and the less sure the motion, the further a
        face may have gone. Read-only."""
        dt = min(max(0.0, at - self.t), self.MAX_DT)
        s = self._size()
        accel = self.ACCEL_STEADY + (self.ACCEL_TURNING - self.ACCEL_STEADY) * self.agility
        q = (accel * s) ** 2
        x, y, w, h = box
        z = (x + w / 2.0, y + h / 2.0)
        r = (self.MEASURE_CENTRE * max(s, w, h)) ** 2
        d2 = 0.0
        for i in range(2):
            pp, pv, vv = self.p[i]
            var = pp + 2.0 * dt * pv + dt * dt * vv + q * dt ** 3 / 3.0 + r
            err = z[i] - (self.x[i] + self.v[i] * dt)
            d2 += err * err / var
        return d2

    def box_at(self, at: float, horizon: float) -> Box:
        """Where the box is expected at `at`, carried along its motion for at
        most `horizon` seconds past the last sighting. Safe to call from
        another thread: it reads one snapshot."""
        t, x, v = self.snapshot
        dt = min(max(0.0, at - t), horizon)
        cx, cy = x[0] + v[0] * dt, x[1] + v[1] * dt
        w, h = max(1.0, x[2] + v[2] * dt), max(1.0, x[3] + v[3] * dt)
        return (cx - w / 2.0, cy - h / 2.0, w, h)


# ── assignment ────────────────────────────────────────────────────────────

_FAR = 1e6  # the cost of a pairing that is not allowed


def assign(cost: Sequence[Sequence[float]], limit: float = 1.0) -> List[Tuple[int, int]]:
    """The pairing of rows to columns with the least total cost (Hungarian
    method, O(n^3), fine for the handful of faces in a frame); pairs costing
    `limit` or more are left out."""
    rows = len(cost)
    cols = len(cost[0]) if rows else 0
    if rows == 0 or cols == 0:
        return []
    flip = rows > cols
    a = [list(r) for r in zip(*cost)] if flip else [list(r) for r in cost]
    n, m = len(a), len(a[0])
    inf = float("inf")
    u = [0.0] * (n + 1)
    v = [0.0] * (m + 1)
    p = [0] * (m + 1)       # p[j]: the row given column j (1-based, 0 = none)
    way = [0] * (m + 1)
    for i in range(1, n + 1):
        p[0] = i
        j0 = 0
        minv = [inf] * (m + 1)
        used = [False] * (m + 1)
        while True:
            used[j0] = True
            i0, delta, j1 = p[j0], inf, 0
            for j in range(1, m + 1):
                if not used[j]:
                    cur = a[i0 - 1][j - 1] - u[i0] - v[j]
                    if cur < minv[j]:
                        minv[j], way[j] = cur, j0
                    if minv[j] < delta:
                        delta, j1 = minv[j], j
            for j in range(m + 1):
                if used[j]:
                    u[p[j]] += delta
                    v[j] -= delta
                else:
                    minv[j] -= delta
            j0 = j1
            if p[j0] == 0:
                break
        while True:
            j1 = way[j0]
            p[j0] = p[j1]
            j0 = j1
            if j0 == 0:
                break
    out: List[Tuple[int, int]] = []
    for j in range(1, m + 1):
        if p[j]:
            i = p[j] - 1
            r, c = (j - 1, i) if flip else (i, j - 1)
            if cost[r][c] < limit:
                out.append((r, c))
    return sorted(out)


# ── tracks ────────────────────────────────────────────────────────────────

_ids = itertools.count(1)


@dataclass
class Track:
    id: int
    # The smoothed box at the last sighting.
    box: Box
    first_seen: float
    last_seen: float
    hits: int = 0
    confirmed: bool = False
    # Searches in a row this track was not found in (0: found in the latest).
    missed: int = 0
    # The best view since the last report: what `capture` returned for it.
    best: Optional[Any] = None
    best_det: Optional[FaceDet] = None
    best_quality: float = -1.0
    best_at: float = 0.0
    reported_at: Optional[float] = None
    reported_quality: float = -1.0
    reports: int = 0
    retries: int = 0
    # The track's best few views so far, each a different moment and pose
    # (best first), and how many were added since the last report.
    views: List["View"] = field(default_factory=list)
    new_views: int = 0
    motion: Optional[Motion] = field(default=None, repr=False, compare=False)
    # What the person looks like (their clothes), and how the track was found
    # again when it took an ended track's id ("near" or "look").
    look: Optional[Look] = field(default=None, repr=False, compare=False)
    relinked: Optional[str] = None

    def box_at(self, at: float, horizon: float = 0.5) -> Box:
        """Where the face is expected at `at` (live view draws it there)."""
        return self.motion.box_at(at, horizon) if self.motion is not None else self.box


@dataclass
class Lost:
    """A confirmed track that ended: its id may be taken up again."""

    id: int
    box: Box
    at: float
    look: Optional[Look]


@dataclass
class View:
    """One kept view of a track: what `capture` made of it, and how good it is."""

    payload: Any
    det: FaceDet
    quality: float
    at: float


@dataclass
class Report:
    """A view to send: the track it belongs to and what `capture` made of it.

    `payload` is the best view since the last report (the event's photo);
    `views` the track's best few views so far, best first, which the server
    fuses into one template (`payload` among them unless a better view of the
    same moment and pose is)."""

    track_id: int
    payload: Any
    det: FaceDet
    quality: float
    seen_at: float
    final: bool = False
    views: List[View] = field(default_factory=list)


@dataclass
class FaceTracker:
    # A face goes to a track when it overlaps where the track is expected (or
    # where it was last seen: it may have stopped) by at least this much, or,
    # failing that, when its centre is within `centre_gate` face sizes of
    # either, or within `motion_gate` of where the motion puts it, counting
    # how unsure that is (squared standard deviations, two degrees of
    # freedom: 13.8 lets 99.9% of genuine sightings through). A new track's
    # speed is unknown, so its next sighting may be far off; a steady one's
    # must be close.
    iou_threshold: float = 0.15
    centre_gate: float = 0.8
    motion_gate: float = 13.8
    # Detections this sure or surer start tracks and give views to report;
    # less sure ones only keep an existing track going, and must overlap it
    # by `low_iou`.
    high_score: float = 0.75
    low_iou: float = 0.3
    # Seen this many times: a track (one-frame false detections are the
    # common kind). Unconfirmed, it ends after `tentative_age` unseen;
    # confirmed, after `max_age`.
    min_hits: int = 2
    tentative_age: float = 0.8
    max_age: float = 2.0
    # The first report: a view at least this good, or the best one so far
    # once the track is this old.
    early_quality: float = 0.6
    first_report_after: float = 1.5
    # While nobody has recognised the face: another report when a view
    # `retry_gain` better comes, `retry_every` apart, at most `max_retries`.
    retry_every: float = 2.0
    retry_gain: float = 0.1
    max_retries: int = 3
    re_report_every: float = 30.0
    # Views kept per track for the server to fuse: at most `max_views`, no two
    # within `view_gap` seconds or `pose_gap` of each other's pose (turn and
    # tilt, face_pose): a better one replaces its like. While nobody has
    # recognised the face, `retry_views` new ones are reason to report again.
    # A confirmed track's less sure detections down to `view_score` give views
    # too: a face looking down or half covered is often scored under
    # `high_score`, and is still worth fusing.
    max_views: int = 4
    view_gap: float = 0.5
    pose_gap: float = 0.06
    retry_views: int = 2
    view_score: float = 0.6
    # Where a track is looked for: carried along its motion this long at
    # most past its last sighting (live view draws it for less, PREVIEW_FACE_AGE).
    predict_horizon: float = 1.0
    # A face starting a new track takes an ended track's id again: "near",
    # ended at most `relink_near_s` ago (counted from its last sighting) and
    # within `relink_near_distance` face sizes of where it was; "look", ended
    # at most `relink_memory_s` ago and looking at least `same_look` alike,
    # `look_margin` more than any other. Looks less alike than
    # `different_look` are two people, however near.
    relink_near_s: float = 4.0
    relink_near_distance: float = 1.0
    relink_memory_s: float = 300.0
    same_look: float = 0.84
    look_margin: float = 0.05
    different_look: float = 0.5
    max_lost: int = 64
    tracks: List[Track] = field(default_factory=list)
    lost: List[Lost] = field(default_factory=list)

    def update(
        self,
        dets: Sequence[FaceDet],
        now: float,
        capture: Callable[[FaceDet], Any],
        quality: Callable[[FaceDet], float] = view_quality,
        identified: Optional[Callable[[int], bool]] = None,
        look: Optional[Callable[[FaceDet], Optional[Look]]] = None,
        relinked: Optional[Callable[[int, str], None]] = None,
    ) -> List[Report]:
        """Take one frame's faces; return the views due to be reported now.

        `capture` is called only for a sure view better than its track's best
        so far, so the costly crop and encode runs a handful of times per
        track. `identified(track id)` says whether the face has been
        recognised; while it has not, better views are reported again.
        `look(face)` says what the person looks like (asked once per new
        track); `relinked(track id, "near" | "look")` is told when a new face
        took an ended track's id again.
        """
        high = [d for d in dets if d.score >= self.high_score]
        low = [d for d in dets if d.score < self.high_score]
        expected = [t.box_at(now, self.predict_horizon) for t in self.tracks]
        matched: set = set()

        # 1. Sure detections, against every track.
        pairs = assign([[self._cost(t, e, d.box, now) for d in high]
                        for t, e in zip(self.tracks, expected)]) if high else []
        used_high = set()
        for ti, di in pairs:
            matched.add(ti)
            used_high.add(di)
            self._see(self.tracks[ti], high[di], now, capture, quality, sure=True)

        # 2. The less sure ones, only for confirmed tracks still unmatched.
        left = [ti for ti, t in enumerate(self.tracks) if ti not in matched and t.confirmed]
        if left and low:
            cost = [[(1.0 - iou(expected[ti], d.box)) if iou(expected[ti], d.box) >= self.low_iou else _FAR for d in low]
                    for ti in left]
            for r, di in assign(cost):
                ti = left[r]
                matched.add(ti)
                self._see(self.tracks[ti], low[di], now, capture, quality, sure=False)

        for ti, t in enumerate(self.tracks):
            if ti not in matched:
                t.missed += 1

        # 3. New tracks from the sure detections left: someone who came back
        # takes their ended track's id again.
        for di, d in enumerate(high):
            if di not in used_high:
                seen = look(d) if look is not None else None
                tid, how = self._relink(d.box, seen, now)
                t = Track(id=tid, box=d.box, first_seen=now, last_seen=now, motion=Motion(d.box, now),
                          look=seen, relinked=how)
                self.tracks.append(t)
                self._see(t, d, now, capture, quality, sure=True, new=True)
                if how and relinked is not None:
                    relinked(tid, how)

        reports: List[Report] = []
        alive: List[Track] = []
        for t in self.tracks:
            gone = now - t.last_seen
            ended = gone > (self.max_age if t.confirmed else self.tentative_age)
            if t.confirmed and t.best is not None:
                report = self._due(t, now, ended, identified)
                if report:
                    reports.append(report)
            if not ended:
                alive.append(t)
            elif t.confirmed:
                self.lost.append(Lost(t.id, t.box, t.last_seen, t.look))
        self.tracks = alive
        self.lost = [l for l in self.lost if now - l.at <= self.relink_memory_s][-self.max_lost:]
        return reports

    def _relink(self, box: Box, seen: Optional[Look], now: float) -> Tuple[int, Optional[str]]:
        """The id for a new track: an ended track's, when this is its face
        back ("near" or "look"), else a new one."""
        best: Optional[Tuple[float, Lost]] = None
        for l in self.lost:
            if now - l.at > self.relink_near_s:
                continue
            size = max(l.box[2], l.box[3], box[2], box[3], 1.0)
            ratio = max(l.box[2], box[2], 1.0) / max(min(l.box[2], box[2]), 1.0)
            d = math.hypot((l.box[0] + l.box[2] / 2) - (box[0] + box[2] / 2),
                           (l.box[1] + l.box[3] / 2) - (box[1] + box[3] / 2)) / size
            if d > self.relink_near_distance or ratio > 1.6:
                continue
            sim = look_similarity(seen, l.look)
            if sim is not None and sim < self.different_look:
                continue
            if best is None or d < best[0]:
                best = (d, l)
        if best is not None:
            self.lost.remove(best[1])
            return best[1].id, "near"
        if seen:
            scored = sorted(((look_similarity(seen, l.look), l) for l in self.lost), key=lambda x: -(x[0] or 0.0))
            scored = [(sim, l) for sim, l in scored if sim is not None]
            if scored and scored[0][0] >= self.same_look and (len(scored) < 2 or scored[0][0] - scored[1][0] >= self.look_margin):
                self.lost.remove(scored[0][1])
                return scored[0][1].id, "look"
        return next(_ids), None

    def flush(self, now: float) -> List[Report]:
        """End every track (the stream stopped): their unreported best views."""
        out = [
            Report(t.id, t.best, t.best_det, t.best_quality, t.best_at, final=True, views=list(t.views))
            for t in self.tracks
            if t.confirmed and t.best is not None
        ]
        self.tracks = []
        self.lost = []
        return out

    def _cost(self, t: Track, expected: Box, box: Box, now: float) -> float:
        """How poorly a face fits a track: 0 (where it was expected) to under
        1; _FAR when it cannot be that track's face."""
        overlap = max(iou(expected, box), iou(t.box, box) - 0.05)
        if overlap >= self.iou_threshold:
            return 1.0 - overlap                       # 0 .. 0.85
        bx, by, bw, bh = box
        ratio = max(bw, bh, 1.0) / max(t.box[2], t.box[3], 1.0)
        if not 0.6 <= ratio <= 1.0 / 0.6:
            return _FAR                                # a face does not change size like that
        near = math.inf  # in units of each gate: 1 is at its edge
        for ex, ey, ew, eh in (expected, t.box):
            size = max(ew, eh, bw, bh, 1.0)
            dist = math.hypot((ex + ew / 2) - (bx + bw / 2), (ey + eh / 2) - (by + bh / 2)) / size
            near = min(near, dist / self.centre_gate)
        if t.motion is not None:
            near = min(near, t.motion.distance(box, now) / self.motion_gate)
        return 0.86 + 0.1 * near if near <= 1.0 else _FAR   # after any overlap

    def _due(self, t: Track, now: float, ended: bool, identified: Optional[Callable[[int], bool]]) -> Optional[Report]:
        retry = False
        if ended:
            due = True  # gone: its best view since the last report
        elif t.reported_at is None:
            due = t.best_quality >= self.early_quality or now - t.first_seen >= self.first_report_after
        elif now - t.reported_at >= self.re_report_every:
            due = True
        else:
            # A clearly better view, or more views to fuse with those sent.
            gained = (t.best_quality >= t.reported_quality + self.retry_gain
                      or t.new_views >= self.retry_views)
            retry = (
                identified is not None
                and t.retries < self.max_retries
                and now - t.reported_at >= self.retry_every
                and gained
                and not identified(t.id)
            )
            due = retry
        if not due:
            return None
        report = Report(t.id, t.best, t.best_det, t.best_quality, t.best_at, final=ended, views=list(t.views))
        t.reported_at = now
        t.reported_quality = max(t.reported_quality, t.best_quality)
        t.reports += 1
        t.new_views = 0
        if retry:
            t.retries += 1
        # The next report's photo is the best view after this one.
        t.best, t.best_det, t.best_quality = None, None, -1.0
        return report

    def _see(self, t: Track, det: FaceDet, now: float, capture, quality, sure: bool, new: bool = False) -> None:
        if t.motion is None:
            t.motion = Motion(det.box, now)
            t.box = det.box
        elif not new:
            t.box = t.motion.update(det.box, now)
        t.last_seen = now
        t.missed = 0
        t.hits += 1
        if t.hits >= self.min_hits:
            t.confirmed = True
        if not sure and det.score < self.view_score:
            return  # it keeps the track going; its view is not one to send
        q = quality(det)
        best = q > t.best_quality
        keep = self._keepable(t, det, q, now)
        if not best and not keep:
            return
        payload = capture(det)
        if payload is None:
            return
        if best:
            t.best, t.best_det, t.best_quality, t.best_at = payload, det, q, now
        if keep:
            self._keep(t, View(payload, det, q, now))

    # ── kept views ──────────────────────────────────────────
    def _alike(self, v: View, det: FaceDet, at: float) -> bool:
        """The same moment, or the same pose: one of the two is enough to keep."""
        if abs(at - v.at) < self.view_gap:
            return True
        a, b = face_pose(v.det), face_pose(det)
        if a is None or b is None:
            return False
        return abs(a[0] - b[0]) < self.pose_gap and abs(a[1] - b[1]) < self.pose_gap

    def _keepable(self, t: Track, det: FaceDet, q: float, at: float) -> bool:
        for v in t.views:
            if self._alike(v, det, at):
                return q > v.quality + 0.02
        return len(t.views) < self.max_views or q > t.views[-1].quality

    def _keep(self, t: Track, view: View) -> None:
        for i, v in enumerate(t.views):
            if self._alike(v, view.det, view.at):
                t.views[i] = view
                break
        else:
            t.views.append(view)
            t.new_views += 1
        t.views.sort(key=lambda v: -v.quality)
        del t.views[self.max_views:]
