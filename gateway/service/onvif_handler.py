"""
ONVIF handlers — WS-Discovery, subnet probe, profile fetch, stream URI retrieval.
Runs locally inside the customer LAN.
"""

import asyncio
import logging
import os
import socket
import struct
import sys
import urllib.request
import uuid
import time
from typing import Any, Dict, List

try:
    import netifaces
except ImportError:  # compiled on install; without it the fallback below finds the main interface
    netifaces = None
from concurrent.futures import ThreadPoolExecutor

logger = logging.getLogger("ayonix.onvif")
_executor = ThreadPoolExecutor(max_workers=4)
ONVIF_PROFILES_TIMEOUT_SEC = 20
ONVIF_STREAM_URI_TIMEOUT_SEC = 20
ONVIF_LIST_STREAMS_TIMEOUT_SEC = 12


def _get_onvif_wsdl_dir() -> str | None:
    """Resolve bundled ONVIF WSDLs in source and PyInstaller onefile builds."""
    candidates: List[str] = []
    env_dir = os.environ.get("ONVIF_WSDL_DIR")
    if env_dir:
        candidates.append(env_dir)
    mei = getattr(sys, "_MEIPASS", None)
    if mei:
        candidates.extend([
            os.path.join(mei, "wsdl"),
            os.path.join(mei, "onvif", "wsdl"),
        ])
    try:
        import onvif as _onvif_pkg
        pkg_dir = os.path.dirname(_onvif_pkg.__file__)
        candidates.extend([
            os.path.join(pkg_dir, "wsdl"),
            os.path.abspath(os.path.join(pkg_dir, "..", "wsdl")),
        ])
    except Exception:
        pass

    for path in candidates:
        if path and os.path.exists(os.path.join(path, "devicemgmt.wsdl")):
            return path
    logger.warning("ONVIF WSDL directory not found; checked: %s", candidates)
    return None

# Common ONVIF ports to probe
ONVIF_PORTS = [80, 8080, 8899, 2020, 8000]

# ONVIF device service probe body
ONVIF_PROBE = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"'
    ' xmlns:tds="http://www.onvif.org/ver10/device/wsdl">'
    '<s:Body><tds:GetDeviceInformation/></s:Body></s:Envelope>'
)

# WS-Discovery Probe message template
WS_DISCOVERY_PROBE = """<?xml version="1.0" encoding="UTF-8"?>
<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"
  xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing"
  xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"
  xmlns:dn="http://www.onvif.org/ver10/network/wsdl">
  <s:Header>
    <a:Action s:mustUnderstand="1">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</a:Action>
    <a:MessageID>uuid:{msg_id}</a:MessageID>
    <a:ReplyTo><a:Address>http://schemas.xmlsoap.org/ws/2004/08/addressing/role/anonymous</a:Address></a:ReplyTo>
    <a:To s:mustUnderstand="1">urn:schemas-xmlsoap-org:ws:2005:04:discovery</a:To>
  </s:Header>
  <s:Body>
    <d:Probe>
      <d:Types>dn:NetworkVideoTransmitter</d:Types>
    </d:Probe>
  </s:Body>
</s:Envelope>"""

MULTICAST_ADDR = "239.255.255.250"
MULTICAST_PORT = 3702


def _get_local_interfaces() -> List[Dict[str, str]]:
    """Get all local IPv4 interfaces with their IPs and subnets."""
    interfaces = []
    try:
        if netifaces is None:
            raise RuntimeError("netifaces is not installed")
        for iface_name in netifaces.interfaces():
            addrs = netifaces.ifaddresses(iface_name)
            if netifaces.AF_INET in addrs:
                for addr_info in addrs[netifaces.AF_INET]:
                    ip = addr_info.get("addr", "")
                    netmask = addr_info.get("netmask", "255.255.255.0")
                    if ip and not ip.startswith("127."):
                        parts = ip.split(".")
                        if len(parts) == 4:
                            subnet = f"{parts[0]}.{parts[1]}.{parts[2]}"
                            interfaces.append({
                                "name": iface_name,
                                "ip": ip,
                                "netmask": netmask,
                                "subnet": subnet,
                            })
    except Exception as e:
        logger.warning(f"netifaces failed, falling back: {e}")

    # Fallback if netifaces yields nothing
    if not interfaces:
        try:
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
                    interfaces.append({
                        "name": "default",
                        "ip": local_ip,
                        "netmask": "255.255.255.0",
                        "subnet": f"{parts[0]}.{parts[1]}.{parts[2]}",
                    })
        except Exception as e:
            logger.warning(f"Fallback interface detection failed: {e}")

    if not interfaces:
        interfaces.append({"name": "fallback", "ip": "192.168.1.1", "netmask": "255.255.255.0", "subnet": "192.168.1"})

    return interfaces


def _ws_discovery_raw(timeout_sec: int = 8, retries: int = 2) -> List[Dict[str, Any]]:
    """Raw WS-Discovery multicast probe without external libraries."""
    interfaces = _get_local_interfaces()
    found = []
    seen_ips = set()

    for iface in interfaces:
        local_ip = iface["ip"]
        logger.info(f"WS-Discovery: probing on interface {iface['name']} ({local_ip})")

        for attempt in range(retries):
            try:
                sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                sock.settimeout(timeout_sec / retries)

                # Bind to specific interface
                sock.bind((local_ip, 0))

                # Join multicast group on this interface
                mreq = struct.pack("4s4s",
                    socket.inet_aton(MULTICAST_ADDR),
                    socket.inet_aton(local_ip))
                sock.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)

                # Set multicast interface
                sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF,
                    socket.inet_aton(local_ip))

                # Send probe
                msg_id = str(uuid.uuid4())
                probe = WS_DISCOVERY_PROBE.format(msg_id=msg_id)
                sock.sendto(probe.encode("utf-8"), (MULTICAST_ADDR, MULTICAST_PORT))
                logger.info(f"WS-Discovery: sent probe #{attempt+1} from {local_ip}")

                # Collect responses
                end_time = time.time() + (timeout_sec / retries)
                while time.time() < end_time:
                    try:
                        data, addr = sock.recvfrom(65535)
                        response = data.decode("utf-8", errors="replace")
                        sender_ip = addr[0]

                        if sender_ip in seen_ips:
                            continue

                        # Extract XAddrs from ProbeMatch
                        xaddrs = _extract_xml_value(response, "XAddrs")
                        if xaddrs:
                            for xaddr in xaddrs.split():
                                try:
                                    from urllib.parse import urlparse
                                    parsed = urlparse(xaddr.strip())
                                    ip = parsed.hostname or sender_ip
                                    if ip not in seen_ips:
                                        seen_ips.add(ip)
                                        found.append({
                                            "ip": ip,
                                            "port": parsed.port or 80,
                                            "xaddr": xaddr.strip(),
                                            "manufacturer": "Unknown",
                                            "model": "Unknown",
                                            "authRequired": True,
                                        })
                                        logger.info(f"WS-Discovery: found device at {ip}")
                                except Exception:
                                    pass
                        else:
                            # Response without XAddrs — use sender IP
                            if sender_ip not in seen_ips:
                                seen_ips.add(sender_ip)
                                found.append({
                                    "ip": sender_ip,
                                    "port": 80,
                                    "xaddr": f"http://{sender_ip}:80/onvif/device_service",
                                    "manufacturer": "Unknown",
                                    "model": "Unknown",
                                    "authRequired": True,
                                })
                                logger.info(f"WS-Discovery: found device at {sender_ip} (no XAddrs)")

                    except socket.timeout:
                        break
                    except Exception as e:
                        logger.debug(f"WS-Discovery recv error: {e}")
                        break

                sock.close()

            except Exception as e:
                logger.warning(f"WS-Discovery error on {local_ip} attempt {attempt+1}: {e}")

            if attempt < retries - 1:
                time.sleep(0.5)

    logger.info(f"WS-Discovery: found {len(found)} devices total")
    return found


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
    for prefix in ["tds:", "tt:", "d:", "wsa:", ""]:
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
        interfaces = _get_local_interfaces()
        subnets = list(set(iface["subnet"] for iface in interfaces))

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
                logger.info(f"Subnet scan: found ONVIF device at {result['ip']}:{result['port']} ({result['manufacturer']} {result['model']})")

    logger.info(f"Subnet scan complete. Found {len(found)} devices.")
    return found


async def discover(params: Dict[str, Any]) -> Dict[str, Any]:
    """Combined discovery: WS-Discovery multicast + subnet probe."""
    timeout = params.get("timeoutSec", 10)
    mode = params.get("mode", "fast")
    loop = asyncio.get_event_loop()
    interfaces = _get_local_interfaces()

    _iface_summary = [
        "{name}={ip} subnet={subnet}".format(
            name=i["name"], ip=i["ip"], subnet=i["subnet"]
        )
        for i in interfaces
    ]
    logger.info("Starting ONVIF discovery (mode=%s). Detected interfaces: %s", mode, _iface_summary)

    # Run both methods in parallel
    ws_task = loop.run_in_executor(_executor, _ws_discovery_raw, min(timeout, 8), 2)
    if mode == "deep":
        subnet_task = loop.run_in_executor(_executor, _subnet_scan_sync, None, 2.0)
        ws_result = await ws_task
        subnet_result = await subnet_task
    else:
        ws_result = await ws_task
        subnet_result = []

    # Merge results, deduplicate by IP
    seen_ips = set()
    all_found = []

    for dev in ws_result:
        ip = dev.get("ip", "")
        if ip and ip not in seen_ips:
            seen_ips.add(ip)
            all_found.append(dev)

    for dev in subnet_result:
        ip = dev.get("ip", "")
        if ip and ip not in seen_ips:
            seen_ips.add(ip)
            all_found.append(dev)

    logger.info(f"Combined discovery complete: {len(all_found)} devices (WS-Discovery: {len(ws_result)}, subnet: {len(subnet_result)})")

    return {
        "found": all_found,
        "diagnostics": {
            "interfaces": [f"{i['name']}={i['ip']}" for i in interfaces],
            "subnets": list(set(i["subnet"] for i in interfaces)),
            "ws_discovery_count": len(ws_result),
            "subnet_scan_count": len(subnet_result),
        },
    }


def _get_profiles_sync(xaddr: str, username: str, password: str) -> Dict[str, Any]:
    """Fetch ONVIF media profiles."""
    try:
        from onvif import ONVIFCamera
        from urllib.parse import urlparse

        parsed = urlparse(xaddr)
        wsdl_dir = _get_onvif_wsdl_dir()
        cam_kwargs = {"wsdl_dir": wsdl_dir} if wsdl_dir else {}
        cam = ONVIFCamera(parsed.hostname, parsed.port or 80, username, password, **cam_kwargs)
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
        wsdl_dir = _get_onvif_wsdl_dir()
        cam_kwargs = {"wsdl_dir": wsdl_dir} if wsdl_dir else {}
        cam = ONVIFCamera(parsed.hostname, parsed.port or 80, username, password, **cam_kwargs)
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


def _list_streams_sync(xaddr: str, username: str, password: str) -> Dict[str, Any]:
    """Every media profile of the camera with its stream address, over one
    ONVIF connection. The profiles are returned as the camera gave them, for
    edge/streams.py to read their encoder (codec, size, frame rate, bitrate)."""
    try:
        from onvif import ONVIFCamera
        from urllib.parse import urlparse

        parsed = urlparse(xaddr)
        wsdl_dir = _get_onvif_wsdl_dir()
        cam_kwargs = {"wsdl_dir": wsdl_dir} if wsdl_dir else {}
        cam = ONVIFCamera(parsed.hostname, parsed.port or 80, username, password, **cam_kwargs)
        media = cam.create_media_service()
        setup = {"Stream": "RTP-Unicast", "Transport": {"Protocol": "RTSP"}}
        streams = []
        for profile in media.GetProfiles():
            try:
                uri = media.GetStreamUri({"StreamSetup": setup, "ProfileToken": profile.token}).Uri
            except Exception as e:  # one profile without a stream does not hide the others
                logger.info("ONVIF stream URI for profile %s: %s", getattr(profile, "token", "?"), e)
                uri = None
            streams.append({"profile": profile, "uri": uri})
        return {"streams": streams}
    except Exception as e:
        logger.error(f"ONVIF streams error: {e}")
        return {"error": str(e)}


async def list_streams(params: Dict[str, Any]) -> Dict[str, Any]:
    """The camera's profiles with their stream addresses (see _list_streams_sync)."""
    xaddr = params.get("xaddr", "")
    if not xaddr:
        return {"error": "xaddr required"}
    loop = asyncio.get_event_loop()
    try:
        return await asyncio.wait_for(
            loop.run_in_executor(_executor, _list_streams_sync, xaddr, params.get("username", ""), params.get("password", "")),
            timeout=ONVIF_LIST_STREAMS_TIMEOUT_SEC,
        )
    except asyncio.TimeoutError:
        logger.warning("ONVIF streams timed out for %s", xaddr)
        return {"error": f"Timed out listing the camera's streams after {ONVIF_LIST_STREAMS_TIMEOUT_SEC}s"}


async def get_profiles(params: Dict[str, Any]) -> Dict[str, Any]:
    xaddr = params.get("xaddr", "")
    username = params.get("username", "")
    password = params.get("password", "")
    if not xaddr:
        return {"error": "xaddr required"}
    loop = asyncio.get_event_loop()
    try:
        return await asyncio.wait_for(
            loop.run_in_executor(_executor, _get_profiles_sync, xaddr, username, password),
            timeout=ONVIF_PROFILES_TIMEOUT_SEC,
        )
    except asyncio.TimeoutError:
        logger.warning("ONVIF profiles timed out for %s", xaddr)
        return {"error": f"Timed out getting ONVIF profiles after {ONVIF_PROFILES_TIMEOUT_SEC}s"}


async def get_stream_uri(params: Dict[str, Any]) -> Dict[str, Any]:
    xaddr = params.get("xaddr", "")
    username = params.get("username", "")
    password = params.get("password", "")
    profile_token = params.get("profileToken", "")
    if not xaddr or not profile_token:
        return {"error": "xaddr and profileToken required"}
    loop = asyncio.get_event_loop()
    try:
        return await asyncio.wait_for(
            loop.run_in_executor(_executor, _get_stream_uri_sync, xaddr, username, password, profile_token),
            timeout=ONVIF_STREAM_URI_TIMEOUT_SEC,
        )
    except asyncio.TimeoutError:
        logger.warning("ONVIF stream URI timed out for %s profile=%s", xaddr, profile_token)
        return {"error": f"Timed out getting ONVIF stream URI after {ONVIF_STREAM_URI_TIMEOUT_SEC}s"}
