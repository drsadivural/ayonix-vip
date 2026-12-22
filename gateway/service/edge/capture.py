"""
A camera's frames, decoded the cheapest way this device has.

On a small board most of the processor went on decoding: OpenCV decodes every
frame of the stream in software (a 1080p30 H.265 stream takes two or three of
a Raspberry Pi 4's four cores), though faces are looked for a few times a
second. Here the FFmpeg program decodes it instead:

  * in hardware where the device has a decoder for the stream's codec (a
    Raspberry Pi 4: H.264 through V4L2 M2M, HEVC through its DRM
    acceleration), as long as the decoder takes its picture (the Pi's H.264
    decoder no bigger than 1080p) and has room: each board's decoders get
    through so many pixels a second in all (DecodePlan), and a camera beyond
    that decodes in software, lightly, rather than slow every camera;
  * in software otherwise, without the loop filter (the picture is a little
    blockier, a third quicker to decode; faces are found the same);
  * and only the frames wanted leave FFmpeg (its fps filter): a few a second
    for faces, more while somebody watches the camera. Each is converted to
    colour (BGR) only if it is used, and a grey thumbnail of it (the Y plane,
    no conversion) tells whether anything moved (MotionGate).

FFmpeg writes YUV4MPEG frames to a pipe; a thread reads them as they come,
keeping the newest (FfmpegSource). If a hardware way fails or gives no
picture in FIRST_FRAME_TIMEOUT (a decoder in use, an FFmpeg that cannot
drive it, a stream it does not take), the next one is tried, and software
last. Without FFmpeg, OpenCV reads the stream as before (worker.py).
"""
from __future__ import annotations

import json
import logging
import os
import re
import shutil
import subprocess
import threading
import time
from collections import deque
from typing import Any, Callable, Deque, Dict, List, Optional, Tuple

from .streams import without_login

logger = logging.getLogger("ayonix.edge.capture")

# A login in an address: FFmpeg's messages may quote the camera's.
_LOGIN = re.compile(r"(?P<scheme>[a-z][a-z0-9+.-]*://)[^/@\s]*@", re.I)


def masked(text: str, url: str = "") -> str:
    """`text` without any camera login in it: FFmpeg's errors quote the address
    they could not open, and they go to the server with the camera's state."""
    if url:
        text = text.replace(url, without_login(url))
    return _LOGIN.sub(lambda m: m.group("scheme") + "***:***@", text)

# The widest frame handed on: wider streams (4K) are scaled down to it by
# FFmpeg. Faces are cropped from it, so not narrower than a 1080p frame.
MAX_WIDTH = 1920
# Software decoding: the threads FFmpeg's decoder may use for one stream.
SOFTWARE_THREADS = 2
# How long a new FFmpeg may take to give its first frame (connecting to the
# camera included) before the next way is tried.
FIRST_FRAME_TIMEOUT = 20.0
# Frames: after this long without one, the stream counts as stopped.
STALL_TIMEOUT = 10.0
# A higher frame rate is asked for at once (somebody started watching); a
# lower one only after this long (they may look again in a moment): each
# change restarts FFmpeg, which takes a second or two.
RATE_DOWN_AFTER = 30.0


class StreamInfo:
    """What a stream carries: its codec (FFmpeg's name: h264, hevc...), its
    picture size and frame rate (0 when not known)."""

    def __init__(self, codec: str = "", width: int = 0, height: int = 0, fps: float = 0.0):
        self.codec = (codec or "").lower()
        self.width = int(width or 0)
        self.height = int(height or 0)
        self.fps = float(fps or 0.0)

    @property
    def mpx(self) -> float:
        """Megapixels a second to decode (1080p30 when the size or rate is not known)."""
        w, h = (self.width, self.height) if self.width and self.height else (1920, 1080)
        return w * h * (self.fps if 0 < self.fps <= 120 else 30.0) / 1e6

    def as_dict(self) -> Dict[str, Any]:
        return {"codec": self.codec, "width": self.width, "height": self.height, "fps": round(self.fps, 1)}

    def __repr__(self) -> str:  # pragma: no cover - for logs
        return f"StreamInfo({self.codec} {self.width}x{self.height} {self.fps:g} fps)"


def _rate(text: Any) -> float:
    try:
        num, _, den = str(text).partition("/")
        value = float(num) / float(den or 1)
    except (TypeError, ValueError, ZeroDivisionError):
        return 0.0
    return value if 0 < value <= 240 else 0.0


def parse_probe(out: str) -> Optional[StreamInfo]:
    """ffprobe's JSON for a stream's first video track, as a StreamInfo."""
    try:
        streams = json.loads(out or "{}").get("streams") or []
    except ValueError:
        return None
    for s in streams:
        if s.get("codec_type", "video") != "video" or not s.get("codec_name"):
            continue
        fps = _rate(s.get("avg_frame_rate")) or _rate(s.get("r_frame_rate"))
        return StreamInfo(s.get("codec_name"), s.get("width"), s.get("height"), fps)
    return None


def major_version(version: Optional[str]) -> int:
    """FFmpeg's major version from its version text ("6.1.1-3ubuntu5", "n7.0"), 0 if unknown."""
    text = (version or "").strip().lstrip("nN")
    digits = ""
    for c in text:
        if not c.isdigit():
            break
        digits += c
    return int(digits) if digits else 0


def socket_timeout(seconds: float, major: int) -> List[str]:
    """The RTSP socket timeout option: -timeout from FFmpeg 5 on; before, -stimeout
    (FFmpeg 4's -timeout made it wait for the camera to connect to it instead)."""
    return ["-timeout" if major == 0 or major >= 5 else "-stimeout", str(int(seconds * 1e6))]


def probe(url: str, ffprobe: Optional[str] = None, timeout: float = 15.0, major: int = 0) -> Optional[StreamInfo]:
    """What the camera's stream carries (ffprobe), or None."""
    exe = ffprobe or shutil.which("ffprobe")
    if not exe:
        return None
    args = [exe, "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate",
            "-of", "json"]
    if url.lower().startswith(("rtsp://", "rtsps://")):
        args += ["-rtsp_transport", "tcp", *socket_timeout(timeout, major)]
    try:
        done = subprocess.run(args + [url], capture_output=True, text=True, timeout=timeout + 5)
    except Exception:
        return None
    return parse_probe(done.stdout) if done.returncode == 0 else None


def too_big(hw: Dict[str, Any], info: StreamInfo) -> bool:
    """Whether the stream's picture is bigger than the decoder takes."""
    if not (info.width and info.height):
        return False
    w, h, px = hw.get("max_width"), hw.get("max_height"), hw.get("max_pixels")
    return bool((w and info.width > w) or (h and info.height > h) or (px and info.width * info.height > px))


class DecodePlan:
    """The device's hardware decoders, shared out between its cameras: each
    gets the hardware when the decoder takes its picture (hardware.DECODER_LIMITS)
    and what all of them decode stays within what the decoder gets through
    (megapixels a second, hardware.DECODE_BUDGET)."""

    def __init__(self, codecs: Dict[str, Dict[str, Any]]):
        self.codecs = codecs
        self._used: Dict[str, Tuple[str, float]] = {}   # camera -> (codec, Mpx/s)
        self._lock = threading.Lock()

    def _better(self, info: StreamInfo, size: str = "") -> str:
        """What to set the camera to for it to decode in hardware."""
        hevc = info.codec == "h264" and "hevc" in self.codecs
        if size:
            return f"set the camera to {size}{' or to H.265' if hevc else ' or less'} to decode it in hardware"
        return f"set the camera to a lower frame rate{' or to H.265' if hevc else ''} to decode it in hardware"

    def claim(self, camera_id: str, info: Optional[StreamInfo]) -> Tuple[List[Dict[str, Any]], Optional[str]]:
        """The hardware ways to try for this camera (in order; [] for software),
        and why it has none when the device has a hardware decoder for it."""
        with self._lock:
            self._used.pop(camera_id, None)
            if info is None:
                return [], None
            name = codec_name(info.codec)
            if info.codec not in self.codecs:
                if info.codec == "h264" and "hevc" in self.codecs:
                    # A Raspberry Pi 5: HEVC in hardware, H.264 only in software.
                    return [], ("this board has no hardware H.264 decoder: this camera decodes in software; "
                                "set the camera to H.265 to decode it in hardware")
                return [], None
            hw = self.codecs[info.codec]
            budget = hw["budget_mpx"]
            if too_big(hw, info):
                size = hw.get("max_size") or f"{hw.get('max_width')}x{hw.get('max_height')}"
                return [], (f"{info.width}x{info.height} {name} is bigger than the hardware {name} decoder takes "
                            f"({size} at most): this camera decodes in software; {self._better(info, size)}")
            if info.mpx > budget * 1.02:
                rate = f" at {info.fps:g} fps" if info.fps > 0 else ""
                return [], (f"{info.width}x{info.height} {name}{rate} ({round(info.mpx)} megapixels a second) "
                            f"is more than the hardware {name} decoder gets through ({round(budget)}): "
                            f"this camera decodes in software; {self._better(info)}")
            used = sum(m for c, m in self._used.values() if c == info.codec)
            if used + info.mpx > budget * 1.02:
                return [], (f"the hardware {name} decoder is full (other cameras take {round(used)} of its "
                            f"{round(budget)} megapixels a second, this one needs {round(info.mpx)}): "
                            f"this camera decodes in software")
            self._used[camera_id] = (info.codec, info.mpx)
            return list(hw["ways"]), None

    def release(self, camera_id: str) -> None:
        with self._lock:
            self._used.pop(camera_id, None)

    def usage(self) -> Dict[str, Dict[str, float]]:
        with self._lock:
            out: Dict[str, Dict[str, float]] = {}
            for codec, hw in self.codecs.items():
                used = sum(m for c, m in self._used.values() if c == codec)
                out[codec] = {"used_mpx": round(used, 1), "budget_mpx": hw["budget_mpx"]}
            return out


def codec_name(codec: str) -> str:
    return {"h264": "H.264", "hevc": "H.265", "mjpeg": "MJPEG", "mpeg4": "MPEG-4"}.get((codec or "").lower(), codec or "video")


def ffmpeg_args(ffmpeg: str, url: str, rate: float, way: Optional[Dict[str, Any]], info: Optional[StreamInfo] = None,
                max_width: int = MAX_WIDTH, threads: int = SOFTWARE_THREADS, major: int = 0) -> List[str]:
    """The FFmpeg command that decodes `url` (in hardware with `way`, else in
    software) and writes `rate` frames a second, at most `max_width` wide, as
    YUV4MPEG (planar 4:2:0) to its output."""
    args = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin"]
    low = url.lower()
    if low.startswith(("rtsp://", "rtsps://")):
        # TCP: a lost UDP packet is a broken frame. The rest: the newest
        # picture as soon as it can be had, and a camera that stops answering
        # ends the program (and so starts a reconnect).
        args += ["-rtsp_transport", "tcp", *socket_timeout(STALL_TIMEOUT, major)]
    if low.startswith(("rtsp://", "rtsps://", "http://", "https://", "udp://", "tcp://", "srt://")):
        args += ["-fflags", "nobuffer+discardcorrupt", "-flags", "low_delay",
                 "-analyzeduration", "2000000", "-probesize", "2000000"]
    else:
        # A recording: played in real time, as a camera would send it, and
        # again from the start at its end.
        args += ["-stream_loop", "-1", "-re"]
    filters = []
    if way and way.get("hwaccel"):
        args += ["-hwaccel", way["hwaccel"]]
    elif way and way.get("decoder"):
        args += ["-c:v", way["decoder"]]
    else:
        args += ["-threads", str(max(1, threads)), "-skip_loop_filter", "all", "-flags2", "+fast"]
    args += ["-an", "-sn", "-dn", "-i", url]
    filters.append(f"fps={max(0.2, float(rate)):g}")
    # Even sizes (4:2:0 halves both), at most max_width wide.
    filters.append(f"scale=w='trunc(min(iw,{int(max_width)})/2)*2':h=-2")
    filters.append("format=yuv420p")
    args += ["-vf", ",".join(filters), "-f", "yuv4mpegpipe", "-pix_fmt", "yuv420p", "pipe:1"]
    return args


class Frame:
    """A decoded frame: planar YUV 4:2:0 as it came from FFmpeg, turned into
    colour (BGR, what OpenCV and the detector take) only when asked, once."""

    __slots__ = ("data", "width", "height", "at", "seq", "_bgr")

    def __init__(self, data: bytes, width: int, height: int, at: float, seq: int):
        self.data = data
        self.width = width
        self.height = height
        self.at = at
        self.seq = seq
        self._bgr = None

    def bgr(self):
        if self._bgr is None:
            import cv2
            import numpy as np

            yuv = np.frombuffer(self.data, dtype=np.uint8).reshape(self.height * 3 // 2, self.width)
            self._bgr = cv2.cvtColor(yuv, cv2.COLOR_YUV2BGR_I420)
        return self._bgr

    def gray(self):
        """The picture's brightness (its Y plane): grey, with no conversion."""
        import numpy as np

        return np.frombuffer(self.data, dtype=np.uint8, count=self.width * self.height).reshape(self.height, self.width)


class Y4MReader:
    """YUV4MPEG frames from a byte stream (FFmpeg's output)."""

    def __init__(self, stream: Any):
        self._s = stream
        self.width = 0
        self.height = 0
        self.frame_bytes = 0

    def _line(self, limit: int = 1024) -> bytes:
        out = bytearray()
        while len(out) < limit:
            c = self._s.read(1)
            if not c:
                return bytes(out)
            if c == b"\n":
                return bytes(out)
            out += c
        raise ValueError("YUV4MPEG: line too long")

    def header(self) -> bool:
        line = self._line()
        if not line:
            return False
        parts = line.split(b" ")
        if parts[0] != b"YUV4MPEG2":
            raise ValueError(f"not YUV4MPEG: {line[:40]!r}")
        colour = b"420"
        for p in parts[1:]:
            if p.startswith(b"W"):
                self.width = int(p[1:])
            elif p.startswith(b"H"):
                self.height = int(p[1:])
            elif p.startswith(b"C"):
                colour = p[1:]
        if not colour.startswith(b"420") or self.width <= 0 or self.height <= 0 or self.width % 2 or self.height % 2:
            raise ValueError(f"YUV4MPEG: {self.width}x{self.height} C{colour.decode(errors='replace')} is not even 4:2:0")
        self.frame_bytes = self.width * self.height * 3 // 2
        return True

    def frame(self) -> Optional[bytes]:
        line = self._line()
        if not line:
            return None
        if not line.startswith(b"FRAME"):
            raise ValueError(f"YUV4MPEG: expected FRAME, got {line[:20]!r}")
        return self._exactly(self.frame_bytes)

    def _exactly(self, n: int) -> Optional[bytes]:
        """n bytes, however the pipe hands them over; None at its end."""
        first = self._s.read(n)
        if not first:
            return None
        if len(first) == n:
            return first
        buf = bytearray(first)
        while len(buf) < n:
            more = self._s.read(n - len(buf))
            if not more:
                return None
            buf += more
        return bytes(buf)


class FfmpegSource:
    """A camera's frames from FFmpeg: the newest one, `rate` a second.

    `ways` are the hardware ways to decode it, tried in order; software is
    always the last, and `on_software(why)` is told when the hardware ways
    are used up. The rate can be changed (live view wants more frames):
    FFmpeg is started again for it, at once to go up, after RATE_DOWN_AFTER
    to come down."""

    def __init__(self, url: str, ffmpeg: str, rate: float, ways: Optional[List[Dict[str, Any]]] = None,
                 info: Optional[StreamInfo] = None, max_width: int = MAX_WIDTH, threads: int = SOFTWARE_THREADS,
                 popen: Any = None, first_frame_timeout: float = FIRST_FRAME_TIMEOUT, major: int = 0,
                 on_software: Optional[Callable[[str], None]] = None):
        self.url = url
        self.ffmpeg = ffmpeg
        self.major = major
        self.info = info
        self.max_width = max_width
        self.threads = threads
        self._ways: List[Optional[Dict[str, Any]]] = [dict(w) for w in (ways or [])] + [None]
        self._way_index = 0
        self._on_software = on_software
        self._popen = popen or subprocess.Popen
        self._first_timeout = first_frame_timeout
        self._rate = float(rate)
        self._wanted = float(rate)
        self._lower_since: Optional[float] = None
        self._proc: Any = None
        self._thread: Optional[threading.Thread] = None
        self._cv = threading.Condition()
        self._frame: Optional[Frame] = None
        self._seq = 0
        self._ended: Optional[str] = None
        self._closed = False
        self._errors: Deque[str] = deque(maxlen=5)
        self._drainer: Optional[threading.Thread] = None
        self.restarts = 0
        self.started_at = 0.0
        self._got_frame = False

    # ── what it decodes with ──────────────────────────────────
    @property
    def way(self) -> Optional[Dict[str, Any]]:
        return self._ways[self._way_index] if self._way_index < len(self._ways) else None

    @property
    def hardware(self) -> bool:
        return self.way is not None

    def describe(self) -> str:
        way = self.way
        codec = codec_name(self.info.codec) if self.info and self.info.codec else ""
        if way is None:
            return f"software{' ' + codec if codec else ''}"
        how = way.get("decoder") or way.get("hwaccel")
        return f"hardware{' ' + codec if codec else ''} ({how})"

    @property
    def rate(self) -> float:
        return self._rate

    # ── running FFmpeg ────────────────────────────────────────
    def start(self) -> None:
        self._spawn()

    def _spawn(self) -> None:
        args = ffmpeg_args(self.ffmpeg, self.url, self._rate, self.way, self.info, self.max_width, self.threads, self.major)
        proc = self._popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           bufsize=1 << 20)
        with self._cv:
            self._got_frame = False
            self._ended = None
            self.started_at = time.monotonic()
            self._proc = proc
        self._thread = threading.Thread(target=self._pump, args=(proc,), daemon=True, name="edge-ffmpeg")
        self._thread.start()
        self._drainer = threading.Thread(target=self._drain, args=(proc,), daemon=True, name="edge-ffmpeg-log")
        self._drainer.start()

    def _drain(self, proc: Any) -> None:
        """FFmpeg's error messages (the last few are kept, for the stats)."""
        try:
            for raw in iter(proc.stderr.readline, b""):
                text = masked(raw.decode("utf-8", "replace").strip(), self.url)
                if text:
                    self._errors.append(text[:300])
        except Exception:
            pass

    def _pump(self, proc: Any) -> None:
        reader = Y4MReader(proc.stdout)
        why = "the stream ended"
        try:
            if reader.header():
                while True:
                    data = reader.frame()
                    if data is None:
                        break
                    with self._cv:
                        if proc is not self._proc:
                            return
                        self._seq += 1
                        self._frame = Frame(data, reader.width, reader.height, time.monotonic(), self._seq)
                        self._got_frame = True
                        self._cv.notify_all()
        except Exception as exc:
            why = f"FFmpeg's output: {exc}"
        with self._cv:
            if proc is self._proc and not self._closed:
                self._ended = why
                self._cv.notify_all()

    def _stop_proc(self) -> None:
        proc, self._proc = self._proc, None
        if proc is None:
            return
        try:
            proc.kill()
        except Exception:
            pass
        try:
            proc.wait(timeout=5)
        except Exception:
            pass
        for s in (proc.stdout, proc.stderr):
            try:
                s.close()
            except Exception:
                pass

    def close(self) -> None:
        with self._cv:
            self._closed = True
            self._cv.notify_all()
        self._stop_proc()

    def last_error(self) -> Optional[str]:
        return self._errors[-1] if self._errors else None

    # ── frames ────────────────────────────────────────────────
    def want_rate(self, rate: float, now: Optional[float] = None) -> None:
        """Frames a second wanted from now on: more at once, fewer after a while."""
        now = time.monotonic() if now is None else now
        rate = float(rate)
        if rate > self._rate + 0.01:
            self._lower_since = None
            self._restart(rate)
        elif rate < self._rate - 0.01:
            if self._lower_since is None:
                self._lower_since = now
            elif now - self._lower_since >= RATE_DOWN_AFTER:
                self._lower_since = None
                self._restart(rate)
        else:
            self._lower_since = None

    def _restart(self, rate: float) -> None:
        self._rate = rate
        self.restarts += 1
        self._stop_proc()
        if not self._closed:
            self._spawn()

    def next(self, after: int, timeout: float = STALL_TIMEOUT) -> Tuple[Optional[Frame], Optional[str]]:
        """The newest frame after frame number `after`, waiting for one, or
        (None, why) when the stream stopped. Until the running FFmpeg's first
        frame, the wait is FIRST_FRAME_TIMEOUT's (connecting takes a while),
        not `timeout`'s; a hardware way that gives no first frame in it, or
        fails, is dropped for the next one here."""
        deadline = time.monotonic() + timeout
        while True:
            with self._cv:
                until = deadline if self._got_frame else max(deadline, self.started_at + self._first_timeout)
                self._cv.wait_for(lambda: self._closed or self._ended is not None or
                                  (self._frame is not None and self._frame.seq > after),
                                  timeout=max(0.0, min(1.0, until - time.monotonic())))
                if self._closed:
                    return None, "closed"
                frame = self._frame
                if frame is not None and frame.seq > after:
                    return frame, None
                ended = self._ended
                got = self._got_frame
            if ended is not None and self._drainer is not None:
                # FFmpeg has stopped: its last words say why (they come a moment after).
                self._drainer.join(1.0)
            now = time.monotonic()
            no_picture = not got and now - self.started_at >= self._first_timeout
            if (ended is not None or no_picture) and not got and self.hardware:
                # This hardware way gives nothing here: the next one.
                why = self.last_error() or ended or "no picture in %d s" % int(self._first_timeout)
                logger.warning("%s: %s failed (%s); trying the next way", self.url_label(), self.describe(), why)
                self._way_index += 1
                self._stop_proc()
                if not self.hardware and self._on_software is not None:
                    try:
                        self._on_software(why)
                    except Exception:  # pragma: no cover - the manager's bookkeeping
                        logger.exception("on_software")
                self._spawn()
                deadline = time.monotonic() + timeout
                continue
            if ended is not None:
                return None, self.last_error() or ended
            if no_picture:
                return None, "no picture in %d s" % int(self._first_timeout)
            if got and now >= deadline:
                return None, "no frame for %d s" % int(timeout)

    def url_label(self) -> str:
        return without_login(self.url)


class MotionGate:
    """Whether a frame is worth searching: something moved since the last
    search, or faces are being followed, or it is a while since the last one.

    The test is on a tiny grey copy (the Y plane, no colour conversion): the
    share of its pixels that changed by more than a few levels."""

    SIZE = (64, 36)

    def __init__(self, threshold: float = 12.0, share: float = 0.003, every: float = 2.0):
        self.threshold = threshold
        self.share = share
        self.every = every
        self._last = None
        self._last_at = -1e9
        self.skipped = 0

    def small(self, gray):
        import cv2

        return cv2.resize(gray, self.SIZE, interpolation=cv2.INTER_AREA)

    def due(self, gray, now: float, following: bool) -> bool:
        """Whether to search this frame; when it says yes, it remembers it."""
        import numpy as np

        small = self.small(gray)
        moved = True
        if self._last is not None and self._last.shape == small.shape:
            diff = np.abs(small.astype(np.int16) - self._last.astype(np.int16))
            moved = float((diff > self.threshold).mean()) >= self.share
        if moved or following or now - self._last_at >= self.every:
            self._last, self._last_at = small, now
            return True
        self.skipped += 1
        return False


def ffmpeg_path() -> Optional[str]:
    path = os.environ.get("AYONIX_EDGE_FFMPEG", "").strip()
    if path:
        return path if os.path.isfile(path) else None
    return shutil.which("ffmpeg")
