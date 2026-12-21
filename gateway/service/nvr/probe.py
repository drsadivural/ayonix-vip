"""
NVR_PROBE: the console's "Check connection" for an NVR (Hikvision, Dahua or
any ONVIF recorder). The device signs in to the recorder over ONVIF and lists
its channels, each with its main and sub stream as the recorder describes
them (codec, picture size, frame rate, bitrate). Nothing is added: the console
adds the channels chosen (gateway-api POST /nvrs), and the device then gets
them with its cameras.

A recorder's ONVIF has one video source per channel, and one media profile
per stream of it (main, sub, sometimes a third). The profiles are grouped by
their source, so each channel is listed once, its largest stream first. The
channel's number is read from its stream address where the maker's scheme
gives it (Hikvision's /Streaming/Channels/101, Dahua's channel=1), as the
recorder numbers it; otherwise it is the channel's place in the list.
"""
from __future__ import annotations

import asyncio
import ipaddress
import logging
import re
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qsl, urlsplit

from ..edge.streams import profile_facts, without_login

logger = logging.getLogger("ayonix.nvr.probe")

PROBE_TIMEOUT_SEC = 30
MAX_CHANNELS = 256
_HOSTNAME = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*$")


def host_problem(host: str) -> Optional[str]:
    """Why the recorder's address must not be asked, or None: an IP address or
    a host name, and nothing link-local (cloud metadata), loopback or multicast."""
    host = (host or "").strip()
    if not host or len(host) > 253:
        return "The NVR's address is missing"
    try:
        addr = ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        return None if _HOSTNAME.match(host) else "The NVR's address is not an IP address or a host name"
    if addr.is_link_local or addr.is_loopback or addr.is_multicast or addr.is_unspecified:
        return "That address is not an NVR's"
    return None


def channel_from_url(url: Optional[str]) -> Optional[int]:
    """The channel a recorder's stream address is of, where its maker's scheme says."""
    if not url:
        return None
    parts = urlsplit(url)
    m = re.search(r"/Streaming/(?:Channels|tracks)/(\d+)", parts.path, re.I)
    if m:
        n = int(m.group(1))
        # 101 = channel 1, main stream; 1502 = channel 15, sub stream.
        return n // 100 if n >= 100 else (n or None)
    for k, v in parse_qsl(parts.query):
        if k.lower() == "channel" and v.isdigit() and int(v) > 0:
            return int(v)
    return None


def group_channels(sources: List[str], profiles: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The profiles (each its facts, its video source and its stream address)
    as channels: one per source in the recorder's order, its streams largest
    first. A source without a stream is left out."""
    order: List[str] = list(dict.fromkeys(s for s in sources if s))
    by_source: Dict[str, List[Dict[str, Any]]] = {}
    for p in profiles:
        if not p.get("stream"):
            continue
        # A profile that names no source is a channel of its own.
        src = p.get("source") or f"profile:{p.get('token')}"
        by_source.setdefault(src, []).append(p)
        if src not in order:
            order.append(src)
    channels: List[Dict[str, Any]] = []
    used: set = set()
    for place, src in enumerate(order, start=1):
        streams = by_source.get(src)
        if not streams:
            continue
        streams = sorted(streams, key=lambda s: (s.get("width") or 0) * (s.get("height") or 0), reverse=True)
        number = channel_from_url(streams[0]["stream"]) or place
        if number in used:
            number = place
        while number in used:
            number += 1
        used.add(number)
        channels.append({
            "channel_number": number,
            "name": f"Channel {number}",
            "source": src,
            "main": streams[0],
            "sub": streams[1] if len(streams) > 1 else None,
            "streams": streams,
        })
    channels.sort(key=lambda c: c["channel_number"])
    return channels[:MAX_CHANNELS]


def problem(e: BaseException, host: str, port: int) -> str:
    """What went wrong signing in to the recorder, in words."""
    m = str(e) or e.__class__.__name__
    if re.search(r"not ?authori[sz]ed|unauthori[sz]ed|\b401\b|authority failure|password", m, re.I):
        return (
            "The NVR refused the username or password. On a Hikvision NVR, turn ONVIF on and add an ONVIF user "
            "(Configuration → Network → Advanced → Integration Protocol), then use that user here."
        )
    if re.search(r"timed? ?out|timeout", m, re.I):
        return f"The NVR at {host}:{port} did not answer in time"
    if re.search(r"refused|unreachable|no route|max retries|name or service not known|getaddrinfo|nodename", m, re.I):
        return f"Could not reach the NVR at {host}:{port}: check its address and its ONVIF (HTTP) port"
    return f"The NVR's ONVIF answered with an error: {m[:300]}"


def _source_token(profile: Any) -> Optional[str]:
    vsc = getattr(profile, "VideoSourceConfiguration", None)
    token = getattr(vsc, "SourceToken", None)
    return str(token) if token else None


def _ask_sync(host: str, port: int, username: str, password: str, onvif_handler: Any) -> Dict[str, Any]:
    """One ONVIF session with the recorder: who it is, its sources, its profiles' streams."""
    from onvif import ONVIFCamera

    wsdl_dir = onvif_handler._get_onvif_wsdl_dir()
    cam = ONVIFCamera(host, port, username, password, **({"wsdl_dir": wsdl_dir} if wsdl_dir else {}))
    device: Dict[str, Any] = {}
    try:
        info = cam.devicemgmt.GetDeviceInformation()
        device = {
            "manufacturer": getattr(info, "Manufacturer", None),
            "model": getattr(info, "Model", None),
            "firmware": getattr(info, "FirmwareVersion", None),
            "serial": getattr(info, "SerialNumber", None),
        }
    except Exception as e:  # some recorders let only an administrator read it
        logger.info("NVR device information: %s", e)
    media = cam.create_media_service()
    try:
        sources = [str(s.token) for s in media.GetVideoSources()]
    except Exception as e:
        logger.info("NVR video sources: %s", e)
        sources = []
    setup = {"Stream": "RTP-Unicast", "Transport": {"Protocol": "RTSP"}}
    profiles: List[Dict[str, Any]] = []
    for profile in media.GetProfiles():
        facts = profile_facts(profile)
        if not facts:
            continue
        try:
            uri = media.GetStreamUri({"StreamSetup": setup, "ProfileToken": profile.token}).Uri
        except Exception as e:  # one profile without a stream does not hide the others
            logger.info("NVR stream URI for profile %s: %s", getattr(profile, "token", "?"), e)
            uri = None
        facts["source"] = _source_token(profile)
        facts["stream"] = without_login(str(uri)) if uri else None
        profiles.append(facts)
    return {"device": {k: str(v) for k, v in device.items() if v}, "sources": sources, "profiles": profiles}


def _onvif():
    try:
        from .. import onvif_handler
    except Exception:
        return None
    return onvif_handler


async def probe_nvr(params: Dict[str, Any], onvif_handler: Any = None) -> Dict[str, Any]:
    """NVR_PROBE: see the module's docstring."""
    host = str(params.get("ip") or "").strip()
    try:
        port = int(params.get("port") or 80)
    except (TypeError, ValueError):
        port = 0
    if not 0 < port < 65536:
        return {"error": "The NVR's port must be a number from 1 to 65535"}
    bad = host_problem(host)
    if bad:
        return {"error": bad}
    handler = onvif_handler or _onvif()
    if handler is None:
        return {"error": "This device has no ONVIF support installed: update its agent"}
    loop = asyncio.get_running_loop()
    try:
        raw = await asyncio.wait_for(
            loop.run_in_executor(handler._executor, _ask_sync, host, port,
                                 str(params.get("username") or ""), str(params.get("password") or ""), handler),
            timeout=PROBE_TIMEOUT_SEC,
        )
    except asyncio.TimeoutError:
        return {"error": f"The NVR at {host}:{port} did not answer in time"}
    except Exception as e:
        logger.warning("NVR probe of %s:%s failed: %s", host, port, e)
        return {"error": problem(e, host, port)}
    channels = group_channels(raw.get("sources") or [], raw.get("profiles") or [])
    out: Dict[str, Any] = {
        "device": raw.get("device") or {},
        "channels": channels,
        "count": len(channels),
        "xaddr": f"http://{host}:{port}/onvif/device_service",
    }
    if not channels:
        out["warning"] = "The NVR answered, but none of its channels has a video stream"
    return out
