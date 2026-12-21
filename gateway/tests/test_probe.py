"""The console's camera check on the device (gateway/service/edge/probe.py):
what it opens, what it reports, and that a camera the device already runs is
checked from its worker without a second stream."""
from __future__ import annotations

import asyncio
import base64
from types import SimpleNamespace

import numpy as np
import pytest

from gateway.service.edge import probe, streams


@pytest.fixture(autouse=True)
def no_onvif(monkeypatch):
    """No test reaches a real camera over ONVIF: those that list streams give their own."""
    monkeypatch.setattr(streams, "_onvif", lambda: None)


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
    # A camera it runs has its stream: none to choose from.
    assert "streams" not in out


def test_a_camera_the_device_does_not_run_is_refused():
    edge = SimpleNamespace(cameras={}, workers={})
    out = asyncio.run(probe.probe_camera({"camera_id": "cam-9"}, edge))
    assert "does not run that camera" in out["error"]


# ── The streams a new camera offers, to choose one ──────────────────────────

def onvif_profile(token, name, codec, width, height, fps=25, kbps=4096):
    """An ONVIF media profile, as onvif-zeep gives it."""
    return SimpleNamespace(
        token=token,
        Name=name,
        VideoEncoderConfiguration=SimpleNamespace(
            Encoding=codec,
            Resolution=SimpleNamespace(Width=width, Height=height),
            RateControl=SimpleNamespace(FrameRateLimit=fps, BitrateLimit=kbps),
        ),
    )


class FakeOnvif:
    """The ONVIF handler's list_streams, recording how it was asked."""

    def __init__(self, items=None, error=None):
        self.items, self.error, self.calls = items or [], error, []

    async def list_streams(self, params):
        self.calls.append(params)
        return {"error": self.error} if self.error else {"streams": self.items}


def stub_check(monkeypatch, result=None):
    """The stream check, recording the addresses it opens."""
    opened = []

    def grab(url):
        opened.append(url)
        return dict(result or {"snapshot": "data:image/jpeg;base64,AA==", "width": 3840, "height": 2160, "codec": "H.264"})

    async def packets(url, seconds=3):
        return {}

    monkeypatch.setattr(probe, "grab_snapshot", grab)
    monkeypatch.setattr(probe, "measure_packets", packets)
    return opened


def test_an_onvif_profile_says_what_it_streams():
    assert streams.profile_facts(onvif_profile("Profile_1", "mainStream", "H264", 3840, 2160, 25, 8192)) == {
        "token": "Profile_1", "name": "mainStream", "codec": "H.264", "width": 3840, "height": 2160, "fps": 25.0, "bitrate_kbps": 8192,
    }
    assert streams.profile_facts(onvif_profile("Profile_2", "subStream", "H265", 640, 360))["codec"] == "H.265"
    # A profile with no video (audio or metadata only) is no stream to choose.
    assert streams.profile_facts(SimpleNamespace(token="A", Name="audio", VideoEncoderConfiguration=None)) is None


@pytest.mark.parametrize("a,b,same", [
    # The maker's usual address and the camera's ONVIF one, with its own parameters and a login.
    ("rtsp://192.168.1.64:554/Streaming/Channels/101",
     "rtsp://admin:x@192.168.1.64/Streaming/Channels/101?transportmode=unicast&profile=Profile_1", True),
    ("rtsp://192.168.1.64:554/Streaming/Channels/101", "rtsp://192.168.1.64:554/Streaming/Channels/102?transportmode=unicast", False),
    ("rtsp://10.0.0.5:554/cam/realmonitor?channel=1&subtype=0",
     "rtsp://10.0.0.5:554/cam/realmonitor?channel=1&subtype=0&unicast=true&proto=Onvif", True),
    ("rtsp://10.0.0.5:554/cam/realmonitor?channel=1&subtype=0", "rtsp://10.0.0.5:554/cam/realmonitor?channel=1&subtype=1&unicast=true", False),
    ("rtsp://10.0.0.5/live", "rtsp://10.0.0.6/live", False),
    ("rtsp://10.0.0.5:8554/live", "rtsp://10.0.0.5/live", False),
])
def test_one_stream_is_known_by_its_host_path_and_query(a, b, same):
    assert streams.same_stream(a, b) is same


def test_a_new_camera_lists_its_onvif_streams_and_checks_the_main_one(monkeypatch):
    onvif = FakeOnvif([
        {"profile": onvif_profile("Profile_1", "mainStream", "H264", 3840, 2160, 25, 8192), "uri": "rtsp://192.168.1.70:554/live/main"},
        {"profile": onvif_profile("Profile_2", "subStream", "H264", 640, 360, 15, 512), "uri": "rtsp://user:pw@192.168.1.70:554/live/sub"},
        {"profile": SimpleNamespace(token="Audio", Name="audio", VideoEncoderConfiguration=None), "uri": "rtsp://192.168.1.70:554/audio"},
        {"profile": onvif_profile("Profile_3", "noUri", "H264", 320, 240), "uri": None},
    ])
    monkeypatch.setattr(streams, "_onvif", lambda: onvif)
    opened = stub_check(monkeypatch)
    out = asyncio.run(probe.probe_camera({
        "ip": "192.168.1.70", "xaddr": "http://192.168.1.70/onvif/device_service", "username": "admin", "password": "pw",
    }))
    # The main stream (the first profile) is checked, with the login it was given.
    assert opened == ["rtsp://admin:pw@192.168.1.70:554/live/main"]
    assert [(s["name"], s["default"]) for s in out["streams"]] == [("mainStream", True), ("subStream", False)]
    assert out["streams"][1] == {
        "token": "Profile_2", "name": "subStream", "codec": "H.264", "width": 640, "height": 360, "fps": 15.0,
        "bitrate_kbps": 512, "stream": "rtsp://192.168.1.70:554/live/sub", "default": False,
    }
    # One ONVIF connection, with the login; no address with a login goes back to the console.
    assert len(onvif.calls) == 1 and onvif.calls[0]["username"] == "admin"
    assert all("pw" not in s["stream"] for s in out["streams"])


def test_a_known_maker_is_checked_on_its_main_stream_while_its_streams_are_listed(monkeypatch):
    onvif = FakeOnvif([
        {"profile": onvif_profile("Profile_1", "mainStream", "H264", 3840, 2160),
         "uri": "rtsp://192.168.1.64:554/Streaming/Channels/101?transportmode=unicast&profile=Profile_1"},
        {"profile": onvif_profile("Profile_2", "subStream", "H264", 704, 576),
         "uri": "rtsp://192.168.1.64:554/Streaming/Channels/102?transportmode=unicast&profile=Profile_2"},
    ])
    monkeypatch.setattr(streams, "_onvif", lambda: onvif)
    opened = stub_check(monkeypatch)
    out = asyncio.run(probe.probe_camera({"ip": "192.168.1.64", "vendor": "Hikvision", "username": "admin", "password": "pw"}))
    assert opened == ["rtsp://admin:pw@192.168.1.64:554/Streaming/Channels/101"]
    assert [(s["width"], s["default"]) for s in out["streams"]] == [(3840, True), (704, False)]


def test_without_onvif_a_known_maker_offers_its_main_and_sub_streams(monkeypatch):
    monkeypatch.setattr(streams, "_onvif", lambda: FakeOnvif(error="Sender not Authorized"))
    stub_check(monkeypatch)
    out = asyncio.run(probe.probe_camera({"ip": "10.0.0.5", "vendor": "Dahua", "username": "admin", "password": "pw"}))
    assert [(s["name"], s["stream"], s["default"]) for s in out["streams"]] == [
        ("Main stream", "rtsp://10.0.0.5:554/cam/realmonitor?channel=1&subtype=0", True),
        ("Sub stream", "rtsp://10.0.0.5:554/cam/realmonitor?channel=1&subtype=1", False),
    ]


def test_a_chosen_stream_is_checked_by_its_address_without_listing_again(monkeypatch):
    onvif = FakeOnvif([{"profile": onvif_profile("Profile_1", "main", "H264", 1920, 1080), "uri": "rtsp://192.168.1.70/live/main"}])
    monkeypatch.setattr(streams, "_onvif", lambda: onvif)
    opened = stub_check(monkeypatch)
    out = asyncio.run(probe.probe_camera({
        "ip": "192.168.1.70", "rtsp_url": "rtsp://192.168.1.70:554/live/sub", "username": "admin", "password": "pw",
    }))
    assert opened == ["rtsp://admin:pw@192.168.1.70:554/live/sub"]
    assert "streams" not in out and onvif.calls == []


def test_a_stream_that_gives_no_picture_still_offers_the_others(monkeypatch):
    onvif = FakeOnvif([
        {"profile": onvif_profile("Profile_1", "main", "H265", 3840, 2160), "uri": "rtsp://192.168.1.70/live/main"},
        {"profile": onvif_profile("Profile_2", "sub", "H264", 640, 360), "uri": "rtsp://192.168.1.70/live/sub"},
    ])
    monkeypatch.setattr(streams, "_onvif", lambda: onvif)
    stub_check(monkeypatch, {"error": "The camera's stream opened but sent no picture"})
    out = asyncio.run(probe.probe_camera({"ip": "192.168.1.70", "username": "admin", "password": "pw"}))
    # The main stream may be more than the device decodes: the sub stream can still be chosen.
    assert "no picture" in out["error"]
    assert [(s["name"], s["default"]) for s in out["streams"]] == [("main", True), ("sub", False)]


def test_a_camera_with_no_onvif_and_no_known_maker_is_explained(monkeypatch):
    monkeypatch.setattr(streams, "_onvif", lambda: FakeOnvif(error="timed out"))
    opened = stub_check(monkeypatch)
    out = asyncio.run(probe.probe_camera({"ip": "192.168.1.80", "username": "admin", "password": "pw"}))
    assert "RTSP address" in out["error"] and opened == [] and "streams" not in out
