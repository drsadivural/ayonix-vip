"""PyInstaller runtime hook: fail closed before service application imports."""

import ctypes
import os
import sys
import time
from ctypes import wintypes
from pathlib import Path

MUTEX_NAME = "Global\\AyonixGatewayServiceSingleton"


def _log(message: str) -> None:
    try:
        log_dir = Path(os.environ.get("AYONIX_GATEWAY_HOME", "").strip() or Path.home() / ".ayonix-gateway")
        log_dir.mkdir(parents=True, exist_ok=True)
        with open(log_dir / "gateway.log", "a", encoding="utf-8") as f:
            f.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {message}\n")
    except Exception:
        pass


try:
    from build_info import emit_version_if_requested
    if emit_version_if_requested(sys.argv, "AyonixGatewayService"):
        sys.exit(0)
except SystemExit:
    raise
except Exception:
    pass


# `pair`, `status` and `unpair` are commands run alongside the service (by the
# setup wizard, or an administrator), not a second service instance: they skip
# the mutex. Same list as CLI_COMMANDS in service_entry.py, which runs them.
CLI_COMMANDS = ("pair", "status", "unpair", "engine")
_is_cli = len(sys.argv) > 1 and sys.argv[1].lower() in CLI_COMMANDS

if sys.platform == "win32" and not _is_cli:
    try:
        kernel32 = ctypes.windll.kernel32
        kernel32.CreateMutexW.restype = wintypes.HANDLE
        kernel32.CreateMutexW.argtypes = [wintypes.LPCVOID, wintypes.BOOL, wintypes.LPCWSTR]
        kernel32.SetLastError(0)
        handle = kernel32.CreateMutexW(None, True, MUTEX_NAME)
        err = kernel32.GetLastError()
        if not handle:
            _log(f"duplicate instance blocked: service mutex create failed err={err}")
            sys.exit(0)
        if err == 183:
            kernel32.CloseHandle(handle)
            _log("duplicate instance blocked: AyonixCameraGateway singleton already exists")
            sys.exit(0)
        import builtins
        builtins._AYONIX_SERVICE_MUTEX_HANDLE = handle
        _log(f"service singleton acquired at executable first hook pid={os.getpid()} mutex={MUTEX_NAME}")
    except Exception as exc:
        _log(f"duplicate instance blocked: service mutex failure {exc}")
        sys.exit(0)