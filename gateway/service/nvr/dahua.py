"""Dahua NVR channel enumeration via the legacy CGI."""
from __future__ import annotations

import logging
from typing import List, Dict, Any
from urllib.parse import quote

import httpx

logger = logging.getLogger("ayonix.nvr.dahua")


def _rtsp(ip: str, user: str, password: str, channel: int, subtype: int) -> str:
    creds = f"{quote(user, safe='')}:{quote(password, safe='')}@" if user else ""
    return f"rtsp://{creds}{ip}:554/cam/realmonitor?channel={channel}&subtype={subtype}"


async def enumerate_channels(ip: str, port: int, username: str, password: str) -> List[Dict[str, Any]]:
    base = f"http://{ip}:{port or 80}"
    auth = httpx.DigestAuth(username, password)
    titles: Dict[int, str] = {}
    max_ch = 0
    async with httpx.AsyncClient(auth=auth, timeout=8.0) as client:
        try:
            r = await client.get(f"{base}/cgi-bin/configManager.cgi?action=getConfig&name=ChannelTitle")
            if r.status_code == 200:
                for line in r.text.splitlines():
                    # table.ChannelTitle[0].Name=Front
                    if "ChannelTitle[" in line and ".Name=" in line:
                        idx_part, name = line.split(".Name=", 1)
                        try:
                            idx = int(idx_part.split("[")[1].split("]")[0])
                        except Exception:
                            continue
                        titles[idx + 1] = name.strip()
                        max_ch = max(max_ch, idx + 1)
        except Exception as e:
            logger.debug(f"Dahua title fetch failed: {e}")
        if max_ch == 0:
            try:
                r = await client.get(f"{base}/cgi-bin/magicBox.cgi?action=getProductDefinition&name=MaxRemoteInputChannels")
                for line in r.text.splitlines():
                    if "=" in line:
                        v = line.split("=", 1)[1].strip()
                        if v.isdigit():
                            max_ch = int(v)
            except Exception:
                pass

    channels: List[Dict[str, Any]] = []
    for ch in range(1, max(1, max_ch) + 1):
        channels.append({
            "channel_number": ch,
            "name": titles.get(ch) or f"Channel {ch}",
            "rtsp_url": _rtsp(ip, username, password, ch, 0),
            "substream_url": _rtsp(ip, username, password, ch, 1),
            "codec": "H.264",
            "resolution": None,
            "fps": 25,
            "status": "UNKNOWN",
        })
    logger.info(f"Dahua @ {ip}: enumerated {len(channels)} channel(s)")
    return channels