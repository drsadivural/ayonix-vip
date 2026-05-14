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
import shlex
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
    stream_probe: dict = field(default_factory=dict)

    # Stdout pipe metrics
    stdout_bytes_read_total: int = 0
    frames_assembled_total: int = 0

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
    """
    Probe RTSP once and collect all streams while deriving the primary video stream.
    """
    cmd = [
        "ffprobe",
        "-v", "error",
        "-rtsp_transport", "tcp",
        "-show_entries", "stream=index,codec_type,codec_name,width,height,r_frame_rate",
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
        streams = data.get("streams") or []
        parsed_streams = []
        primary_video = None

        for s in streams:
            stream_type = (s.get("codec_type") or "unknown").lower()
            stream_info = {
                "index": s.get("index"),
                "type": stream_type,
                "codec": s.get("codec_name") or "unknown",
            }
            if stream_type == "video":
                stream_info["w"] = int(s.get("width") or 0)
                stream_info["h"] = int(s.get("height") or 0)

            parsed_streams.append(stream_info)

            if stream_type == "video" and primary_video is None and (s.get("width") or 0) and (s.get("height") or 0):
                primary_video = s

        if primary_video is None:
            return {"ok": False, "error": "ffprobe found no usable primary video stream"}

        width = int(primary_video.get("width") or 0)
        height = int(primary_video.get("height") or 0)
        codec = primary_video.get("codec_name") or "unknown"

        fps_raw = primary_video.get("r_frame_rate") or "0/1"
        try:
            num, den = fps_raw.split("/")
            fps = float(num) / float(den) if float(den) else 0.0
        except Exception:
            fps = 0.0

        return {
            "ok": True,
            "width": width,
            "height": height,
            "codec": codec,
            "fps": fps,
            "streams": parsed_streams,
            "selectedMap": "0:v:0",
            "audioDisabled": True,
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

    STALL_TIMEOUT = 2.5
    EMPTY_READ_LIMIT = 20
    ERROR_RATE_LIMIT = 30
    ONLINE_READY_FRAMES = 5
    FIRST_FRAME_DEADLINE_SEC = 8.0
    STDERR_RING_SIZE = 200

    def __init__(self, camera_id: str, rtsp_url: str, target_fps: int = 10):
        self.camera_id = camera_id
        self.rtsp_url = rtsp_url
        self.target_fps = target_fps

        self._frame: Optional[np.ndarray] = None
        self._frame_lock = threading.Lock()
        self._proc: Optional[subprocess.Popen] = None

        self._running = False
        self._thread: Optional[threading.Thread] = None
        self._stderr_thread: Optional[threading.Thread] = None

        # Stderr ring buffer for diagnostics
        self._stderr_lines: deque = deque(maxlen=self.STDERR_RING_SIZE)
        self._stderr_lock = threading.Lock()
        self._last_cmd: str = ""
        self._ffmpeg_start_at: float = 0.0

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

    def _get_last_stderr(self, n: int = 30) -> list[str]:
        with self._stderr_lock:
            lines = list(self._stderr_lines)
        return lines[-n:]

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

    def get_stream_probe_info(self) -> dict:
        probe = self.metrics.stream_probe or {}
        return {
            "streams": probe.get("streams", []),
            "selectedMap": probe.get("selectedMap", "0:v:0"),
            "audioDisabled": probe.get("audioDisabled", True),
        }

    def _is_ffmpeg_running(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    def get_ffmpeg_debug(self) -> dict:
        exit_code = None
        if self._proc is not None and self._proc.poll() is not None:
            exit_code = self._proc.returncode
        started_utc = None
        if self._ffmpeg_start_at:
            import datetime
            started_utc = datetime.datetime.utcfromtimestamp(self._ffmpeg_start_at).isoformat() + "Z"
        return {
            "running": self._is_ffmpeg_running(),
            "pid": self._proc.pid if self._proc else None,
            "startedAtUtc": started_utc,
            "lastStderrLines": self._get_last_stderr(30),
            "lastCmd": self._last_cmd,
            "exitCode": exit_code,
            "restartCount": self.metrics.reconnect_count,
        }

    def get_health(self) -> dict:
        now = time.time()
        return {
            "state": self.metrics.state.value,
            "lastFrameAgeMs": round((now - self.metrics.last_frame_at) * 1000) if self.metrics.last_frame_at else None,
            "fpsIn": round(self.metrics.fps_in, 1),
            "resolution": self.metrics.resolution,
            "decodeErrors": self.metrics.decode_errors,
            "reconnectCount": self.metrics.reconnect_count,
            "lastError": self.metrics.last_error,
            "lastDecodeError": self.metrics.last_decode_error,
            "ffmpegRunning": self._is_ffmpeg_running(),
        }

    def get_stats(self) -> dict:
        now = time.time()
        cutoff = now - 60.0
        while self.metrics._decode_err_timestamps and self.metrics._decode_err_timestamps[0] < cutoff:
            self.metrics._decode_err_timestamps.popleft()
        while self.metrics._inference_err_timestamps and self.metrics._inference_err_timestamps[0] < cutoff:
            self.metrics._inference_err_timestamps.popleft()

        frame_age = (now - self.metrics.last_frame_at) if self.metrics.last_frame_at else None
        stale = frame_age is None or frame_age > 2.0
        frame_fps = 0.0 if stale else self.metrics.fps_in
        infer_fps = 0.0 if stale else self.metrics.fps_out
        faces_fps = 0.0 if stale else self.metrics.faces_detected_per_sec

        return {
            "transport": self.metrics.transport,
            "framesDecodedPerSec": round(frame_fps, 2),
            "framesDeliveredToInferencePerSec": round(infer_fps, 2),
            "facesDetectedPerSec": round(faces_fps, 2),
            "lastFacesCount": self.metrics.last_faces_count,
            "lastFrameAgeMs": round(frame_age * 1000) if frame_age is not None else None,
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
            "stdoutBytesReadTotal": self.metrics.stdout_bytes_read_total,
            "framesAssembledTotal": self.metrics.frames_assembled_total,
        }

    def _run_loop(self):
        attempt = 0
        while self._running:
            started_at = time.time()
            try:
                self._connect_and_capture()
            except Exception as e:
                err_msg = str(e)
                self.metrics.last_error = err_msg
                # If no first frame and no decode error yet, surface stderr
                if not self.metrics.last_decode_error or self.metrics.last_decode_error == "null":
                    stderr_tail = "\n".join(self._get_last_stderr(10))
                    if stderr_tail:
                        self.metrics.last_decode_error = f"NO_FIRST_FRAME: {stderr_tail}"[:300]
                    else:
                        self.metrics.last_decode_error = f"NO_FIRST_FRAME: {err_msg}"[:300]
                logger.warning(f"[RTSP:{self.camera_id}] Capture exception: {e}")

            if not self._running:
                break

            stable_runtime = time.time() - started_at
            if stable_runtime >= 3.0:
                attempt = 0
            else:
                attempt += 1

            self.metrics.state = StreamState.RECONNECTING
            self.metrics.reconnect_count += 1
            self.metrics.fps_in = 0.0
            self.metrics.fps_out = 0.0
            self.metrics.faces_detected_per_sec = 0.0

            delay = _backoff_delay(max(0, attempt - 1))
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
                    with self._stderr_lock:
                        self._stderr_lines.append(txt)
                    lower = txt.lower()
                    if any(k in lower for k in ["error", "invalid", "corrupt", "bad cseq", "decode", "unrecognized"]):
                        self._on_decode_error(txt)
            except Exception:
                pass
            # Drain remaining stderr after process ends
            try:
                if proc.stderr and not proc.stderr.closed:
                    remaining = proc.stderr.read()
                    if remaining:
                        for line in remaining.decode("utf-8", errors="ignore").splitlines():
                            txt = line.strip()
                            if txt:
                                with self._stderr_lock:
                                    self._stderr_lines.append(txt)
            except Exception:
                pass

        self._stderr_thread = threading.Thread(target=_reader, daemon=True, name=f"rtsp-stderr-{self.camera_id}")
        self._stderr_thread.start()

    def _build_ffmpeg_cmd(self, out_w: int, out_h: int) -> tuple[str, list[str]]:
        """Build a single stable universal ffmpeg command.
        Uses an EXPLICIT scale={out_w}:{out_h} (not -2 auto) so the raw
        bgr24 frame size matches what the Python side reshapes. Mismatch here
        causes side-by-side / scanline artifacts. We do NOT cap the source
        FPS — operators see the camera's native cadence; the consumer side
        (pipeline / MJPEG) throttles as needed.
        """
        return (
            "stable_tcp",
            [
                "ffmpeg",
                "-hide_banner",
                "-loglevel", "warning",
                "-rtsp_transport", "tcp",
                "-rtsp_flags", "prefer_tcp",
                "-fflags", "+nobuffer+discardcorrupt",
                "-flags", "low_delay",
                "-probesize", "1M",
                "-analyzeduration", "1500000",
                "-i", self.rtsp_url,
                "-map", "0:v:0",
                "-an",
                "-dn",
                "-sn",
                "-vf", f"scale={out_w}:{out_h}:flags=bilinear,setsar=1,format=bgr24",
                "-f", "rawvideo",
                "-pix_fmt", "bgr24",
                "pipe:1",
            ],
        )

    def _spawn_ffmpeg(self, out_w: int, out_h: int) -> tuple[subprocess.Popen, str, int, int]:
        """Start ffmpeg, return (proc, profile_name, out_w, out_h)."""
        profile_name, cmd = self._build_ffmpeg_cmd(out_w, out_h)

        masked_cmd = [(_mask_rtsp_url(v) if i > 0 and cmd[i - 1] == "-i" else v) for i, v in enumerate(cmd)]
        self._last_cmd = " ".join(shlex.quote(v) for v in masked_cmd)
        logger.info(f"[RTSP:{self.camera_id}] Starting ffmpeg ingest ({profile_name}): {self._last_cmd}")

        # Clear stderr buffer for this attempt
        with self._stderr_lock:
            self._stderr_lines.clear()

        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=0,
        )
        self._proc = proc
        self._ffmpeg_start_at = time.time()

        # Give ffmpeg 2s to either crash or stabilize
        time.sleep(2.0)
        if proc.poll() is not None:
            # Process already exited — drain stderr
            stderr_text = ""
            try:
                if proc.stderr:
                    stderr_text = (proc.stderr.read() or b"").decode("utf-8", errors="ignore").strip()
            except Exception:
                pass
            err = (stderr_text or f"ffmpeg exited with code {proc.returncode}")[-500:]
            self.metrics.last_error = err
            self.metrics.last_decode_error = err[:300]
            logger.warning(f"[RTSP:{self.camera_id}] ffmpeg failed during startup: {err}")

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
            self._proc = None
            raise ConnectionError(err)

        logger.info(f"[RTSP:{self.camera_id}] ffmpeg started (pid={proc.pid})")

        # Determine output dimensions from probe or default
        # scale=960:-2 means width=960, height=auto (even). We need to know
        # the actual output size. We'll read it from the first frame.
        # For now, return 0,0 and detect from first frame bytes.
        return proc, profile_name, 0, 0

    def _connect_and_capture(self):
        self.metrics.state = StreamState.CONNECTING
        self.metrics.transport = "tcp"

        probe = _probe_rtsp(self.rtsp_url)
        if not probe.get("ok"):
            raise ConnectionError(f"ffprobe failed: {probe.get('error', 'unknown')}")

        src_w = int(probe["width"])
        src_h = int(probe["height"])
        self.metrics.codec = probe.get("codec", "unknown")
        self.metrics.source_fps = float(probe.get("fps") or 0.0)
        self.metrics.stream_probe = {
            "streams": probe.get("streams", []),
            "selectedMap": probe.get("selectedMap", "0:v:0"),
            "audioDisabled": probe.get("audioDisabled", True),
        }

        # Compute output dimensions. settings.max_stream_width = 0 means
        # "keep native camera resolution" (no downscale). Anything > 0 caps
        # the width and scales height proportionally to even pixels.
        from app.config import settings as _settings
        target_w = int(getattr(_settings, "max_stream_width", 0) or 0)
        if target_w <= 0 or src_w <= target_w:
            out_w = src_w
            out_h = src_h
        else:
            out_w = target_w
            out_h = int(int(target_w * src_h / src_w) // 2 * 2)
        if out_h % 2 == 1:
            out_h += 1
        out_w = max(2, out_w)
        out_h = max(2, out_h)
        self.metrics.resolution = f"{out_w}x{out_h}"

        logger.info(f"[RTSP:{self.camera_id}] Source {src_w}x{src_h} → output {out_w}x{out_h}, frameBytes={out_w*out_h*3}")

        # Ensure both dims are even (required by many filters / yuv chains)
        if out_w % 2 == 1:
            out_w += 1
        if out_h % 2 == 1:
            out_h += 1
        proc, active_profile, _, _ = self._spawn_ffmpeg(out_w, out_h)
        self._start_stderr_reader(proc)

        frame_bytes = out_w * out_h * 3
        buffer = bytearray()
        first_frame_deadline = time.time() + self.FIRST_FRAME_DEADLINE_SEC
        empty_reads = 0
        valid_frame_streak = 0

        self.metrics._in_count = 0
        self.metrics._in_window_start = time.time()

        try:
            while self._running:
                if proc.poll() is not None:
                    stderr_tail = "\n".join(self._get_last_stderr(10))
                    raise ConnectionError(f"ffmpeg exited (code={proc.returncode}): {stderr_tail}"[:500])

                now = time.time()
                if self.metrics.last_frame_at:
                    age = now - self.metrics.last_frame_at
                    if age > self.STALL_TIMEOUT:
                        stderr_tail = "\n".join(self._get_last_stderr(5))
                        raise ConnectionError(f"No frames for {age:.1f}s (stall). stderr: {stderr_tail}"[:500])
                elif now > first_frame_deadline:
                    # Only trigger NO_FIRST_FRAME if no bytes at all came through
                    if self.metrics.stdout_bytes_read_total == 0:
                        stderr_tail = "\n".join(self._get_last_stderr(15))
                        raise ConnectionError(f"NO_FIRST_FRAME: 0 bytes from stdout after {self.FIRST_FRAME_DEADLINE_SEC}s. stderr: {stderr_tail}"[:500])
                    else:
                        # Bytes are flowing but frames not assembling — frame size mismatch
                        stderr_tail = "\n".join(self._get_last_stderr(10))
                        raise ConnectionError(
                            f"FRAME_SIZE_MISMATCH: {self.metrics.stdout_bytes_read_total} bytes received but 0 frames assembled. "
                            f"Expected frameBytes={frame_bytes} ({out_w}x{out_h}x3). stderr: {stderr_tail}"[:500]
                        )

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
                self.metrics.stdout_bytes_read_total += len(chunk)
                buffer.extend(chunk)

                while len(buffer) >= frame_bytes:
                    raw = bytes(buffer[:frame_bytes])
                    del buffer[:frame_bytes]

                    frame = np.frombuffer(raw, dtype=np.uint8).reshape((out_h, out_w, 3)).copy()
                    self.metrics.frames_assembled_total += 1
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

                    valid_frame_streak += 1
                    decode_per_sec = len([t for t in self.metrics._decode_err_timestamps if t >= now - 1.0])

                    if valid_frame_streak < self.ONLINE_READY_FRAMES:
                        self.metrics.state = StreamState.CONNECTING
                    elif decode_per_sec > self.ERROR_RATE_LIMIT:
                        if self.metrics.state != StreamState.DEGRADED:
                            logger.warning(
                                f"[RTSP:{self.camera_id}] High decode error rate ({decode_per_sec}/s) — DEGRADED"
                            )
                        self.metrics.state = StreamState.DEGRADED
                    else:
                        if self.metrics.state != StreamState.ONLINE:
                            logger.info(f"[RTSP:{self.camera_id}] Stream ONLINE (tcp, profile={active_profile})")
                        self.metrics.state = StreamState.ONLINE

                    # NO sleep here — drain the pipe as fast as possible
                    # to keep only the latest frame and avoid buffer backlog.
                    # Throttling happens in the consumer (pipeline / MJPEG).

        finally:
            # Fully terminate ffmpeg and close all handles to prevent fd leaks
            try:
                if proc.poll() is None:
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
            self._proc = None

    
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

    def get_camera_streams_debug(self, camera_id: str) -> Optional[dict]:
        cap = self._captures.get(camera_id)
        if not cap:
            return None
        return cap.get_stream_probe_info()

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

    def get_ffmpeg_debug(self, camera_id: str) -> Optional[dict]:
        cap = self._captures.get(camera_id)
        if not cap:
            return None
        return cap.get_ffmpeg_debug()


# Backward-compatible alias
StreamManager = RTSPStreamManager

# Global singleton
stream_manager = RTSPStreamManager()
