"""
In-app updater for Ayonix Camera Gateway.

Flow:
  1. GET <cloud_api_base>/gateway-releases/latest  → manifest with download URLs + sha256.
  2. Compare versions; if newer is available, download installer to a temp file.
  3. Verify SHA256.
  4. Launch installer silently (Windows: Inno Setup /VERYSILENT). The service exits
     during the upgrade and is restarted by the installer; pairing config in
     ~/.ayonix-gateway/ is preserved.

macOS (.dmg) and Linux (.tar.gz) are returned to the caller for manual install,
because silent install of those formats requires elevated privileges and a
different mechanism per distro.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict

import httpx

logger = logging.getLogger("ayonix.updater")


def _version_tuple(v: str) -> tuple:
    parts = []
    for p in (v or "0").lstrip("v").split("."):
        try:
            parts.append(int("".join(ch for ch in p if ch.isdigit()) or "0"))
        except Exception:
            parts.append(0)
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts[:3])


def _platform_key() -> str:
    if sys.platform == "win32":
        return "windows"
    if sys.platform == "darwin":
        return "macos"
    return "linux"


async def check_for_update(current_version: str, cloud_api_base: str | None) -> Dict[str, Any]:
    if not cloud_api_base:
        raise RuntimeError("Gateway is not configured with a cloud API base")
    url = f"{cloud_api_base.rstrip('/')}/gateway-releases/latest"
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(url)
        resp.raise_for_status()
        data = resp.json()

    latest = data.get("version") or ""
    artifacts = data.get("artifacts") or {}
    plat = _platform_key()
    art = artifacts.get(plat) or {}
    update_available = bool(latest) and _version_tuple(latest) > _version_tuple(current_version)
    return {
        "current": current_version,
        "latest": latest or None,
        "update_available": update_available,
        "platform": plat,
        "release_notes_url": data.get("releaseNotesUrl"),
        "artifact": {
            "url": art.get("url") or "",
            "sha256": art.get("sha256") or "",
            "filename": art.get("filename") or "",
        },
    }


async def _download(url: str, dest: Path) -> None:
    async with httpx.AsyncClient(timeout=None, follow_redirects=True) as client:
        async with client.stream("GET", url) as resp:
            resp.raise_for_status()
            with open(dest, "wb") as f:
                async for chunk in resp.aiter_bytes(chunk_size=1024 * 256):
                    f.write(chunk)


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 256), b""):
            h.update(chunk)
    return h.hexdigest()


async def download_and_launch(info: Dict[str, Any], config_dir: Path) -> Dict[str, Any]:
    art = info.get("artifact") or {}
    url = art.get("url")
    if not url:
        raise RuntimeError(f"No download URL for platform {info.get('platform')}")

    downloads_dir = config_dir / "updates"
    downloads_dir.mkdir(parents=True, exist_ok=True)
    filename = art.get("filename") or url.rsplit("/", 1)[-1]
    target = downloads_dir / filename

    logger.info(f"Downloading update {info.get('latest')} → {target}")
    await _download(url, target)

    expected_sha = (art.get("sha256") or "").lower().strip()
    if expected_sha:
        actual = _sha256(target).lower()
        if actual != expected_sha:
            try:
                target.unlink(missing_ok=True)
            except Exception:
                pass
            raise RuntimeError(f"SHA256 mismatch (expected {expected_sha}, got {actual})")

    plat = info.get("platform")
    if plat == "windows":
        # Run Inno Setup silently. /CLOSEAPPLICATIONS /RESTARTAPPLICATIONS lets the
        # installer stop the running service and restart it after upgrade.
        args = [
            str(target),
            "/VERYSILENT",
            "/SUPPRESSMSGBOXES",
            "/NORESTART",
            "/CLOSEAPPLICATIONS",
            "/RESTARTAPPLICATIONS",
            "/NOCANCEL",
        ]
        logger.info(f"Launching Windows installer: {' '.join(args)}")
        # DETACHED_PROCESS = 0x00000008, CREATE_NEW_PROCESS_GROUP = 0x00000200
        creationflags = 0x00000008 | 0x00000200
        subprocess.Popen(
            args,
            close_fds=True,
            creationflags=creationflags,
        )
        return {
            "status": "launched",
            "installer": str(target),
            "version": info.get("latest"),
            "message": "Installer launched. The service will restart automatically when finished.",
        }

    # macOS / Linux: report the path so the user can run it.
    return {
        "status": "downloaded",
        "installer": str(target),
        "version": info.get("latest"),
        "message": (
            "Installer downloaded. Open the file to complete the update — silent install "
            "is not supported on this platform."
        ),
    }