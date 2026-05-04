"""Ayonix Gateway service package.

Submodules are imported lazily so importing ``service`` from ``service_entry``
does not pull FastAPI, uvicorn, ONVIF, or networking code before the Windows
Service Control Manager has received startup status. The PyInstaller spec also
ships these modules as source-data fallbacks and CI runs a frozen import
self-test, so missing bundled modules fail during release instead of install.
"""

import importlib as _importlib

_LAZY_SUBMODULES = {
    "config",
    "install_logging",
    "cloud_client",
    "camera_registry",
    "onvif_handler",
    "rtsp_handler",
    "service_creation_guard",
    "windows_service_manager",
    "main",
}


def __getattr__(name):  # PEP 562
    if name in _LAZY_SUBMODULES:
        mod = _importlib.import_module(f"{__name__}.{name}")
        globals()[name] = mod
        return mod
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
