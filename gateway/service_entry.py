"""
PyInstaller entry point for the Ayonix Gateway Service.

We can't point PyInstaller directly at `service/main.py` because that module
uses relative imports (`from .config import ...`), which fail when the file is
executed as `__main__`. This wrapper imports the package properly.
"""

import sys
import traceback
from pathlib import Path


def _crash_log(exc: BaseException) -> None:
    try:
        config_dir = Path.home() / ".ayonix-gateway"
        config_dir.mkdir(parents=True, exist_ok=True)
        with open(config_dir / "service-crash.log", "a", encoding="utf-8") as f:
            import time
            f.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {exc}\n{traceback.format_exc()}\n")
    except Exception:
        pass


# ── Singleton lock ───────────────────────────────────────────
# Prevents multiple AyonixGatewayService.exe processes from running
# simultaneously (which would cause port 17610 contention and the
# duplicate "Ayonix Camera Gateway" entries seen in services.msc).
_SINGLETON_HANDLE = None  # keep mutex alive for process lifetime


def _acquire_singleton() -> bool:
    """Acquire a global named mutex. Returns False if another instance holds it."""
    global _SINGLETON_HANDLE
    if sys.platform != "win32":
        return True
    try:
        import ctypes
        from ctypes import wintypes
        ERROR_ALREADY_EXISTS = 183
        kernel32 = ctypes.windll.kernel32
        kernel32.CreateMutexW.restype = wintypes.HANDLE
        kernel32.CreateMutexW.argtypes = [wintypes.LPCVOID, wintypes.BOOL, wintypes.LPCWSTR]
        # Global\ prefix → visible across all sessions (services + user).
        handle = kernel32.CreateMutexW(None, False, "Global\\AyonixCameraGatewayLock")
        last_err = kernel32.GetLastError()
        if not handle:
            return True  # fail open — don't block startup on mutex creation failure
        if last_err == ERROR_ALREADY_EXISTS:
            kernel32.CloseHandle(handle)
            return False
        _SINGLETON_HANDLE = handle
        return True
    except Exception as e:
        _crash_log(e)
        return True  # fail open


if __name__ == "__main__":
    try:
        if not _acquire_singleton():
            # Another service instance is already running. Exit silently.
            sys.exit(0)
        from service.main import run
        run()
    except BaseException as e:
        _crash_log(e)
        # Re-raise so non-frozen runs still surface the error
        raise