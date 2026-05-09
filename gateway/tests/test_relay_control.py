"""Unit tests for control_ws command dispatch (STREAM_START/STREAM_STOP)."""
from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from gateway.service.relay import control_ws, ingest_ws
from gateway.service import camera_registry


@pytest.fixture(autouse=True)
def _reset(monkeypatch):
    # Clear any state between tests.
    ingest_ws._active.clear()
    camera_registry._db.clear()
    yield
    ingest_ws._active.clear()


def _config():
    return SimpleNamespace(
        relay_worker_url="https://relay.example.com",
        gateway_token="gw-tok-abc",
        VERSION="test",
    )


@pytest.mark.asyncio
async def test_stream_start_unknown_camera_returns_error():
    res = await control_ws.handle_stream_start(
        {"camera_id": "missing", "session_id": "s1"}, config=_config()
    )
    assert res == {"ok": False, "error": "camera_not_found"}


@pytest.mark.asyncio
async def test_stream_start_missing_params():
    res = await control_ws.handle_stream_start({}, config=_config())
    assert res["ok"] is False
    assert "required" in res["error"]


@pytest.mark.asyncio
async def test_stream_start_no_rtsp_returns_error():
    camera_registry._db["cam1"] = {"id": "cam1"}  # no rtsp_url
    res = await control_ws.handle_stream_start(
        {"camera_id": "cam1", "session_id": "s1"}, config=_config()
    )
    assert res == {"ok": False, "error": "no_rtsp_url"}


@pytest.mark.asyncio
async def test_stream_start_dispatches_to_ingest(monkeypatch):
    camera_registry._db["cam1"] = {
        "id": "cam1",
        "rtsp_url": "rtsp://main/stream",
        "substream_url": "rtsp://sub/stream",
    }
    calls = []

    def fake_start(**kw):
        calls.append(kw)
        # Pretend we registered an active task.
        ingest_ws._active[kw["session_id"]] = asyncio.create_task(asyncio.sleep(0))

    monkeypatch.setattr(ingest_ws, "start", fake_start)

    res = await control_ws.handle_stream_start(
        {"camera_id": "cam1", "session_id": "sess-1", "quality": "sub"},
        config=_config(),
    )
    assert res == {"ok": True, "session_id": "sess-1"}
    assert len(calls) == 1
    c = calls[0]
    assert c["camera_id"] == "cam1"
    assert c["session_id"] == "sess-1"
    assert c["quality"] == "sub"
    assert c["rtsp_url"] == "rtsp://sub/stream"  # substream chosen for quality=sub
    assert c["worker_url"] == "https://relay.example.com"
    assert c["gateway_token"] == "gw-tok-abc"


@pytest.mark.asyncio
async def test_stream_start_main_quality_uses_main_url(monkeypatch):
    camera_registry._db["cam2"] = {
        "id": "cam2",
        "rtsp_url": "rtsp://main/stream",
        "substream_url": "rtsp://sub/stream",
    }
    captured = {}
    monkeypatch.setattr(ingest_ws, "start", lambda **kw: captured.update(kw))

    await control_ws.handle_stream_start(
        {"camera_id": "cam2", "session_id": "sess-2", "quality": "main"},
        config=_config(),
    )
    assert captured["rtsp_url"] == "rtsp://main/stream"


@pytest.mark.asyncio
async def test_stream_stop_cancels_active_task():
    async def _runner():
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            raise

    task = asyncio.create_task(_runner())
    ingest_ws._active["sess-x"] = task

    await control_ws.handle_stream_stop({"session_id": "sess-x"}, config=_config())
    # Yield so cancellation propagates.
    await asyncio.sleep(0)
    assert task.cancelled() or task.done()
    assert "sess-x" not in ingest_ws._active


@pytest.mark.asyncio
async def test_stream_stop_no_session_is_safe():
    res = await control_ws.handle_stream_stop({}, config=_config())
    assert res == {"ok": True}


@pytest.mark.asyncio
async def test_ingest_start_idempotent_per_session(monkeypatch):
    """Calling ingest_ws.start twice with the same session_id should be a no-op."""
    real_create = asyncio.create_task
    created = []

    def spy_create_task(coro, **kw):
        # We don't want the real ingest coroutine to actually run.
        coro.close()
        t = real_create(asyncio.sleep(0), **kw)
        created.append(t)
        return t

    monkeypatch.setattr(asyncio, "create_task", spy_create_task)

    kwargs = dict(
        worker_url="https://relay.example.com",
        gateway_token="t",
        camera_id="cam1",
        rtsp_url="rtsp://x",
        session_id="dup",
        quality="sub",
    )
    ingest_ws.start(**kwargs)
    ingest_ws.start(**kwargs)
    assert len(created) == 1
    assert "dup" in ingest_ws._active