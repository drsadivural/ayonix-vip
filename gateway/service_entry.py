"""
PyInstaller entry point for the Ayonix Gateway Service.

We can't point PyInstaller directly at `service/main.py` because that module
uses relative imports (`from .config import ...`), which fail when the file is
executed as `__main__`. This wrapper imports the package properly.
"""

import builtins
import ctypes
import os
import platform
import sys
import time
import traceback
from ctypes import wintypes
from pathlib import Path

try:
    from build_info import emit_version_if_requested, identity_line
    if emit_version_if_requested(sys.argv, "AyonixGatewayService"):
        sys.exit(0)
except SystemExit:
    raise
except Exception:
    def identity_line(executable: str = "AyonixGatewayService") -> str:
        return f"BUILD_IDENTITY executable={executable} unavailable=true"

# Command-line subcommands (`pair`, `status`, `unpair` — see service/cli.py).
# They must work while the service is running, so they are dispatched here,
# before the single-instance mutex below; the PyInstaller runtime hook
# (packaging/pyinstaller/runtime_hook_service_singleton.py) skips the mutex for
# the same set. Keep the two lists identical.
CLI_COMMANDS = ("pair", "status", "unpair", "engine")
if len(sys.argv) > 1 and sys.argv[1].lower() in CLI_COMMANDS:
    import logging as _cli_logging
    # Importing the service package logs start-up notices meant for the
    # service log; on a terminal they would read as problems with the command.
    _cli_logging.basicConfig(level=_cli_logging.ERROR)
    from service.cli import main as _cli_main
    sys.exit(_cli_main(sys.argv[1:]))

def _state_dir() -> Path:
    """The service's state directory; same rule as service.config.CONFIG_DIR."""
    override = os.environ.get("AYONIX_GATEWAY_HOME", "").strip()
    return Path(override) if override else Path.home() / ".ayonix-gateway"


SERVICE_MUTEX_NAME = "Global\\AyonixGatewayServiceSingleton"
_SERVICE_MUTEX_HANDLE = None


def _early_service_log(message: str) -> None:
    try:
        config_dir = _state_dir()
        config_dir.mkdir(parents=True, exist_ok=True)
        with open(config_dir / "gateway.log", "a", encoding="utf-8") as f:
            f.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {message}\n")
    except Exception:
        pass


def _acquire_process_singleton_first_line() -> bool:
    global _SERVICE_MUTEX_HANDLE
    if platform.system() != "Windows":
        return True
    pre_acquired = getattr(builtins, "_AYONIX_SERVICE_MUTEX_HANDLE", None)
    if pre_acquired is not None:
        _SERVICE_MUTEX_HANDLE = pre_acquired
        _early_service_log(f"service singleton pre-acquired at executable entry ({SERVICE_MUTEX_NAME})")
        return True
    try:
        kernel32 = ctypes.windll.kernel32
        kernel32.CreateMutexW.restype = wintypes.HANDLE
        kernel32.CreateMutexW.argtypes = [wintypes.LPCVOID, wintypes.BOOL, wintypes.LPCWSTR]
        kernel32.SetLastError(0)
        handle = kernel32.CreateMutexW(None, True, SERVICE_MUTEX_NAME)
        last_err = kernel32.GetLastError()
        if not handle:
            _early_service_log(f"duplicate instance blocked: service mutex create failed err={last_err}")
            return False
        if last_err == 183:
            kernel32.CloseHandle(handle)
            _early_service_log("duplicate instance blocked: AyonixCameraGateway singleton already exists")
            return False
        _SERVICE_MUTEX_HANDLE = handle
        _early_service_log(f"service singleton acquired at process entry pid={os.getpid()} mutex={SERVICE_MUTEX_NAME}")
        return True
    except Exception as exc:
        _early_service_log(f"duplicate instance blocked: service mutex failure {exc}")
        return False


if not _acquire_process_singleton_first_line():
    sys.exit(0)


# ── Install-directory trace logging (earliest safe point) ────
# Writes <InstallDir>\logs\AyonixGatewayService.log capturing everything.
try:
    from service.install_logging import setup_install_dir_logging  # noqa: E402
    _INSTALL_LOG_PATH = setup_install_dir_logging()
    if _INSTALL_LOG_PATH is not None:
        try:
            import logging as _logging
            _logging.getLogger("ayonix.service.build").info(identity_line("AyonixGatewayService"))
        except Exception:
            pass
        _early_service_log(f"install-dir trace logging enabled at {_INSTALL_LOG_PATH}")
    else:
        _early_service_log("install-dir trace logging unavailable (dir not writable)")
except Exception as _log_exc:
    _early_service_log(f"install-dir trace logging setup failed: {_log_exc}")
    _INSTALL_LOG_PATH = None


def _crash_log(exc: BaseException) -> None:
    try:
        config_dir = _state_dir()
        config_dir.mkdir(parents=True, exist_ok=True)
        with open(config_dir / "service-crash.log", "a", encoding="utf-8") as f:
            import time
            f.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {exc}\n{traceback.format_exc()}\n")
    except Exception:
        pass
    # Mirror the crash into the install-directory trace log via standard logging.
    try:
        import logging as _logging
        _logging.getLogger("ayonix.service.crash").critical(
            "Service crash: %s\n%s", exc, traceback.format_exc()
        )
    except Exception:
        pass


def _run_frozen_import_self_test() -> None:
    """Import the service modules that must exist in the frozen EXE."""
    submodules = [
        "config",
        "install_logging",
        "cloud_client",
        "camera_registry",
        "onvif_handler",
        "rtsp_handler",
        "service_creation_guard",
        "windows_service_manager",
    ]
    import service

    loaded = []
    for name in submodules:
        getattr(service, name)
        loaded.append(f"service.{name}")
    wsdl_dir = service.onvif_handler._get_onvif_wsdl_dir()
    if not wsdl_dir:
        raise RuntimeError("Frozen service is missing bundled ONVIF WSDL files")
    loaded.append(f"onvif.wsdl={wsdl_dir}")
    service.windows_service_manager.mark_singleton_acquired(_SERVICE_MUTEX_HANDLE)
    getattr(service, "main")
    loaded.append("service.main")
    _early_service_log("frozen import self-test passed: " + ", ".join(loaded))


if any(arg.lower() in {"--self-test-imports", "/self-test-imports"} for arg in sys.argv[1:]):
    try:
        _run_frozen_import_self_test()
        sys.exit(0)
    except BaseException as exc:
        _crash_log(exc)
        raise


# ── Singleton lock ───────────────────────────────────────────
# Use the canonical Windows global mutex shared across SCM + user sessions.
# If another gateway instance already holds it, we MUST exit immediately
# without starting cameras, RTSP/FFmpeg, or the API server.
from service.windows_service_manager import (  # noqa: E402
    cleanup_duplicate_services,
    mark_singleton_acquired,
    validate_service_name,
    SINGLETON_MUTEX_NAME,
)

mark_singleton_acquired(_SERVICE_MUTEX_HANDLE)


def _log_singleton_block() -> None:
    try:
        config_dir = _state_dir()
        config_dir.mkdir(parents=True, exist_ok=True)
        with open(config_dir / "gateway.log", "a", encoding="utf-8") as f:
            import time
            f.write(
                f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] "
                f"Duplicate gateway runtime blocked. "
                f"Another gateway instance is already running "
                f"(mutex={SINGLETON_MUTEX_NAME}); exiting without starting "
                f"cameras, RTSP, or API server.\n"
            )
    except Exception:
        pass


def _acquire_singleton() -> bool:
    """Acquire the canonical gateway mutex. Fail-closed on failure."""
    return True


# ── Windows Service runtime ──────────────────────────────────
# The Windows installer is the ONLY component allowed to create/register the
# SCM service. This executable only hosts the already-registered canonical
# service or runs in foreground console mode for development.
SERVICE_NAME = "AyonixCameraGateway"
SERVICE_DISPLAY = "Ayonix Camera Gateway"
SERVICE_DESCRIPTION = "Local agent that bridges ONVIF/RTSP cameras to the Ayonix cloud."

validate_service_name(SERVICE_NAME)


def _run_console():
    """Run the FastAPI service in the foreground (no SCM)."""
    if not _acquire_singleton():
        _log_singleton_block()
        sys.exit(0)
    if sys.platform == "win32":
        cleanup_duplicate_services()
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
            # Tell SCM immediately that we're alive and need time to start.
            # Heavy module imports (uvicorn, fastapi, onvif/zeep/wsdiscovery,
            # ffmpeg-related modules) can take well over 30 seconds inside a
            # PyInstaller-frozen process, and SCM will fail StartService with
            # error 1053 if we don't checkpoint within that window. We send a
            # 120s wait hint and re-checkpoint as we make progress.
            try:
                self.ReportServiceStatus(
                    win32service.SERVICE_START_PENDING,
                    waitHint=120000,
                )
            except Exception:
                pass
            servicemanager.LogMsg(
                servicemanager.EVENTLOG_INFORMATION_TYPE,
                servicemanager.PYS_SERVICE_STARTED,
                (self._svc_name_, ""),
            )
            try:
                import logging as _logging
                _logging.getLogger("ayonix.service.scm").info(
                    "SCM SvcDoRun start: service=%s pid=%s", self._svc_name_, os.getpid()
                )
            except Exception:
                pass
            try:
                if not _acquire_singleton():
                    _log_singleton_block()
                    try:
                        servicemanager.LogInfoMsg(
                            "Duplicate gateway runtime blocked. Another Ayonix Camera Gateway instance is already "
                            "running; this service process will exit without "
                            "starting cameras, RTSP, or the API server."
                        )
                    except Exception:
                        pass
                    return
                # Re-checkpoint before the heavy import phase.
                try:
                    self.ReportServiceStatus(
                        win32service.SERVICE_START_PENDING,
                        waitHint=120000,
                    )
                except Exception:
                    pass
                # Mark RUNNING BEFORE heavy imports so SCM stops counting down.
                # uvicorn binds to localhost only and ONVIF/RTSP workers spin
                # up lazily, so it is safe to advertise RUNNING here even
                # though the FastAPI app has not been imported yet.
                self.ReportServiceStatus(win32service.SERVICE_RUNNING)
                # Run uvicorn in a worker thread so SvcStop can signal it.
                import uvicorn
                from service.main import app
                from service.config import (
                    SERVICE_HOST,
                    SERVICE_PORT,
                    SERVICE_TLS_PORT,
                    SERVICE_TLS_ENABLED,
                )
                if SERVICE_TLS_ENABLED:
                    try:
                        from service.tls import ensure_self_signed_cert
                        _cert, _key = ensure_self_signed_cert()
                        tls_cfg = uvicorn.Config(
                            app,
                            host=SERVICE_HOST,
                            port=SERVICE_TLS_PORT,
                            log_level="info",
                            lifespan="on",
                            log_config=None,
                            ssl_certfile=str(_cert),
                            ssl_keyfile=str(_key),
                        )
                        tls_server = uvicorn.Server(tls_cfg)
                        tls_thread = threading.Thread(target=tls_server.run, daemon=True)
                        tls_thread.start()
                        try:
                            import logging as _logging
                            _logging.getLogger("ayonix.service.scm").info(
                                "SCM uvicorn HTTPS started host=%s port=%s",
                                SERVICE_HOST,
                                SERVICE_TLS_PORT,
                            )
                        except Exception:
                            pass
                    except Exception as _tls_exc:
                        try:
                            import logging as _logging
                            _logging.getLogger("ayonix.service.scm").error(
                                "SCM HTTPS listener failed to start: %s", _tls_exc
                            )
                        except Exception:
                            pass
                cfg = uvicorn.Config(
                    app,
                    host=SERVICE_HOST,
                    port=SERVICE_PORT,
                    log_level="info",
                    lifespan="on",
                    log_config=None,
                )
                self._server = uvicorn.Server(cfg)
                t = threading.Thread(target=self._server.run, daemon=True)
                t.start()
                try:
                    import logging as _logging
                    _logging.getLogger("ayonix.service.scm").info(
                        "SCM uvicorn started host=%s port=%s", SERVICE_HOST, SERVICE_PORT
                    )
                except Exception:
                    pass
                # Wait for stop signal
                win32event.WaitForSingleObject(self.stop_event, win32event.INFINITE)
                try:
                    import logging as _logging
                    _logging.getLogger("ayonix.service.scm").info("SCM SvcStop requested")
                except Exception:
                    pass
                self._server.should_exit = True
                t.join(timeout=10)
                try:
                    import logging as _logging
                    _logging.getLogger("ayonix.service.scm").info("SCM SvcStop completed")
                except Exception:
                    pass
            except BaseException as e:
                _crash_log(e)
                raise

    if len(sys.argv) == 1:
        # Invoked by SCM
        servicemanager.Initialize()
        servicemanager.PrepareToHostSingle(AyonixGatewayService)
        servicemanager.StartServiceCtrlDispatcher()
    else:
        raise RuntimeError(
            "Runtime Windows Service control/creation is disabled. "
            "Install, start, stop, and remove AyonixCameraGateway only through "
            "the Windows installer or Service Manager UI."
        )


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