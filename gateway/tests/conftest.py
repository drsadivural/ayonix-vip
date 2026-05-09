"""Test bootstrap: stub heavy gateway deps so we can import the relay modules
in isolation without pulling FFmpeg/SQLite/FastAPI side effects."""
from __future__ import annotations

import sys
import types
from pathlib import Path

# Make the gateway package importable regardless of CWD.
ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def _install_stub(name: str, **attrs) -> types.ModuleType:
    mod = sys.modules.get(name)
    if mod is None:
        mod = types.ModuleType(name)
        sys.modules[name] = mod
    for k, v in attrs.items():
        setattr(mod, k, v)
    return mod


# Stub `gateway.service.streaming` (real one boots ffmpeg + FastAPI router).
streaming_pkg = _install_stub("gateway.service.streaming")


class _FakeWorker:
    def __init__(self):
        import asyncio
        self.frame_event = asyncio.Event()
        self.last_frame_at = 0.0
        self.latest_frame = b""


async def _fake_get_or_create(camera_id, rtsp_url, *, quality="sub"):
    return _FakeWorker()


async def _fake_release(camera_id, *, quality="sub"):
    return None


stream_manager_stub = _install_stub(
    "gateway.service.streaming.stream_manager",
    get_or_create=_fake_get_or_create,
    release=_fake_release,
)
streaming_pkg.stream_manager = stream_manager_stub

# Stub `gateway.service.camera_registry` (real one opens SQLite at import time
# via CONFIG_DIR which doesn't exist in CI).
_camera_db: dict[str, dict] = {}


def _get_camera(cid):
    return _camera_db.get(cid)


_install_stub("gateway.service.camera_registry", get_camera=_get_camera, _db=_camera_db)