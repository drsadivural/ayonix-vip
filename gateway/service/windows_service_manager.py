"""
Windows Service Manager utilities for the Ayonix Camera Gateway.

Enforces a single canonical service:
    ServiceName : AyonixCameraGateway
    DisplayName : Ayonix Camera Gateway
    Primary EXE : AyonixGatewayService.exe

All operations are best-effort and safe on non-Windows (return empty/no-op).
"""

from __future__ import annotations

import json
import os
import platform
import shutil
import subprocess
import sys
import time
import zipfile
from pathlib import Path
from typing import Any, Dict, List

CANONICAL_SERVICE_NAME = "AyonixCameraGateway"
CANONICAL_SERVICE_DISPLAY = "Ayonix Camera Gateway"
CANONICAL_SERVICE_EXE = "AyonixGatewayService.exe"

# Process names that may be a duplicate gateway process.
GATEWAY_PROCESS_NAMES = (
    "Ayonix Camera Gateway.exe",
    "AyonixCameraGateway.exe",
    "AyonixGatewayService.exe",
    "gateway.exe",
)

# Patterns we treat as Ayonix service candidates when scanning the SCM.
# Emergency cleanup is intentionally broad: every Windows Service containing
# "Ayonix" is removed unless its ServiceName is exactly AyonixCameraGateway.
SERVICE_NAME_PATTERNS = (
    "*Ayonix*",
    "*Ayonix*Gateway*",
    "*AyonixCameraGateway*",
)
SERVICE_DISPLAY_PATTERNS = (
    "*Ayonix*",
    "*Ayonix*Gateway*",
    "*Ayonix Camera Gateway*",
)

# Scheduled task patterns.
SCHEDULED_TASK_PATTERNS = ("*Ayonix*Gateway*",)


def is_windows() -> bool:
    return platform.system() == "Windows"


def validate_service_name(service_name: str) -> None:
    """Fatal guard: no runtime code may target any non-canonical service."""
    if service_name != CANONICAL_SERVICE_NAME:
        raise RuntimeError(
            f"Invalid Windows service name '{service_name}'. "
            f"Only '{CANONICAL_SERVICE_NAME}' is allowed."
        )


# ── Subprocess helpers ───────────────────────────────────────

_NO_WINDOW = 0x08000000  # subprocess.CREATE_NO_WINDOW


def _run(cmd: List[str], timeout: int = 30) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=timeout,
        creationflags=_NO_WINDOW if is_windows() else 0,
    )


def _ps(script: str, timeout: int = 30) -> subprocess.CompletedProcess:
    """Run a PowerShell snippet and return CompletedProcess."""
    return _run(
        [
            "powershell.exe",
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            script,
        ],
        timeout=timeout,
    )


# ── Service enumeration ──────────────────────────────────────

def list_matching_services() -> List[Dict[str, Any]]:
    """Return all SCM services whose Name or DisplayName contains Ayonix."""
    if not is_windows():
        return []
    script = (
        "$ErrorActionPreference='SilentlyContinue';"
        "Get-CimInstance Win32_Service | Where-Object {"
        " ($_.Name -like '*Ayonix*') -or"
        " ($_.DisplayName -like '*Ayonix*') -or"
        " ($_.PathName -like '*AyonixGatewayService*') -or"
        " ($_.PathName -like '*AyonixCameraGateway*') -or"
        " ($_.PathName -like '*Ayonix Camera Gateway*')"
        "} | Select-Object Name,DisplayName,State,StartMode,PathName,ProcessId |"
        " ConvertTo-Json -Compress -Depth 3"
    )
    proc = _ps(script, timeout=20)
    out = (proc.stdout or "").strip()
    if not out:
        return []
    try:
        data = json.loads(out)
    except Exception:
        return []
    if isinstance(data, dict):
        data = [data]
    return data or []


def list_gateway_processes() -> List[Dict[str, Any]]:
    """Return all running processes whose name matches a known gateway exe."""
    if not is_windows():
        return []
    names = "','".join(p.replace(".exe", "") for p in GATEWAY_PROCESS_NAMES)
    script = (
        "$ErrorActionPreference='SilentlyContinue';"
        f"$names = @('{names}');"
        "Get-Process | Where-Object { $names -contains $_.ProcessName } |"
        " Select-Object Id,ProcessName,Path | ConvertTo-Json -Compress -Depth 3"
    )
    proc = _ps(script, timeout=15)
    out = (proc.stdout or "").strip()
    if not out:
        return []
    try:
        data = json.loads(out)
    except Exception:
        return []
    if isinstance(data, dict):
        data = [data]
    return data or []


def list_scheduled_tasks() -> List[Dict[str, Any]]:
    """Return scheduled tasks matching Ayonix gateway."""
    if not is_windows():
        return []
    script = (
        "$ErrorActionPreference='SilentlyContinue';"
        "Get-ScheduledTask | Where-Object {"
        " ($_.TaskName -like '*Ayonix*Gateway*') -or"
        " ($_.TaskPath -like '*Ayonix*Gateway*')"
        "} | Select-Object TaskName,TaskPath,State | ConvertTo-Json -Compress -Depth 3"
    )
    proc = _ps(script, timeout=15)
    out = (proc.stdout or "").strip()
    if not out:
        return []
    try:
        data = json.loads(out)
    except Exception:
        return []
    if isinstance(data, dict):
        data = [data]
    return data or []


def canonical_service_state() -> str:
    for s in list_matching_services():
        if (s.get("Name") or "") == CANONICAL_SERVICE_NAME:
            return s.get("State") or "Unknown"
    return "NotInstalled"


# ── Cleanup actions ──────────────────────────────────────────

def _canonical_process_id() -> int | None:
    for svc in list_matching_services():
        if (svc.get("Name") or "") == CANONICAL_SERVICE_NAME:
            try:
                pid = int(svc.get("ProcessId") or 0)
                return pid or None
            except Exception:
                return None
    return None


def kill_orphan_processes(kill_current_process: bool = False) -> List[str]:
    """Kill duplicate gateway processes by name. Returns process names killed."""
    killed: List[str] = []
    if not is_windows():
        return killed
    current_pid = os.getpid()
    canonical_pid = _canonical_process_id()
    processes = list_gateway_processes()
    for proc_info in processes:
        try:
            pid = int(proc_info.get("Id") or 0)
            name = str(proc_info.get("ProcessName") or "")
            if not pid or (pid == current_pid and not kill_current_process):
                continue
            if canonical_pid and pid == canonical_pid and not kill_current_process:
                continue
            proc = _run(["taskkill.exe", "/F", "/PID", str(pid), "/T"], timeout=10)
            if proc.returncode == 0:
                killed.append(name)
        except Exception:
            pass
    return killed


def remove_scheduled_tasks() -> List[str]:
    """Remove Ayonix gateway scheduled tasks."""
    removed: List[str] = []
    if not is_windows():
        return removed
    script = (
        "$ErrorActionPreference='SilentlyContinue';"
        "$tasks = Get-ScheduledTask | Where-Object {"
        " ($_.TaskName -like '*Ayonix*Gateway*') -or"
        " ($_.TaskPath -like '*Ayonix*Gateway*')"
        "};"
        "$names = @();"
        "foreach ($t in $tasks) {"
        " try { Unregister-ScheduledTask -TaskName $t.TaskName -TaskPath $t.TaskPath -Confirm:$false -ErrorAction Stop;"
        " $names += $t.TaskName } catch {}"
        "};"
        "$names | ConvertTo-Json -Compress"
    )
    proc = _ps(script, timeout=20)
    out = (proc.stdout or "").strip()
    if not out:
        return removed
    try:
        data = json.loads(out)
        if isinstance(data, str):
            removed = [data]
        elif isinstance(data, list):
            removed = [str(x) for x in data]
    except Exception:
        pass
    return removed


def cleanup_duplicate_services() -> Dict[str, Any]:
    """
    Stop and delete every Ayonix service whose Name is not the
    canonical "AyonixCameraGateway". Always preserves the canonical service.
    Returns a summary of actions taken.
    """
    summary: Dict[str, Any] = {
        "deleted_services": [],
        "killed_processes": [],
        "removed_tasks": [],
        "errors": [],
    }
    if not is_windows():
        summary["errors"].append("Not running on Windows; skipped.")
        return summary

    services = list_matching_services()
    for svc in services:
        name = (svc.get("Name") or "").strip()
        if not name or name == CANONICAL_SERVICE_NAME:
            continue
        try:
            _run(["sc.exe", "stop", name], timeout=15)
        except Exception as e:
            summary["errors"].append(f"stop {name}: {e}")
        time.sleep(0.5)
        try:
            proc = _run(["sc.exe", "delete", name], timeout=15)
            if proc.returncode == 0:
                summary["deleted_services"].append(name)
            else:
                summary["errors"].append(
                    f"delete {name}: rc={proc.returncode} {proc.stderr.strip()}"
                )
        except Exception as e:
            summary["errors"].append(f"delete {name}: {e}")

    summary["removed_tasks"] = remove_scheduled_tasks()
    summary["killed_processes"] = kill_orphan_processes()
    return summary


# ── Service control ──────────────────────────────────────────

def start_canonical_service() -> Dict[str, Any]:
    """
    Ensure exactly the canonical service is running.

    - If duplicate services exist, clean them first.
    - If canonical is already RUNNING → no-op.
    - If canonical is STOPPED → sc start.
    - Never starts more than one service.
    """
    result: Dict[str, Any] = {"action": "noop", "cleanup": None, "rc": 0, "stderr": ""}
    if not is_windows():
        result["action"] = "skipped-non-windows"
        return result
    validate_service_name(CANONICAL_SERVICE_NAME)

    services = list_matching_services()
    duplicates = [s for s in services if (s.get("Name") or "") != CANONICAL_SERVICE_NAME]
    if duplicates:
        result["cleanup"] = cleanup_duplicate_services()

    state = canonical_service_state()
    if state == "Running":
        result["action"] = "already-running"
        return result
    if state == "NotInstalled":
        result["action"] = "not-installed"
        result["rc"] = 1
        result["stderr"] = "Canonical service AyonixCameraGateway is not installed."
        return result

    proc = _run(["sc.exe", "start", CANONICAL_SERVICE_NAME], timeout=20)
    result["action"] = "started"
    result["rc"] = proc.returncode
    result["stderr"] = (proc.stderr or "").strip()
    return result


def emergency_cleanup_ayonix_services() -> Dict[str, Any]:
    """Installer/app emergency cleanup: delete every Ayonix service except canonical."""
    return cleanup_duplicate_services()


def restart_canonical_service() -> Dict[str, Any]:
    if not is_windows():
        return {"action": "skipped-non-windows"}
    validate_service_name(CANONICAL_SERVICE_NAME)
    cleanup = cleanup_duplicate_services()
    if canonical_service_state() == "NotInstalled":
        return {
            "action": "not-installed",
            "cleanup": cleanup,
            "rc": 1,
            "stderr": "Canonical service AyonixCameraGateway is not installed.",
        }
    _run(["sc.exe", "stop", CANONICAL_SERVICE_NAME], timeout=20)
    time.sleep(1.0)
    proc = _run(["sc.exe", "start", CANONICAL_SERVICE_NAME], timeout=20)
    return {
        "action": "restarted",
        "cleanup": cleanup,
        "rc": proc.returncode,
        "stderr": (proc.stderr or "").strip(),
    }


# ── Status / diagnostics ─────────────────────────────────────

def status_snapshot() -> Dict[str, Any]:
    services = list_matching_services()
    processes = list_gateway_processes()
    tasks = list_scheduled_tasks()
    canonical = next(
        (s for s in services if (s.get("Name") or "") == CANONICAL_SERVICE_NAME),
        None,
    )
    duplicates = [s for s in services if (s.get("Name") or "") != CANONICAL_SERVICE_NAME]
    return {
        "platform": platform.system(),
        "canonical_name": CANONICAL_SERVICE_NAME,
        "canonical_display": CANONICAL_SERVICE_DISPLAY,
        "service_count": len(services),
        "duplicate_count": len(duplicates),
        "duplicates": duplicates,
        "canonical": canonical,
        "canonical_state": (canonical or {}).get("State", "NotInstalled"),
        "process_count": len(processes),
        "processes": processes,
        "scheduled_task_count": len(tasks),
        "scheduled_tasks": tasks,
    }


def export_logs(config_dir: Path) -> Path:
    """Bundle gateway log files into a zip for support. Returns the zip path."""
    out_dir = config_dir / "exports"
    out_dir.mkdir(parents=True, exist_ok=True)
    ts = time.strftime("%Y%m%d-%H%M%S")
    zip_path = out_dir / f"ayonix-gateway-logs-{ts}.zip"
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in config_dir.glob("*.log"):
            try:
                zf.write(p, arcname=p.name)
            except Exception:
                pass
        # Bundle a status snapshot as JSON for context.
        try:
            snap = status_snapshot()
            zf.writestr("status-snapshot.json", json.dumps(snap, indent=2, default=str))
        except Exception:
            pass
    return zip_path


# ── Singleton mutex (Global\AyonixCameraGatewaySingleton) ────

SINGLETON_MUTEX_NAME = "Global\\AyonixCameraGatewaySingleton"
_SINGLETON_HANDLE = None  # type: ignore[var-annotated]


def acquire_singleton_mutex() -> bool:
    """
    Acquire the global gateway singleton mutex.
    Returns True if acquired (we're the only instance), False otherwise.
    On non-Windows, always returns True.
    """
    global _SINGLETON_HANDLE
    if not is_windows():
        return True
    if _SINGLETON_HANDLE is not None:
        return True
    try:
        import ctypes
        from ctypes import wintypes

        ERROR_ALREADY_EXISTS = 183
        kernel32 = ctypes.windll.kernel32
        kernel32.CreateMutexW.restype = wintypes.HANDLE
        kernel32.CreateMutexW.argtypes = [
            wintypes.LPCVOID,
            wintypes.BOOL,
            wintypes.LPCWSTR,
        ]
        kernel32.SetLastError(0)
        handle = kernel32.CreateMutexW(None, True, SINGLETON_MUTEX_NAME)
        last_err = kernel32.GetLastError()
        if not handle:
            # Could not create mutex at all — fail closed to prevent duplicates.
            return False
        if last_err == ERROR_ALREADY_EXISTS:
            kernel32.CloseHandle(handle)
            return False
        _SINGLETON_HANDLE = handle
        return True
    except Exception:
        # If ctypes fails entirely, refuse to start to honor "only one instance".
        return False
