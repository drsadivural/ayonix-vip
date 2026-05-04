"""Ayonix Gateway service package.

Submodules are still imported lazily via ``__getattr__``, but we ALSO
keep an explicit static import list below so that PyInstaller's static
analyzer can see them and bundle them into the frozen executable.

The lazy-import behaviour matters because importing ``service`` from
``service_entry.py`` must NOT eagerly pull in heavy dependencies such as
``onvif``, ``zeep`` and ``wsdiscovery``. Those imports can take many
seconds inside a PyInstaller-frozen process and cause the Windows Service
Control Manager to time out the ``StartService`` call with error 1053.
``service_entry.py`` now reports ``SERVICE_RUNNING`` BEFORE importing
``service.main``, so the heavy import phase no longer blocks SCM.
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


# ── Static import references for PyInstaller ────────────────────────────
# These imports are NEVER executed at runtime (the ``if False`` guard
# ensures the bytecode is dead code). Their sole purpose is to make
# PyInstaller's static analyzer aware of every submodule so it bundles
# them into the frozen ``AyonixGatewayService.exe``. Without these, the
# lazy ``__getattr__`` above hides the submodules from the analyzer and
# the frozen service crashes with ``ModuleNotFoundError`` at first use.
if False:  # pragma: no cover - PyInstaller hint only
    from . import config  # noqa: F401
    from . import install_logging  # noqa: F401
    from . import cloud_client  # noqa: F401
    from . import camera_registry  # noqa: F401
    from . import onvif_handler  # noqa: F401
    from . import rtsp_handler  # noqa: F401
    from . import service_creation_guard  # noqa: F401
    from . import windows_service_manager  # noqa: F401
    from . import main  # noqa: F401
