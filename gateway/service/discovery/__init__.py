"""Hybrid camera/NVR discovery engine.

Fans out parallel probes (ONVIF WS-Discovery, Hikvision SADP, Dahua DHIP)
then de-dupes results by MAC -> Serial -> ONVIF UUID -> RTSP endpoint.
"""
from .engine import run_scan, get_scan, DiscoveredDevice  # noqa: F401