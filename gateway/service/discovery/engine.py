"""Discovery engine: runs ONVIF + SADP + Dahua probes in parallel and
merges the results. Exposes a job-based API matching the existing
``onvif_handler`` discovery contract so the FastAPI layer can poll it.
"""
from __future__ import annotations

import asyncio
import logging
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, List

from .. import onvif_handler
from . import sadp, dahua_discovery
from .merge import merge

logger = logging.getLogger("ayonix.discovery.engine")

# In-flight scan jobs (keyed by jobId).
_jobs: Dict[str, Dict[str, Any]] = {}

DEFAULT_PROTOCOLS = ("onvif", "sadp", "dahua")


@dataclass
class DiscoveredDevice:
    vendor: str = "Unknown"
    model: str = "Camera"
    kind: str = "IPC"
    ip: str = ""
    port: int = 80
    mac: str | None = None
    serial: str | None = None
    firmware: str | None = None
    channels: int | None = None
    capabilities: Dict[str, Any] = field(default_factory=dict)
    source: List[str] = field(default_factory=list)
    onvif_xaddr: str | None = None
    onvif_uuid: str | None = None


async def _onvif_probe(timeout_sec: float) -> List[Dict[str, Any]]:
    try:
        result = await onvif_handler.discover({"timeoutSec": int(timeout_sec)})
    except Exception as e:
        logger.warning(f"ONVIF probe failed: {e}")
        return []
    devices: List[Dict[str, Any]] = []
    for d in (result.get("found") if isinstance(result, dict) else []) or []:
        manuf = d.get("manufacturer") or "ONVIF"
        devices.append({
            "vendor": manuf,
            "model": d.get("model") or manuf,
            "kind": "NVR" if "NVR" in str(d.get("model", "")).upper() else "IPC",
            "ip": d.get("ip"),
            "port": d.get("port") or 80,
            "mac": d.get("mac"),
            "serial": d.get("serial"),
            "firmware": d.get("firmware"),
            "capabilities": {"onvif": True, "rtsp": True},
            "source": ["onvif"],
            "onvif_xaddr": d.get("xaddr"),
            "onvif_uuid": d.get("uuid") or d.get("UUID"),
        })
    return devices


async def run_scan(protocols: List[str] | None = None, timeout_sec: float = 8.0) -> str:
    """Kick off a hybrid scan and return a jobId."""
    job_id = str(uuid.uuid4())
    _jobs[job_id] = {"status": "running", "started_at": time.time(), "result": None}

    async def _runner():
        try:
            wanted = set((protocols or DEFAULT_PROTOCOLS))
            tasks = []
            if "onvif" in wanted:
                tasks.append(_onvif_probe(timeout_sec))
            if "sadp" in wanted:
                tasks.append(sadp.discover(timeout_sec))
            if "dahua" in wanted:
                tasks.append(dahua_discovery.discover(timeout_sec))
            results = await asyncio.gather(*tasks, return_exceptions=True)
            flat: List[Dict[str, Any]] = []
            for r in results:
                if isinstance(r, Exception):
                    logger.warning(f"discovery sub-probe failed: {r}")
                    continue
                flat.extend(r)
            merged = merge(flat)
            for m in merged:
                m["id"] = m.get("mac") or m.get("serial") or f"{m['ip']}:{m['port']}"
            _jobs[job_id] = {
                "status": "completed",
                "started_at": _jobs[job_id]["started_at"],
                "completed_at": time.time(),
                "result": {"devices": merged, "count": len(merged)},
            }
            logger.info(f"Discovery scan {job_id} completed: {len(merged)} unique device(s)")
        except Exception as e:
            logger.exception(f"Discovery scan {job_id} failed")
            _jobs[job_id] = {"status": "error", "result": None, "error": str(e)}

    asyncio.create_task(_runner())
    return job_id


def get_scan(job_id: str) -> Dict[str, Any] | None:
    return _jobs.get(job_id)