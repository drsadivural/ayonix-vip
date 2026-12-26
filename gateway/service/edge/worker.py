"""
One camera on the device: read its stream, find and track faces, and hand
each track's best view to the manager.

A thread per camera: OpenCV's decoding and detection release the GIL, and a
stalled stream must not hold up the others. The stream is read continuously
(so the frame processed is always the newest, not one buffered seconds ago)
and searched for faces up to `fps` times a second, in a second thread
(FaceSearch): on a slow CPU, a Raspberry Pi's say, a search takes longer
than a frame, and the camera's frames (and its live view) must not wait.

A recording (a video file, which knows how many frames it has; a camera's
stream does not) is played in real time instead, as a camera would show it,
and starts again at its end: for trying a role out on recorded video.

Where the device decodes with FFmpeg (capture.py: its hardware decoders, a
small board's software), the stream comes as a few frames a second, more
while somebody watches, and a frame where nothing moved and nobody is being
followed is not searched (capture.MotionGate), though at least every couple
of seconds.

While somebody watches the camera (live view, edge/preview.py), the worker
also keeps its newest frame as JPEG, up to PREVIEW_FPS times a second, with
the faces it is following and what each was recognised as so far. That is a
third thread (PreviewEncoder): encoding a frame takes a Raspberry Pi tens of
milliseconds, and the camera's stream must be read on time regardless, or
its frames back up and the picture falls behind. The encoder always takes the
newest frame, so a slow device shows fewer frames, never older ones. Each
face is drawn where its track's motion says it is at that frame's moment, so
the boxes move with the faces between two searches.
"""
from __future__ import annotations

import logging
import math
import os
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from .tracking import FaceDet, FaceTracker, Report, Track, view_quality

logger = logging.getLogger("ayonix.edge.worker")

# Live view: a request keeps the preview on this long (the viewer's socket
# asks again with each frame it takes); frames a second at most (the camera's
# own rate and the device's speed decide the rest), and their size: a single
# view's, and a grid cell's (the viewer asked for "sub").
PREVIEW_HOLD = 5.0


def _env_fps(name: str, default: float) -> float:
    try:
        return max(1.0, min(30.0, float(os.environ.get(name, default))))
    except ValueError:
        return default


# AYONIX_EDGE_PREVIEW_FPS lowers it on a device that needs its CPU for faces.
PREVIEW_FPS = _env_fps("AYONIX_EDGE_PREVIEW_FPS", 25.0)
PREVIEW_MAX_WIDTH = 960
PREVIEW_SUB_WIDTH = 640
PREVIEW_QUALITY = 70
# The camera's last frame, for its thumbnail in the console (manager.py sends
# it to the server): taken this often, this wide at most.
THUMBNAIL_INTERVAL = 60.0
THUMBNAIL_WIDTH = 480
THUMBNAIL_QUALITY = 70
# A face missing from the latest search is drawn this long after it was last
# seen (one found in the latest search, until the next one says otherwise,
# but never longer than PREVIEW_STALE); its box moves on with it for at most
# PREVIEW_HORIZON seconds.
PREVIEW_FACE_AGE = 0.6
PREVIEW_STALE = 2.0
PREVIEW_HORIZON = 0.5
# A drawn box eases towards where its track says the face is over about this
# long, so a new search's correction glides rather than jumps.
PREVIEW_EASE = 0.08


def preview_faces(
    tracks: List[Track], now: float, scale: float,
    label_for: Optional[Callable[[int], Optional[Tuple[str, Optional[str], Optional[float]]]]],
    drawn: Optional[Dict[int, Tuple[Tuple[float, ...], float]]] = None,
) -> List[Dict[str, Any]]:
    """The faces to draw on a preview frame: each confirmed face's box where
    its motion puts it at `now` (in the preview's pixels) and, once the server
    or the gallery has answered, who it is ("match", with the name and
    confidence) or that nobody matched ("unknown"). Until then it is
    "pending". A face seen once is not drawn: it is usually not a face.

    `drawn` (track id -> box in the frame's pixels, when) is where each face
    was drawn on the previous frame: the box eases on from there."""
    out: List[Dict[str, Any]] = []
    seen: Dict[int, Tuple[Tuple[float, ...], float]] = {}
    for t in tracks:
        if not t.confirmed:
            continue
        if now - t.last_seen > (PREVIEW_FACE_AGE if t.missed else PREVIEW_STALE):
            continue
        box: Tuple[float, ...] = tuple(t.box_at(now, PREVIEW_HORIZON))
        if drawn is not None:
            prev = drawn.get(t.id)
            if prev is not None and 0.0 <= now - prev[1] < 0.5:
                k = 1.0 - math.exp(-(now - prev[1]) / PREVIEW_EASE)
                box = tuple(p + (b - p) * k for p, b in zip(prev[0], box))
            seen[t.id] = (box, now)
        x, y, w, h = box
        face: Dict[str, Any] = {
            "box": [round(x * scale, 1), round(y * scale, 1), round(w * scale, 1), round(h * scale, 1)],
            "track": t.id,
            "kind": "pending",
        }
        label = label_for(t.id) if label_for else None
        if label:
            kind, name, confidence = label
            face["kind"] = kind
            if name:
                face["name"] = name
            if confidence is not None:
                face["confidence"] = round(float(confidence), 3)
        out.append(face)
    if drawn is not None:
        drawn.clear()
        drawn.update(seen)
    return out


def recording_fps(cap: Any, cv2: Any) -> float:
    """The frame rate to play `cap` at if it is a recording, else 0.

    A file knows how many frames it has; a camera's stream reports none (or
    a negative number), and is read as fast as it comes.
    """
    try:
        frames = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0)
    except Exception:
        return 0.0
    return fps if frames > 0 and 0 < fps <= 240 else 0.0


class FaceSearch:
    """Faces looked for in a thread of their own, in the newest frame the
    camera's loop hands over, one frame at a time: while a search runs, the
    loop goes on reading the camera (and making its live view) without it.

    The tracker is this thread's; the live view only reads its tracks.
    """

    def __init__(
        self,
        detector: Any,
        crop: Callable[[Any, Any], Optional[Dict[str, Any]]],
        emit: Callable[[Report], None],
        stats: Dict[str, Any],
        on_error: Callable[[str], None],
        name: str = "edge-search",
        identified: Optional[Callable[[int], bool]] = None,
        measure: Optional[Callable[[Any, FaceDet], Dict[str, float]]] = None,
        look: Optional[Callable[[Any, FaceDet], Any]] = None,
        relinked: Optional[Callable[[int, str], None]] = None,
    ):
        self._detector = detector
        self._crop = crop
        # `measure(frame, face)`: what the face's pixels say (vision.face_metrics),
        # for how good a view it is; without it only the landmarks count.
        self._measure = measure
        # `look(frame, face)`: what the person wears (vision.person_look), so a
        # face that comes back takes its ended track's id again;
        # `relinked(track id, how)` is told when one does.
        self._look = look
        self._relinked = relinked
        self._emit = emit
        self._stats = stats
        self._on_error = on_error
        # Whether a track's face has been recognised: until it is, better
        # views of it are sent again (FaceTracker.retry_*).
        self._identified = identified
        self.tracker = FaceTracker()
        self._lock = threading.Lock()          # the tracker
        self._cv = threading.Condition()       # the job below
        self._job: Optional[Tuple[Any, float]] = None
        self._busy = False
        self._closed = False
        self._window: Tuple[float, int] = (time.monotonic(), 0)
        self._thread = threading.Thread(target=self._run, daemon=True, name=name)
        self._thread.start()

    @property
    def idle(self) -> bool:
        return not self._busy and self._job is None

    def offer(self, frame: Any, at: float) -> bool:
        """Search this frame (seen at `at`), unless still on the last one."""
        with self._cv:
            if self._busy or self._job is not None or self._closed:
                return False
            self._job = (frame, at)
            self._cv.notify_all()
            return True

    def tracks(self) -> List[Track]:
        return list(self.tracker.tracks)

    def wait_idle(self, timeout: float = 10.0) -> bool:
        with self._cv:
            return self._cv.wait_for(lambda: not self._busy and self._job is None, timeout)

    def flush(self, at: float) -> None:
        """The stream stopped: once the search under way is done, end every track."""
        self.wait_idle()
        with self._lock:
            reports = self.tracker.flush(at)
        for r in reports:
            self._emit(r)

    def close(self, timeout: float = 5.0) -> None:
        with self._cv:
            self._closed = True
            self._cv.notify_all()
        self._thread.join(timeout)

    def _run(self) -> None:
        while True:
            with self._cv:
                self._cv.wait_for(lambda: self._job is not None or self._closed)
                if self._closed:
                    return
                frame, at = self._job
                self._job = None
                self._busy = True
            try:
                self._search(frame, at)
            except Exception as exc:  # never let one frame end the thread
                self._on_error(f"face search: {exc}")
            finally:
                with self._cv:
                    self._busy = False
                    self._cv.notify_all()

    def _search(self, frame: Any, at: float) -> None:
        stats = self._stats
        stats["frames"] += 1
        start, n = self._window
        n += 1
        if at - start >= 5.0:
            stats["fps"] = round(n / (at - start), 1)
            start, n = at, 0
        self._window = (start, n)
        try:
            dets = self._detector.detect(frame)
        except Exception as exc:
            self._on_error(f"detector: {exc}")
            return
        # The detector also returns less sure faces, which only keep a track
        # going: the count is of the sure ones, as before.
        stats["faces"] += sum(1 for d in dets if d.score >= self.tracker.high_score)
        def quality(d: FaceDet) -> float:
            if self._measure is not None and d.metrics is None:
                try:
                    d.metrics = self._measure(frame, d) or {}
                except Exception:  # a face at the frame's edge, an odd frame: landmarks only
                    d.metrics = {}
            return view_quality(d)

        with self._lock:
            def look(d: FaceDet):
                try:
                    return self._look(frame, d) if self._look is not None else None
                except Exception:  # a face at the frame's edge, an odd frame: no looks
                    return None

            reports = self.tracker.update(dets, at, capture=lambda d: self._crop(frame, d),
                                          quality=quality, identified=self._identified,
                                          look=look if self._look is not None else None,
                                          relinked=self._relinked)
        for r in reports:
            self._emit(r)


class PreviewEncoder:
    """Live view frames encoded in a thread of their own. The camera's loop
    hands over a frame and goes straight back to reading the stream; while a
    frame is being encoded a newer one replaces any still waiting, so what is
    sent is always the newest the device could manage, at most `max_fps` a
    second."""

    def __init__(self, publish: Callable[[Any, float], None], max_fps: float = PREVIEW_FPS,
                 name: str = "edge-preview"):
        self._publish = publish
        self._interval = 1.0 / max(1.0, float(max_fps))
        self._cv = threading.Condition()
        self._job: Optional[Tuple[Any, float]] = None
        self._busy = False
        self._closed = False
        self.encoded = 0
        self._thread = threading.Thread(target=self._run, daemon=True, name=name)
        self._thread.start()

    @property
    def idle(self) -> bool:
        return not self._busy and self._job is None

    @property
    def waiting(self) -> bool:
        """A frame is already waiting for its turn."""
        return self._job is not None

    def offer(self, frame: Any, at: float) -> None:
        """Encode this frame (seen at `at`) next, in place of any still waiting."""
        with self._cv:
            if self._closed:
                return
            self._job = (frame, at)
            self._cv.notify_all()

    def wait_idle(self, timeout: float = 5.0) -> bool:
        with self._cv:
            return self._cv.wait_for(lambda: not self._busy and self._job is None, timeout)

    def close(self, timeout: float = 5.0) -> None:
        with self._cv:
            self._closed = True
            self._job = None
            self._cv.notify_all()
        self._thread.join(timeout)

    def _run(self) -> None:
        next_at = 0.0
        while True:
            with self._cv:
                self._cv.wait_for(lambda: self._job is not None or self._closed)
                if self._closed:
                    return
                wait = next_at - time.monotonic()
                if wait > 0:
                    # Too soon after the last: wait, and take whatever is newest then.
                    self._cv.wait(wait)
                    if self._closed:
                        return
                    if self._job is None:
                        continue
                frame, at = self._job
                self._job = None
                self._busy = True
            started = time.monotonic()
            try:
                self._publish(frame, at)
                self.encoded += 1
            except Exception:  # pragma: no cover - publish reports its own errors
                logger.debug("live view frame dropped", exc_info=True)
            finally:
                next_at = started + self._interval
                with self._cv:
                    self._busy = False
                    self._cv.notify_all()


class CameraWorker(threading.Thread):
    def __init__(
        self,
        camera_id: str,
        url: str,
        on_report: Callable[[str, Report, float], None],
        detector_factory: Callable[[], Any],
        crop: Callable[[Any, Any], Optional[Dict[str, Any]]],
        fps: float = 5.0,
        label: str = "",
        encode: Optional[Callable[[Any, int, int], Optional[Tuple[bytes, float, int, int]]]] = None,
        label_for: Optional[Callable[[int], Any]] = None,
        measure: Optional[Callable[[Any, Any], Dict[str, float]]] = None,
        source: Optional[Callable[[float], Any]] = None,
        look: Optional[Callable[[Any, Any], Any]] = None,
        relinked: Optional[Callable[[int, str], None]] = None,
        preview_fps: Optional[float] = None,
        gate: Optional[Any] = None,
    ):
        super().__init__(daemon=True, name=f"edge-camera-{camera_id[:8]}")
        self._measure = measure
        self._look = look
        self._relinked = relinked
        # `source(rate)` -> a started capture.FfmpegSource for the stream, or
        # None for OpenCV's own reading; `gate` a capture.MotionGate.
        self._source_factory = source
        self._gate = gate
        self.preview_fps = max(1.0, float(preview_fps or PREVIEW_FPS))
        self.camera_id = camera_id
        self.url = url
        self.fps = max(0.5, min(float(fps), 25.0))
        self.label = label or camera_id
        self._on_report = on_report
        self._detector_factory = detector_factory
        self._crop = crop
        self._stop_event = threading.Event()
        # Live view (see the module's docstring): `encode(frame, max_width,
        # quality)` -> (jpeg, scale, width, height); `label_for(track id)` ->
        # (kind, name, confidence) or None.
        self._encode = encode
        self._label_for = label_for
        self._preview_until = 0.0
        # The frame width each kind of viewer asked for, and until when.
        self._preview_widths: Dict[int, float] = {}
        # Where each face was drawn on the last live frame (preview_faces).
        self._drawn: Dict[int, Tuple[Tuple[float, ...], float]] = {}
        # (number, jpeg, faces): the number goes up with each new frame.
        self.preview: Tuple[int, Optional[bytes], Optional[Dict[str, Any]]] = (0, None, None)
        # (when, jpeg): the camera's last frame, taken every THUMBNAIL_INTERVAL.
        self.thumbnail: Tuple[float, Optional[bytes]] = (0.0, None)
        self.stats: Dict[str, Any] = {
            "state": "starting", "frames": 0, "faces": 0, "reports": 0,
            "reconnects": 0, "last_error": None, "fps": 0.0, "since": time.time(),
        }

    def stop(self) -> None:
        self._stop_event.set()

    def want_preview(self, width: Optional[int] = None) -> None:
        """Somebody is watching: keep a preview for the next PREVIEW_HOLD
        seconds, `width` pixels wide at most (a grid cell asks for less)."""
        until = time.monotonic() + PREVIEW_HOLD
        self._preview_until = until
        self._preview_widths[int(width or PREVIEW_MAX_WIDTH)] = until

    def preview_width(self) -> int:
        """The widest frame anybody watching asked for."""
        now = time.monotonic()
        wanted = [w for w, until in list(self._preview_widths.items()) if until > now]
        return max(wanted) if wanted else PREVIEW_MAX_WIDTH

    @property
    def previewing(self) -> bool:
        return time.monotonic() < self._preview_until

    def publish_preview(self, frame: Any, tracks: List[Track], now: float) -> None:
        """Encode `frame` for live view, with the faces being followed."""
        if self._encode is None:
            return
        try:
            encoded = self._encode(frame, self.preview_width(), PREVIEW_QUALITY)
        except Exception as exc:  # pragma: no cover - depends on OpenCV
            self._set(last_error=f"preview: {exc}")
            return
        if not encoded:
            return
        jpeg, scale, width, height = encoded
        faces = {"size": [width, height], "faces": preview_faces(tracks, now, scale, self._label_for, self._drawn)}
        self.preview = (self.preview[0] + 1, jpeg, faces)

    def take_thumbnail(self, frame: Any) -> None:
        """Keep `frame` as the camera's thumbnail, small (no faces drawn on it)."""
        if self._encode is None:
            return
        try:
            encoded = self._encode(frame, THUMBNAIL_WIDTH, THUMBNAIL_QUALITY)
        except Exception as exc:  # pragma: no cover - depends on OpenCV
            logger.debug("thumbnail of %s: %s", self.label, exc)
            return
        if encoded and encoded[0]:
            self.thumbnail = (time.time(), encoded[0])

    @property
    def stopping(self) -> bool:
        return self._stop_event.is_set()

    def _set(self, **kw) -> None:
        self.stats.update(kw)

    def run(self) -> None:  # pragma: no cover - needs a stream; exercised on devices
        try:
            import cv2
        except Exception as exc:
            self._set(state="error", last_error=f"OpenCV not available: {exc}")
            return
        try:
            detector = self._detector_factory()
        except Exception as exc:
            self._set(state="error", last_error=f"face detector: {exc}")
            return
        label_for = self._label_for
        identified = (lambda tid: (label_for(tid) or ("",))[0] == "match") if label_for else None
        search = FaceSearch(detector, self._crop, self._emit, self.stats,
                            on_error=lambda m: self._set(last_error=m),
                            name=f"edge-search-{self.camera_id[:8]}", identified=identified,
                            measure=self._measure, look=self._look, relinked=self._relinked)
        encoder = PreviewEncoder(lambda frame, at: self.publish_preview(frame, search.tracks(), at),
                                 max_fps=self.preview_fps, name=f"edge-preview-{self.camera_id[:8]}")
        try:
            if self._source_factory is not None:
                self._read_source(search, encoder)
            else:
                self._read(cv2, search, encoder)
        finally:
            encoder.close()
            search.close()
        self._set(state="stopped")

    def _read(self, cv2: Any, search: FaceSearch, encoder: PreviewEncoder) -> None:  # pragma: no cover - needs a stream
        backoff = 2.0
        while not self._stop_event.is_set():
            self._set(state="connecting")
            cap = cv2.VideoCapture(self.url, cv2.CAP_FFMPEG)
            if not cap.isOpened():
                cap.release()
                self._set(state="error", last_error="could not open the stream", reconnects=self.stats["reconnects"] + 1)
                if self._stop_event.wait(backoff):
                    break
                backoff = min(backoff * 2.0, 60.0)
                continue
            try:
                cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
            except Exception:
                pass
            self._set(state="running", last_error=None)
            backoff = 2.0
            interval = 1.0 / self.fps
            next_at = 0.0
            next_preview_at = 0.0
            # The first frame after (re)connecting, then once a minute.
            next_thumb_at = 0.0
            misses = 0
            src_fps = recording_fps(cap, cv2)
            played, play_start, replay = 0, time.monotonic(), False
            # What the camera sends and what live view makes of it, a second.
            window_at, grabbed, encoded = time.monotonic(), 0, encoder.encoded
            while not self._stop_event.is_set():
                if src_fps:
                    # A recording: each frame at its time, as it was filmed.
                    delay = play_start + played / src_fps - time.monotonic()
                    if delay > 0 and self._stop_event.wait(delay):
                        break
                if not cap.grab():
                    if src_fps and played > 0:
                        replay = True  # its end: play it again
                        break
                    misses += 1
                    if misses > 50:
                        self._set(state="error", last_error="the stream stopped", reconnects=self.stats["reconnects"] + 1)
                        break
                    time.sleep(0.02)
                    continue
                misses = 0
                played += 1
                grabbed += 1
                now = time.monotonic()
                if now - window_at >= 2.0:
                    self.stats["source_fps"] = round(grabbed / (now - window_at), 1)
                    self.stats["preview_fps"] = round((encoder.encoded - encoded) / (now - window_at), 1)
                    window_at, grabbed, encoded = now, 0, encoder.encoded
                # Faces are looked for up to `fps` times a second, when the
                # search is free; while somebody watches, frames also go to
                # the live view's encoder: the next one waits while it
                # encodes another, so it never sits idle until the camera's
                # next frame. Neither holds up reading the stream.
                search_due = now >= next_at and search.idle
                preview_due = now < self._preview_until and now >= next_preview_at and not encoder.waiting
                thumb_due = now >= next_thumb_at
                if not search_due and not preview_due and not thumb_due:
                    continue
                ok, frame = cap.retrieve()
                if not ok or frame is None:
                    continue
                if thumb_due:
                    next_thumb_at = now + THUMBNAIL_INTERVAL
                    self.take_thumbnail(frame)
                if search_due and search.offer(frame, now):
                    next_at = now + interval
                if preview_due:
                    # A little under the interval: a frame that comes a hair
                    # early (a 25 fps camera's next one) is not skipped.
                    next_preview_at = now + 0.8 / self.preview_fps
                    encoder.offer(frame, now)
            search.flush(time.monotonic())
            cap.release()
            if replay:
                self.stats["replays"] = self.stats.get("replays", 0) + 1
                continue
            if not self._stop_event.is_set() and self._stop_event.wait(backoff):
                break

    def wanted_rate(self, stream_fps: float = 0.0) -> float:
        """Frames a second to decode now: the face searches', or live view's
        while somebody watches; never more than the camera sends."""
        rate = max(self.fps, self.preview_fps if self.previewing else 0.0)
        return min(rate, stream_fps) if stream_fps > 0 else rate

    def _read_source(self, search: FaceSearch, encoder: PreviewEncoder) -> None:
        """The stream through FFmpeg (capture.FfmpegSource): frames come at the
        rate asked for, the newest first; see the module's docstring."""
        from .capture import STALL_TIMEOUT

        backoff = 2.0
        while not self._stop_event.is_set():
            self._set(state="connecting")
            try:
                source = self._source_factory(self.wanted_rate())
            except Exception as exc:
                self._set(state="error", last_error=f"decoding: {exc}", reconnects=self.stats["reconnects"] + 1)
                if self._stop_event.wait(backoff):
                    break
                backoff = min(backoff * 2.0, 60.0)
                continue
            info = getattr(source, "info", None)
            stream_fps = float(getattr(info, "fps", 0.0) or 0.0)
            if info is not None and getattr(info, "codec", ""):
                self.stats["stream"] = info.as_dict()
            interval = 1.0 / self.fps
            next_at = next_preview_at = next_thumb_at = 0.0
            last = 0
            running = False
            stopped: Optional[str] = None
            window_at, decoded, encoded = time.monotonic(), 0, encoder.encoded
            try:
                while not self._stop_event.is_set():
                    source.want_rate(self.wanted_rate(stream_fps))
                    frame, why = source.next(last, timeout=STALL_TIMEOUT)
                    if frame is None:
                        stopped = why
                        break
                    if not running:
                        running, backoff = True, 2.0
                        self._set(state="running", last_error=None)
                    self.stats["decoder"] = source.describe()
                    decoded += frame.seq - last
                    last = frame.seq
                    now = time.monotonic()
                    if now - window_at >= 2.0:
                        rate = round(decoded / (now - window_at), 1)
                        # What the camera sends (as it says), and what is decoded of it for faces and live view.
                        self.stats["source_fps"] = round(stream_fps, 1) if stream_fps else rate
                        self.stats["decoded_fps"] = rate
                        self.stats["preview_fps"] = round((encoder.encoded - encoded) / (now - window_at), 1)
                        window_at, decoded, encoded = now, 0, encoder.encoded
                    search_due = now >= next_at and search.idle
                    if search_due and self._gate is not None:
                        following = any(now - t.last_seen < 1.5 for t in search.tracks())
                        if not self._gate.due(frame.gray(), now, following):
                            # Nothing moved and nobody is followed: look again at the next turn.
                            search_due = False
                            next_at = now + interval
                            self.stats["still_skipped"] = self._gate.skipped
                    preview_due = now < self._preview_until and now >= next_preview_at and not encoder.waiting
                    thumb_due = now >= next_thumb_at
                    if not search_due and not preview_due and not thumb_due:
                        continue
                    image = frame.bgr()
                    if thumb_due:
                        next_thumb_at = now + THUMBNAIL_INTERVAL
                        self.take_thumbnail(image)
                    if search_due and search.offer(image, now):
                        next_at = now + interval
                    if preview_due:
                        next_preview_at = now + 0.8 / self.preview_fps
                        encoder.offer(image, now)
            finally:
                search.flush(time.monotonic())
                source.close()
            if self._stop_event.is_set():
                break
            self._set(state="error", last_error=f"the stream stopped: {stopped or 'no picture'}",
                      reconnects=self.stats["reconnects"] + 1)
            if self._stop_event.wait(backoff):
                break
            backoff = min(backoff * 2.0, 60.0)

    def _emit(self, report: Report) -> None:
        self.stats["reports"] += 1
        try:
            self._on_report(self.camera_id, report, time.time())
        except Exception as exc:  # the manager's queue is full or gone
            logger.debug("report from %s dropped: %s", self.label, exc)
