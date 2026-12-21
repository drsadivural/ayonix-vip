"""The console's NVR check on the device (gateway/service/nvr/probe.py): the
recorder's channels over ONVIF, each once with its main and sub stream, its
number as the recorder gives it, and what went wrong in words. No test
reaches a real recorder: a fake ONVIF one answers."""
from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace as NS
import sys
import types

import pytest

from gateway.service.nvr import probe


def profile(token, source, width, height, codec="H264", fps=25, kbps=4096):
    return NS(
        token=token, Name=f"Profile_{token}",
        VideoSourceConfiguration=NS(SourceToken=source),
        VideoEncoderConfiguration=NS(Encoding=codec, Resolution=NS(Width=width, Height=height),
                                     RateControl=NS(FrameRateLimit=fps, BitrateLimit=kbps)),
    )


class FakeMedia:
    def __init__(self, sources, profiles, uris):
        self.sources, self.profiles, self.uris = sources, profiles, uris

    def GetVideoSources(self):
        return [NS(token=s) for s in self.sources]

    def GetProfiles(self):
        return self.profiles

    def GetStreamUri(self, req):
        uri = self.uris.get(req["ProfileToken"])
        if uri is None:
            raise RuntimeError("no stream for this profile")
        return NS(Uri=uri)


def fake_onvif(monkeypatch, media, *, info=None, refuse=None):
    """An onvif module whose ONVIFCamera is this recorder."""
    seen = {}

    class ONVIFCamera:
        def __init__(self, host, port, user, password, **kw):
            seen.update(host=host, port=port, user=user, password=password)
            if refuse:
                raise RuntimeError(refuse)
            self.devicemgmt = NS(GetDeviceInformation=lambda: info or NS(
                Manufacturer="HIKVISION", Model="DS-7608NI-K2", FirmwareVersion="V4.30.085", SerialNumber="DS-7608NI0001"))

        def create_media_service(self):
            return media

    module = types.ModuleType("onvif")
    module.ONVIFCamera = ONVIFCamera
    monkeypatch.setitem(sys.modules, "onvif", module)
    handler = NS(_executor=ThreadPoolExecutor(max_workers=1), _get_onvif_wsdl_dir=lambda: None)
    return handler, seen


def run(params, handler):
    return asyncio.run(probe.probe_nvr(params, handler))


HIK = "rtsp://192.168.1.50:554/Streaming/Channels/{n}?transportmode=unicast&profile=Profile_{n}"


def test_a_hikvision_recorder_lists_each_channel_once_with_its_main_and_sub_stream(monkeypatch):
    media = FakeMedia(
        ["VideoSource_1", "VideoSource_2", "VideoSource_3"],
        [
            profile("101", "VideoSource_1", 3840, 2160, "H265"), profile("102", "VideoSource_1", 640, 360),
            profile("201", "VideoSource_2", 1920, 1080), profile("202", "VideoSource_2", 704, 576),
            # Channel 3: nothing connected (no stream).
            profile("301", "VideoSource_3", 1920, 1080),
        ],
        {"101": HIK.format(n=101), "102": HIK.format(n=102), "201": HIK.format(n=201), "202": HIK.format(n=202)},
    )
    handler, seen = fake_onvif(monkeypatch, media)
    out = run({"ip": "192.168.1.50", "port": 80, "username": "onvif", "password": "pw"}, handler)
    assert seen == {"host": "192.168.1.50", "port": 80, "user": "onvif", "password": "pw"}
    assert out["device"] == {"manufacturer": "HIKVISION", "model": "DS-7608NI-K2", "firmware": "V4.30.085", "serial": "DS-7608NI0001"}
    assert out["count"] == 2 and [c["channel_number"] for c in out["channels"]] == [1, 2]
    one = out["channels"][0]
    assert (one["main"]["width"], one["main"]["height"], one["main"]["codec"]) == (3840, 2160, "H.265")
    assert (one["sub"]["width"], one["sub"]["height"]) == (640, 360)
    assert one["main"]["stream"] == HIK.format(n=101)
    assert out["xaddr"] == "http://192.168.1.50:80/onvif/device_service"
    assert "warning" not in out


def test_the_channel_numbers_are_the_recorders_even_with_gaps(monkeypatch):
    dahua = "rtsp://10.0.0.9:554/cam/realmonitor?channel={c}&subtype={s}&unicast=true&proto=Onvif"
    media = FakeMedia(
        ["src4", "src7"],
        [profile("p40", "src4", 1920, 1080), profile("p41", "src4", 352, 288), profile("p70", "src7", 2560, 1440)],
        {"p40": dahua.format(c=4, s=0), "p41": dahua.format(c=4, s=1), "p70": dahua.format(c=7, s=0)},
    )
    handler, _ = fake_onvif(monkeypatch, media)
    out = run({"ip": "10.0.0.9", "port": 8000, "username": "admin", "password": "pw"}, handler)
    assert [(c["channel_number"], c["name"], c["sub"] is not None) for c in out["channels"]] == [(4, "Channel 4", True), (7, "Channel 7", False)]


def test_stream_addresses_come_without_the_login(monkeypatch):
    media = FakeMedia(["s1"], [profile("1", "s1", 1920, 1080)], {"1": "rtsp://admin:secret@192.168.1.50:554/Streaming/Channels/101"})
    handler, _ = fake_onvif(monkeypatch, media)
    out = run({"ip": "192.168.1.50", "username": "admin", "password": "secret"}, handler)
    assert out["channels"][0]["main"]["stream"] == "rtsp://192.168.1.50:554/Streaming/Channels/101"
    assert "secret" not in repr(out)


def test_a_recorder_with_no_video_says_so(monkeypatch):
    handler, _ = fake_onvif(monkeypatch, FakeMedia(["s1"], [profile("1", "s1", 1920, 1080)], {}))
    out = run({"ip": "192.168.1.50", "username": "admin", "password": "pw"}, handler)
    assert out["count"] == 0
    assert "none of its channels has a video stream" in out["warning"]


@pytest.mark.parametrize("error,says", [
    ("Unknown error: Sender not Authorized", "refused the username or password"),
    ("HTTPConnectionPool(host='192.168.1.50', port=80): Max retries exceeded (Connection refused)", "Could not reach the NVR at 192.168.1.50:80"),
    ("Read timed out. (read timeout=10)", "did not answer in time"),
])
def test_what_went_wrong_is_said_in_words(monkeypatch, error, says):
    handler, _ = fake_onvif(monkeypatch, FakeMedia([], [], {}), refuse=error)
    out = run({"ip": "192.168.1.50", "port": 80, "username": "admin", "password": "pw"}, handler)
    assert says in out["error"]


@pytest.mark.parametrize("ip,port,ok", [
    ("192.168.1.50", 80, True),
    ("nvr.local", 80, True),
    ("169.254.169.254", 80, False),
    ("127.0.0.1", 80, False),
    ("", 80, False),
    ("192.168.1.50/x", 80, False),
    ("192.168.1.50", 70000, False),
])
def test_only_a_recorders_address_is_asked(monkeypatch, ip, port, ok):
    handler, seen = fake_onvif(monkeypatch, FakeMedia([], [profile("1", "s", 640, 480)], {"1": "rtsp://192.168.1.50/x"}))
    out = run({"ip": ip, "port": port, "username": "u", "password": "p"}, handler)
    assert ("error" not in out) is ok
    assert bool(seen) is ok


def test_channel_numbers_from_the_makers_addresses():
    assert probe.channel_from_url("rtsp://h/Streaming/Channels/101") == 1
    assert probe.channel_from_url("rtsp://h/Streaming/Channels/1502?x=1") == 15
    assert probe.channel_from_url("rtsp://h/Streaming/tracks/301") == 3
    assert probe.channel_from_url("rtsp://h/cam/realmonitor?channel=12&subtype=1") == 12
    assert probe.channel_from_url("rtsp://h/live/ch0") is None
    assert probe.channel_from_url(None) is None


def test_profiles_without_a_source_are_channels_of_their_own():
    profiles = [
        {"token": "a", "source": None, "width": 1280, "height": 720, "stream": "rtsp://h/one"},
        {"token": "b", "source": None, "width": 1280, "height": 720, "stream": "rtsp://h/two"},
    ]
    chans = probe.group_channels([], profiles)
    assert [c["channel_number"] for c in chans] == [1, 2]
