"""Ayonix Gateway service package.

Submodules are imported lazily so importing ``service`` from ``service_entry``
does not pull FastAPI, uvicorn, ONVIF, or networking code before the Windows
Service Control Manager has received startup status. The PyInstaller spec also
ships these modules as source-data fallbacks and CI runs a frozen import
self-test, so missing bundled modules fail during release instead of install.
"""

import importlib as _importlib
import importlib.util as _importlib_util
import sys as _sys
from pathlib import Path as _Path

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

# --- PyInstaller static-analysis anchor ---------------------------------
# The lazy ``__getattr__`` below keeps SCM startup fast in normal Python, but
# PyInstaller's modulegraph cannot see those imports, so onefile builds were
# shipping a PYZ archive missing ``service.onvif_handler`` and friends. We add
# an explicit, unconditional import block here that is guarded so it only runs
# inside the frozen executable. This guarantees every submodule is statically
# discoverable by PyInstaller while preserving lazy behavior in dev/source
# checkouts (where Windows SCM startup latency matters).
if getattr(_sys, "frozen", False):  # pragma: no cover - frozen-only branch
    from . import config  # noqa: F401
    from . import install_logging  # noqa: F401
    from . import cloud_client  # noqa: F401
    from . import camera_registry  # noqa: F401
    from . import onvif_handler  # noqa: F401
    from . import rtsp_handler  # noqa: F401
    from . import service_creation_guard  # noqa: F401
    from . import windows_service_manager  # noqa: F401
    from . import main  # noqa: F401


def __getattr__(name):  # PEP 562
    if name in _LAZY_SUBMODULES:
        fq_name = f"{__name__}.{name}"
        try:
            mod = _importlib.import_module(fq_name)
        except ModuleNotFoundError as exc:
            if exc.name != fq_name:
                raise
            mod = _load_frozen_source_fallback(name, fq_name)
        globals()[name] = mod
        return mod
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def _load_frozen_source_fallback(name: str, fq_name: str):
    """Load a service submodule from onefile-extracted source data.

    This is a last-resort guard for PyInstaller onefile builds. If the static
    analyzer ever omits ``service.<name>`` from the PYZ archive, the spec also
    ships ``gateway/service/<name>.py`` as data under ``sys._MEIPASS/service``;
    loading it here prevents release builds from crashing at customer install.
    """
    mei = getattr(_sys, "_MEIPASS", None)
    if not mei:
        raise ModuleNotFoundError(f"No module named {fq_name!r}")
    source = _Path(mei) / "service" / f"{name}.py"
    if not source.exists():
        raise ModuleNotFoundError(f"No module named {fq_name!r}; fallback missing {source}")
    spec = _importlib_util.spec_from_file_location(fq_name, source)
    if spec is None or spec.loader is None:
        raise ModuleNotFoundError(f"No module named {fq_name!r}; cannot load fallback {source}")
    mod = _importlib_util.module_from_spec(spec)
    _sys.modules[fq_name] = mod
    spec.loader.exec_module(mod)
    return mod
