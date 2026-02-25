"""
Production-grade RTSP stream manager with:
  - ffmpeg subprocess ingest (TCP-only)
  - Watchdog stall detection
  - Exponential backoff auto-reconnect
  - Latest-frame-only semantics (no backlog)
  - Per-camera health/stats metrics
"""
import os
import json
import cv2
import time
import select
import logging
import threading
import subprocess
import numpy as np
from enum import Enum
from dataclasses import dataclass, field
from collections import deque
from typing import Dict, Optional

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
    transport: str = "unknown"
    codec: str = "unknown"
    resolution: str = "unknown"
    source_fps: float = 0.0

    last_frame_at: float = 0.0
    fps_in: float = 0.0
    fps_out: float = 0.0
    faces_detected_per_sec: float = 0.0
    last_faces_count: int = 0
    decode_errors: int = 0
    reconnect_count: int = 0

    last_error: Optional[str] = None
    last_decode_error: Optional[str] = None
    last_inference_error: Optional[str] = None
    last_model_stage: str = "NONE"
    last_frame_info: dict = field(default_factory=dict)

    # Internal rolling windows
    _in_count: int = 0
    _in_window_start: float = 0.0
    _out_count: int = 0
    _out_window_start: float = 0.0
    _faces_count: int = 0
    _faces_window_start: float = 0.0
    _decode_err_timestamps: deque = field(default_factory=deque)
    _inference_err_timestamps: deque = field(default_factory=deque)


_BACKOFF_STEPS = [0.5, 1.0, 2.0, 4.0, 8.0]


def _backoff_delay(attempt: int) -> float:
    idx = min(attempt, len(_BACKOFF_STEPS) - 1)
    return _BACKOFF_STEPS[idx]


def _mask_rtsp_url(rtsp_url: str) -> str:
    try:
        from urllib.parse import urlparse, urlunparse

        p = urlparse(rtsp_url)
        if p.username is None:
            return rtsp_url
        host = p.hostname or ""
        port = f":{p.port}" if p.port else ""
        safe_netloc = f"***:***@{host}{port}"
        return urlunparse(p._replace(netloc=safe_netloc))
    except Exception:
        return "rtsp://***"


def _probe_rtsp(rtsp_url: str, timeout_sec: int = 5) -> dict:
    cmd = [
        "ffprobe",
        "-v", "error",
        "-rtsp_transport", "tcp",
        "-select_streams", "v:0",
        "-show_entries", "stream=codec_name,width,height,r_frame_rate",
        "-of", "json",
        rtsp_url,
    ]

    try:
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=timeout_sec,
            check=False,
        )
        if proc.returncode != 0:
            return {
                "ok": False,
                "error": (proc.stderr or "ffprobe failed").strip()[:500],
            }

        data = json.loads(proc.stdout or "{}")
        stream = (data.get("streams") or [{}])[0]
        width = int(stream.get("width") or 0)
        height = int(stream.get("height") or 0)
        codec = stream.get("codec_name") or "unknown"

        fps_raw = stream.get("r_frame_rate") or "0/1"
        try:
            num, den = fps_raw.split("/")
            fps = float(num) / float(den) if float(den) else 0.0
        except Exception:
            fps = 0.0

        if width <= 0 or height <= 0:
            return {"ok": False, "error": "ffprobe returned invalid dimensions"}

        return {
            "ok": True,
            "width": width,
            "height": height,
            "codec": codec,
            "fps": fps,
        }
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": f"ffprobe timeout after {timeout_sec}s"}
    except Exception as e:
        return {"ok": False, "error": str(e)}


def _scaled_dims(width: int, height: int, target_width: int = 640) -> tuple[int, int]:
    if width <= target_width:
        scaled_w = width
        scaled_h = height
    else:
        scale = target_width / float(width)
        scaled_w = target_width
        scaled_h = int(round(height * scale))
    if scaled_h % 2 == 1:
        scaled_h += 1
    return max(2, scaled_w), max(2, scaled_h)


class RTSPCapture:
    """
    ffmpeg-based RTSP capture with TCP transport, stall watchdog,
    and exponential backoff reconnection.
    """

    STALL_TIMEOUT = 5.0
    EMPTY_READ_LIMIT = 20
    ERROR_RATE_LIMIT = 30

    def __init__(self, camera_id: str, rtsp_url: str, target_fps: int = 10):
        self.camera_id = camera_id
        self.rtsp_url = rtsp_url
        self.target_fps = target_fps

        self._frame: Optional[np.ndarray] = None
        self._frame_lock = threading.Lock()

        self._running = False
        self._thread: Optional[threading.Thread] = None
        self._stderr_thread: Optional[threading.Thread] = None

        self.metrics = StreamMetrics()

    def start(self):
        if self._running:
            return
        self._running = True
        self.metrics = StreamMetrics(state=StreamState.CONNECTING)
        self._thread = threading.Thread(target=self._run_loop, daemon=True, name=f"rtsp-{self.camera_id}")
        self._thread.start()
        logger.info(f"[RTSP:{self.camera_id}] Started ffmpeg capture thread ({self.target_fps} FPS target)")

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
        with self._frame_lock:
            return self._frame.copy() if self._frame is not None else None

    @property
    def is_alive(self) -> bool:
        return self._running and self._thread is not None and self._thread.is_alive()

    @property
    def state(self) -> StreamState:
        return self.metrics.state

    def _on_decode_error(self, line: str):
        now = time.time()
        self.metrics.decode_errors += 1
        self.metrics.last_decode_error = line[:300]
        self.metrics.last_error = self.metrics.last_decode_error
        self.metrics._decode_err_timestamps.append(now)
        cutoff = now - 60.0
        while self.metrics._decode_err_timestamps and self.metrics._decode_err_timestamps[0] < cutoff:
            self.metrics._decode_err_timestamps.popleft()

    def mark_frame_delivered(self):
        now = time.time()
        if self.metrics._out_window_start == 0.0:
            self.metrics._out_window_start = now
        self.metrics._out_count += 1
        elapsed = now - self.metrics._out_window_start
        if elapsed >= 2.0:
            self.metrics.fps_out = self.metrics._out_count / elapsed
            self.metrics._out_count = 0
            self.metrics._out_window_start = now

    def mark_faces_detected(self, faces_count: int):
        now = time.time()
        self.metrics.last_faces_count = max(0, int(faces_count))
        if self.metrics._faces_window_start == 0.0:
            self.metrics._faces_window_start = now
        self.metrics._faces_count += self.metrics.last_faces_count
        elapsed = now - self.metrics._faces_window_start
        if elapsed >= 2.0:
            self.metrics.faces_detected_per_sec = self.metrics._faces_count / elapsed
            self.metrics._faces_count = 0
            self.metrics._faces_window_start = now

    def mark_inference_error(self, stage: str, error: str):
        now = time.time()
        self.metrics.last_model_stage = stage or "NONE"
        self.metrics.last_inference_error = "\n".join((error or "").splitlines()[:2])[:300]
        self.metrics._inference_err_timestamps.append(now)

    def set_last_model_stage(self, stage: str):
        self.metrics.last_model_stage = stage or "NONE"

    def set_last_frame_info(self, info: dict):
        self.metrics.last_frame_info = info or {}

    def get_last_frame_info(self) -> dict:
        return self.metrics.last_frame_info or {}

    def get_health(self) -> dict:
        now = time.time()
        return {
            "state": self.metrics.state.value,
            "lastFrameAgeMs": round((now - self.metrics.last_frame_at) * 1000) if self.metrics.last_frame_at else None,
            "fpsIn": round(self.metrics.fps_in, 1),
            "decodeErrors": self.metrics.decode_errors,
            "reconnectCount": self.metrics.reconnect_count,
            "lastError": self.metrics.last_error,
            "ffmpegRunning": self._thread is not None and self._thread.is_alive(),
        }

    def get_stats(self) -> dict:
        now = time.time()
        cutoff = now - 60.0
        while self.metrics._decode_err_timestamps and self.metrics._decode_err_timestamps[0] < cutoff:
            self.metrics._decode_err_timestamps.popleft()
        while self.metrics._inference_err_timestamps and self.metrics._inference_err_timestamps[0] < cutoff:
            self.metrics._inference_err_timestamps.popleft()

        return {
            "transport": self.metrics.transport,
            "framesDecodedPerSec": round(self.metrics.fps_in, 2),
            "framesDeliveredToInferencePerSec": round(self.metrics.fps_out, 2),
            "facesDetectedPerSec": round(self.metrics.faces_detected_per_sec, 2),
            "lastFacesCount": self.metrics.last_faces_count,
            "lastFrameAgeMs": round((now - self.metrics.last_frame_at) * 1000) if self.metrics.last_frame_at else None,
            "decodeErrorsPerMin": len(self.metrics._decode_err_timestamps),
            "inferenceErrorsPerMin": len(self.metrics._inference_err_timestamps),
            "reconnectCount": self.metrics.reconnect_count,
            "lastDecodeError": self.metrics.last_decode_error,
            "lastInferenceError": self.metrics.last_inference_error,
            "lastModelStage": self.metrics.last_model_stage,
            "codec": self.metrics.codec,
            "resolution": self.metrics.resolution,
            "sourceFps": round(self.metrics.source_fps, 2),
            "state": self.metrics.state.value,
            "lastError": self.metrics.last_error,
        }

    def _run_loop(self):
        attempt = 0
        stable_since: float = 0.0
        while self._running:
            try:
                self._connect_and_capture()
                attempt = 0
            except Exception as e:
                self.metrics.last_error = str(e)
                attempt += 1
                logger.warning(f"[RTSP:{self.camera_id}] Capture exception: {e}")

            if not self._running:
                break

            self.metrics.state = StreamState.RECONNECTING
            self.metrics.reconnect_count += 1
            # Reset FPS counters while reconnecting
            self.metrics.fps_in = 0.0
            delay = _backoff_delay(attempt - 1)
            logger.info(f"[RTSP:{self.camera_id}] Reconnecting in {delay}s (attempt {attempt})")

            deadline = time.time() + delay
            while self._running and time.time() < deadline:
                time.sleep(0.1)

        self.metrics.state = StreamState.OFFLINE

    def _start_stderr_reader(self, proc: subprocess.Popen):
        def _reader():
            try:
                while self._running and proc.poll() is None and proc.stderr is not None:
                    line = proc.stderr.readline()
                    if not line:
                        break
                    txt = line.decode("utf-8", errors="ignore").strip()
                    if not txt:
                        continue
                    lower = txt.lower()
                    if any(k in lower for k in ["error", "invalid", "corrupt", "bad cseq", "decode"]):
                        self._on_decode_error(txt)
            except Exception:
                return

        self._stderr_thread = threading.Thread(target=_reader, daemon=True, name=f"rtsp-stderr-{self.camera_id}")
        self._stderr_thread.start()

    def _build_ffmpeg_cmd_profiles(self, width: int, height: int) -> list[tuple[str, list[str]]]:
        # Output args MUST always be: -f rawvideo -pix_fmt bgr24 pipe:1
        # NEVER a filename, directory, or malformed pipe reference.
        output_args = [
            "-f", "rawvideo",
            "-pix_fmt", "bgr24",
            "pipe:1",
        ]
        input_args = ["-i", self.rtsp_url]
        scale_args = ["-vf", f"scale={width}:{height}"]

        return [
            (
                "low_latency_tcp",
                [
                    "ffmpeg",
                    "-hide_banner",
                    "-loglevel", "warning",
                    "-rtsp_transport", "tcp",
                    "-rtsp_flags", "prefer_tcp",
                    "-fflags", "+nobuffer+discardcorrupt",
                    "-flags", "low_delay",
                    "-analyzeduration", "500000",
                    "-probesize", "262144",
                    "-rw_timeout", "5000000",
                    "-max_delay", "0",
                    *input_args,
                    *scale_args,
                    *output_args,
                ],
            ),
            (
                "compat_tcp",
                [
                    "ffmpeg",
                    "-hide_banner",
                    "-loglevel", "warning",
                    "-rtsp_transport", "tcp",
                    "-rtsp_flags", "prefer_tcp",
                    "-fflags", "+nobuffer+discardcorrupt",
                    "-flags", "low_delay",
                    "-analyzeduration", "500000",
                    "-probesize", "262144",
                    *input_args,
                    *scale_args,
                    *output_args,
                ],
            ),
            (
                "minimal_tcp",
                [
                    "ffmpeg",
                    "-hide_banner",
                    "-loglevel", "warning",
                    "-rtsp_transport", "tcp",
                    "-analyzeduration", "1000000",
                    "-probesize", "524288",
                    *input_args,
                    *scale_args,
                    *output_args,
                ],
            ),
        ]

    def _spawn_ffmpeg_with_fallback(self, width: int, height: int) -> tuple[subprocess.Popen, str]:
        last_error = "ffmpeg startup failed"

        for profile_name, cmd in self._build_ffmpeg_cmd_profiles(width, height):
            masked_cmd = [(_mask_rtsp_url(v) if i > 0 and cmd[i - 1] == "-i" else v) for i, v in enumerate(cmd)]
            logger.info(f"[RTSP:{self.camera_id}] Starting ffmpeg ingest ({profile_name}): {' '.join(masked_cmd)}")

            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                bufsize=0,
            )

            # Startup probe: wait up to 1.5s for ffmpeg to either exit or stabilize.
            # Longer wait because higher probesize needs more time to analyze stream.
            time.sleep(1.5)
            if proc.poll() is None:
                logger.info(f"[RTSP:{self.camera_id}] ffmpeg profile '{profile_name}' started successfully (pid={proc.pid})")
                return proc, profile_name

            stderr_text = ""
            try:
                if proc.stderr is not None:
                    stderr_text = (proc.stderr.read() or b"").decode("utf-8", errors="ignore").strip()
            except Exception:
                stderr_text = ""

            last_error = (stderr_text or f"ffmpeg exited with code {proc.returncode}")[-500:]
            self.metrics.last_error = last_error
            self.metrics.last_decode_error = last_error[:300]
            logger.warning(
                f"[RTSP:{self.camera_id}] ffmpeg profile '{profile_name}' failed during startup: {last_error}"
            )

            # Clean up handles to prevent fd leak
            try:
                if proc.stdout:
                    proc.stdout.close()
                if proc.stderr:
                    proc.stderr.close()
                proc.wait(timeout=2)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

        raise ConnectionError(last_error)

    def _connect_and_capture(self):
        self.metrics.state = StreamState.CONNECTING
        self.metrics.transport = "tcp"

        probe = _probe_rtsp(self.rtsp_url)
        if not probe.get("ok"):
            raise ConnectionError(f"ffprobe failed: {probe.get('error', 'unknown')}")

        src_w = int(probe["width"])
        src_h = int(probe["height"])
        out_w, out_h = _scaled_dims(src_w, src_h, target_width=640)
        self.metrics.codec = probe.get("codec", "unknown")
        self.metrics.source_fps = float(probe.get("fps") or 0.0)
        self.metrics.resolution = f"{out_w}x{out_h}"

        proc, active_profile = self._spawn_ffmpeg_with_fallback(out_w, out_h)
        logger.info(f"[RTSP:{self.camera_id}] ffmpeg startup success using profile={active_profile}")
        self._start_stderr_reader(proc)

        frame_bytes = out_w * out_h * 3
        buffer = bytearray()
        # Give ffmpeg more time for initial frames (probesize is larger now)
        first_frame_deadline = time.time() + 8.0
        empty_reads = 0

        self.metrics._in_count = 0
        self.metrics._in_window_start = time.time()

        try:
            while self._running:
                if proc.poll() is not None:
                    raise ConnectionError(f"ffmpeg process exited (code={proc.returncode})")

                if self.metrics.last_frame_at:
                    age = time.time() - self.metrics.last_frame_at
                    if age > self.STALL_TIMEOUT:
                        raise ConnectionError(f"No frames for {age:.1f}s (stall detected)")
                elif time.time() > first_frame_deadline:
                    raise ConnectionError("No frames decoded after connect (timeout)")

                if proc.stdout is None:
                    raise ConnectionError("ffmpeg stdout not available")

                ready, _, _ = select.select([proc.stdout], [], [], 0.2)
                if not ready:
                    continue

                chunk = os.read(proc.stdout.fileno(), 65536)
                if not chunk:
                    empty_reads += 1
                    if empty_reads >= self.EMPTY_READ_LIMIT:
                        raise ConnectionError("Repeated empty ffmpeg reads")
                    time.sleep(0.02)
                    continue

                empty_reads = 0
                buffer.extend(chunk)

                while len(buffer) >= frame_bytes:
                    raw = bytes(buffer[:frame_bytes])
                    del buffer[:frame_bytes]

                    frame = np.frombuffer(raw, dtype=np.uint8).reshape((out_h, out_w, 3)).copy()
                    with self._frame_lock:
                        self._frame = frame

                    now = time.time()
                    self.metrics.last_frame_at = now
                    self.metrics.last_error = None

                    self.metrics._in_count += 1
                    elapsed = now - self.metrics._in_window_start
                    if elapsed >= 2.0:
                        self.metrics.fps_in = self.metrics._in_count / elapsed
                        self.metrics._in_count = 0
                        self.metrics._in_window_start = now

                    decode_per_sec = len([t for t in self.metrics._decode_err_timestamps if t >= now - 1.0])
                    if decode_per_sec > self.ERROR_RATE_LIMIT:
                        if self.metrics.state != StreamState.DEGRADED:
                            logger.warning(
                                f"[RTSP:{self.camera_id}] High decode error rate ({decode_per_sec}/s) — DEGRADED"
                            )
                        self.metrics.state = StreamState.DEGRADED
                    else:
                        if self.metrics.state != StreamState.ONLINE:
                            logger.info(f"[RTSP:{self.camera_id}] Stream ONLINE (tcp, profile={active_profile})")
                        self.metrics.state = StreamState.ONLINE

                    if self.target_fps > 0:
                        time.sleep(max(0.0, 1.0 / self.target_fps))

        finally:
            # Fully terminate ffmpeg and close all handles to prevent fd leaks
            try:
                proc.terminate()
                proc.wait(timeout=3)
            except Exception:
                try:
                    proc.kill()
                    proc.wait(timeout=2)
                except Exception:
                    pass
            try:
                if proc.stdout:
                    proc.stdout.close()
            except Exception:
                pass
            try:
                if proc.stderr:
                    proc.stderr.close()
            except Exception:
                pass

    
class RTSPStreamManager:
    """Manages multiple RTSP captures and provides frame access + health/stats."""

    def __init__(self):
        self._captures: Dict[str, RTSPCapture] = {}

    def start_stream(self, camera_id: str, rtsp_url: str, fps: int = 10):
        if camera_id in self._captures:
            existing = self._captures[camera_id]
            if existing.rtsp_url == rtsp_url and existing.is_alive:
                return
            existing.stop()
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

    def mark_frame_delivered(self, camera_id: str):
        cap = self._captures.get(camera_id)
        if cap:
            cap.mark_frame_delivered()

    def mark_faces_detected(self, camera_id: str, faces_count: int):
        cap = self._captures.get(camera_id)
        if cap:
            cap.mark_faces_detected(faces_count)

    def mark_inference_error(self, camera_id: str, stage: str, error: str):
        cap = self._captures.get(camera_id)
        if cap:
            cap.mark_inference_error(stage, error)

    def set_last_model_stage(self, camera_id: str, stage: str):
        cap = self._captures.get(camera_id)
        if cap:
            cap.set_last_model_stage(stage)

    def set_last_frame_info(self, camera_id: str, info: dict):
        cap = self._captures.get(camera_id)
        if cap:
            cap.set_last_frame_info(info)

    def get_last_frame_info(self, camera_id: str) -> Optional[dict]:
        cap = self._captures.get(camera_id)
        if not cap:
            return None
        return cap.get_last_frame_info()

    def get_frame(self, camera_id: str) -> Optional[np.ndarray]:
        cap = self._captures.get(camera_id)
        if cap:
            return cap.frame
        return None

    def get_jpeg_frame(self, camera_id: str, quality: int = 80) -> Optional[bytes]:
        frame = self.get_frame(camera_id)
        if frame is None:
            return None
        ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, quality])
        return buf.tobytes() if ok else None

    def get_snapshot_jpeg(self, camera_id: str, quality: int = 90) -> Optional[bytes]:
        cap = self._captures.get(camera_id)
        if not cap:
            return None
        frame = cap.last_good_frame
        if frame is None:
            return None
        ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, quality])
        return buf.tobytes() if ok else None

    def get_camera_health(self, camera_id: str) -> Optional[dict]:
        cap = self._captures.get(camera_id)
        if not cap:
            return None
        return cap.get_health()

    def get_camera_stats(self, camera_id: str) -> Optional[dict]:
        cap = self._captures.get(camera_id)
        if not cap:
            return None
        return cap.get_stats()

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
                "rtsp_url": _mask_rtsp_url(cap.rtsp_url),
                "state": cap.state.value,
            }
            for cid, cap in self._captures.items()
        }

    def active_camera_ids(self) -> list:
        return [
            cid for cid, cap in self._captures.items()
            if cap.state in (StreamState.ONLINE, StreamState.DEGRADED)
        ]

    def all_managed_camera_ids(self) -> list:
        return list(self._captures.keys())

    def get_all_health(self) -> Dict[str, dict]:
        return {cid: cap.get_health() for cid, cap in self._captures.items()}


# Backward-compatible alias
StreamManager = RTSPStreamManager

# Global singleton
stream_manager = RTSPStreamManager()
