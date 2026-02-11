"""
ONVIF handlers — WS-Discovery, profile fetch, stream URI retrieval.
Runs locally inside the customer LAN.
"""

import asyncio
import logging
from typing import Any, Dict
from concurrent.futures import ThreadPoolExecutor

logger = logging.getLogger("ayonix.onvif")
_executor = ThreadPoolExecutor(max_workers=2)


def _discover_sync(timeout_sec: int = 10) -> Dict[str, Any]:
    """Synchronous ONVIF WS-Discovery via UDP multicast."""
    try:
        from wsdiscovery import WSDiscovery
        from wsdiscovery import QName

        wsd = WSDiscovery()
        wsd.start()

        # ONVIF device type
        device_type = QName("http://www.onvif.org/ver10/network/wsdl", "NetworkVideoTransmitter")
        services = wsd.searchServices(types=[device_type], timeout=timeout_sec)

        found = []
        for svc in services:
            xaddrs = svc.getXAddrs()
            for xaddr in xaddrs:
                try:
                    from urllib.parse import urlparse
                    parsed = urlparse(xaddr)
                    found.append({
                        "ip": parsed.hostname or "",
                        "port": parsed.port or 80,
                        "xaddr": xaddr,
                        "manufacturer": "Unknown",
                        "model": "Unknown",
                        "authRequired": True,
                    })
                except Exception:
                    found.append({"xaddr": xaddr, "ip": "", "port": 80, "manufacturer": "Unknown", "model": "Unknown", "authRequired": True})

        wsd.stop()
        return {"found": found}
    except Exception as e:
        logger.error(f"ONVIF discovery error: {e}")
        return {"found": [], "error": str(e)}


def _get_profiles_sync(xaddr: str, username: str, password: str) -> Dict[str, Any]:
    """Fetch ONVIF media profiles."""
    try:
        from onvif import ONVIFCamera
        from urllib.parse import urlparse

        parsed = urlparse(xaddr)
        cam = ONVIFCamera(parsed.hostname, parsed.port or 80, username, password)
        media_service = cam.create_media_service()
        profiles = media_service.GetProfiles()

        return {
            "profiles": [
                {"name": p.Name, "token": p.token}
                for p in profiles
            ]
        }
    except Exception as e:
        logger.error(f"ONVIF profiles error: {e}")
        return {"error": str(e)}


def _get_stream_uri_sync(xaddr: str, username: str, password: str, profile_token: str) -> Dict[str, Any]:
    """Get RTSP stream URI from ONVIF profile."""
    try:
        from onvif import ONVIFCamera
        from urllib.parse import urlparse

        parsed = urlparse(xaddr)
        cam = ONVIFCamera(parsed.hostname, parsed.port or 80, username, password)
        media_service = cam.create_media_service()

        stream_setup = {
            "Stream": "RTP-Unicast",
            "Transport": {"Protocol": "RTSP"},
        }
        uri_response = media_service.GetStreamUri({
            "StreamSetup": stream_setup,
            "ProfileToken": profile_token,
        })

        return {"rtspUrl": uri_response.Uri}
    except Exception as e:
        logger.error(f"ONVIF stream URI error: {e}")
        return {"error": str(e)}


async def discover(params: Dict[str, Any]) -> Dict[str, Any]:
    timeout = params.get("timeoutSec", 10)
    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(_executor, _discover_sync, timeout)


async def get_profiles(params: Dict[str, Any]) -> Dict[str, Any]:
    xaddr = params.get("xaddr", "")
    username = params.get("username", "")
    password = params.get("password", "")
    if not xaddr:
        return {"error": "xaddr required"}
    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(_executor, _get_profiles_sync, xaddr, username, password)


async def get_stream_uri(params: Dict[str, Any]) -> Dict[str, Any]:
    xaddr = params.get("xaddr", "")
    username = params.get("username", "")
    password = params.get("password", "")
    profile_token = params.get("profileToken", "")
    if not xaddr or not profile_token:
        return {"error": "xaddr and profileToken required"}
    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(_executor, _get_stream_uri_sync, xaddr, username, password, profile_token)
