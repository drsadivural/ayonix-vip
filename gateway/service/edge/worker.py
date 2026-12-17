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

While somebody watches the camera (live view, edge/preview.py), the worker
also keeps its newest frame as JPEG, PREVIEW_FPS times a second, with the
faces it is following and what each was recognised as so far.
"""
from __future__ import annotations

import logging
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from .tracking import FaceTracker, Report, Track

logger = logging.getLogger("ayonix.edge.worker")

# Live view: a request keeps the preview on this long (the viewer's socket
# asks again with each frame it takes); frames a second, and their size.
PREVIEW_HOLD = 5.0
PREVIEW_FPS = 10.0
PREVIEW_MAX_WIDTH = 960
PREVIEW_QUALITY = 70
# A face not seen for this long is no longer drawn.
PREVIEW_FACE_AGE = 0.6


def preview_faces(
    tracks: List[Track], now: float, scale: float,
    label_for: Optional[Callable[[int], Optional[Tuple[str, Optional[str], Optional[float]]]]],
) -> List[Dict[str, Any]]:
    """The faces to draw on a preview frame: each followed face's box (in the
    preview's pixels) and, once the server or the gallery has answered, who
    it is ("match", with the name and confidence) or that nobody matched
    ("unknown"). Until then it is "pending"."""
    out: List[Dict[str, Any]] = []
    for t in tracks:
        if now - t.last_seen > PREVIEW_FACE_AGE:
            continue
        x, y, w, h = t.box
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
    ):
        self._detector = detector
        self._crop = crop
        self._emit = emit
        self._stats = stats
        self._on_error = on_error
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
        stats["faces"] += len(dets)
        with self._lock:
            reports = self.tracker.update(dets, at, capture=lambda d: self._crop(frame, d))
        for r in reports:
            self._emit(r)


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
    ):
        super().__init__(daemon=True, name=f"edge-camera-{camera_id[:8]}")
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
        # (number, jpeg, faces): the number goes up with each new frame.
        self.preview: Tuple[int, Optional[bytes], Optional[Dict[str, Any]]] = (0, None, None)
        self.stats: Dict[str, Any] = {
            "state": "starting", "frames": 0, "faces": 0, "reports": 0,
            "reconnects": 0, "last_error": None, "fps": 0.0, "since": time.time(),
        }

    def stop(self) -> None:
        self._stop_event.set()

    def want_preview(self) -> None:
        """Somebody is watching: keep a preview for the next PREVIEW_HOLD seconds."""
        self._preview_until = time.monotonic() + PREVIEW_HOLD

    @property
    def previewing(self) -> bool:
        return time.monotonic() < self._preview_until

    def publish_preview(self, frame: Any, tracks: List[Track], now: float) -> None:
        """Encode `frame` for live view, with the faces being followed."""
        if self._encode is None:
            return
        try:
            encoded = self._encode(frame, PREVIEW_MAX_WIDTH, PREVIEW_QUALITY)
        except Exception as exc:  # pragma: no cover - depends on OpenCV
            self._set(last_error=f"preview: {exc}")
            return
        if not encoded:
            return
        jpeg, scale, width, height = encoded
        faces = {"size": [width, height], "faces": preview_faces(tracks, now, scale, self._label_for)}
        self.preview = (self.preview[0] + 1, jpeg, faces)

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
        search = FaceSearch(detector, self._crop, self._emit, self.stats,
                            on_error=lambda m: self._set(last_error=m),
                            name=f"edge-search-{self.camera_id[:8]}")
        try:
            self._read(cv2, search)
        finally:
            search.close()
        self._set(state="stopped")

    def _read(self, cv2: Any, search: FaceSearch) -> None:  # pragma: no cover - needs a stream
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
            misses = 0
            src_fps = recording_fps(cap, cv2)
            played, play_start, replay = 0, time.monotonic(), False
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
                now = time.monotonic()
                # Faces are looked for up to `fps` times a second, when the
                # search is free; while somebody watches, frames are also kept
                # for them, more often, whatever the search is doing.
                search_due = now >= next_at and search.idle
                preview_due = now < self._preview_until and now >= next_preview_at
                if not search_due and not preview_due:
                    continue
                ok, frame = cap.retrieve()
                if not ok or frame is None:
                    continue
                if search_due and search.offer(frame, now):
                    next_at = now + interval
                if preview_due:
                    # A little under the interval: a frame that comes a hair
                    # early (a 10 fps camera's next one) is not skipped.
                    next_preview_at = now + 0.8 / PREVIEW_FPS
                    self.publish_preview(frame, search.tracks(), now)
            search.flush(time.monotonic())
            cap.release()
            if replay:
                self.stats["replays"] = self.stats.get("replays", 0) + 1
                continue
            if not self._stop_event.is_set() and self._stop_event.wait(backoff):
                break

    def _emit(self, report: Report) -> None:
        self.stats["reports"] += 1
        try:
            self._on_report(self.camera_id, report, time.time())
        except Exception as exc:  # the manager's queue is full or gone
            logger.debug("report from %s dropped: %s", self.label, exc)
