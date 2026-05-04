"""
Install-directory trace logging for AyonixGatewayService.

Writes a verbose, rotating DEBUG log to:
    <InstallDir>/logs/AyonixGatewayService.log

- Rotation: 10 MB x 10 files
- Captures root logger + uvicorn/fastapi/asyncio + uncaught exceptions
  (sys.excepthook, threading.excepthook) + native crashes (faulthandler)
- Idempotent: safe to call from multiple entry points
- Fail-soft: never raises; if the install dir is not writable, returns None
"""

from __future__ import annotations

import faulthandler
import logging
import logging.handlers
import os
import platform
import sys
import threading
import time
import traceback
from pathlib import Path
from typing import Optional

_HANDLER_MARKER = "_ayonix_install_trace"
_FAULT_FILE = None  # keep reference so faulthandler keeps writing


class _NullStream:
    """Minimal file-like stub for sys.stdout/stderr when running as a Windows
    service (pythonservice / pyinstaller --windowed). Without this, libraries
    like uvicorn's DefaultFormatter call ``sys.stdout.isatty()`` and crash with
    ``AttributeError: 'NoneType' object has no attribute 'isatty'``.
    """

    encoding = "utf-8"
    errors = "replace"

    def write(self, _data):  # noqa: D401
        return 0

    def flush(self):
        return None

    def isatty(self):
        return False

    def fileno(self):  # uvicorn/colorama sometimes ask
        raise OSError("no fileno for null stream")

    def close(self):
        return None

    def writable(self):
        return True

    def readable(self):
        return False


def _ensure_std_streams() -> None:
    """Replace ``None`` stdout/stderr with a no-op stream.

    Frozen Windows services have no console, so ``sys.stdout`` and
    ``sys.stderr`` are ``None``. Many third-party libraries (uvicorn, click,
    colorama, tqdm) assume these are real streams and crash on attribute
    access. We install a benign stub before any such library runs.
    """
    try:
        if getattr(sys, "stdout", None) is None:
            sys.stdout = _NullStream()  # type: ignore[assignment]
        if getattr(sys, "stderr", None) is None:
            sys.stderr = _NullStream()  # type: ignore[assignment]
    except Exception:
        pass


def _resolve_install_dir() -> Path:
    """Best-effort install directory resolution.

    Frozen build  -> directory of the running executable (PyInstaller --onefile
                     or --onedir both put the EXE in the install dir).
    Source build  -> repo root (parents[2] of this file: gateway/service/<this>).
    """
    if getattr(sys, "frozen", False):
        try:
            return Path(sys.executable).resolve().parent
        except Exception:
            pass
    try:
        return Path(__file__).resolve().parents[2]
    except Exception:
        return Path.cwd()


def _already_attached(root: logging.Logger) -> bool:
    return any(getattr(h, _HANDLER_MARKER, False) for h in root.handlers)


def setup_install_dir_logging() -> Optional[Path]:
    """Attach a rotating DEBUG handler at <InstallDir>/logs/AyonixGatewayService.log.

    Returns the resolved log path, or None if logging could not be configured.
    Safe to call multiple times (idempotent).
    """
    # Must run before any third-party library touches sys.stdout/sys.stderr.
    _ensure_std_streams()

    root = logging.getLogger()
    if _already_attached(root):
        # Return existing path if we can find it.
        for h in root.handlers:
            if getattr(h, _HANDLER_MARKER, False) and isinstance(
                h, logging.handlers.RotatingFileHandler
            ):
                try:
                    return Path(h.baseFilename)
                except Exception:
                    return None
        return None

    install_dir = _resolve_install_dir()
    log_dir = install_dir / "logs"
    try:
        log_dir.mkdir(parents=True, exist_ok=True)
    except Exception:
        # Install dir not writable (unprivileged dev run, locked path, etc.).
        return None

    log_path = log_dir / "AyonixGatewayService.log"
    try:
        handler = logging.handlers.RotatingFileHandler(
            str(log_path),
            maxBytes=10 * 1024 * 1024,  # 10 MB
            backupCount=10,
            encoding="utf-8",
            delay=True,
        )
    except Exception:
        return None

    setattr(handler, _HANDLER_MARKER, True)
    handler.setLevel(logging.DEBUG)
    fmt = logging.Formatter(
        fmt=(
            "%(asctime)s.%(msecs)03d "
            "[PID %(process)d] [%(threadName)s] "
            "[%(name)s] %(levelname)s %(message)s"
        ),
        datefmt="%Y-%m-%dT%H:%M:%S",
    )
    handler.setFormatter(fmt)

    # Root logger captures everything that propagates.
    root.setLevel(logging.DEBUG)
    root.addHandler(handler)

    # Force-attach to loggers that are commonly configured with propagate=False
    # or their own handlers (uvicorn, fastapi).
    for name in (
        "ayonix",
        "ayonix.service",
        "uvicorn",
        "uvicorn.error",
        "uvicorn.access",
        "fastapi",
        "asyncio",
        "service",
        "service.main",
        "service.cloud_client",
        "service.onvif_handler",
        "service.rtsp_handler",
        "service.windows_service_manager",
    ):
        try:
            lg = logging.getLogger(name)
            lg.setLevel(logging.DEBUG)
            # Only attach if not already attached (avoid duplication when
            # propagate=True). We attach unconditionally for loggers that
            # disable propagation; the marker check above prevents duplicates.
            if not any(getattr(h, _HANDLER_MARKER, False) for h in lg.handlers):
                lg.addHandler(handler)
        except Exception:
            pass

    # ── Uncaught exception hooks ───────────────────────────────
    _install_excepthooks()

    # ── Native crash capture ───────────────────────────────────
    global _FAULT_FILE
    try:
        _FAULT_FILE = open(
            str(log_dir / "AyonixGatewayService.faulthandler.log"),
            "a",
            encoding="utf-8",
        )
        faulthandler.enable(file=_FAULT_FILE, all_threads=True)
    except Exception:
        pass

    # ── Startup banner ─────────────────────────────────────────
    logger = logging.getLogger("ayonix.service.install_logging")
    try:
        version = ""
        build_identity = "BUILD_IDENTITY unavailable=true"
        try:
            from .config import VERSION as _v  # type: ignore
            version = _v
        except Exception:
            try:
                from service.config import VERSION as _v  # type: ignore
                version = _v
            except Exception:
                version = "unknown"
        try:
            from build_info import identity_line  # type: ignore
            build_identity = identity_line("AyonixGatewayService")
        except Exception:
            pass

        logger.info("=" * 78)
        logger.info(build_identity)
        logger.info(
            "AyonixGatewayService trace started "
            f"version={version} pid={os.getpid()} frozen={getattr(sys, 'frozen', False)}"
        )
        logger.info(f"Executable : {sys.executable}")
        logger.info(f"Argv       : {sys.argv}")
        logger.info(f"Cwd        : {os.getcwd()}")
        logger.info(f"Install dir: {install_dir}")
        logger.info(f"Log path   : {log_path}")
        logger.info(
            f"Platform   : {platform.system()} {platform.release()} "
            f"({platform.version()}) {platform.machine()}"
        )
        logger.info(
            f"Python     : {sys.version.replace(chr(10), ' ')}"
        )
        logger.info(f"Started at : {time.strftime('%Y-%m-%dT%H:%M:%S%z')}")
        logger.info("=" * 78)
    except Exception:
        pass

    return log_path


def _install_excepthooks() -> None:
    logger = logging.getLogger("ayonix.service.uncaught")

    prev_excepthook = sys.excepthook

    def _hook(exc_type, exc_value, exc_tb):
        try:
            logger.critical(
                "Uncaught exception:\n%s",
                "".join(traceback.format_exception(exc_type, exc_value, exc_tb)),
            )
        except Exception:
            pass
        try:
            prev_excepthook(exc_type, exc_value, exc_tb)
        except Exception:
            pass

    sys.excepthook = _hook

    # threading.excepthook (Python 3.8+)
    try:
        prev_thread_hook = threading.excepthook  # type: ignore[attr-defined]

        def _thread_hook(args):  # type: ignore[no-redef]
            try:
                logger.critical(
                    "Uncaught thread exception in %s:\n%s",
                    getattr(args.thread, "name", "?"),
                    "".join(
                        traceback.format_exception(
                            args.exc_type, args.exc_value, args.exc_traceback
                        )
                    ),
                )
            except Exception:
                pass
            try:
                prev_thread_hook(args)
            except Exception:
                pass

        threading.excepthook = _thread_hook  # type: ignore[attr-defined]
    except Exception:
        pass
