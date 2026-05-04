# -*- mode: python ; coding: utf-8 -*-
"""
PyInstaller spec for Ayonix Gateway Tray UI.
Produces: AyonixGatewayTray.exe (Windows) or AyonixGatewayTray (macOS/Linux)
"""

import os
import sys

block_cipher = None
gateway_root = os.path.abspath(os.path.join(SPECPATH, '..', '..'))
tray_mutex_hook = os.path.join(gateway_root, 'packaging', 'pyinstaller', 'runtime_hook_tray_singleton.py')
tray_version_file = os.environ.get('AYONIX_VERSION_FILE_TRAY') if sys.platform == 'win32' else None
if tray_version_file and not os.path.isabs(tray_version_file):
    tray_version_file = os.path.join(gateway_root, tray_version_file)

a = Analysis(
    [os.path.join(gateway_root, 'tray', 'main.py')],
    pathex=[gateway_root],
    binaries=[],
    datas=[],
    hiddenimports=[
        'pystray',
        'pystray._win32' if sys.platform == 'win32' else 'pystray._darwin' if sys.platform == 'darwin' else 'pystray._xorg',
        'PIL',
        'httpx',
        'tkinter',
        'build_info',
        'service',
        'service.service_creation_guard',
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[tray_mutex_hook],
    excludes=[],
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
    name='AyonixGatewayTray',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=os.path.join(gateway_root, 'packaging', 'assets', 'icon.ico') if os.path.exists(os.path.join(gateway_root, 'packaging', 'assets', 'icon.ico')) else None,
    version=tray_version_file,
)
