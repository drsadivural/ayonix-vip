"""Test bootstrap.

The real ``gateway.service`` package eagerly imports FastAPI, ONVIF, httpx,
ffmpeg helpers, etc. via its ``__init__.py``. For unit-testing the relay
control + ingest dispatch logic we replace those packages with lightweight
stubs *before* the real ``__init__`` is allowed to run, so we can import the
relay submodules in isolation.
"""
from __future__ import annotations

import asyncio
import sys
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

GATEWAY_DIR = ROOT / "gateway"
SERVICE_DIR = GATEWAY_DIR / "service"
RELAY_DIR = SERVICE_DIR / "relay"


def _make_pkg(name: str, path: Path) -> types.ModuleType:
    mod = types.ModuleType(name)
    mod.__path__ = [str(path)]  # mark as a package
    sys.modules[name] = mod
    return mod


# Replace the real packages with bare stubs so submodule imports still work
# (Python honours __path__) but the heavy __init__.py side effects are skipped.
_make_pkg("gateway", GATEWAY_DIR)
service_pkg = _make_pkg("gateway.service", SERVICE_DIR)
_make_pkg("gateway.service.relay", RELAY_DIR)


# ---- streaming stub (real one boots FFmpeg + FastAPI router) -------------
streaming_pkg = types.ModuleType("gateway.service.streaming")
streaming_pkg.__path__ = [str(SERVICE_DIR / "streaming")]


class _FakeWorker:
    def __init__(self) -> None:
        self.frame_event = asyncio.Event()
        self.last_frame_at = 0.0
        self.latest_frame = b""


async def _fake_get_or_create(camera_id, rtsp_url, *, quality="sub"):
    return _FakeWorker()


async def _fake_release(camera_id, *, quality="sub"):
    return None


stream_manager_stub = types.ModuleType("gateway.service.streaming.stream_manager")
stream_manager_stub.get_or_create = _fake_get_or_create
stream_manager_stub.release = _fake_release
streaming_pkg.stream_manager = stream_manager_stub
sys.modules["gateway.service.streaming"] = streaming_pkg
sys.modules["gateway.service.streaming.stream_manager"] = stream_manager_stub


# ---- camera_registry stub (real one opens SQLite via CONFIG_DIR) --------
camreg = types.ModuleType("gateway.service.camera_registry")
camreg._db = {}


def _get_camera(cid):
    return camreg._db.get(cid)


# The real module splits these: `get_camera` redacts credentials for API
# responses, `get_camera_with_secrets` is what stream setup uses. The stub
# returns the same fixture row for both.
camreg.get_camera = _get_camera
camreg.get_camera_with_secrets = _get_camera
sys.modules["gateway.service.camera_registry"] = camreg
service_pkg.camera_registry = camreg