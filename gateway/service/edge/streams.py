"""
The address of a camera's stream, from what the server knows about it.

The server keeps a camera's credentials apart (camera_secrets) and gives them
only to the device that hosts it. It may have the full address, or only the
camera's address with its credentials: then this builds the usual one for
its maker, or asks the camera over ONVIF.
"""
from __future__ import annotations

import re
from typing import Any, Dict, Optional
from urllib.parse import quote, urlsplit, urlunsplit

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
