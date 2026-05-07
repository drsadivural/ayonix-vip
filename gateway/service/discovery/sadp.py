"""Hikvision SADP (Search Active Devices Protocol) discovery.

SADP is Hikvision's proprietary UDP discovery on multicast 239.255.255.250:37020.
Devices respond with an XML <ProbeMatch> describing themselves.

Reference: SADP SDK docs, also seen in iVMS-4200 / Hik-Connect.
"""
from __future__ import annotations

import asyncio
import logging
import re
import socket
import uuid
import xml.etree.ElementTree as ET
from typing import List, Dict, Any

logger = logging.getLogger("ayonix.discovery.sadp")

SADP_MCAST_GROUP = "239.255.255.250"
SADP_PORT = 37020

# SADP Probe template (Hikvision proprietary, plaintext XML over UDP).
_PROBE_TEMPLATE = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    "<Probe>"
    "<Uuid>{uuid}</Uuid>"
    "<Types>inquiry</Types>"
    "</Probe>"
)

_TAG_RE = re.compile(r"\{[^}]*\}")


def _strip_ns(tag: str) -> str:
    return _TAG_RE.sub("", tag)


def _parse_probe_match(payload: bytes) -> Dict[str, Any] | None:
    try:
        text = payload.decode("utf-8", errors="ignore").strip()
        # Some firmwares prepend a header; locate the XML root.
        idx = text.find("<")
        if idx < 0:
            return None
        root = ET.fromstring(text[idx:])
    except Exception:
        return None

    fields: Dict[str, str] = {}
    for child in root.iter():
        tag = _strip_ns(child.tag)
        if child.text and child.text.strip():
            fields[tag] = child.text.strip()
    if not fields:
        return None

    device_type = fields.get("DeviceType", "") or fields.get("DeviceDescription", "")
    model = fields.get("DeviceDescription", "") or device_type
    is_nvr = "NVR" in device_type.upper() or "NVR" in model.upper() or "DS-7" in model.upper()
    return {
        "vendor": "Hikvision",
        "model": model or "Hikvision device",
        "kind": "NVR" if is_nvr else "IPC",
        "ip": fields.get("IPv4Address", ""),
        "port": int(fields.get("HttpPort") or fields.get("Port") or 80),
        "mac": fields.get("MAC", "").lower() or None,
        "serial": fields.get("SerialNo") or fields.get("SubSerialNumber") or None,
        "firmware": fields.get("DSPVersion") or fields.get("SoftwareVersion") or None,
        "channels": int(fields["DeviceChannel"]) if fields.get("DeviceChannel", "").isdigit() else None,
        "capabilities": {
            "sadp": True,
            "rtsp": True,  # All Hik NVRs / IPCs expose 554
            "isapi": True,
            "onvif": fields.get("Support", "").lower().find("onvif") >= 0 or True,
        },
        "source": ["sadp"],
        "raw": fields,
    }


async def discover(timeout_sec: float = 6.0) -> List[Dict[str, Any]]:
    """Send SADP probe and gather replies for ``timeout_sec`` seconds."""
    loop = asyncio.get_running_loop()
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
    except (AttributeError, OSError):
        pass
    sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
    sock.bind(("", 0))
    sock.setblocking(False)

    probe = _PROBE_TEMPLATE.format(uuid=str(uuid.uuid4())).encode("utf-8")

    devices: Dict[str, Dict[str, Any]] = {}

    def _send():
        try:
            sock.sendto(probe, (SADP_MCAST_GROUP, SADP_PORT))
        except OSError as e:
            logger.debug(f"SADP send failed: {e}")

    # Re-send a few times to combat UDP loss.
    for _ in range(3):
        _send()
        await asyncio.sleep(0.2)

    deadline = loop.time() + timeout_sec
    while loop.time() < deadline:
        try:
            data, addr = await asyncio.wait_for(loop.sock_recvfrom(sock, 8192), timeout=0.5)
        except (asyncio.TimeoutError, OSError):
            continue
        info = _parse_probe_match(data)
        if not info:
            continue
        if not info.get("ip"):
            info["ip"] = addr[0]
        key = info.get("mac") or info.get("serial") or info["ip"]
        if key in devices:
            continue
        devices[key] = info
        logger.info(f"SADP found {info['vendor']} {info['model']} @ {info['ip']} (mac={info.get('mac')})")

    sock.close()
    return list(devices.values())