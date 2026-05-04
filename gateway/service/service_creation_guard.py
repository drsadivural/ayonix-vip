"""
Runtime guard for Windows Service creation.

The installer is the only component allowed to create the canonical
Windows Service. Gateway runtime, tray, workers, ONVIF, RTSP, watchdogs,
and recovery paths must never register services.
"""

from __future__ import annotations

import asyncio
import logging
import os
import platform
import re
import subprocess
import traceback
from pathlib import Path
from typing import Any, Callable, Iterable


CANONICAL_SERVICE_NAME = "AyonixCameraGateway"
INSTALLER_MODE_ENV = "AYONIX_INSTALLER_MODE"
TRAY_PROCESS_NAME = "AyonixGatewayTray.exe"

_LOGGER = logging.getLogger("ayonix.service_creation_guard")
_PATCHED = False
_ORIGINALS: dict[str, Callable[..., Any]] = {}


def _append_guard_log(message: str) -> None:
    candidates = []
    if os.environ.get("PROGRAMDATA"):
        candidates.append(Path(os.environ["PROGRAMDATA"]) / "Ayonix" / "CameraGateway" / "logs")
    candidates.append(Path.home() / ".ayonix-gateway")
    candidates.append(Path(os.environ.get("TEMP", "/tmp")))
    for directory in candidates:
        try:
            directory.mkdir(parents=True, exist_ok=True)
            with open(directory / "service-creation-guard.log", "a", encoding="utf-8") as f:
                f.write(message + "\n")
            return
        except Exception:
            continue


def _command_text(cmd: Any) -> str:
    if cmd is None:
        return ""
    if isinstance(cmd, (list, tuple)):
        return " ".join(str(part) for part in cmd)
    return str(cmd)


def _extract_service_name(text: str) -> str:
    sc_match = re.search(r"\bsc(?:\.exe)?\s+(?:\\\\\S+\s+)?create\s+([^\s\"']+)", text, re.IGNORECASE)
    if sc_match:
        return sc_match.group(1).strip('"\'')
    ps_match = re.search(r"\bNew-Service\b[^\r\n;]*?-Name\s+['\"]?([^\s'\";]+)", text, re.IGNORECASE)
    if ps_match:
        return ps_match.group(1).strip('"\'')
    create_match = re.search(r"\b(?:CreateService|createService|installService|registerService)\b[^\r\n;]*?['\"]([^'\"]+)['\"]", text)
    if create_match:
        return create_match.group(1).strip()
    return "<unknown>"


def _is_installer_mode(context: str) -> bool:
    return (
        context.lower().startswith("installer")
        or os.environ.get(INSTALLER_MODE_ENV, "").strip().lower() in {"1", "true", "yes"}
    )


def _is_running_as_windows_service() -> bool:
    if platform.system() != "Windows":
        return False
    try:
        current_pid = os.getpid()
        proc = subprocess.run(
            [
                "powershell.exe",
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                "$p=Get-CimInstance Win32_Process -Filter \"ProcessId=%d\";"
                "$pp=Get-CimInstance Win32_Process -Filter \"ProcessId=$($p.ParentProcessId)\";"
                "$pp.Name" % current_pid,
            ],
            capture_output=True,
            text=True,
            timeout=5,
            creationflags=0x08000000,
        )
        return (proc.stdout or "").strip().lower() == "services.exe"
    except Exception:
        return False


def assertServiceCreationAllowed(context: str, serviceName: str) -> None:
    """
    Fatal guard for every attempted Windows Service creation path.

    Allowed only for installer-mode creation of the canonical service, and
    never from a process already hosted by the Service Control Manager.
    Logs a stack trace for every attempt before allowing or rejecting it.
    """
    stack = "".join(traceback.format_stack(limit=30))
    log_message = (
        f"Windows Service creation attempt context={context!r} serviceName={serviceName!r} "
        f"installerMode={_is_installer_mode(context)} runningAsService={_is_running_as_windows_service()}\n{stack}"
    )
    _LOGGER.error(
        log_message,
    )
    _append_guard_log(log_message)
    if serviceName != CANONICAL_SERVICE_NAME:
        raise RuntimeError(
            f"Blocked Windows Service creation for '{serviceName}'. "
            f"Only '{CANONICAL_SERVICE_NAME}' is allowed."
        )
    if _is_running_as_windows_service():
        raise RuntimeError("Blocked Windows Service creation from a running gateway service process.")
    if not _is_installer_mode(context):
        raise RuntimeError(
            "Blocked Windows Service creation outside installer mode. "
            "Gateway runtime, tray, workers, watchdogs, ONVIF, and RTSP paths must not register services."
        )


def assert_service_creation_allowed(context: str, service_name: str) -> None:
    assertServiceCreationAllowed(context, service_name)


def _is_service_creation_command(text: str) -> bool:
    lower = text.lower()
    compact = re.sub(r"[\s_.-]+", "", lower)
    return bool(
        re.search(r"\bsc(?:\.exe)?\s+(?:\\\\\S+\s+)?create\b", text, re.IGNORECASE)
        or re.search(r"\bNew-Service\b", text, re.IGNORECASE)
        or "createservice" in compact
        or "installservice" in compact
        or "registerservice" in compact
        or "autoinstallservice" in compact
        or "ensureserviceinstalled" in compact
        or "nodewindows" in compact
        or "serviceinstall" in compact
        or "electronwindowsservice" in compact
        or "windowsservice" in compact and "install" in compact
        or "winsw" in compact and "install" in compact
        or "nssm" in compact and "install" in compact
    )


def _is_tray_launch_command(text: str) -> bool:
    compact = re.sub(r"[\s_.-]+", "", text.lower())
    return "ayonixgatewaytray" in compact


def _tray_process_exists() -> bool:
    if platform.system() != "Windows":
        return False
    try:
        result = _ORIGINALS.get("subprocess.run", subprocess.run)(
            ["tasklist.exe", "/FI", f"IMAGENAME eq {TRAY_PROCESS_NAME}", "/NH"],
            capture_output=True,
            text=True,
            timeout=5,
            creationflags=0x08000000,
        )
        return TRAY_PROCESS_NAME.lower() in (result.stdout or "").lower()
    except Exception:
        return True


def block_if_service_creation_command(context: str, cmd: Any) -> None:
    text = _command_text(cmd)
    if not text:
        return
    if _is_service_creation_command(text):
        assertServiceCreationAllowed(context, _extract_service_name(text))
    if _is_tray_launch_command(text) and not _is_installer_mode(context):
        tray_exists = _tray_process_exists()
        stack = "".join(traceback.format_stack(limit=30))
        message = (
            f"Blocked tray launch from runtime context={context!r} command={text!r} "
            f"trayProcessExists={tray_exists}. "
            "Windows Services must not launch AyonixGatewayTray.exe; tray is user desktop UI only.\n"
            f"{stack}"
        )
        _LOGGER.error(message)
        _append_guard_log(message)
        raise RuntimeError("Blocked runtime launch of AyonixGatewayTray.exe")


def _first_arg(args: Iterable[Any], kwargs: dict[str, Any]) -> Any:
    args = tuple(args)
    if args:
        return args[0]
    return kwargs.get("args")


def install_runtime_service_creation_guard() -> None:
    """Patch process-level subprocess helpers to fail closed on service creation."""
    global _PATCHED
    if _PATCHED:
        return
    _PATCHED = True

    _ORIGINALS["subprocess.run"] = subprocess.run
    _ORIGINALS["subprocess.Popen"] = subprocess.Popen
    _ORIGINALS["subprocess.call"] = subprocess.call
    _ORIGINALS["subprocess.check_call"] = subprocess.check_call
    _ORIGINALS["subprocess.check_output"] = subprocess.check_output
    _ORIGINALS["asyncio.create_subprocess_exec"] = asyncio.create_subprocess_exec
    _ORIGINALS["asyncio.create_subprocess_shell"] = asyncio.create_subprocess_shell

    def guarded_run(*args: Any, **kwargs: Any) -> subprocess.CompletedProcess:
        block_if_service_creation_command("runtime:subprocess.run", _first_arg(args, kwargs))
        return _ORIGINALS["subprocess.run"](*args, **kwargs)

    def guarded_popen(*args: Any, **kwargs: Any) -> subprocess.Popen:
        block_if_service_creation_command("runtime:subprocess.Popen", _first_arg(args, kwargs))
        return _ORIGINALS["subprocess.Popen"](*args, **kwargs)

    def guarded_call(*args: Any, **kwargs: Any) -> int:
        block_if_service_creation_command("runtime:subprocess.call", _first_arg(args, kwargs))
        return _ORIGINALS["subprocess.call"](*args, **kwargs)

    def guarded_check_call(*args: Any, **kwargs: Any) -> int:
        block_if_service_creation_command("runtime:subprocess.check_call", _first_arg(args, kwargs))
        return _ORIGINALS["subprocess.check_call"](*args, **kwargs)

    def guarded_check_output(*args: Any, **kwargs: Any) -> bytes:
        block_if_service_creation_command("runtime:subprocess.check_output", _first_arg(args, kwargs))
        return _ORIGINALS["subprocess.check_output"](*args, **kwargs)

    async def guarded_create_subprocess_exec(*args: Any, **kwargs: Any):
        block_if_service_creation_command("runtime:asyncio.create_subprocess_exec", list(args))
        return await _ORIGINALS["asyncio.create_subprocess_exec"](*args, **kwargs)

    async def guarded_create_subprocess_shell(cmd: Any, *args: Any, **kwargs: Any):
        block_if_service_creation_command("runtime:asyncio.create_subprocess_shell", cmd)
        return await _ORIGINALS["asyncio.create_subprocess_shell"](cmd, *args, **kwargs)

    subprocess.run = guarded_run  # type: ignore[assignment]
    subprocess.Popen = guarded_popen  # type: ignore[assignment]
    subprocess.call = guarded_call  # type: ignore[assignment]
    subprocess.check_call = guarded_check_call  # type: ignore[assignment]
    subprocess.check_output = guarded_check_output  # type: ignore[assignment]
    asyncio.create_subprocess_exec = guarded_create_subprocess_exec  # type: ignore[assignment]
    asyncio.create_subprocess_shell = guarded_create_subprocess_shell  # type: ignore[assignment]
    _LOGGER.warning("Runtime Windows Service creation guard installed")