"""Dahua DHIP discovery (UDP/37810).

Dahua devices listen on UDP 37810 and answer to a JSON broadcast probe wrapped
in a 32-byte DHIP header. We send the probe and parse JSON replies.
"""
from __future__ import annotations

import asyncio
import json
import logging
import socket
import struct
from typing import List, Dict, Any

logger = logging.getLogger("ayonix.discovery.dahua")

DHIP_PORT = 37810
DHIP_BCAST = "255.255.255.255"

# DHIP magic: 0x20000000 + 0x44484950 ("DHIP") + body length (LE) + ...
_DHIP_MAGIC = b"\x20\x00\x00\x00DHIP"


def _build_probe() -> bytes:
    body = json.dumps({"method": "DHDiscover.search",
                       "params": {"mac": "", "uni": True}}).encode("utf-8")
    # Header: magic(8) + sessionId(4) + reqId(4) + bodyLen(4) + bodyLen(4) + reserved(8)
    header = _DHIP_MAGIC + struct.pack("<II", 0, 0) + struct.pack("<II", len(body), len(body)) + b"\x00" * 8
    return header + body


def _parse_reply(payload: bytes) -> Dict[str, Any] | None:
    if len(payload) < 32:
        return None
    body = payload[32:]
    try:
        text = body.decode("utf-8", errors="ignore").strip("\x00")
        msg = json.loads(text)
    except Exception:
        return None
    params = (msg.get("params") or {}).get("deviceInfo") or msg.get("params") or {}
    if not isinstance(params, dict):
        return None
    ip = params.get("IPv4Address", {}).get("IPAddress") if isinstance(params.get("IPv4Address"), dict) else params.get("IPAddress")
    if not ip:
        return None
    device_class = (params.get("DeviceClass") or "").upper()
    is_nvr = "NVR" in device_class or "DVR" in device_class
    return {
        "vendor": "Dahua",
        "model": params.get("DeviceType") or params.get("Manufacturer") or "Dahua device",
        "kind": "NVR" if is_nvr else "IPC",
        "ip": ip,
        "port": int(params.get("Port") or 80),
        "mac": (params.get("Mac") or "").lower() or None,
        "serial": params.get("SerialNo") or None,
        "firmware": params.get("Version") or None,
        "channels": int(params["RemoteVideoInput"]) if str(params.get("RemoteVideoInput", "")).isdigit() else None,
        "capabilities": {"dahua": True, "rtsp": True, "onvif": True},
        "source": ["dahua"],
        "raw": params,
    }


async def discover(timeout_sec: float = 5.0) -> List[Dict[str, Any]]:
    loop = asyncio.get_running_loop()
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("", 0))
    sock.setblocking(False)

    probe = _build_probe()
    try:
        sock.sendto(probe, (DHIP_BCAST, DHIP_PORT))
    except OSError as e:
        logger.debug(f"DHIP broadcast failed: {e}")
        sock.close()
        return []

    devices: Dict[str, Dict[str, Any]] = {}
    deadline = loop.time() + timeout_sec
    while loop.time() < deadline:
        try:
            data, addr = await asyncio.wait_for(loop.sock_recvfrom(sock, 8192), timeout=0.5)
        except (asyncio.TimeoutError, OSError):
            continue
        info = _parse_reply(data)
        if not info:
            continue
        key = info.get("mac") or info.get("serial") or info["ip"]
        if key in devices:
            continue
        devices[key] = info
        logger.info(f"DHIP found {info['vendor']} {info['model']} @ {info['ip']}")
    sock.close()
    return list(devices.values())