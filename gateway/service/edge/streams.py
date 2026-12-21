"""
The address of a camera's stream, from what the server knows about it.

The server keeps a camera's credentials apart (camera_secrets) and gives them
only to the device that hosts it. It may have the full address, or only the
camera's address with its credentials: then this builds the usual one for
its maker, or asks the camera over ONVIF.

Before a camera is added, camera_streams lists the streams it offers (its
ONVIF profiles: main, sub, third stream...) so the console can let the user
choose one; the chosen one is kept as the camera's full address.
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qsl, quote, urlsplit, urlunsplit

_MASKED = re.compile(r"^(?P<scheme>[a-z][a-z0-9+.-]*://)\*\*\*:\*\*\*@", re.I)

# Main streams: the highest resolution, which recognition wants.
VENDOR_PATHS = {
    "hikvision": "/Streaming/Channels/{channel}01",
    "hik": "/Streaming/Channels/{channel}01",
    "dahua": "/cam/realmonitor?channel={channel}&subtype=0",
    "amcrest": "/cam/realmonitor?channel={channel}&subtype=0",
    "uniview": "/media/video{channel}",
    "axis": "/axis-media/media.amp",
}

# The streams a maker's cameras give on known paths, offered when the camera's
# ONVIF cannot be read: its main and its sub stream.
_HIK_STREAMS = (("Main stream", "/Streaming/Channels/{channel}01"), ("Sub stream", "/Streaming/Channels/{channel}02"))
_DAHUA_STREAMS = (
    ("Main stream", "/cam/realmonitor?channel={channel}&subtype=0"),
    ("Sub stream", "/cam/realmonitor?channel={channel}&subtype=1"),
)
VENDOR_STREAMS = {"hikvision": _HIK_STREAMS, "hik": _HIK_STREAMS, "dahua": _DAHUA_STREAMS, "amcrest": _DAHUA_STREAMS}

_CODECS = {"H264": "H.264", "H265": "H.265", "HEVC": "H.265", "JPEG": "MJPEG", "MPEG4": "MPEG-4"}
_DEFAULT_PORTS = {"rtsp": 554, "rtsps": 322, "http": 80, "https": 443}


def with_credentials(url: str, username: Optional[str], password: Optional[str]) -> str:
    """`url` with these credentials in it (replacing masked or old ones)."""
    if not username:
        return _MASKED.sub(lambda m: m.group("scheme"), url)
    parts = urlsplit(_MASKED.sub(lambda m: m.group("scheme"), url))
    host = parts.hostname or ""
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    netloc = host + (f":{parts.port}" if parts.port else "")
    auth = quote(username, safe="") + (":" + quote(password or "", safe="") if password is not None else "")
    return urlunsplit((parts.scheme, f"{auth}@{netloc}", parts.path, parts.query, parts.fragment))


def vendor_url(cam: Dict[str, Any]) -> Optional[str]:
    """The usual RTSP address for the camera's maker, if known."""
    ip = cam.get("ip")
    vendor = str(cam.get("vendor") or "").strip().lower()
    key = next((k for k in VENDOR_PATHS if vendor.startswith(k)), None)
    if not ip or not key:
        return None
    channel = int(cam.get("channel_number") or 1)
    path = VENDOR_PATHS[key].format(channel=channel)
    return f"rtsp://{ip}:554{path}"


def stream_url(cam: Dict[str, Any]) -> Optional[str]:
    """What to open for `cam` (a camera from GET /config), without network access.

    None when only ONVIF can tell (see resolve_stream_url).
    """
    if cam.get("stream_url"):
        return with_credentials(cam["stream_url"], cam.get("username"), cam.get("password")) if cam.get("username") else cam["stream_url"]
    base = cam.get("rtsp_url") or vendor_url(cam)
    if not base:
        return None
    return with_credentials(base, cam.get("username"), cam.get("password"))


async def resolve_stream_url(cam: Dict[str, Any]) -> Optional[str]:
    """stream_url, or else ask the camera over ONVIF for its main stream."""
    url = stream_url(cam)
    if url:
        return url
    xaddr = cam.get("xaddr") or (f"http://{cam['ip']}:{cam.get('port') or 80}/onvif/device_service" if cam.get("ip") else None)
    if not xaddr:
        return None
    try:
        from .. import onvif_handler  # onvif-zeep: only where it is installed
    except Exception:
        return None
    creds = {"xaddr": xaddr, "username": cam.get("username") or "", "password": cam.get("password") or ""}
    try:
        # The first profile is the camera's main stream on every maker we know.
        profiles = (await onvif_handler.get_profiles(creds) or {}).get("profiles") or []
        if not profiles:
            return None
        result = await onvif_handler.get_stream_uri({**creds, "profileToken": profiles[0]["token"]})
    except Exception:
        return None
    uri = (result or {}).get("rtspUrl")
    return with_credentials(uri, cam.get("username"), cam.get("password")) if uri else None


# ── The streams a camera offers, to choose one when it is added ─────────────

def without_login(url: str) -> str:
    """`url` with no username or password in it."""
    parts = urlsplit(_MASKED.sub(lambda m: m.group("scheme"), url))
    host = parts.hostname or ""
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    netloc = host + (f":{parts.port}" if parts.port else "")
    return urlunsplit((parts.scheme, netloc, parts.path, parts.query, parts.fragment))


def same_stream(a: str, b: str) -> bool:
    """Whether two addresses open the same stream: one host and port, one path,
    and the one's query part of the other's (a camera's ONVIF address adds its
    own parameters to its maker's usual one)."""
    pa, pb = urlsplit(without_login(a)), urlsplit(without_login(b))
    if (pa.hostname or "").lower() != (pb.hostname or "").lower():
        return False
    port = lambda p: p.port or _DEFAULT_PORTS.get(p.scheme.lower())  # noqa: E731
    if port(pa) != port(pb) or pa.path.rstrip("/") != pb.path.rstrip("/"):
        return False
    qa = {(k.lower(), v) for k, v in parse_qsl(pa.query, keep_blank_values=True)}
    qb = {(k.lower(), v) for k, v in parse_qsl(pb.query, keep_blank_values=True)}
    return qa <= qb or qb <= qa


def _number(x: Any) -> Optional[float]:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if v > 0 else None


def profile_facts(profile: Any) -> Optional[Dict[str, Any]]:
    """What an ONVIF media profile streams, as far as the camera says: its name
    and token, codec, picture size, frame rate and bitrate (kbit/s). None for
    a profile with no video (audio or metadata only)."""
    enc = getattr(profile, "VideoEncoderConfiguration", None)
    if enc is None:
        return None
    token = getattr(profile, "token", None)
    out: Dict[str, Any] = {"token": str(token) if token else None, "name": str(getattr(profile, "Name", None) or token or "Stream")}
    codec = str(getattr(enc, "Encoding", None) or "").upper()
    if codec:
        out["codec"] = _CODECS.get(codec, codec)
    res = getattr(enc, "Resolution", None)
    width, height = _number(getattr(res, "Width", None)), _number(getattr(res, "Height", None))
    if width and height:
        out["width"], out["height"] = int(width), int(height)
    rate = getattr(enc, "RateControl", None)
    fps = _number(getattr(rate, "FrameRateLimit", None))
    if fps:
        out["fps"] = round(fps, 1)
    kbps = _number(getattr(rate, "BitrateLimit", None))
    if kbps:
        out["bitrate_kbps"] = int(kbps)
    return out


def vendor_streams(cam: Dict[str, Any]) -> List[Dict[str, Any]]:
    """The maker's usual main and sub streams, when the maker is known."""
    ip = cam.get("ip")
    vendor = str(cam.get("vendor") or "").strip().lower()
    key = next((k for k in VENDOR_STREAMS if vendor.startswith(k)), None)
    if not ip or not key:
        return []
    channel = int(cam.get("channel_number") or 1)
    return [{"name": name, "stream": f"rtsp://{ip}:554{path.format(channel=channel)}"} for name, path in VENDOR_STREAMS[key]]


def _onvif():
    """The ONVIF handler (onvif-zeep: only where it is installed), or None."""
    try:
        from .. import onvif_handler
    except Exception:
        return None
    return onvif_handler


async def camera_streams(cam: Dict[str, Any]) -> List[Dict[str, Any]]:
    """The streams the camera offers: its ONVIF profiles with what each streams,
    or else its maker's usual main and sub streams; [] when neither is known.
    Each has its address without the login ("stream")."""
    xaddr = cam.get("xaddr") or (f"http://{cam['ip']}:{cam.get('port') or 80}/onvif/device_service" if cam.get("ip") else None)
    handler = _onvif() if xaddr else None
    if handler is not None:
        try:
            listed = await handler.list_streams({"xaddr": xaddr, "username": cam.get("username") or "", "password": cam.get("password") or ""})
        except Exception:
            listed = None
        out = []
        for item in (listed or {}).get("streams") or []:
            facts = profile_facts(item.get("profile"))
            if facts and item.get("uri"):
                out.append({**facts, "stream": without_login(str(item["uri"]))})
        if out:
            return out
    return vendor_streams(cam)
