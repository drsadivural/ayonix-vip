"""
One camera on the device: read its stream, find and track faces, and hand
each track's best view to the manager.

A thread per camera: OpenCV's decoding and detection release the GIL, and a
stalled stream must not hold up the others. The stream is read continuously
(so the frame processed is always the newest, not one buffered seconds ago)
and processed `fps` times a second.

A recording (a video file, which knows how many frames it has; a camera's
stream does not) is played in real time instead, as a camera would show it,
and starts again at its end: for trying a role out on recorded video.
"""
from __future__ import annotations

import logging
import threading
import time
from typing import Any, Callable, Dict, Optional

from .tracking import FaceTracker, Report

logger = logging.getLogger("ayonix.edge.worker")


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
        self.stats: Dict[str, Any] = {
            "state": "starting", "frames": 0, "faces": 0, "reports": 0,
            "reconnects": 0, "last_error": None, "fps": 0.0, "since": time.time(),
        }

    def stop(self) -> None:
        self._stop_event.set()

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
        tracker = FaceTracker()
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
            misses = 0
            window_start, window_frames = time.monotonic(), 0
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
                if now < next_at:
                    continue
                next_at = now + interval
                ok, frame = cap.retrieve()
                if not ok or frame is None:
                    continue
                self.stats["frames"] += 1
                window_frames += 1
                if now - window_start >= 5.0:
                    self.stats["fps"] = round(window_frames / (now - window_start), 1)
                    window_start, window_frames = now, 0
                try:
                    dets = detector.detect(frame)
                except Exception as exc:
                    self._set(last_error=f"detector: {exc}")
                    continue
                self.stats["faces"] += len(dets)
                for r in tracker.update(dets, now, capture=lambda d, f=frame: self._crop(f, d)):
                    self._emit(r)
            for r in tracker.flush(time.monotonic()):
                self._emit(r)
            cap.release()
            if replay:
                self.stats["replays"] = self.stats.get("replays", 0) + 1
                continue
            if not self._stop_event.is_set() and self._stop_event.wait(backoff):
                break
        self._set(state="stopped")

    def _emit(self, report: Report) -> None:
        self.stats["reports"] += 1
        try:
            self._on_report(self.camera_id, report, time.time())
        except Exception as exc:  # the manager's queue is full or gone
            logger.debug("report from %s dropped: %s", self.label, exc)
