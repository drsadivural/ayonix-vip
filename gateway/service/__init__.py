"""Ayonix Gateway service package.

Explicitly import submodules so that PyInstaller bundles them as package
attributes. Without these imports, ``from . import onvif_handler`` inside
``service.main`` can fail in the frozen build with::

    ImportError: cannot import name 'onvif_handler' from 'service'

because the submodule was archived but never bound to the package object.
"""

from . import config  # noqa: F401
from . import install_logging  # noqa: F401
from . import cloud_client  # noqa: F401
from . import camera_registry  # noqa: F401
from . import onvif_handler  # noqa: F401
from . import rtsp_handler  # noqa: F401
from . import service_creation_guard  # noqa: F401
from . import windows_service_manager  # noqa: F401
