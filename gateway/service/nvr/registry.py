"""Vendor dispatch for NVR enumeration."""
from __future__ import annotations

import logging
from typing import List, Dict, Any

from . import hikvision, dahua, onvif_nvr

logger = logging.getLogger("ayonix.nvr")


async def enumerate_channels(vendor: str, ip: str, port: int,
                             username: str, password: str) -> List[Dict[str, Any]]:
    v = (vendor or "").lower()
    if "hik" in v:
        return await hikvision.enumerate_channels(ip, port, username, password)
    if "dahua" in v:
        return await dahua.enumerate_channels(ip, port, username, password)
    return await onvif_nvr.enumerate_channels(ip, port, username, password)