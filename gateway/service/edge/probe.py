"""
Checking a camera before it is added, or whenever the console asks
(Gateways → Cameras → Check): the device opens the camera's stream as it would
to run it, and says what it gets — a snapshot to recognise the camera by, how
long it took to answer, its resolution and codec, its frame rate and bitrate.

A camera this device already runs is checked from its running worker instead
(the latest frame and the frame rate it measures), so a check does not open a
second stream on a camera that allows only one; ffprobe still reads a few
seconds of packets for the bitrate, where it is installed.

The command is CAMERA_PROBE (main.py). Its parameters are either
{camera_id} — a camera this device hosts, with the credentials the server
gave it — or what the console knows of a new one: {ip, port, vendor, model,
xaddr, channel_number, rtsp_url, username, password}.

A new camera given by its address and login also says which streams it
offers ("streams": its ONVIF profiles, or its maker's main and sub streams,
each with its address without the login and what it streams), the one
checked marked "default": the console lets the user choose, and checks the
chosen one again by its address (rtsp_url).
"""
from __future__ import annotations

import asyncio
import base64
import json
import os
import shutil
import time
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import urlsplit, urlunsplit

from .streams import camera_streams, resolve_stream_url, same_stream, stream_url, with_credentials

SNAPSHOT_WIDTH = 640
MEASURE_SECONDS = 3
OPEN_TIMEOUT_MS = 12_000
READ_TIMEOUT_MS = 8_000
LIVE_WAIT_SEC = 4.0

_CAMERA_FIELDS = ("ip", "port", "vendor", "model", "xaddr", "channel_number", "rtsp_url", "username", "password")


def masked(url: str) -> str:
    """The address without its login, for showing it."""
    parts = urlsplit(url)
    host = parts.hostname or ""
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    netloc = host + (f":{parts.port}" if parts.port else "")
    return urlunsplit((parts.scheme, netloc, parts.path, parts.query, ""))


def url_problem(url: str) -> Optional[str]:
    """Why a stream address must not be opened, or None. Only camera schemes,
    nothing link-local (cloud metadata), no control characters."""
    if any(ord(c) < 32 for c in url):
        return "The stream address has control characters in it"
    parts = urlsplit(url)
    if parts.scheme.lower() not in ("rtsp", "rtsps", "http", "https"):
        return "Only rtsp:// and http:// stream addresses can be checked"
    host = (parts.hostname or "").lower()
    if not host:
        return "The stream address has no host"
    if host.startswith("169.254.") or host.startswith("fe80:"):
        return "That address is not a camera's"
    return None


def _fourcc(value: float) -> Optional[str]:
    code = int(value or 0)
    text = "".join(chr((code >> (8 * i)) & 0xFF) for i in range(4)).strip("\x00 ").strip()
    if not text or not text.isprintable():
        return None
    return {"h264": "H.264", "avc1": "H.264", "hevc": "H.265", "h265": "H.265", "hev1": "H.265", "mjpg": "MJPEG"}.get(text.lower(), text)


def grab_snapshot(url: str, cv2: Any = None) -> Dict[str, Any]:
    """Open the stream with OpenCV, as the worker does: the time to its first
    frame, a frame a moment later as a JPEG, its size, and what the stream
    says its rate and codec are."""
    if cv2 is None:
        import cv2  # type: ignore[no-redef]
    started = time.monotonic()
    try:
        cap = cv2.VideoCapture(url, cv2.CAP_FFMPEG, [cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, OPEN_TIMEOUT_MS, cv2.CAP_PROP_READ_TIMEOUT_MSEC, READ_TIMEOUT_MS])
    except TypeError:  # an OpenCV without open parameters
        cap = cv2.VideoCapture(url, cv2.CAP_FFMPEG)
    try:
        if not cap.isOpened():
            return {"error": "The device could not open the camera's stream: check the address, the username and the password"}
        ok, frame = cap.read()
        if not ok or frame is None:
            return {"error": "The camera's stream opened but sent no picture"}
        connect_ms = int((time.monotonic() - started) * 1000)
        # The first picture after opening can be a grey one before a key frame.
        last, read, window = frame, 0, time.monotonic()
        while time.monotonic() - window < 1.0:
            ok, nxt = cap.read()
            if not ok or nxt is None:
                break
            last, read = nxt, read + 1
        decode_fps = round(read / max(time.monotonic() - window, 1e-6), 1) if read else None
        height, width = last.shape[:2]
        declared = cap.get(cv2.CAP_PROP_FPS) or 0.0
        codec = _fourcc(cap.get(cv2.CAP_PROP_FOURCC))
    finally:
        cap.release()
    small = last
    if width > SNAPSHOT_WIDTH:
        small = cv2.resize(last, (SNAPSHOT_WIDTH, max(1, int(height * SNAPSHOT_WIDTH / width))), interpolation=cv2.INTER_AREA)
    ok, jpeg = cv2.imencode(".jpg", small, [cv2.IMWRITE_JPEG_QUALITY, 80])
    if not ok:
        return {"error": "The device could not make a snapshot of the picture"}
    return {
        "snapshot": "data:image/jpeg;base64," + base64.b64encode(jpeg.tobytes()).decode("ascii"),
        "width": int(width),
        "height": int(height),
        "codec": codec,
        "connect_ms": connect_ms,
        "declared_fps": round(declared, 1) if 0 < declared < 240 else None,
        "fps": decode_fps,
        "fps_source": "decoded",
    }


def packet_stats(report: Dict[str, Any]) -> Dict[str, Any]:
    """Frame rate and bitrate from ffprobe's packets (its -show_packets JSON):
    what the camera sends, whatever the device can decode."""
    packets = [p for p in report.get("packets") or [] if isinstance(p, dict)]
    times: List[float] = []
    size = 0
    for p in packets:
        t = p.get("pts_time", p.get("dts_time"))
        try:
            times.append(float(t))
        except (TypeError, ValueError):
            continue
        try:
            size += int(p.get("size") or 0)
        except (TypeError, ValueError):
            pass
    out: Dict[str, Any] = {}
    stream = next((s for s in report.get("streams") or [] if isinstance(s, dict)), None)
    if stream:
        if stream.get("codec_name"):
            out["codec"] = {"h264": "H.264", "hevc": "H.265", "mjpeg": "MJPEG"}.get(stream["codec_name"], stream["codec_name"].upper())
        if stream.get("width") and stream.get("height"):
            out["width"], out["height"] = int(stream["width"]), int(stream["height"])
    if len(times) >= 3:
        times.sort()
        span = times[-1] - times[0]
        if span > 0.2:
            out["fps"] = round((len(times) - 1) / span, 1)
            out["fps_source"] = "stream"
            out["bitrate_kbps"] = int(size * 8 / span / 1000)
    return out


def _ffprobe() -> Optional[str]:
    try:
        from ..rtsp_handler import _find_ffprobe

        path = _find_ffprobe()
    except Exception:
        path = "ffprobe"
    if os.path.isabs(path) and Path(path).is_file():
        return path
    return shutil.which(path)


async def measure_packets(url: str, seconds: int = MEASURE_SECONDS) -> Dict[str, Any]:
    """A few seconds of the stream's packets through ffprobe; {} without it."""
    probe = _ffprobe()
    if not probe or urlsplit(url).scheme.lower() not in ("rtsp", "rtsps"):
        return {}
    try:
        proc = await asyncio.create_subprocess_exec(
            probe, "-v", "error", "-rtsp_transport", "tcp", "-timeout", str(OPEN_TIMEOUT_MS * 1000),
            "-select_streams", "v:0", "-read_intervals", f"%+{seconds}",
            "-show_entries", "packet=pts_time,dts_time,size:stream=codec_name,width,height",
            "-of", "json", url,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
    except (FileNotFoundError, PermissionError):
        return {}
    try:
        stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=seconds + OPEN_TIMEOUT_MS / 1000 + 5)
    except asyncio.TimeoutError:
        proc.kill()
        return {}
    if proc.returncode != 0 or not stdout:
        return {}
    try:
        return packet_stats(json.loads(stdout.decode("utf-8", "replace")))
    except ValueError:
        return {}


async def _from_worker(edge: Any, camera_id: str) -> Optional[Dict[str, Any]]:
    """The running worker's next frame and its measured rate, or None."""
    worker = (getattr(edge, "workers", {}).get(camera_id) or (None,))[0]
    if worker is None or not getattr(worker, "is_alive", lambda: False)():
        return None
    stats = dict(getattr(worker, "stats", {}) or {})
    if stats.get("state") != "running":
        return None
    seen = worker.preview[0]
    worker.want_preview(SNAPSHOT_WIDTH)
    deadline = time.monotonic() + LIVE_WAIT_SEC
    while time.monotonic() < deadline:
        number, jpeg, _faces = worker.preview
        if number != seen and jpeg:
            out: Dict[str, Any] = {
                "snapshot": "data:image/jpeg;base64," + base64.b64encode(jpeg).decode("ascii"),
                "live": True,
            }
            if stats.get("source_fps"):
                out["fps"], out["fps_source"] = stats["source_fps"], "stream"
            return out
        await asyncio.sleep(0.1)
    return None


async def probe_camera(params: Dict[str, Any], edge: Any = None) -> Dict[str, Any]:
    """CAMERA_PROBE: see the module's docstring."""
    camera_id = params.get("camera_id")
    if camera_id:
        hosted = getattr(edge, "cameras", None) or {}
        if camera_id not in hosted:
            return {"error": "This device does not run that camera (yet): it takes up to a minute after the camera is given to it"}
        cam = dict(hosted[camera_id])
        live = await _from_worker(edge, camera_id)
    else:
        cam = {k: params.get(k) for k in _CAMERA_FIELDS if params.get(k) not in (None, "")}
        live = None
    # A new camera given by its address and login: the streams it offers, to
    # choose one (asked while its default stream is checked). One given by a
    # stream address is that stream.
    listing = asyncio.ensure_future(camera_streams(cam)) if not camera_id and not cam.get("rtsp_url") else None
    url = stream_url(cam)
    streams: List[Dict[str, Any]] = []
    if url is None and listing is not None:
        # Only ONVIF knows its address: its first profile, the main stream.
        streams, listing = await listing, None
        if streams:
            url = with_credentials(streams[0]["stream"], cam.get("username"), cam.get("password"))
    elif url is None:
        url = await resolve_stream_url(cam)
    try:
        result = await _check_stream(url, live)
    finally:
        if listing is not None:
            streams = await listing
    if streams:
        opened = result.get("stream")
        result["streams"] = [{**s, "default": bool(opened) and same_stream(s["stream"], opened)} for s in streams]
    return result


async def _check_stream(url: Optional[str], live: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """The check of one stream: from the running worker when there is one,
    else a snapshot and a few seconds of its packets."""
    if not url:
        return {"error": "No stream address: give the camera's RTSP address, or its username and password so the device can ask the camera (ONVIF)"}
    problem = url_problem(url)
    if problem:
        return {"error": problem}
    if live is not None:
        stats = await measure_packets(url)
        # The worker's own rate is what it reads; the packets' is what is sent.
        merged = {**{k: v for k, v in stats.items() if k not in ("fps", "fps_source")}, **live}
        if "fps" not in merged and "fps" in stats:
            merged["fps"], merged["fps_source"] = stats["fps"], stats["fps_source"]
        return {**merged, "stream": masked(url)}
    try:
        snap = await asyncio.to_thread(grab_snapshot, url)
    except ImportError:
        # A gateway without face processing has no OpenCV: ffmpeg's snapshot.
        from ..rtsp_handler import capture_snapshot

        shot = await capture_snapshot({"rtspUrl": url, "width": SNAPSHOT_WIDTH})
        if shot.get("error") or not shot.get("imageBase64"):
            return {"error": shot.get("error") or "The device could not take a snapshot", "stream": masked(url)}
        snap = {"snapshot": shot["imageBase64"]}
    if "error" in snap:
        return {**snap, "stream": masked(url)}
    stats = await measure_packets(url)
    # The packets tell the camera's real rate; decoding speed is the device's.
    return {**snap, **stats, "stream": masked(url)}
