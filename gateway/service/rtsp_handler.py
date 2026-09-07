"""
RTSP handlers — connectivity test and snapshot capture using FFmpeg.
FFmpeg is bundled with the installer (no customer dependency).
"""

import asyncio
import base64
import json
import logging
import os
import shutil
import sys
from pathlib import Path
from typing import Any, Dict

from .url_guard import UnsafeUrlError, validate_rtsp_url

logger = logging.getLogger("ayonix.rtsp")


def _candidate_binary_paths(binary: str) -> list[str]:
    names = [binary, f"{binary}.exe"] if not binary.endswith(".exe") else [binary]
    roots: list[Path] = []

    env_dir = os.environ.get("AYONIX_FFMPEG_DIR")
    if env_dir:
        roots.append(Path(env_dir))

    exe_dir = Path(sys.executable).resolve().parent
    roots.extend([exe_dir, exe_dir / "ffmpeg"])

    mei = getattr(sys, "_MEIPASS", None)
    if mei:
        mei_dir = Path(mei)
        roots.extend([mei_dir, mei_dir / "ffmpeg"])

    here = Path(__file__).resolve()
    roots.extend([here.parent, here.parent.parent, here.parent.parent / "ffmpeg"])

    paths: list[str] = []
    for root in roots:
        for name in names:
            paths.append(str(root / name))
    return paths


def _find_ffmpeg() -> str:
    """Find ffmpeg/ffprobe binary — bundled or system."""
    for path in _candidate_binary_paths("ffmpeg"):
        if Path(path).is_file():
            return path
    for name in ["ffmpeg", "ffmpeg.exe"]:
        path = shutil.which(name)
        if path:
            return path
    return "ffmpeg"


def _find_ffprobe() -> str:
    for path in _candidate_binary_paths("ffprobe"):
        if Path(path).is_file():
            return path
    for name in ["ffprobe", "ffprobe.exe"]:
        path = shutil.which(name)
        if path:
            return path
    return "ffprobe"


async def test_rtsp(params: Dict[str, Any]) -> Dict[str, Any]:
    """Test RTSP stream connectivity using ffprobe."""
    rtsp_url = params.get("rtspUrl", "")
    timeout_sec = params.get("timeoutSec", 8)
    if not rtsp_url:
        return {"error": "rtspUrl required"}
    try:
        rtsp_url = validate_rtsp_url(rtsp_url)
    except UnsafeUrlError as exc:
        return {"ok": False, "details": {"error": str(exc)}}

    try:
        proc = await asyncio.create_subprocess_exec(
            _find_ffprobe(),
            "-v", "quiet",
            "-print_format", "json",
            "-show_streams",
            "-rtsp_transport", "tcp",
            "-timeout", str(timeout_sec * 1_000_000),
            rtsp_url,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )

        try:
            stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout_sec + 5)
        except asyncio.TimeoutError:
            proc.kill()
            return {"ok": False, "details": {"error": "Timeout"}}

        if proc.returncode == 0 and stdout:
            try:
                info = json.loads(stdout.decode())
                video = next((s for s in info.get("streams", []) if s.get("codec_type") == "video"), None)
                return {
                    "ok": True,
                    "details": {
                        "codec": video.get("codec_name", "unknown") if video else "unknown",
                        "resolution": f"{video.get('width', '?')}x{video.get('height', '?')}" if video else "?",
                        "fps": video.get("r_frame_rate", "?") if video else "?",
                    },
                }
            except Exception:
                return {"ok": True, "details": {}}
        else:
            return {"ok": False, "details": {"error": "Connection failed"}}

    except FileNotFoundError:
        return {"ok": False, "details": {"error": "ffprobe not found — ensure FFmpeg is installed"}}
    except Exception as e:
        return {"ok": False, "details": {"error": str(e)}}


async def capture_snapshot(params: Dict[str, Any]) -> Dict[str, Any]:
    """Capture a single RTSP frame as JPEG base64 using ffmpeg."""
    rtsp_url = params.get("rtspUrl", "")
    width = params.get("width", 1280)
    timeout_sec = params.get("timeoutSec", 15)
    if not rtsp_url:
        return {"error": "rtspUrl required"}
    try:
        rtsp_url = validate_rtsp_url(rtsp_url)
    except UnsafeUrlError as exc:
        return {"error": str(exc)}

    try:
        proc = await asyncio.create_subprocess_exec(
            _find_ffmpeg(),
            "-rtsp_transport", "tcp",
            "-i", rtsp_url,
            "-vframes", "1",
            "-vf", f"scale={width}:-1",
            "-f", "image2pipe",
            "-vcodec", "mjpeg",
            "-",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )

        try:
            stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout_sec)
        except asyncio.TimeoutError:
            proc.kill()
            return {"error": "Snapshot timeout"}

        if proc.returncode == 0 and stdout:
            b64 = base64.b64encode(stdout).decode("ascii")
            return {"imageBase64": f"data:image/jpeg;base64,{b64}"}
        else:
            return {"error": "Failed to capture snapshot"}

    except FileNotFoundError:
        return {"error": "ffmpeg not found — ensure FFmpeg is installed"}
    except Exception as e:
        return {"error": str(e)}
