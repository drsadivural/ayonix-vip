# -*- mode: python ; coding: utf-8 -*-
"""
PyInstaller spec for Ayonix Gateway Service (FastAPI + uvicorn).
Produces: AyonixGatewayService.exe (Windows) or AyonixGatewayService (macOS/Linux)
"""

import os
import sys

block_cipher = None
gateway_root = os.path.abspath(os.path.join(SPECPATH, '..', '..'))

a = Analysis(
    [os.path.join(gateway_root, 'service', 'main.py')],
    pathex=[gateway_root],
    binaries=[],
    datas=[],
    hiddenimports=[
        'uvicorn.logging',
        'uvicorn.loops',
        'uvicorn.loops.auto',
        'uvicorn.protocols',
        'uvicorn.protocols.http',
        'uvicorn.protocols.http.auto',
        'uvicorn.protocols.websockets',
        'uvicorn.protocols.websockets.auto',
        'uvicorn.lifespan',
        'uvicorn.lifespan.on',
        'wsdiscovery',
        'onvif',
        'zeep',
        'httpx',
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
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
)
