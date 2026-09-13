"""Single FFmpeg worker that ingests one RTSP stream and produces MJPEG frames.

Frames are kept in a ``latest_frame`` slot (drop-old policy) plus an asyncio
event so all subscribed HTTP clients can pick them up without coupling to one
another. A watchdog kills+restarts ffmpeg if no frame arrives for ~8s.
"""
from __future__ import annotations

import asyncio
import logging
import shutil
import time
from typing import Optional

from ..url_guard import validate_rtsp_url

logger = logging.getLogger("ayonix.streaming.worker")

_BOUNDARY = b"--ayonixframe"


def _ffmpeg() -> str:
    return shutil.which("ffmpeg") or shutil.which("ffmpeg.exe") or "ffmpeg"


class FFmpegWorker:
    def __init__(self, rtsp_url: str, *, fps: int = 10, scale: Optional[str] = None,
                 quality: int = 6, hwaccel: bool = True):
        self.rtsp_url = rtsp_url
        self.fps = max(1, min(30, fps))
        self.scale = scale
        self.quality = quality
        self.hwaccel = hwaccel
        self.refcount = 0
        self.latest_frame: Optional[bytes] = None
        self.last_frame_at: float = 0.0
        self.frame_event = asyncio.Event()
        self._proc: Optional[asyncio.subprocess.Process] = None
        self._task: Optional[asyncio.Task] = None
        self._stopped = False
        self._restart_delay = 1.0
        self.lock = asyncio.Lock()

    def _build_args(self) -> list[str]:
        # Re-validated here, immediately before exec, rather than trusting that
        # whatever stored this URL checked it. This is the only point every
        # code path must pass through.
        validate_rtsp_url(self.rtsp_url)
        args = [_ffmpeg(), "-hide_banner", "-loglevel", "error",
                "-rtsp_transport", "tcp",
                "-stimeout", "5000000",
                "-fflags", "nobuffer", "-flags", "low_delay"]
        if self.hwaccel:
            args += ["-hwaccel", "auto"]
        vf = f"fps={self.fps}"
        if self.scale:
            vf = f"{vf},scale={self.scale}"
        args += ["-i", self.rtsp_url,
                 "-an",
                 "-vf", vf,
                 "-q:v", str(self.quality),
                 "-f", "image2pipe",
                 "-vcodec", "mjpeg",
                 "pipe:1"]
        return args

    async def start(self):
        if self._task and not self._task.done():
            return
        self._stopped = False
        self._task = asyncio.create_task(self._run_forever(), name=f"ffmpeg:{self.rtsp_url[:40]}")

    async def stop(self):
        self._stopped = True
        if self._proc and self._proc.returncode is None:
            try:
                self._proc.kill()
            except ProcessLookupError:
                pass
        if self._task:
            try:
                await asyncio.wait_for(self._task, timeout=3)
            except Exception:
                pass

    async def _run_forever(self):
        while not self._stopped:
            try:
                await self._run_once()
            except Exception as e:
                logger.warning(f"ffmpeg worker crashed for {self.rtsp_url}: {e}")
            if self._stopped:
                break
            await asyncio.sleep(self._restart_delay)
            self._restart_delay = min(10.0, self._restart_delay * 1.7)

    async def _run_once(self):
        args = self._build_args()
        logger.info(f"ffmpeg starting: {self.rtsp_url}")
        self._proc = await asyncio.create_subprocess_exec(
            *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
        watchdog = asyncio.create_task(self._watchdog())
        try:
            await self._read_jpegs()
        finally:
            watchdog.cancel()
            if self._proc.returncode is None:
                try:
                    self._proc.kill()
                except ProcessLookupError:
                    pass
            await self._proc.wait()

    async def _watchdog(self):
        # Kills the ffmpeg process if no frames arrive for 8 seconds.
        try:
            while not self._stopped:
                await asyncio.sleep(2)
                if self.last_frame_at == 0:
                    # No frame yet — give it 12s grace from start.
                    if self._proc and (time.time() - getattr(self._proc, "_started_at", time.time())) > 12:
                        logger.warning(f"ffmpeg no first frame, restarting: {self.rtsp_url}")
                        if self._proc.returncode is None:
                            self._proc.kill()
                        return
                elif time.time() - self.last_frame_at > 8:
                    logger.warning(f"ffmpeg stalled, restarting: {self.rtsp_url}")
                    if self._proc and self._proc.returncode is None:
                        self._proc.kill()
                    return
        except asyncio.CancelledError:
            pass

    async def _read_jpegs(self):
        assert self._proc and self._proc.stdout
        setattr(self._proc, "_started_at", time.time())
        buf = bytearray()
        SOI = b"\xff\xd8"
        EOI = b"\xff\xd9"
        while not self._stopped:
            chunk = await self._proc.stdout.read(65536)
            if not chunk:
                return
            buf.extend(chunk)
            while True:
                start = buf.find(SOI)
                if start < 0:
                    buf.clear()
                    break
                end = buf.find(EOI, start + 2)
                if end < 0:
                    if start > 0:
                        del buf[:start]
                    break
                frame = bytes(buf[start:end + 2])
                del buf[:end + 2]
                self.latest_frame = frame
                self.last_frame_at = time.time()
                self._restart_delay = 1.0  # reset backoff on success
                self.frame_event.set()
                self.frame_event.clear()


def boundary() -> bytes:
    return _BOUNDARY