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
# Use the canonical Windows global mutex shared across SCM + user sessions.
# If another gateway instance already holds it, we MUST exit immediately
# without starting cameras, RTSP/FFmpeg, or the API server.
from service.windows_service_manager import (  # noqa: E402
    acquire_singleton_mutex,
    cleanup_duplicate_services,
    validate_service_name,
    SINGLETON_MUTEX_NAME,
)


def _log_singleton_block() -> None:
    try:
        config_dir = Path.home() / ".ayonix-gateway"
        config_dir.mkdir(parents=True, exist_ok=True)
        with open(config_dir / "gateway.log", "a", encoding="utf-8") as f:
            import time
            f.write(
                f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] "
                f"Another gateway instance is already running "
                f"(mutex={SINGLETON_MUTEX_NAME}); exiting without starting "
                f"cameras, RTSP, or API server.\n"
            )
    except Exception:
        pass


def _acquire_singleton() -> bool:
    """Acquire the canonical gateway mutex. Fail-closed on failure."""
    return acquire_singleton_mutex()


# ── Windows Service wrapper ──────────────────────────────────
# When the frozen EXE is launched by the Service Control Manager (no args
# beyond the SCM's own), we register a Windows Service that hosts the
# FastAPI app. When launched with explicit subcommands (install/remove/
# start/stop/console), we run the corresponding management action.
SERVICE_NAME = "AyonixCameraGateway"
SERVICE_DISPLAY = "Ayonix Camera Gateway"
SERVICE_DESCRIPTION = "Local agent that bridges ONVIF/RTSP cameras to the Ayonix cloud."

validate_service_name(SERVICE_NAME)


def _run_console():
    """Run the FastAPI service in the foreground (no SCM)."""
    if sys.platform == "win32":
        cleanup_duplicate_services()
    if not _acquire_singleton():
        _log_singleton_block()
        sys.exit(0)
    from service.main import run
    run()


def _run_as_windows_service():
    """Register the service class with the SCM and dispatch."""
    import servicemanager  # type: ignore
    import win32event  # type: ignore
    import win32service  # type: ignore
    import win32serviceutil  # type: ignore
    import threading

    class AyonixGatewayService(win32serviceutil.ServiceFramework):
        _svc_name_ = SERVICE_NAME
        _svc_display_name_ = SERVICE_DISPLAY
        _svc_description_ = SERVICE_DESCRIPTION

        def __init__(self, args):
            win32serviceutil.ServiceFramework.__init__(self, args)
            self.stop_event = win32event.CreateEvent(None, 0, 0, None)
            self._server = None

        def SvcStop(self):
            self.ReportServiceStatus(win32service.SERVICE_STOP_PENDING)
            win32event.SetEvent(self.stop_event)
            try:
                if self._server is not None:
                    self._server.should_exit = True
            except Exception:
                pass

        def SvcDoRun(self):
            servicemanager.LogMsg(
                servicemanager.EVENTLOG_INFORMATION_TYPE,
                servicemanager.PYS_SERVICE_STARTED,
                (self._svc_name_, ""),
            )
            try:
                cleanup_duplicate_services()
                if not _acquire_singleton():
                    _log_singleton_block()
                    try:
                        servicemanager.LogInfoMsg(
                            "Another Ayonix Camera Gateway instance is already "
                            "running; this service process will exit without "
                            "starting cameras, RTSP, or the API server."
                        )
                    except Exception:
                        pass
                    return
                # Run uvicorn in a worker thread so SvcStop can signal it.
                import uvicorn
                from service.main import app
                from service.config import SERVICE_HOST, SERVICE_PORT
                cfg = uvicorn.Config(
                    app,
                    host=SERVICE_HOST,
                    port=SERVICE_PORT,
                    log_level="info",
                    lifespan="on",
                )
                self._server = uvicorn.Server(cfg)
                t = threading.Thread(target=self._server.run, daemon=True)
                t.start()
                # Wait for stop signal
                win32event.WaitForSingleObject(self.stop_event, win32event.INFINITE)
                self._server.should_exit = True
                t.join(timeout=10)
            except BaseException as e:
                _crash_log(e)
                raise

    if len(sys.argv) == 1:
        # Invoked by SCM
        servicemanager.Initialize()
        servicemanager.PrepareToHostSingle(AyonixGatewayService)
        servicemanager.StartServiceCtrlDispatcher()
    else:
        # Runtime service creation is forbidden. The installer is the only
        # component allowed to create the canonical Windows Service via sc.exe.
        # Direct CLI install/update can create duplicate SCM entries across
        # versions, so fail closed for install-like commands.
        blocked = {"install", "update", "--startup", "--interactive"}
        args = {a.lower() for a in sys.argv[1:]}
        if args & blocked:
            raise RuntimeError(
                "Runtime Windows Service creation is disabled. "
                "Install AyonixCameraGateway only through the Windows installer."
            )
        win32serviceutil.HandleCommandLine(AyonixGatewayService)


if __name__ == "__main__":
    try:
        # `console` runs the FastAPI app in the foreground (used in dev or
        # if Windows Service registration fails). Everything else is handed
        # off to the Win32 service framework on Windows; on other OSes we
        # just run the foreground server.
        if len(sys.argv) > 1 and sys.argv[1].lower() == "console":
            _run_console()
        elif sys.platform == "win32":
            _run_as_windows_service()
        else:
            _run_console()
    except BaseException as e:
        _crash_log(e)
        # Re-raise so non-frozen runs still surface the error
        raise