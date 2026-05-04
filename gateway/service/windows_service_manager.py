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
import logging
import os
import platform
import shutil
import subprocess
import sys
import time
import zipfile
from pathlib import Path
from typing import Any, Dict, List

from .service_creation_guard import (
    CANONICAL_SERVICE_NAME,
    assertServiceCreationAllowed,
    assert_service_creation_allowed,
    block_if_service_creation_command,
    install_runtime_service_creation_guard,
)

CANONICAL_SERVICE_DISPLAY = "Ayonix Camera Gateway"
CANONICAL_SERVICE_EXE = "AyonixGatewayService.exe"

# Runtime hard-stop: if any gateway Python runtime path tries to create a
# Windows Service through subprocess/asyncio, fail closed and log the stack.
install_runtime_service_creation_guard()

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


# ── Logging ──────────────────────────────────────────────────
#
# All singleton acquisition, service enumeration and cleanup actions are
# logged to a dedicated rotating-ish log file so post-install diagnostics
# can show *exactly* what happened on the target machine.

_LOGGER_NAME = "ayonix.windows_service_manager"
_LOGGER: logging.Logger | None = None


def _default_log_dir() -> Path:
    """Best-effort writable log directory shared by service + tray."""
    candidates: List[Path] = []
    pd = os.environ.get("PROGRAMDATA")
    if pd:
        candidates.append(Path(pd) / "Ayonix" / "CameraGateway" / "logs")
    la = os.environ.get("LOCALAPPDATA")
    if la:
        candidates.append(Path(la) / "Ayonix" / "CameraGateway" / "logs")
    candidates.append(Path.home() / ".ayonix" / "gateway" / "logs")
    candidates.append(Path(os.environ.get("TEMP", "/tmp")) / "ayonix-gateway-logs")
    for c in candidates:
        try:
            c.mkdir(parents=True, exist_ok=True)
            return c
        except Exception:
            continue
    return Path(".")


def _get_logger() -> logging.Logger:
    global _LOGGER
    if _LOGGER is not None:
        return _LOGGER
    logger = logging.getLogger(_LOGGER_NAME)
    logger.setLevel(logging.DEBUG)
    logger.propagate = False
    if not logger.handlers:
        fmt = logging.Formatter(
            "%(asctime)s [%(levelname)s] pid=%(process)d %(message)s"
        )
        try:
            log_path = _default_log_dir() / "service-manager.log"
            fh = logging.FileHandler(str(log_path), encoding="utf-8")
            fh.setFormatter(fmt)
            fh.setLevel(logging.DEBUG)
            logger.addHandler(fh)
        except Exception:
            pass
        try:
            sh = logging.StreamHandler(sys.stderr)
            sh.setFormatter(fmt)
            sh.setLevel(logging.INFO)
            logger.addHandler(sh)
        except Exception:
            pass
    _LOGGER = logger
    logger.info(
        "logger initialized (platform=%s, exe=%s)",
        platform.system(),
        sys.executable,
    )
    return logger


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
    block_if_service_creation_command("runtime:windows_service_manager._run", cmd)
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
    log = _get_logger()
    if not is_windows():
        log.debug("list_matching_services: non-Windows, returning []")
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
    if proc.returncode != 0 or (proc.stderr or "").strip():
        log.warning(
            "list_matching_services: ps rc=%s stderr=%s",
            proc.returncode,
            (proc.stderr or "").strip()[:500],
        )
    if not out:
        log.info("list_matching_services: 0 services match Ayonix patterns")
        return []
    try:
        data = json.loads(out)
    except Exception as e:
        log.error(
            "list_matching_services: JSON parse failed (%s); raw=%r",
            e,
            out[:500],
        )
        return []
    if isinstance(data, dict):
        data = [data]
    data = data or []
    log.info("list_matching_services: found %d service(s)", len(data))
    for svc in data:
        log.debug(
            "  svc Name=%r DisplayName=%r State=%r StartMode=%r PID=%r Path=%r",
            svc.get("Name"),
            svc.get("DisplayName"),
            svc.get("State"),
            svc.get("StartMode"),
            svc.get("ProcessId"),
            svc.get("PathName"),
        )
    return data


def list_gateway_processes() -> List[Dict[str, Any]]:
    """Return all running processes whose name matches a known gateway exe."""
    log = _get_logger()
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
        log.debug("list_gateway_processes: no matching processes")
        return []
    try:
        data = json.loads(out)
    except Exception as e:
        log.error("list_gateway_processes: JSON parse failed (%s)", e)
        return []
    if isinstance(data, dict):
        data = [data]
    data = data or []
    log.info("list_gateway_processes: %d process(es)", len(data))
    for p in data:
        log.debug("  proc Id=%r Name=%r Path=%r", p.get("Id"), p.get("ProcessName"), p.get("Path"))
    return data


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
    log = _get_logger()
    log.info("cleanup_duplicate_services: BEGIN")
    summary: Dict[str, Any] = {
        "deleted_services": [],
        "killed_processes": [],
        "removed_tasks": [],
        "errors": [],
    }
    if not is_windows():
        summary["errors"].append("Not running on Windows; skipped.")
        log.info("cleanup_duplicate_services: non-Windows, skipped")
        return summary

    services = list_matching_services()
    duplicates = [
        s for s in services
        if (s.get("Name") or "").strip()
        and (s.get("Name") or "").strip() != CANONICAL_SERVICE_NAME
    ]
    log.info(
        "cleanup_duplicate_services: %d total, %d duplicate(s) to remove",
        len(services),
        len(duplicates),
    )
    for svc in services:
        name = (svc.get("Name") or "").strip()
        if not name or name == CANONICAL_SERVICE_NAME:
            if name == CANONICAL_SERVICE_NAME:
                log.debug("cleanup_duplicate_services: preserving canonical %r", name)
            continue
        log.warning(
            "cleanup_duplicate_services: removing duplicate name=%r display=%r path=%r",
            name,
            svc.get("DisplayName"),
            svc.get("PathName"),
        )
        try:
            sp = _run(["sc.exe", "stop", name], timeout=15)
            log.debug(
                "  sc stop %s: rc=%s stdout=%s stderr=%s",
                name, sp.returncode,
                (sp.stdout or "").strip()[:200],
                (sp.stderr or "").strip()[:200],
            )
        except Exception as e:
            log.exception("  sc stop %s failed: %s", name, e)
            summary["errors"].append(f"stop {name}: {e}")
        time.sleep(0.5)
        try:
            proc = _run(["sc.exe", "delete", name], timeout=15)
            log.debug(
                "  sc delete %s: rc=%s stderr=%s",
                name, proc.returncode, (proc.stderr or "").strip()[:200],
            )
            if proc.returncode == 0:
                summary["deleted_services"].append(name)
                log.info("  deleted service %r", name)
            else:
                summary["errors"].append(
                    f"delete {name}: rc={proc.returncode} {proc.stderr.strip()}"
                )
        except Exception as e:
            log.exception("  sc delete %s failed: %s", name, e)
            summary["errors"].append(f"delete {name}: {e}")

    summary["removed_tasks"] = remove_scheduled_tasks()
    summary["killed_processes"] = kill_orphan_processes()
    log.info(
        "cleanup_duplicate_services: END deleted=%d killed=%d tasks=%d errors=%d",
        len(summary["deleted_services"]),
        len(summary["killed_processes"]),
        len(summary["removed_tasks"]),
        len(summary["errors"]),
    )
    if summary["errors"]:
        for err in summary["errors"]:
            log.error("  cleanup error: %s", err)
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


def mark_singleton_acquired(handle: Any) -> None:
    """Record a mutex acquired by the executable entry point before imports."""
    global _SINGLETON_HANDLE
    if handle is not None:
        _SINGLETON_HANDLE = handle
        _get_logger().info(
            "acquire_singleton_mutex: pre-acquired at executable entry point pid=%d mutex=%s",
            os.getpid(),
            SINGLETON_MUTEX_NAME,
        )


def acquire_singleton_mutex() -> bool:
    """
    Acquire the global gateway singleton mutex.
    Returns True if acquired (we're the only instance), False otherwise.
    On non-Windows, always returns True.
    """
    global _SINGLETON_HANDLE
    log = _get_logger()
    caller = sys.argv[0] if sys.argv else "?"
    log.info(
        "acquire_singleton_mutex: attempt pid=%d caller=%r argv=%r",
        os.getpid(), caller, sys.argv,
    )
    if not is_windows():
        log.info("acquire_singleton_mutex: non-Windows, granting True")
        return True
    if _SINGLETON_HANDLE is not None:
        log.info("acquire_singleton_mutex: already held in-process, re-granting True")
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
        log.info(
            "acquire_singleton_mutex: CreateMutexW handle=%r last_err=%d (mutex=%s)",
            handle, last_err, SINGLETON_MUTEX_NAME,
        )
        if not handle:
            log.error(
                "acquire_singleton_mutex: CreateMutexW returned NULL handle (err=%d) — failing closed",
                last_err,
            )
            return False
        if last_err == ERROR_ALREADY_EXISTS:
            log.warning(
                "acquire_singleton_mutex: ERROR_ALREADY_EXISTS — another instance owns the mutex (pid=%d)",
                os.getpid(),
            )
            kernel32.CloseHandle(handle)
            return False
        _SINGLETON_HANDLE = handle
        log.info("acquire_singleton_mutex: ACQUIRED by pid=%d", os.getpid())
        return True
    except Exception as e:
        log.exception("acquire_singleton_mutex: ctypes failure (%s) — failing closed", e)
        return False
