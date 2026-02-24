"""
ONVIF Camera Scanner — WS-Discovery multicast + subnet probing.
Runs directly on the inference server for gateway-free deployments.
"""
import asyncio
import logging
import socket
import struct
import uuid
import re
import time
from typing import Optional
from concurrent.futures import ThreadPoolExecutor

import httpx

logger = logging.getLogger(__name__)

# ── WS-Discovery ──────────────────────────────────────────

WS_DISCOVERY_MULTICAST = "239.255.255.250"
WS_DISCOVERY_PORT = 3702

PROBE_TEMPLATE = """<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"
               xmlns:wsa="http://schemas.xmlsoap.org/ws/2004/08/addressing"
               xmlns:wsd="http://schemas.xmlsoap.org/ws/2005/04/discovery"
               xmlns:dn="http://www.onvif.org/ver10/network/wsdl">
  <soap:Header>
    <wsa:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</wsa:Action>
    <wsa:MessageID>urn:uuid:{msg_id}</wsa:MessageID>
    <wsa:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</wsa:To>
  </soap:Header>
  <soap:Body>
    <wsd:Probe>
      <wsd:Types>dn:NetworkVideoTransmitter</wsd:Types>
    </wsd:Probe>
  </soap:Body>
</soap:Envelope>"""


_SKIP_IFACE_PREFIXES = ("lo", "docker", "br-", "veth", "tun", "tap", "virbr")


def _get_local_interfaces():
    """Get all local IPv4 addresses and their subnets (LAN only, skip virtual)."""
    interfaces = []
    try:
        import netifaces
        for iface in netifaces.interfaces():
            if any(iface.startswith(p) for p in _SKIP_IFACE_PREFIXES):
                continue
            addrs = netifaces.ifaddresses(iface)
            if 2 in addrs:  # AF_INET
                for addr in addrs[2]:
                    ip = addr.get("addr", "")
                    netmask = addr.get("netmask", "255.255.255.0")
                    if ip and not ip.startswith("127."):
                        interfaces.append({"iface": iface, "ip": ip, "netmask": netmask})
    except ImportError:
        # Fallback: use socket
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
            s.close()
            interfaces.append({"iface": "default", "ip": ip, "netmask": "255.255.255.0"})
        except Exception:
            interfaces.append({"iface": "default", "ip": "192.168.1.1", "netmask": "255.255.255.0"})
    return interfaces


def _parse_xaddrs(response: str) -> list[str]:
    """Extract XAddrs from WS-Discovery ProbeMatch response."""
    matches = re.findall(r'<[^>]*XAddrs[^>]*>([^<]+)</[^>]*XAddrs>', response)
    xaddrs = []
    for m in matches:
        for addr in m.strip().split():
            if addr.startswith("http") and addr not in xaddrs:
                xaddrs.append(addr)
    return xaddrs


def _parse_endpoint_uuid(response: str) -> str:
    match = re.search(r"urn:uuid:([a-fA-F0-9-]{8,})", response)
    return match.group(1) if match else ""


def _ws_discovery_scan(timeout: float = 10.0) -> list[dict]:
    """Send WS-Discovery multicast probes and collect responses."""
    found = {}
    interfaces = _get_local_interfaces()
    logger.info(f"[ONVIF] WS-Discovery on {len(interfaces)} interfaces")

    for iface_info in interfaces:
        local_ip = iface_info["ip"]
        logger.info(f"[ONVIF] Probing from {local_ip} ({iface_info['iface']})")

        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 4)
            sock.setsockopt(
                socket.IPPROTO_IP, socket.IP_MULTICAST_IF,
                socket.inet_aton(local_ip)
            )
            # Join multicast group on this interface
            mreq = struct.pack("4s4s",
                socket.inet_aton(WS_DISCOVERY_MULTICAST),
                socket.inet_aton(local_ip))
            sock.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)
            sock.settimeout(timeout)
            sock.bind(("", 0))

            # Send probe 3 times for reliability
            for _ in range(3):
                msg = PROBE_TEMPLATE.format(msg_id=uuid.uuid4())
                sock.sendto(msg.encode("utf-8"), (WS_DISCOVERY_MULTICAST, WS_DISCOVERY_PORT))
                time.sleep(0.3)

            # Collect responses with shorter deadline
            deadline = time.time() + min(timeout, 5.0)
            while time.time() < deadline:
                try:
                    sock.settimeout(max(0.5, deadline - time.time()))
                    data, addr = sock.recvfrom(65535)
                    response = data.decode("utf-8", errors="ignore")
                    xaddrs = _parse_xaddrs(response)
                    endpoint_uuid = _parse_endpoint_uuid(response)
                    for xaddr in xaddrs:
                        ip = addr[0]
                        if ip not in found:
                            found[ip] = {
                                "ip": ip,
                                "port": 80,
                                "xaddr": xaddr,
                                "xaddrs": xaddrs,
                                "uuid": endpoint_uuid,
                                "manufacturer": "ONVIF Device",
                                "model": ip,
                                "authRequired": True,
                                "source": "ws-discovery",
                            }
                            logger.info(f"[ONVIF] WS-Discovery found: {ip} -> {xaddr}")
                except socket.timeout:
                    break
                except Exception as e:
                    logger.debug(f"[ONVIF] recv error: {e}")
                    break
            sock.close()
        except Exception as e:
            logger.warning(f"[ONVIF] WS-Discovery error on {local_ip}: {e}")

    return list(found.values())


def _subnet_from_ip(ip: str, netmask: str = "255.255.255.0") -> list[str]:
    """Generate list of IPs in the /24 subnet."""
    parts = ip.split(".")
    base = f"{parts[0]}.{parts[1]}.{parts[2]}"
    return [f"{base}.{i}" for i in range(1, 255)]


def _probe_single_host(ip: str, port: int, timeout: float = 2.0) -> Optional[dict]:
    """Try to connect to a single host:port and verify ONVIF."""
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.settimeout(timeout)
        result = sock.connect_ex((ip, port))
        sock.close()
        if result != 0:
            return None

        # Port is open — try ONVIF GetDeviceInformation
        xaddr = f"http://{ip}:{port}/onvif/device_service"
        soap_body = """<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"
               xmlns:tds="http://www.onvif.org/ver10/device/wsdl">
  <soap:Body>
    <tds:GetDeviceInformation/>
  </soap:Body>
</soap:Envelope>"""

        import urllib.request
        req = urllib.request.Request(
            xaddr,
            data=soap_body.encode("utf-8"),
            headers={"Content-Type": "application/soap+xml; charset=utf-8"},
            method="POST",
        )
        try:
            resp = urllib.request.urlopen(req, timeout=timeout)
            body = resp.read().decode("utf-8", errors="ignore")
            # Check if it looks like a valid ONVIF response
            if "GetDeviceInformationResponse" in body or "Manufacturer" in body:
                manufacturer = "Unknown"
                model = ip
                m = re.search(r'<[^>]*Manufacturer[^>]*>([^<]+)<', body)
                if m:
                    manufacturer = m.group(1).strip()
                m = re.search(r'<[^>]*Model[^>]*>([^<]+)<', body)
                if m:
                    model = m.group(1).strip()
                return {
                    "ip": ip,
                    "port": port,
                    "xaddr": xaddr,
                    "xaddrs": [xaddr],
                    "uuid": "",
                    "manufacturer": manufacturer,
                    "model": model,
                    "authRequired": True,
                    "source": "subnet-probe",
                }
        except Exception:
            # Port open but not ONVIF or auth required — still report it
            # Try without auth — if we get a 401 it's likely ONVIF
            try:
                resp = urllib.request.urlopen(req, timeout=timeout)
            except urllib.error.HTTPError as he:
                if he.code in (401, 403):
                    return {
                        "ip": ip,
                        "port": port,
                        "xaddr": xaddr,
                        "xaddrs": [xaddr],
                        "uuid": "",
                        "manufacturer": "ONVIF Device",
                        "model": ip,
                        "authRequired": True,
                        "source": "subnet-probe",
                    }
            except Exception:
                pass
    except Exception:
        pass
    return None


def _subnet_probe(timeout_per_host: float = 1.5, max_workers: int = 50) -> list[dict]:
    """Probe all IPs on local subnets for ONVIF devices."""
    interfaces = _get_local_interfaces()
    found = {}
    ports = [80, 8080, 8899, 2020, 8000]

    all_targets = []
    for iface_info in interfaces:
        ips = _subnet_from_ip(iface_info["ip"], iface_info["netmask"])
        for ip in ips:
            if ip == iface_info["ip"]:
                continue  # Skip self
            for port in ports:
                all_targets.append((ip, port))

    logger.info(f"[ONVIF] Subnet probe: {len(all_targets)} targets across {len(interfaces)} interfaces")

    def probe(args):
        ip, port = args
        return _probe_single_host(ip, port, timeout_per_host)

    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        results = executor.map(probe, all_targets)
        for result in results:
            if result and result["ip"] not in found:
                found[result["ip"]] = result
                logger.info(f"[ONVIF] Subnet probe found: {result['ip']}:{result['port']}")

    return list(found.values())


async def scan_onvif(mode: str = "fast") -> dict:
    """
    Run ONVIF scan. Returns discovered devices.
    mode: "fast" (WS-Discovery only) or "deep" (WS-Discovery + subnet probe)
    """
    interfaces = _get_local_interfaces()
    t0 = time.time()
    
    logger.info(f"[ONVIF] Starting scan mode={mode}")
    logger.info(f"[ONVIF] Local interfaces: {interfaces}")

    found = {}
    loop = asyncio.get_event_loop()

    # Phase 1: WS-Discovery with hard timeout
    try:
        ws_results = await asyncio.wait_for(
            loop.run_in_executor(None, lambda: _ws_discovery_scan(timeout=4.0)),
            timeout=8.0
        )
        found = {r["ip"]: r for r in ws_results}
    except asyncio.TimeoutError:
        logger.warning("[ONVIF] WS-Discovery timed out")
    except Exception as e:
        logger.warning(f"[ONVIF] WS-Discovery error: {e}")

    logger.info(f"[ONVIF] WS-Discovery found {len(found)} devices")

    # Phase 2: Subnet probe (if deep or no WS results)
    if mode == "deep" or len(found) == 0:
        logger.info("[ONVIF] Running subnet probe fallback...")
        try:
            subnet_results = await asyncio.wait_for(
                loop.run_in_executor(None, _subnet_probe),
                timeout=45.0
            )
            for r in subnet_results:
                if r["ip"] not in found:
                    found[r["ip"]] = r
        except asyncio.TimeoutError:
            logger.warning("[ONVIF] Subnet probe timed out")
        except Exception as e:
            logger.warning(f"[ONVIF] Subnet probe error: {e}")

    elapsed = round(time.time() - t0, 1)
    logger.info(f"[ONVIF] Scan complete: {len(found)} devices in {elapsed}s")

    return {
        "found": list(found.values()),
        "interfaces": interfaces,
        "elapsed_sec": elapsed,
        "mode": mode,
    }
