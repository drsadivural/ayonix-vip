"""
RTSP stream reader + MJPEG proxy for offline mode.
Captures frames from RTSP cameras using ffmpeg/OpenCV and serves:
  - MJPEG live preview stream (GET /api/cameras/{id}/mjpeg)
  - Frame extraction for inference pipeline
"""
import asyncio
import logging
import threading
import time
from typing import Dict, Optional

import cv2
import numpy as np

logger = logging.getLogger(__name__)


class RTSPCapture:
    """Threaded RTSP frame capture with latest-frame-only semantics."""

    def __init__(self, camera_id: str, rtsp_url: str, target_fps: int = 10):
        self.camera_id = camera_id
        self.rtsp_url = rtsp_url
        self.target_fps = target_fps
        self._frame: Optional[np.ndarray] = None
        self._lock = threading.Lock()
        self._running = False
        self._thread: Optional[threading.Thread] = None
        self._last_frame_time = 0.0
        self._error: Optional[str] = None

    def start(self):
        if self._running:
            return
        self._running = True
        self._thread = threading.Thread(target=self._capture_loop, daemon=True)
        self._thread.start()
        logger.info(f"[RTSP] Started capture for camera {self.camera_id}: {self.rtsp_url}")

    def stop(self):
        self._running = False
        if self._thread:
            self._thread.join(timeout=5)
        logger.info(f"[RTSP] Stopped capture for camera {self.camera_id}")

    @property
    def frame(self) -> Optional[np.ndarray]:
        with self._lock:
            return self._frame.copy() if self._frame is not None else None

    @property
    def is_alive(self) -> bool:
        return self._running and self._thread is not None and self._thread.is_alive()

    @property
    def error(self) -> Optional[str]:
        return self._error

    def _capture_loop(self):
        interval = 1.0 / self.target_fps
        retry_count = 0
        max_retries = 5

        while self._running:
            cap = None
            try:
                cap = cv2.VideoCapture(self.rtsp_url, cv2.CAP_FFMPEG)
                cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
                if not cap.isOpened():
                    raise ConnectionError(f"Cannot open RTSP: {self.rtsp_url}")

                self._error = None
                retry_count = 0
                logger.info(f"[RTSP] Connected to {self.camera_id}")

                while self._running:
                    ret, frame = cap.read()
                    if not ret:
                        raise ConnectionError("Frame read failed")

                    with self._lock:
                        self._frame = frame
                        self._last_frame_time = time.time()

                    time.sleep(interval)

            except Exception as e:
                self._error = str(e)
                retry_count += 1
                logger.warning(f"[RTSP] Camera {self.camera_id} error: {e} (retry {retry_count}/{max_retries})")
                if retry_count >= max_retries:
                    logger.error(f"[RTSP] Camera {self.camera_id} max retries reached, stopping")
                    self._running = False
                else:
                    time.sleep(min(2 ** retry_count, 30))
            finally:
                if cap:
                    cap.release()


class StreamManager:
    """Manages multiple RTSP captures and provides frame access."""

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

    def get_status(self) -> Dict:
        return {
            cid: {
                "alive": cap.is_alive,
                "error": cap.error,
                "rtsp_url": cap.rtsp_url,
            }
            for cid, cap in self._captures.items()
        }

    def active_camera_ids(self) -> list:
        return [cid for cid, cap in self._captures.items() if cap.is_alive]


# Global singleton
stream_manager = StreamManager()
