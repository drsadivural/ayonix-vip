"""Generic ONVIF NVR enumeration via GetProfiles per media service."""
from __future__ import annotations

import logging
from typing import List, Dict, Any

from .. import onvif_handler

logger = logging.getLogger("ayonix.nvr.onvif")


async def enumerate_channels(ip: str, port: int, username: str, password: str) -> List[Dict[str, Any]]:
    xaddr = f"http://{ip}:{port or 80}/onvif/device_service"
    try:
        result = await onvif_handler.get_profiles({
            "xaddr": xaddr, "username": username, "password": password,
        })
    except Exception as e:
        logger.warning(f"ONVIF GetProfiles failed: {e}")
        return []
    profiles = result.get("profiles") if isinstance(result, dict) else []
    out: List[Dict[str, Any]] = []
    for i, p in enumerate(profiles or [], start=1):
        token = p.get("token") or p.get("Token")
        try:
            uri = await onvif_handler.get_stream_uri({
                "xaddr": xaddr, "username": username, "password": password,
                "profileToken": token,
            })
        except Exception:
            uri = {}
        rtsp = uri.get("uri") if isinstance(uri, dict) else None
        out.append({
            "channel_number": i,
            "name": p.get("name") or f"Profile {i}",
            "rtsp_url": rtsp,
            "substream_url": None,
            "codec": p.get("encoding") or "H.264",
            "resolution": p.get("resolution"),
            "fps": p.get("fps") or 25,
            "status": "ONLINE" if rtsp else "UNKNOWN",
        })
    return out