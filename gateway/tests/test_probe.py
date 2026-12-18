"""The console's camera check on the device (gateway/service/edge/probe.py):
what it opens, what it reports, and that a camera the device already runs is
checked from its worker without a second stream."""
from __future__ import annotations

import asyncio
import base64
from types import SimpleNamespace

import numpy as np
import pytest

from gateway.service.edge import probe


def test_the_address_is_shown_without_its_login():
    assert probe.masked("rtsp://admin:s3cret@192.168.1.64:554/Streaming/Channels/101") == "rtsp://192.168.1.64:554/Streaming/Channels/101"
    assert probe.masked("rtsp://[fe80::1]:554/x") == "rtsp://[fe80::1]:554/x"


@pytest.mark.parametrize("url,ok", [
    ("rtsp://192.168.1.64:554/live", True),
    ("http://192.168.1.64/video.mjpg", True),
    ("file:///etc/passwd", False),
    ("rtsp://169.254.169.254/latest", False),
    ("rtsp://192.168.1.64/a\nb", False),
    ("rtsp:///nohost", False),
])
def test_only_camera_addresses_are_opened(url, ok):
    assert (probe.url_problem(url) is None) is ok


def test_rate_and_bitrate_come_from_the_packets():
    # 3 seconds at 25 frames a second, 10 kB each: 25 fps, 800 kbit/s.
    packets = [{"pts_time": f"{100 + i / 25:.3f}", "size": "10000"} for i in range(76)]
    out = probe.packet_stats({"packets": packets, "streams": [{"codec_name": "h264", "width": 1920, "height": 1080}]})
    assert out["fps"] == 25.0
    assert out["fps_source"] == "stream"
    assert out["bitrate_kbps"] == pytest.approx(76 * 10000 * 8 / 3.0 / 1000, rel=0.01)
    assert (out["codec"], out["width"], out["height"]) == ("H.264", 1920, 1080)


def test_too_few_packets_say_nothing_about_the_rate():
    out = probe.packet_stats({"packets": [{"pts_time": "1.0", "size": "5"}], "streams": []})
    assert "fps" not in out and "bitrate_kbps" not in out


class FakeCapture:
    def __init__(self, frames, opened=True, fps=15.0):
        self.frames = list(frames)
        self.opened = opened
        self.fps = fps
        self.released = False

    def isOpened(self):
        return self.opened

    def read(self):
        if not self.frames:
            return False, None
        return True, self.frames.pop(0)

    def get(self, prop):
        return {"fps": self.fps, "fourcc": int.from_bytes(b"h264", "little")}[prop]

    def release(self):
        self.released = True


def fake_cv2(capture):
    def imencode(ext, img, params):
        return True, np.frombuffer(b"\xff\xd8jpeg\xff\xd9", dtype=np.uint8)

    return SimpleNamespace(
        CAP_FFMPEG=1900, CAP_PROP_OPEN_TIMEOUT_MSEC=53, CAP_PROP_READ_TIMEOUT_MSEC=54,
        CAP_PROP_FPS="fps", CAP_PROP_FOURCC="fourcc", IMWRITE_JPEG_QUALITY=1, INTER_AREA=3,
        VideoCapture=lambda *a, **k: capture,
        resize=lambda img, size, interpolation=None: np.zeros((size[1], size[0], 3), np.uint8),
        imencode=imencode,
    )


def test_a_snapshot_with_its_size_codec_and_time_to_answer():
    frame = np.zeros((1080, 1920, 3), np.uint8)
    cap = FakeCapture([frame] * 5)
    out = probe.grab_snapshot("rtsp://cam/live", cv2=fake_cv2(cap))
    assert out["snapshot"].startswith("data:image/jpeg;base64,")
    assert base64.b64decode(out["snapshot"].split(",", 1)[1]) == b"\xff\xd8jpeg\xff\xd9"
    assert (out["width"], out["height"], out["codec"], out["declared_fps"]) == (1920, 1080, "H.264", 15.0)
    assert out["connect_ms"] >= 0
    assert cap.released


def test_a_stream_that_does_not_open_says_what_to_check():
    out = probe.grab_snapshot("rtsp://cam/live", cv2=fake_cv2(FakeCapture([], opened=False)))
    assert "username" in out["error"] and "password" in out["error"]


def test_a_new_camera_is_opened_with_the_login_it_was_given(monkeypatch):
    opened = []

    def grab(url):
        opened.append(url)
        return {"snapshot": "data:image/jpeg;base64,AA==", "width": 1280, "height": 720, "fps": 9.0, "fps_source": "decoded"}

    async def packets(url, seconds=3):
        return {"fps": 12.5, "fps_source": "stream", "bitrate_kbps": 2048}

    monkeypatch.setattr(probe, "grab_snapshot", grab)
    monkeypatch.setattr(probe, "measure_packets", packets)
    out = asyncio.run(probe.probe_camera({
        "ip": "192.168.1.64", "vendor": "Hikvision", "username": "admin", "password": "p@ss word",
    }))
    assert opened == ["rtsp://admin:p%40ss%20word@192.168.1.64:554/Streaming/Channels/101"]
    # The camera's own rate (its packets) wins over what the device decoded.
    assert (out["fps"], out["fps_source"], out["bitrate_kbps"]) == (12.5, "stream", 2048)
    assert out["stream"] == "rtsp://192.168.1.64:554/Streaming/Channels/101"


def test_a_camera_without_an_address_or_login_is_explained():
    out = asyncio.run(probe.probe_camera({"ip": "192.168.1.64"}))
    assert "RTSP address" in out["error"]


class FakeWorker:
    def __init__(self):
        self.preview = (4, b"old", None)
        self.stats = {"state": "running", "source_fps": 24.8}
        self.asked = []

    def is_alive(self):
        return True

    def want_preview(self, width):
        self.asked.append(width)
        self.preview = (5, b"\xff\xd8new", None)


def test_a_running_camera_is_checked_from_its_worker(monkeypatch):
    worker = FakeWorker()
    edge = SimpleNamespace(
        cameras={"cam-1": {"rtsp_url": "rtsp://192.168.1.64/live", "username": "admin", "password": "x"}},
        workers={"cam-1": (worker, None)},
    )

    def no_second_stream(url):
        raise AssertionError("a running camera must not be opened again")

    async def packets(url, seconds=3):
        return {"bitrate_kbps": 1500, "fps": 25.0, "fps_source": "stream", "width": 2560, "height": 1440}

    monkeypatch.setattr(probe, "grab_snapshot", no_second_stream)
    monkeypatch.setattr(probe, "measure_packets", packets)
    out = asyncio.run(probe.probe_camera({"camera_id": "cam-1"}, edge))
    assert out["live"] is True
    assert base64.b64decode(out["snapshot"].split(",", 1)[1]) == b"\xff\xd8new"
    assert worker.asked == [probe.SNAPSHOT_WIDTH]
    # The worker's rate is what it reads now; the packets add the bitrate and size.
    assert (out["fps"], out["bitrate_kbps"], out["width"]) == (24.8, 1500, 2560)
    assert "admin" not in out["stream"]


def test_a_camera_the_device_does_not_run_is_refused():
    edge = SimpleNamespace(cameras={}, workers={})
    out = asyncio.run(probe.probe_camera({"camera_id": "cam-9"}, edge))
    assert "does not run that camera" in out["error"]
