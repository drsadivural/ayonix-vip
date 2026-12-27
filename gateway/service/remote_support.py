"""
What the console's Devices & Health page can ask of this device: a diagnostic
summary and the end of its log. Asked by someone allowed to manage devices
(the server checks and records who); the heartbeat says this device answers
them (capabilities.remote), so older agents are not asked.

Nothing secret leaves the device: camera passwords in addresses, tokens and
keys are masked before a line is sent, and the answer is bounded.
"""
from __future__ import annotations

import logging
import os
import platform
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

SUPPORTED = ["DIAGNOSTICS", "COLLECT_LOGS"]

MAX_LINES = 400
MAX_LINE_CHARS = 600
MAX_BYTES = 120_000
_TAIL_READ = 4 * 1024 * 1024
# The file keeps the network library's every step at this level: hundreds of
# lines a minute that would push out the ones worth reading.
_DEBUG_LINE = re.compile(r"^\S+ (?:[\d:,.]+ )?(?:\[[^\]]*\] )*\[?DEBUG\b")
_STARTED = time.time()

_URL_CREDENTIALS = re.compile(r"(?P<scheme>[a-zA-Z][a-zA-Z0-9+.-]*://)[^\s/@:]+(?::[^\s/@]*)?@")
_NAMED_SECRET = re.compile(
    r"(?i)\b(?P<name>pass(?:word|wd)?|pwd|secret|token|api[_-]?key|apikey|authorization|x-api-key|key)"
    r"(?P<sep>\"?\s*[=:]\s*\"?)(?:Bearer\s+)?(?P<value>[^\s\"',;&]+)"
)
_BEARER = re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{8,}")
_LONG_SECRET = re.compile(r"\b(?:[A-Fa-f0-9]{32,}|[A-Za-z0-9_-]{40,})\b")


def scrub(text: str) -> str:
    """A log line with passwords, tokens and keys masked."""
    text = _URL_CREDENTIALS.sub(lambda m: f"{m.group('scheme')}***@", text)
    text = _BEARER.sub("Bearer ***", text)
    text = _NAMED_SECRET.sub(lambda m: f"{m.group('name')}{m.group('sep')}***", text)
    return _LONG_SECRET.sub("***", text)


def log_files() -> List[Path]:
    """The files this process logs to, newest written first."""
    found: List[Path] = []
    for handler in logging.getLogger().handlers:
        name = getattr(handler, "baseFilename", None)
        if name:
            path = Path(name)
            if path not in found and path.is_file():
                found.append(path)
    return sorted(found, key=lambda p: p.stat().st_mtime, reverse=True)


def tail(path: Path, max_lines: int = MAX_LINES, max_bytes: int = MAX_BYTES) -> Dict[str, Any]:
    """The last lines of a log file, masked, within `max_bytes`."""
    size = path.stat().st_size
    with open(path, "rb") as fh:
        fh.seek(max(0, size - _TAIL_READ))
        raw = fh.read().decode("utf-8", errors="replace")
    lines = raw.splitlines()
    if size > _TAIL_READ and lines:
        lines = lines[1:]  # the first is cut
    lines = [line for line in lines if not _DEBUG_LINE.match(line)]
    kept: List[str] = []
    used = 0
    for line in reversed(lines[-max_lines:]):
        line = scrub(line)[:MAX_LINE_CHARS]
        used += len(line.encode("utf-8")) + 1
        if used > max_bytes:
            break
        kept.append(line)
    kept.reverse()
    return {"file": path.name, "size": size, "lines": kept, "truncated": len(kept) < len(lines)}


async def collect_logs(_params: Dict[str, Any]) -> Dict[str, Any]:
    files = log_files()
    if not files:
        return {"error": "This device keeps no log file. On Linux its log is in the system journal: journalctl -u ayonix-gateway"}
    try:
        out = tail(files[0])
    except OSError as exc:
        return {"error": f"The log file could not be read: {exc.strerror or exc}"}
    out["at"] = datetime.now(timezone.utc).isoformat()
    return out


def diagnostics(
    *,
    version: str,
    paired: bool,
    server: Optional[str],
    relay: bool,
    system: Optional[Callable[[], Dict[str, Any]]] = None,
    stats: Optional[Callable[[], Dict[str, Any]]] = None,
    edge_missing: Optional[str] = None,
    data_dir: Optional[Path] = None,
) -> Dict[str, Any]:
    """How this device is set up and running, in a form a person can read."""
    out: Dict[str, Any] = {
        "at": datetime.now(timezone.utc).isoformat(),
        "agent": {"version": version, "python": platform.python_version(), "frozen": bool(getattr(sys, "frozen", False)),
                  "pid": os.getpid(), "running_for": int(time.time() - _STARTED)},
        "host": {"name": platform.node()[:200], "system": platform.system(), "release": platform.release()[:100],
                 "machine": platform.machine()},
        "server": {"paired": paired, "address": _host_of(server), "relay": relay},
        "face_processing": {"installed": edge_missing is None, **({"detail": edge_missing} if edge_missing else {})},
    }
    if system is not None:
        try:
            out["system"] = system()
        except Exception as exc:  # a reading that fails is said, not hidden
            out["system"] = {"error": str(exc)[:200]}
    if stats is not None:
        try:
            s = stats()
            cameras = s.get("cameras") or {}
            out["cameras"] = {
                "total": len(cameras),
                "running": sum(1 for c in cameras.values() if c.get("state") == "running"),
                "failing": [
                    {"id": cid, "state": c.get("state"), "error": scrub(str(c.get("last_error") or c.get("send_error") or ""))[:300]}
                    for cid, c in cameras.items() if c.get("state") == "error" or c.get("send_error")
                ][:50],
            }
            out["gallery"] = s.get("gallery")
            if s.get("config_error"):
                out["config_error"] = scrub(str(s["config_error"]))[:300]
        except Exception as exc:
            out["cameras"] = {"error": str(exc)[:200]}
    if data_dir is not None:
        try:
            import shutil

            usage = shutil.disk_usage(str(data_dir))
            out["storage"] = {"total": usage.total, "free": usage.free}
        except OSError as exc:
            out["storage"] = {"error": exc.strerror or str(exc)}
    files = log_files()
    out["log"] = {"files": [{"name": p.name, "size": p.stat().st_size} for p in files[:5]]}
    return out


def _host_of(url: Optional[str]) -> Optional[str]:
    if not url:
        return None
    m = re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*://(?:[^/@]*@)?([^/:?#]+)", url)
    return m.group(1) if m else None
