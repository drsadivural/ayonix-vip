"""
ONVIF handlers — WS-Discovery, subnet probe, profile fetch, stream URI retrieval.
Runs locally inside the customer LAN.
"""

import asyncio
import logging
import socket
import struct
import urllib.request
from typing import Any, Dict, List
from concurrent.futures import ThreadPoolExecutor

logger = logging.getLogger("ayonix.onvif")
_executor = ThreadPoolExecutor(max_workers=4)

# Common ONVIF ports to probe
ONVIF_PORTS = [80, 8080, 8899, 2020, 8000]

# ONVIF device service probe body
ONVIF_PROBE = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"'
    ' xmlns:tds="http://www.onvif.org/ver10/device/wsdl">'
    '<s:Body><tds:GetDeviceInformation/></s:Body></s:Envelope>'
)


def _get_local_subnets() -> List[str]:
    """Detect the gateway machine's local IP addresses and derive /24 subnets."""
    subnets = set()
    try:
        # Create a UDP socket to find the default outgoing IP
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("8.8.8.8", 80))
            local_ip = s.getsockname()[0]
        except Exception:
            local_ip = None
        finally:
            s.close()

        if local_ip:
            parts = local_ip.split(".")
            if len(parts) == 4:
                subnets.add(f"{parts[0]}.{parts[1]}.{parts[2]}")

        # Also try all interfaces
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            ip = info[4][0]
            if ip.startswith("127."):
                continue
            parts = ip.split(".")
            if len(parts) == 4:
                subnets.add(f"{parts[0]}.{parts[1]}.{parts[2]}")
    except Exception as e:
        logger.warning(f"Failed to detect local subnets: {e}")

    return list(subnets) if subnets else ["192.168.1"]


def _probe_ip(ip: str, port: int, timeout: float = 2.0) -> Dict[str, Any] | None:
    """Probe a single IP:port for ONVIF device service."""
    url = f"http://{ip}:{port}/onvif/device_service"
    try:
        req = urllib.request.Request(
            url,
            data=ONVIF_PROBE.encode("utf-8"),
            headers={"Content-Type": "application/soap+xml; charset=utf-8"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            # Extract manufacturer/model from GetDeviceInformationResponse
            manufacturer = _extract_xml_value(body, "Manufacturer") or "Unknown"
            model = _extract_xml_value(body, "Model") or "Unknown"
            return {
                "ip": ip,
                "port": port,
                "xaddr": url,
                "manufacturer": manufacturer,
                "model": model,
                "authRequired": True,
            }
    except Exception:
        return None


def _extract_xml_value(xml: str, tag: str) -> str | None:
    """Simple XML tag value extractor (no lxml dependency needed)."""
    # Try with namespace prefix (tds:Tag or Tag)
    for prefix in ["tds:", "tt:", ""]:
        start_tag = f"<{prefix}{tag}>"
        end_tag = f"</{prefix}{tag}>"
        start = xml.find(start_tag)
        if start != -1:
            start += len(start_tag)
            end = xml.find(end_tag, start)
            if end != -1:
                return xml[start:end].strip()
    return None


def _subnet_scan_sync(subnets: List[str] | None = None, timeout: float = 2.0) -> List[Dict[str, Any]]:
    """Scan local subnets by probing common ONVIF ports on each IP."""
    if not subnets:
        subnets = _get_local_subnets()

    logger.info(f"Subnet scan starting on: {subnets}")
    found: List[Dict[str, Any]] = []
    seen_ips = set()

    import concurrent.futures

    tasks = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=50) as pool:
        for subnet in subnets:
            for host in range(1, 255):
                ip = f"{subnet}.{host}"
                for port in ONVIF_PORTS:
                    tasks.append(pool.submit(_probe_ip, ip, port, timeout))

        for future in concurrent.futures.as_completed(tasks):
            result = future.result()
            if result and result["ip"] not in seen_ips:
                seen_ips.add(result["ip"])
                found.append(result)
                logger.info(f"Found ONVIF device: {result['ip']}:{result['port']} ({result['manufacturer']} {result['model']})")

    logger.info(f"Subnet scan complete. Found {len(found)} devices.")
    return found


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
        logger.error(f"ONVIF WS-Discovery error: {e}")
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
    """Combined discovery: WS-Discovery + subnet probe."""
    timeout = params.get("timeoutSec", 10)
    loop = asyncio.get_event_loop()

    # Run both methods in parallel
    ws_task = loop.run_in_executor(_executor, _discover_sync, timeout)
    subnet_task = loop.run_in_executor(_executor, _subnet_scan_sync, None, 2.0)

    ws_result = await ws_task
    subnet_result = await subnet_task

    # Merge results, deduplicate by IP
    seen_ips = set()
    all_found = []

    for dev in (ws_result.get("found") or []):
        ip = dev.get("ip", "")
        if ip and ip not in seen_ips:
            seen_ips.add(ip)
            all_found.append(dev)

    for dev in subnet_result:
        ip = dev.get("ip", "")
        if ip and ip not in seen_ips:
            seen_ips.add(ip)
            all_found.append(dev)

    return {"found": all_found}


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
