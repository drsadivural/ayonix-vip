"""Unit tests for control_ws command dispatch (STREAM_START/STREAM_STOP) and
the ingest socket's sources, TLS and endings."""
from __future__ import annotations

import asyncio
import json
import ssl
from types import SimpleNamespace

import pytest
import websockets

from gateway.service.relay import control_ws, ingest_ws
from gateway.service import camera_registry


@pytest.fixture(autouse=True)
def _reset(monkeypatch):
    # Clear any state between tests.
    ingest_ws._active.clear()
    camera_registry._db.clear()
    control_ws.set_edge_preview(None)
    yield
    ingest_ws._active.clear()
    control_ws.set_edge_preview(None)


def _config(**kw):
    return SimpleNamespace(
        relay_worker_url=kw.get("relay_worker_url", "https://relay.example.com"),
        gateway_token="gw-tok-abc",
        VERSION="test",
        http_verify=lambda: kw.get("verify", True),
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
    assert "required" in res["message"]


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
    monkeypatch.setattr(ingest_ws, "start", lambda **kw: calls.append(kw))

    res = await control_ws.handle_stream_start(
        {"camera_id": "cam1", "session_id": "sess-1", "quality": "sub"},
        config=_config(),
    )
    assert res == {"ok": True}
    assert len(calls) == 1
    c = calls[0]
    assert c["camera_id"] == "cam1"
    assert c["session_id"] == "sess-1"
    assert isinstance(c["source"], ingest_ws.FFmpegSource)
    assert c["source"]._url == "rtsp://sub/stream"  # substream chosen for quality=sub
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
    assert captured["source"]._url == "rtsp://main/stream"


@pytest.mark.asyncio
async def test_stream_start_takes_a_hosted_camera_from_face_processing(monkeypatch):
    """An AI box's camera is sent as its face processing sees it, not opened again."""
    source = object()
    control_ws.set_edge_preview(lambda cid: source if cid == "edge-cam" else None)
    captured = {}
    monkeypatch.setattr(ingest_ws, "start", lambda **kw: captured.update(kw))
    res = await control_ws.handle_stream_start({"camera_id": "edge-cam", "session_id": "s"}, config=_config())
    assert res == {"ok": True}
    assert captured["source"] is source
    # Not hosted there: the gateway's own registry, as before.
    res = await control_ws.handle_stream_start({"camera_id": "other", "session_id": "s2"}, config=_config())
    assert res == {"ok": False, "error": "camera_not_found"}


@pytest.mark.asyncio
async def test_a_start_is_answered_on_the_control_socket():
    class Sock:
        sent = []

        async def send(self, data):
            self.sent.append(json.loads(data))

    sock = Sock()
    await control_ws._start_and_answer(sock, {"type": "STREAM_START", "camera_id": "missing", "session_id": "s9"}, _config())
    assert sock.sent == [{"type": "STREAM_RESULT", "camera_id": "missing", "session_id": "s9", "ok": False, "error": "camera_not_found"}]


def test_tls_trusts_the_servers_own_authority():
    ctx = ssl.create_default_context()
    assert control_ws.connect_kwargs("wss://192.0.2.1:9443/relay/v1/x", _config(verify=ctx)) == {"ssl": ctx}
    # The system's authorities (websockets' default), and nothing for plain ws.
    assert control_ws.connect_kwargs("wss://frs.example.com/relay", _config(verify=True)) == {}
    assert control_ws.connect_kwargs("ws://127.0.0.1:8090", _config(verify=ctx)) == {}
    assert control_ws.ws_url("https://frs.example.com:9443/relay", "/v1/gateway/control?token=t") == \
        "wss://frs.example.com:9443/relay/v1/gateway/control?token=t"


def test_refused_status_reads_both_websockets_apis():
    assert control_ws.refused_status(SimpleNamespace(status_code=401)) == 401
    assert control_ws.refused_status(SimpleNamespace(response=SimpleNamespace(status_code=404))) == 404
    assert control_ws.refused_status(RuntimeError("x")) is None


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
        session_id="dup",
        source=ingest_ws.FFmpegSource("cam1", "rtsp://x"),
    )
    ingest_ws.start(**kwargs)
    ingest_ws.start(**kwargs)
    assert len(created) == 1
    assert "dup" in ingest_ws._active


class _Source:
    """Two frames, the first with faces; then nothing."""

    reconnect_on_stall = False
    codec = "mjpeg"
    fps = 10

    def __init__(self):
        self.frames = [
            ingest_ws.Frame(b"\xff\xd8one\xff\xd9", {"size": [640, 360], "faces": [{"box": [1, 2, 3, 4], "kind": "match", "name": "Ada"}]}),
            ingest_ws.Frame(b"\xff\xd8two\xff\xd9"),
        ]
        self.opened = self.closed = 0

    async def open(self):
        self.opened += 1

    async def next_frame(self, timeout):
        if self.frames:
            return self.frames.pop(0)
        await asyncio.sleep(timeout)
        return None

    def stalled(self):
        return "nothing"

    async def close(self):
        self.closed += 1


@pytest.mark.asyncio
async def test_ingest_sends_faces_ahead_of_their_frame_and_ends_when_the_relay_says_so():
    got = []
    connections = []

    async def relay(ws):
        connections.append(ws.request.path if hasattr(ws, "request") else ws.path)
        async for msg in ws:
            got.append(msg)
            if not isinstance(msg, str):
                if sum(1 for m in got if not isinstance(m, str)) == 2:
                    await ws.close(4001, "no viewers")
                    return

    async with websockets.serve(relay, "127.0.0.1", 0) as server:
        port = server.sockets[0].getsockname()[1]
        source = _Source()
        await asyncio.wait_for(ingest_ws.run_ingest(
            worker_url=f"http://127.0.0.1:{port}", gateway_token="tok", camera_id="cam",
            session_id="sess", source=source,
        ), timeout=10)
    # Ended for good (4001): one connection, no reconnect; the source closed.
    assert len(connections) == 1
    assert "camera_id=cam&session_id=sess&token=tok" in connections[0]
    assert source.opened == 1 and source.closed == 1
    faces = json.loads(got[0])
    assert faces["type"] == "faces" and faces["seq"] == 1 and faces["faces"][0]["name"] == "Ada"
    assert not isinstance(got[1], str) and got[1].endswith(b"\xff\xd8one\xff\xd9")
    assert json.loads(got[2]) == {"type": "status", "status": "frames_decoded", "codec": "mjpeg", "fps": 10}
    assert not isinstance(got[3], str) and got[3].endswith(b"\xff\xd8two\xff\xd9")


@pytest.mark.asyncio
async def test_ingest_gives_up_when_the_relay_refuses_it():
    async def relay(ws):  # pragma: no cover - never accepted
        await ws.close()

    async def refuse(*args):
        # websockets 13 (legacy server): (path, headers); newer: (connection, request).
        from http import HTTPStatus
        return (HTTPStatus.FORBIDDEN, [], b"This device does not host that camera")

    async with websockets.serve(relay, "127.0.0.1", 0, process_request=refuse) as server:
        port = server.sockets[0].getsockname()[1]
        source = _Source()
        await asyncio.wait_for(ingest_ws.run_ingest(
            worker_url=f"http://127.0.0.1:{port}", gateway_token="tok", camera_id="cam",
            session_id="sess", source=source,
        ), timeout=10)
    assert source.opened == 0


@pytest.mark.asyncio
async def test_stopping_the_sender_ends_its_wait_for_a_frame():
    """A stopped sender must not leave its wait running: that keeps the camera's preview on."""
    waiting = asyncio.Event()
    ended = asyncio.Event()

    class Slow(_Source):
        async def next_frame(self, timeout):
            waiting.set()
            try:
                await asyncio.sleep(timeout)
            finally:
                ended.set()

    async def relay(ws):
        await ws.wait_closed()

    async with websockets.serve(relay, "127.0.0.1", 0) as server:
        port = server.sockets[0].getsockname()[1]
        task = asyncio.create_task(ingest_ws.run_ingest(
            worker_url=f"http://127.0.0.1:{port}", gateway_token="tok", camera_id="cam",
            session_id="sess", source=Slow(),
        ))
        await asyncio.wait_for(waiting.wait(), timeout=5)
        task.cancel()
        await asyncio.wait_for(ended.wait(), timeout=2)
