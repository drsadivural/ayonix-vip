"""Ayonix Gateway service package.

Submodules are imported lazily via ``__getattr__`` so that simply importing
``service`` (e.g. from ``service_entry.py``) does NOT pull in heavy
dependencies such as ``onvif``, ``zeep`` and ``wsdiscovery``. Those imports
can take many seconds inside a PyInstaller-frozen process and cause the
Windows Service Control Manager to time out the ``StartService`` call with
error 1053 ("service did not respond to start request in a timely fashion").

Heavy submodules are still resolvable via ``from service import X`` and via
``from . import X`` from inside the package, because Python's import machinery
falls back to ``__getattr__`` on the package when the attribute lookup misses.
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
