"""
Production-grade RTSP stream manager with:
  - TCP-only transport (eliminates UDP/RTP corruption)
  - Watchdog stall detection
  - Exponential backoff auto-reconnect
  - Latest-frame-only semantics (no backlog)
  - Per-camera health metrics
"""
import asyncio
import logging
import threading
import time
from enum import Enum
from dataclasses import dataclass, field
from typing import Dict, Optional

import cv2
import numpy as np

logger = logging.getLogger(__name__)


class StreamState(str, Enum):
    CONNECTING = "CONNECTING"
    ONLINE = "ONLINE"
    DEGRADED = "DEGRADED"
    RECONNECTING = "RECONNECTING"
    OFFLINE = "OFFLINE"


@dataclass
class StreamMetrics:
    state: StreamState = StreamState.OFFLINE
    last_frame_at: float = 0.0
    fps_in: float = 0.0
    decode_errors: int = 0
    reconnect_count: int = 0
    last_error: Optional[str] = None
    # Internal counters for FPS calc
    _frame_count: int = 0
    _fps_window_start: float = 0.0


# ── Backoff schedule: 0.5, 1, 2, 4, 8, 8, 8, ... ──
_BACKOFF_STEPS = [0.5, 1.0, 2.0, 4.0, 8.0]


def _backoff_delay(attempt: int) -> float:
    idx = min(attempt, len(_BACKOFF_STEPS) - 1)
    return _BACKOFF_STEPS[idx]


class RTSPCapture:
    """
    Threaded RTSP capture with TCP transport, stall watchdog,
    and exponential backoff reconnection.
    """

    # Tunables
    STALL_TIMEOUT = 2.0        # seconds with no frame → reconnect
    EMPTY_FRAME_LIMIT = 10     # consecutive empty reads → reconnect
    ERROR_RATE_LIMIT = 30      # decode errors/sec threshold → DEGRADED

    def __init__(self, camera_id: str, rtsp_url: str, target_fps: int = 10):
        self.camera_id = camera_id
        self.rtsp_url = rtsp_url
        self.target_fps = target_fps

        # Latest frame (thread-safe)
        self._frame: Optional[np.ndarray] = None
        self._frame_lock = threading.Lock()

        # Lifecycle
        self._running = False
        self._thread: Optional[threading.Thread] = None

        # Metrics
        self.metrics = StreamMetrics()

    # ── Public API ──

    def start(self):
        if self._running:
            return
        self._running = True
        self.metrics.state = StreamState.CONNECTING
        self.metrics.reconnect_count = 0
        self.metrics.decode_errors = 0
        self._thread = threading.Thread(target=self._run_loop, daemon=True, name=f"rtsp-{self.camera_id}")
        self._thread.start()
        logger.info(f"[RTSP:{self.camera_id}] Started capture thread (TCP, {self.target_fps} FPS)")

    def stop(self):
        self._running = False
        if self._thread:
            self._thread.join(timeout=5)
        self.metrics.state = StreamState.OFFLINE
        logger.info(f"[RTSP:{self.camera_id}] Stopped")

    @property
    def frame(self) -> Optional[np.ndarray]:
        with self._frame_lock:
            return self._frame.copy() if self._frame is not None else None

    @property
    def last_good_frame(self) -> Optional[np.ndarray]:
        """Return the last frame even during reconnects (frozen preview)."""
        with self._frame_lock:
            return self._frame.copy() if self._frame is not None else None

    @property
    def is_alive(self) -> bool:
        return self._running and self._thread is not None and self._thread.is_alive()

    @property
    def state(self) -> StreamState:
        return self.metrics.state

    def get_health(self) -> dict:
        now = time.time()
        return {
            "state": self.metrics.state.value,
            "lastFrameAgeMs": round((now - self.metrics.last_frame_at) * 1000) if self.metrics.last_frame_at else None,
            "fpsIn": round(self.metrics.fps_in, 1),
            "decodeErrors": self.metrics.decode_errors,
            "reconnectCount": self.metrics.reconnect_count,
            "lastError": self.metrics.last_error,
        }

    # ── Internal capture loop ──

    def _run_loop(self):
        """Outer loop: connect → capture → on failure → backoff → reconnect."""
        attempt = 0
        while self._running:
            try:
                self._connect_and_capture()
                # If _connect_and_capture returns normally, the stream ended
                attempt += 1
            except Exception as e:
                self.metrics.last_error = str(e)
                attempt += 1
                logger.warning(f"[RTSP:{self.camera_id}] Capture exception: {e}")

            if not self._running:
                break

            # Reconnect with backoff
            self.metrics.state = StreamState.RECONNECTING
            self.metrics.reconnect_count += 1
            delay = _backoff_delay(attempt - 1)
            logger.info(f"[RTSP:{self.camera_id}] Reconnecting in {delay}s (attempt {attempt})")

            # Sleep in small increments so we can respond to stop()
            deadline = time.time() + delay
            while self._running and time.time() < deadline:
                time.sleep(0.1)

        self.metrics.state = StreamState.OFFLINE

    def _connect_and_capture(self):
        """Connect to RTSP via TCP and read frames until failure."""
        self.metrics.state = StreamState.CONNECTING
        logger.info(f"[RTSP:{self.camera_id}] Connecting via TCP to {self.rtsp_url}")

        # Force TCP transport via environment variable for OpenCV's FFMPEG backend
        import os
        os.environ["OPENCV_FFMPEG_CAPTURE_OPTIONS"] = "rtsp_transport;tcp|analyzeduration;0|fflags;nobuffer+discardcorrupt|flags;low_delay|rw_timeout;5000000"

        cap = cv2.VideoCapture(self.rtsp_url, cv2.CAP_FFMPEG)
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)

        if not cap.isOpened():
            cap.release()
            raise ConnectionError(f"Cannot open RTSP stream: {self.rtsp_url}")

        logger.info(f"[RTSP:{self.camera_id}] Connected via TCP — stream ONLINE")
        self.metrics.state = StreamState.ONLINE
        self.metrics.last_error = None

        interval = 1.0 / self.target_fps
        empty_count = 0
        error_window_start = time.time()
        error_window_count = 0

        # FPS tracking
        self.metrics._frame_count = 0
        self.metrics._fps_window_start = time.time()

        try:
            while self._running:
                # Stall detection
                if self.metrics.last_frame_at > 0:
                    age = time.time() - self.metrics.last_frame_at
                    if age > self.STALL_TIMEOUT:
                        raise ConnectionError(f"No frames for {age:.1f}s (stall detected)")

                ret, frame = cap.read()

                if not ret or frame is None:
                    empty_count += 1
                    if empty_count >= self.EMPTY_FRAME_LIMIT:
                        raise ConnectionError(f"{self.EMPTY_FRAME_LIMIT} consecutive empty frames")
                    time.sleep(0.05)
                    continue

                empty_count = 0

                # Frame decoded successfully
                with self._frame_lock:
                    self._frame = frame
                self.metrics.last_frame_at = time.time()

                # FPS calculation
                self.metrics._frame_count += 1
                elapsed = time.time() - self.metrics._fps_window_start
                if elapsed >= 2.0:
                    self.metrics.fps_in = self.metrics._frame_count / elapsed
                    self.metrics._frame_count = 0
                    self.metrics._fps_window_start = time.time()

                # Error rate monitoring
                now = time.time()
                if now - error_window_start >= 1.0:
                    if error_window_count > self.ERROR_RATE_LIMIT:
                        self.metrics.state = StreamState.DEGRADED
                        logger.warning(f"[RTSP:{self.camera_id}] High error rate ({error_window_count}/s) — DEGRADED")
                    elif self.metrics.state == StreamState.DEGRADED:
                        self.metrics.state = StreamState.ONLINE
                    error_window_start = now
                    error_window_count = 0

                time.sleep(interval)
        finally:
            cap.release()

    def _on_decode_error(self):
        self.metrics.decode_errors += 1


class StreamManager:
    """Manages multiple RTSP captures and provides frame access + health."""

    def __init__(self):
        self._captures: Dict[str, RTSPCapture] = {}

    def start_stream(self, camera_id: str, rtsp_url: str, fps: int = 10):
        if camera_id in self._captures:
            self._captures[camera_id].stop()
        capture = RTSPCapture(camera_id, rtsp_url, fps)
        capture.start()
        self._captures[camera_id] = capture

    def stop_stream(self, camera_id: str):
        cap = self._captures.pop(camera_id, None)
        if cap:
            cap.stop()

    def stop_all(self):
        for cap in self._captures.values():
            cap.stop()
        self._captures.clear()

    def get_frame(self, camera_id: str) -> Optional[np.ndarray]:
        cap = self._captures.get(camera_id)
        if cap:
            return cap.frame
        return None

    def get_jpeg_frame(self, camera_id: str, quality: int = 80) -> Optional[bytes]:
        frame = self.get_frame(camera_id)
        if frame is None:
            return None
        _, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, quality])
        return buf.tobytes()

    def get_snapshot_jpeg(self, camera_id: str, quality: int = 90) -> Optional[bytes]:
        """Get last good frame as JPEG, even during reconnect."""
        cap = self._captures.get(camera_id)
        if not cap:
            return None
        frame = cap.last_good_frame
        if frame is None:
            return None
        _, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, quality])
        return buf.tobytes()

    def get_camera_health(self, camera_id: str) -> Optional[dict]:
        cap = self._captures.get(camera_id)
        if not cap:
            return None
        return cap.get_health()

    def get_camera_state(self, camera_id: str) -> StreamState:
        cap = self._captures.get(camera_id)
        if not cap:
            return StreamState.OFFLINE
        return cap.state

    def get_status(self) -> Dict:
        return {
            cid: {
                "alive": cap.is_alive,
                "error": cap.metrics.last_error,
                "rtsp_url": cap.rtsp_url,
                "state": cap.state.value,
            }
            for cid, cap in self._captures.items()
        }

    def active_camera_ids(self) -> list:
        """Return cameras that are ONLINE or DEGRADED (have frames)."""
        return [
            cid for cid, cap in self._captures.items()
            if cap.state in (StreamState.ONLINE, StreamState.DEGRADED)
        ]

    def all_managed_camera_ids(self) -> list:
        """Return all managed camera IDs regardless of state."""
        return list(self._captures.keys())

    def get_all_health(self) -> Dict[str, dict]:
        return {cid: cap.get_health() for cid, cap in self._captures.items()}


# Global singleton
stream_manager = StreamManager()
