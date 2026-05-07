"""Hikvision ISAPI channel enumeration.

Verified for the DS-7104NI-Q1/4P/M (4-ch PoE NVR) and the wider 7100/7200/7600
series. Uses ISAPI ``/ContentMgmt/InputProxy/channels`` for connected IP cams,
plus ``/Streaming/channels`` for stream metadata. RTSP URLs follow the standard
``Streaming/Channels/<channel><stream>`` scheme (channel=1..N, stream=01 main / 02 sub).
"""
from __future__ import annotations

import logging
import xml.etree.ElementTree as ET
from typing import List, Dict, Any
from urllib.parse import quote

import httpx

logger = logging.getLogger("ayonix.nvr.hik")

_NS_RE = __import__("re").compile(r"\{[^}]*\}")


def _strip(tag: str) -> str:
    return _NS_RE.sub("", tag)


def _to_dict(el: ET.Element) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for child in el:
        tag = _strip(child.tag)
        if list(child):
            out[tag] = _to_dict(child)
        elif child.text and child.text.strip():
            out[tag] = child.text.strip()
    return out


def _rtsp(ip: str, port: int, user: str, password: str, channel: int, stream: int) -> str:
    creds = f"{quote(user, safe='')}:{quote(password, safe='')}@" if user else ""
    rtsp_port = 554
    return f"rtsp://{creds}{ip}:{rtsp_port}/Streaming/Channels/{channel}{stream:02d}"


async def _isapi_get(client: httpx.AsyncClient, url: str) -> ET.Element | None:
    try:
        r = await client.get(url)
        if r.status_code != 200:
            return None
        return ET.fromstring(r.text)
    except Exception as e:
        logger.debug(f"ISAPI GET {url} failed: {e}")
        return None


async def enumerate_channels(ip: str, port: int, username: str, password: str) -> List[Dict[str, Any]]:
    base = f"http://{ip}:{port or 80}/ISAPI"
    auth = httpx.DigestAuth(username, password)
    timeout = httpx.Timeout(8.0, connect=4.0)
    channels: List[Dict[str, Any]] = []

    async with httpx.AsyncClient(auth=auth, timeout=timeout, follow_redirects=True) as client:
        # Connected IP cams via PoE / proxy.
        proxy = await _isapi_get(client, f"{base}/ContentMgmt/InputProxy/channels")
        proxy_map: Dict[int, Dict[str, Any]] = {}
        if proxy is not None:
            for el in proxy.iter():
                if _strip(el.tag) == "InputProxyChannel":
                    info = _to_dict(el)
                    try:
                        ch_id = int(info.get("id", 0))
                    except ValueError:
                        continue
                    proxy_map[ch_id] = info

        # Stream metadata (codec, resolution).
        stream_root = await _isapi_get(client, f"{base}/Streaming/channels")
        stream_map: Dict[int, Dict[str, Any]] = {}
        if stream_root is not None:
            for el in stream_root.iter():
                if _strip(el.tag) == "StreamingChannel":
                    info = _to_dict(el)
                    try:
                        sid = int(info.get("id", 0))
                    except ValueError:
                        continue
                    stream_map[sid] = info

        # Channel count: max across the two maps; fall back to deviceInfo.
        max_ch = 0
        for sid in stream_map:
            max_ch = max(max_ch, sid // 100)
        max_ch = max(max_ch, max(proxy_map.keys()) if proxy_map else 0)

        if max_ch == 0:
            dev = await _isapi_get(client, f"{base}/System/deviceInfo")
            if dev is not None:
                d = _to_dict(dev)
                try:
                    max_ch = int(d.get("videoInputPortNums", "0"))
                except ValueError:
                    max_ch = 0

        for ch in range(1, max_ch + 1):
            cam_info = proxy_map.get(ch, {})
            main = stream_map.get(ch * 100 + 1, {})
            sub = stream_map.get(ch * 100 + 2, {})
            video = main.get("Video", {}) if isinstance(main.get("Video"), dict) else {}
            online = (cam_info.get("addressingFormatType") or cam_info.get("ipAddress") or "") != "" if cam_info else True
            channels.append({
                "channel_number": ch,
                "name": (cam_info.get("name") if cam_info else None) or main.get("channelName") or f"Channel {ch}",
                "rtsp_url": _rtsp(ip, port, username, password, ch, 1),
                "substream_url": _rtsp(ip, port, username, password, ch, 2),
                "codec": video.get("videoCodecType") or "H.264",
                "resolution": f"{video.get('videoResolutionWidth','?')}x{video.get('videoResolutionHeight','?')}" if video else None,
                "fps": int(video["maxFrameRate"]) // 100 if video.get("maxFrameRate", "").isdigit() else 25,
                "status": "ONLINE" if online else "OFFLINE",
            })
    logger.info(f"Hikvision @ {ip}: enumerated {len(channels)} channel(s)")
    return channels