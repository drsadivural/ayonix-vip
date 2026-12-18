"""
The agent's own update, asked for from the console (the AGENT_UPDATE command).

The agent cannot change its own program files. It runs under an account
without privileges and may write only to its state folder
(gateway/installer/install.sh). So it leaves a request in that folder. A root
helper set up by the installer sees the request: ayonix-gateway-update.path
starts ayonix-gateway-update.service, which runs /opt/ayonix-gateway/update.sh.
The helper runs the install again from this device's server, keeps the
pairing and cameras, and writes how it went where the agent can read it.

The helper takes the server and its certificate only from its own root-owned
settings, never from the request. The agent can ask for an update, but cannot
choose what is installed.

The installer gives the service both paths in its environment:
AYONIX_UPDATE_REQUEST is the request file, and AYONIX_UPDATE_STATUS is the
helper's report. Without them (macOS, Windows, or a device installed before
this existed) the agent reports that it cannot update itself. The console
then offers the update with the device's password instead.
"""

from __future__ import annotations

import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Optional

# A request the helper has not taken up after this long: it is not coming.
STALL_SEC = 180
# An update the helper is still running after this long has stopped somewhere.
RUN_LIMIT_SEC = 50 * 60
STATES = ("requested", "running", "done", "failed")

_clock: Callable[[], float] = time.time
# What the agent itself concluded (a request nobody took up). It is shown
# until the next request.
_local: Optional[Dict[str, Any]] = None


def _env_path(name: str) -> Optional[Path]:
    value = os.environ.get(name, "").strip()
    return Path(value) if value else None


def request_path() -> Optional[Path]:
    return _env_path("AYONIX_UPDATE_REQUEST")


def status_path() -> Optional[Path]:
    return _env_path("AYONIX_UPDATE_STATUS")


def supported() -> bool:
    """Whether the installer set up the helper for this service (Linux, systemd)."""
    return sys.platform.startswith("linux") and request_path() is not None and status_path() is not None


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _parse(at: Any) -> Optional[float]:
    if not isinstance(at, str) or not at:
        return None
    try:
        return datetime.fromisoformat(at.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def _helper_report() -> Optional[Dict[str, Any]]:
    """The helper's last report, as it wrote it: state, detail, version, at."""
    path = status_path()
    if path is None:
        return None
    try:
        raw = json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError):
        return None
    if not isinstance(raw, dict) or raw.get("state") not in STATES or _parse(raw.get("at")) is None:
        return None
    out: Dict[str, Any] = {"state": raw["state"], "at": raw["at"]}
    for key, limit in (("detail", 300), ("version", 40)):
        value = raw.get(key)
        if isinstance(value, str) and value.strip():
            out[key] = value.strip()[:limit]
    return out


def _requested_at() -> Optional[float]:
    path = request_path()
    if path is None:
        return None
    try:
        return path.stat().st_mtime
    except OSError:
        return None


def status() -> Optional[Dict[str, Any]]:
    """The update's state for the heartbeat: what the console shows while it runs.

    One of: requested (waiting for the helper), running, done or failed,
    each with when (`at`) and, for running and failed, a `detail`.
    """
    global _local
    if not supported():
        return None
    now = _clock()
    report = _helper_report()
    asked = _requested_at()
    if asked is not None:
        taken = report is not None and (_parse(report["at"]) or 0) >= asked
        if not taken:
            if now - asked > STALL_SEC:
                # Nobody took it up: say so once, and clear it so that a
                # helper fixed later does not start an update nobody expects.
                try:
                    request_path().unlink()  # type: ignore[union-attr]
                except OSError:
                    pass
                _local = {
                    "state": "failed",
                    "detail": "The device's updater did not start: check it on the device with "
                              "systemctl status ayonix-gateway-update.path",
                    "at": _iso(now),
                }
                return dict(_local)
            return {"state": "requested", "at": _iso(asked)}
    if _local is not None and (report is None or (_parse(report["at"]) or 0) < (_parse(_local["at"]) or 0)):
        return dict(_local)
    if report is not None and report["state"] == "running" and now - (_parse(report["at"]) or now) > RUN_LIMIT_SEC:
        return {
            "state": "failed",
            "detail": "The update stopped before it finished: see journalctl -u ayonix-gateway-update on the device",
            "at": report["at"],
        }
    return report


def request(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """AGENT_UPDATE: ask the helper for an update. The command's result says what happened."""
    global _local
    if not supported():
        return {
            "error": "This device's agent cannot update itself: update it with its password "
                     "(Modify → Update the agent), or run the install command on it again.",
        }
    current = status()
    if current is not None and current["state"] in ("requested", "running"):
        # One update at a time: a second click joins the first.
        return {"state": current["state"], "at": current["at"]}
    path = request_path()
    assert path is not None
    note = {"requested_at": _iso(_clock())}
    wanted = (params or {}).get("version")
    if isinstance(wanted, str) and wanted.strip():
        note["version"] = wanted.strip()[:40]
    tmp = path.with_name(f".{path.name}.tmp")
    try:
        tmp.write_text(json.dumps(note) + "\n", encoding="utf-8")
        os.replace(tmp, path)
    except OSError as exc:
        return {"error": f"Could not ask the device's updater: {exc}"}
    _local = None
    return {"state": "requested", "at": note["requested_at"]}
