# -*- mode: python ; coding: utf-8 -*-
"""
PyInstaller spec for Ayonix Gateway Service (FastAPI + uvicorn).
Produces: AyonixGatewayService.exe (Windows) or AyonixGatewayService (macOS/Linux)
"""

import os
import sys
from PyInstaller.utils.hooks import collect_submodules, collect_data_files

block_cipher = None
gateway_root = os.path.abspath(os.path.join(SPECPATH, '..', '..'))
service_mutex_hook = os.path.join(gateway_root, 'packaging', 'pyinstaller', 'runtime_hook_service_singleton.py')
service_version_file = os.environ.get('AYONIX_VERSION_FILE_SERVICE') if sys.platform == 'win32' else None
if service_version_file and not os.path.isabs(service_version_file):
    service_version_file = os.path.join(gateway_root, service_version_file)

_win_hidden = [
    'win32timezone',
    'win32serviceutil',
    'win32service',
    'win32event',
    'servicemanager',
    'pywintypes',
] if sys.platform == 'win32' else []

# Force-collect every submodule of the local `service` package. This is kept as
# a belt-and-suspenders guard so future package import refactors cannot silently
# drop critical modules from the frozen executable.
if gateway_root not in sys.path:
    sys.path.insert(0, gateway_root)
_service_submodules = collect_submodules('service')
_required_service_submodules = [
    'service.config',
    'service.install_logging',
    'service.cloud_client',
    'service.camera_registry',
    'service.onvif_handler',
    'service.rtsp_handler',
    'service.service_creation_guard',
    'service.windows_service_manager',
    'service.tls',
    'service.pairing',
    'service.cli',
    'service.main',
]
_missing_service_submodules = sorted(set(_required_service_submodules) - set(_service_submodules))
if _missing_service_submodules:
    raise RuntimeError(
        'PyInstaller service bundle is missing required service submodules: '
        + ', '.join(_missing_service_submodules)
    )
_service_source_datas = [
    (
        os.path.join(gateway_root, 'service', module_name.rsplit('.', 1)[-1] + '.py'),
        'service',
    )
    for module_name in _required_service_submodules
    if module_name != 'service' and os.path.exists(os.path.join(gateway_root, 'service', module_name.rsplit('.', 1)[-1] + '.py'))
]

# Bundle ONVIF/zeep WSDL + XSD data files. Without these the frozen
# executable raises "No such file: ...\\wsdl\\devicemgmt.wsdl" when calling
# create_media_service / GetProfiles.
_onvif_datas = []


def _append_data_tree(_source_dir, _target_dir):
    for _root, _dirs, _files in os.walk(_source_dir):
        _rel = os.path.relpath(_root, _source_dir)
        _target = _target_dir if _rel == '.' else os.path.join(_target_dir, _rel)
        for _f in _files:
            _onvif_datas.append((os.path.join(_root, _f), _target))


for _pkg in ('onvif', 'wsdiscovery', 'zeep'):
    try:
        # Collect ALL data files (wsdl, xsd, xml, etc.) — onvif-zeep ships its
        # WSDL/XSD tree under onvif/wsdl/. Using an `includes` glob filter has
        # historically dropped these on some PyInstaller versions, so collect
        # everything for these packages.
        _onvif_datas += collect_data_files(_pkg)
    except Exception:
        pass

# Belt-and-suspenders: explicitly add the ONVIF WSDL directory. onvif-zeep
# installs WSDLs as package *data_files* beside the onvif package
# (Lib/site-packages/wsdl on Windows), not inside onvif/wsdl, so PyInstaller's
# collect_data_files('onvif') does not reliably include them.
try:
    import onvif as _onvif_mod
    _onvif_pkg_dir = os.path.dirname(_onvif_mod.__file__)
    _candidate_wsdl_dirs = [
        os.path.join(_onvif_pkg_dir, 'wsdl'),
        os.path.abspath(os.path.join(_onvif_pkg_dir, '..', 'wsdl')),
    ]
    for _wsdl_dir in _candidate_wsdl_dirs:
        if os.path.isdir(_wsdl_dir):
            _append_data_tree(_wsdl_dir, 'wsdl')
            _append_data_tree(_wsdl_dir, os.path.join('onvif', 'wsdl'))
except Exception:
    pass

# Bundle the built React Web UI (gateway/ui/dist) under "ui/" so the frozen
# service can serve http://127.0.0.1:17610 with the management console. The
# CI release pipeline runs `npm --prefix gateway/ui ci && npm run build`
# before invoking PyInstaller; if that step is skipped this glob is empty
# and the service falls back to a small landing page.
_ui_datas = []
_ui_dist = os.path.join(gateway_root, 'ui', 'dist')
if os.path.isdir(_ui_dist):
    for _root, _dirs, _files in os.walk(_ui_dist):
        _rel = os.path.relpath(_root, _ui_dist)
        target = 'ui' if _rel == '.' else os.path.join('ui', _rel)
        for _f in _files:
            _ui_datas.append((os.path.join(_root, _f), target))

a = Analysis(
    [os.path.join(gateway_root, 'service_entry.py')],
    pathex=[gateway_root],
    binaries=[],
    datas=_service_source_datas + _onvif_datas + _ui_datas,
    hiddenimports=[
        'uvicorn.logging',
        'uvicorn.loops',
        'uvicorn.loops.auto',
        'uvicorn.loops.asyncio',
        'uvicorn.protocols',
        'uvicorn.protocols.http',
        'uvicorn.protocols.http.auto',
        'uvicorn.protocols.http.h11_impl',
        'uvicorn.protocols.websockets',
        'uvicorn.protocols.websockets.auto',
        'uvicorn.protocols.websockets.wsproto_impl',
        'uvicorn.lifespan',
        'uvicorn.lifespan.on',
        'fastapi',
        'pydantic',
        'pydantic.deprecated.decorator',
        'anyio',
        'anyio._backends._asyncio',
        'h11',
        'starlette',
        'starlette.routing',
        'email_validator',
        'wsdiscovery',
        'onvif',
        'zeep',
        'httpx',
        'cryptography',
        'cryptography.hazmat.primitives.asymmetric.rsa',
        'cryptography.hazmat.primitives.serialization',
        'cryptography.hazmat.primitives.hashes',
        'cryptography.x509',
        'cryptography.x509.oid',
        'service',
        'build_info',
        # Cloud relay control/ingest WebSocket client. Without these explicit
        # entries PyInstaller has historically dropped the `websockets` package
        # from the frozen exe, leaving the relay control loop silently dead
        # (gateway shows ONLINE via heartbeat polling, but relay_connected_at
        # stays NULL and no STREAM_START ever reaches the gateway).
        'websockets',
        'websockets.client',
        'websockets.legacy',
        'websockets.legacy.client',
        'websockets.exceptions',
        'websockets.uri',
        'service.relay',
        'service.relay.control_ws',
        'service.relay.ingest_ws',
        'service.streaming',
        'service.streaming.ffmpeg_worker',
        'service.streaming.mjpeg_router',
        'service.streaming.stream_manager',
    ] + _required_service_submodules + _service_submodules + _win_hidden,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[service_mutex_hook],
    excludes=['tkinter'],  # service doesn't need tkinter
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.zipfiles,
    a.datas,
    [],
    name='AyonixGatewayService',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=False,  # no console window
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=os.path.join(gateway_root, 'packaging', 'assets', 'icon.ico') if os.path.exists(os.path.join(gateway_root, 'packaging', 'assets', 'icon.ico')) else None,
    version=service_version_file,
)
