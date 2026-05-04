"""Ayonix Gateway service package.

Keep lightweight service submodules as real package attributes so imports like
``from . import onvif_handler`` work in normal Python and PyInstaller-frozen
builds. Only ``service.main`` stays lazy: importing it pulls in FastAPI/uvicorn
and performs runtime startup checks, so ``service_entry.py`` imports it only
after reporting service status to the Windows Service Control Manager.
"""

import importlib as _importlib

# These imports are intentionally executed. Earlier dead-code import hints were
# not reliable enough for PyInstaller and allowed ``service.onvif_handler`` to
# be omitted from the frozen EXE. These modules are lightweight at import time:
# ONVIF/zeep/wsdiscovery and FFmpeg work are imported/launched lazily inside the
# handler functions, not while importing this package.
from . import camera_registry  # noqa: F401,E402
from . import cloud_client  # noqa: F401,E402
from . import config  # noqa: F401,E402
from . import install_logging  # noqa: F401,E402
from . import onvif_handler  # noqa: F401,E402
from . import rtsp_handler  # noqa: F401,E402
from . import service_creation_guard  # noqa: F401,E402
from . import windows_service_manager  # noqa: F401,E402

_LAZY_SUBMODULES = {"main"}


def __getattr__(name):  # PEP 562
    if name in _LAZY_SUBMODULES:
        mod = _importlib.import_module(f"{__name__}.{name}")
        globals()[name] = mod
        return mod
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
