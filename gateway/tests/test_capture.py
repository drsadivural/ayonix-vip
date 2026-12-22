"""
How a small board decodes its cameras: what it has (hardware.py), and the
streams through FFmpeg (capture.py) - in hardware while the decoders have
room, a few frames a second, colour only when used, searches only when
something moved.
"""
from __future__ import annotations

import io
import json
import os
import shutil
import subprocess
import threading
import time
from types import SimpleNamespace

import numpy as np
import pytest

from gateway.service.edge import capture, hardware
from gateway.service.edge.capture import (DecodePlan, FfmpegSource, Frame, MotionGate, StreamInfo, Y4MReader,
                                          ffmpeg_args, major_version, parse_probe)
from gateway.service.edge.worker import CameraWorker

HAS_CV2 = True
try:  # the real OpenCV, for the colour conversion
    import cv2  # noqa: F401
except Exception:  # pragma: no cover
    HAS_CV2 = False

FFMPEG = shutil.which("ffmpeg")


# ── what the device has ──────────────────────────────────────────────────

def pi4_root(tmp_path, coral=True, throttled="0x50005"):
    """A Raspberry Pi 4's /proc, /sys and /dev, as far as hardware.py reads them."""
    r = tmp_path
    (r / "proc/device-tree").mkdir(parents=True)
    (r / "proc/device-tree/model").write_text("Raspberry Pi 4 Model B Rev 1.5\x00")
    (r / "proc/meminfo").write_text("MemTotal:        3884188 kB\n")
    for n, name in (("video10", "bcm2835-codec-decode"), ("video11", "bcm2835-codec-encode"), ("video19", "rpivid")):
        (r / f"sys/class/video4linux/{n}").mkdir(parents=True)
        (r / f"sys/class/video4linux/{n}/name").write_text(name + "\n")
    (r / "dev").mkdir()
    for n in ("video10", "video11", "video19"):
        (r / "dev" / n).write_text("")
    if coral:
        d = r / "sys/bus/usb/devices/2-1"
        d.mkdir(parents=True)
        (d / "idVendor").write_text("18d1\n")
        (d / "idProduct").write_text("9302\n")
        (d / "speed").write_text("5000\n")
    if throttled is not None:
        t = r / "sys/devices/platform/soc/soc:firmware"
        t.mkdir(parents=True)
        (t / "get_throttled").write_text(throttled + "\n")
    return str(r)


PI_FFMPEG = {"path": "/usr/bin/ffmpeg", "version": "5.1.6-0+rpt3", "decoders": ["h264", "hevc", "h264_v4l2m2m", "hevc_v4l2m2m"],
             "hwaccels": ["drm"], "ffprobe": "/usr/bin/ffprobe"}


def test_a_raspberry_pi_4_is_known_by_its_decoders_accelerator_and_throttling(tmp_path):
    root = pi4_root(tmp_path)
    name = hardware.model(root)
    assert name == "Raspberry Pi 4 Model B Rev 1.5" and hardware.board(name) == "rpi4"
    d = hardware.Device(name, "rpi4", 4, True, hardware.memory_mb(root), hardware.v4l2_decoders(root), PI_FFMPEG,
                        hardware.accelerators(root), hardware.throttled(root))
    assert d.small and d.memory_mb == 3793
    # The encoder is not a decoder; each decoder's codec and device.
    assert [(x["codec"], x["device"], x["usable"]) for x in d.decoders] == [("h264", "/dev/video10", True), ("hevc", "/dev/video19", True)]
    codecs = d.hardware_codecs()
    assert codecs["h264"]["ways"] == [{"decoder": "h264_v4l2m2m"}]
    # HEVC (stateless) through Raspberry Pi's DRM acceleration first.
    assert codecs["hevc"]["ways"][0] == {"hwaccel": "drm"}
    assert codecs["h264"]["budget_mpx"] == pytest.approx(124.4, abs=0.1)     # 1080p60 in all
    assert codecs["hevc"]["budget_mpx"] == pytest.approx(497.7, abs=0.1)     # 4Kp60
    # No picture bigger than 1080p for H.264; up to 4096 on a side for HEVC.
    assert (codecs["h264"]["max_width"], codecs["h264"]["max_pixels"], codecs["h264"]["max_size"]) == (1920, 1920 * 1088, "1920x1080")
    assert (codecs["hevc"]["max_width"], codecs["hevc"]["max_height"]) == (4096, 4096)
    assert d.accelerators == [{"kind": "edgetpu", "name": "Coral USB Accelerator", "bus": "usb", "tops": 4, "usb_mbps": 5000}]
    t = d.throttle
    assert t["value"] == "0x50005" and "under-voltage now" in t["flags"] and "throttled now" in t["flags"]
    desc = d.describe()
    assert desc["kind"] == "rpi4" and desc["neon"] is True and all(x["used"] for x in desc["decoders"])
    assert [x["max_size"] for x in desc["decoders"]] == ["1920x1080", "4096x4096"]
    assert any("slowing itself down" in n for n in desc["notes"])


def test_throttling_is_read_again_with_each_report(tmp_path):
    root = pi4_root(tmp_path, coral=False, throttled="0x0")
    d = hardware.Device.read(root=root, ffmpeg="/nonexistent/ffmpeg")
    assert d.kind == "rpi4" and d.describe()["throttled"]["flags"] == []
    (tmp_path / "sys/devices/platform/soc/soc:firmware/get_throttled").write_text("0x4\n")   # warming up
    assert d.describe()["throttled"]["flags"] == ["throttled now"]


def test_a_decoder_the_gateway_may_not_open_is_not_used_and_says_why(tmp_path, monkeypatch):
    root = pi4_root(tmp_path, coral=False, throttled=None)
    monkeypatch.setattr(hardware.os, "access", lambda path, mode: False)   # not in the video group
    d = hardware.Device("Raspberry Pi 4 Model B", "rpi4", 4, True, None, hardware.v4l2_decoders(root), PI_FFMPEG, [], None)
    assert d.hardware_codecs() == {}
    notes = d.describe()["notes"]
    assert any("video group" in n for n in notes) and any("no AI accelerator" in n for n in notes)


def test_boards_by_name():
    assert hardware.board("Raspberry Pi 5 Model B Rev 1.0") == "rpi5"
    assert hardware.board("Raspberry Pi Compute Module 4 Rev 1.0") == "rpi4"
    assert hardware.board("Raspberry Pi 400 Rev 1.0") == "rpi4"
    assert hardware.board("Raspberry Pi 3 Model B Plus Rev 1.3") == "rpi3"
    assert hardware.board("NVIDIA Jetson Orin Nano") == "jetson"
    assert hardware.board("Dell Inc. OptiPlex 7090") == "generic" and hardware.board(None) == "generic"


def test_a_pi_5_decodes_hevc_in_hardware_but_h264_in_software(tmp_path):
    r = tmp_path
    (r / "sys/class/video4linux/video19").mkdir(parents=True)
    (r / "sys/class/video4linux/video19/name").write_text("rpi-hevc-dec\n")
    (r / "dev").mkdir()
    (r / "dev/video19").write_text("")
    d = hardware.Device("Raspberry Pi 5", "rpi5", 4, True, None, hardware.v4l2_decoders(str(r)), PI_FFMPEG, [], None)
    assert set(d.hardware_codecs()) == {"hevc"} and not d.small


def test_what_ffmpeg_can_do_is_read_from_its_lists(monkeypatch):
    out = {
        "-version": "ffmpeg version 5.1.6-0+deb12u1+rpt3 Copyright (c) 2000-2024\n",
        "-decoders": " V....D h264                 H.264 / AVC\n V..... h264_v4l2m2m         V4L2 mem2mem H.264 decoder wrapper\n A....D aac   AAC\n",
        "-hwaccels": "Hardware acceleration methods:\ndrm\nvulkan\n\n",
    }
    monkeypatch.setattr(hardware.subprocess, "run", lambda args, **kw: SimpleNamespace(stdout=out[args[2]], returncode=0))
    monkeypatch.setattr(hardware.os.path, "isfile", lambda p: True)
    info = hardware.ffmpeg_info("/usr/bin/ffmpeg")
    assert info["version"].startswith("5.1.6") and info["decoders"] == ["h264", "h264_v4l2m2m"] and info["hwaccels"] == ["drm", "vulkan"]
    assert major_version(info["version"]) == 5 and major_version("n7.0.1") == 7 and major_version("") == 0


# ── which cameras get the hardware ───────────────────────────────────────

def pi4_plan():
    return DecodePlan({"h264": {"ways": [{"decoder": "h264_v4l2m2m"}], "budget_mpx": 124.4,
                                **hardware.DECODER_LIMITS["bcm2835-codec-decode"]},
                       "hevc": {"ways": [{"hwaccel": "drm"}], "budget_mpx": 497.7, **hardware.DECODER_LIMITS["rpivid"]}})


def test_a_4k_h264_camera_decodes_in_software_however_few_frames_it_sends():
    # The test server's cameras: 3840x2160 H.264 at 13 fps is within the H.264
    # decoder's megapixels a second, but bigger than any picture it takes.
    plan = pi4_plan()
    ways, note = plan.claim("a", StreamInfo("h264", 3840, 2160, 13))
    assert ways == [] and plan.usage()["h264"]["used_mpx"] == 0
    assert note == ("3840x2160 H.264 is bigger than the hardware H.264 decoder takes (1920x1080 at most): "
                    "this camera decodes in software; set the camera to 1920x1080 or to H.265 to decode it in hardware")
    # In H.265 the same camera decodes in hardware; so does a camera turned on its side.
    assert plan.claim("a", StreamInfo("hevc", 3840, 2160, 23)) == ([{"hwaccel": "drm"}], None)
    assert plan.claim("b", StreamInfo("h264", 1080, 1920, 25))[0] == [{"decoder": "h264_v4l2m2m"}]
    assert plan.claim("c", StreamInfo("h264", 2560, 1440, 25))[0] == []
    # More frames than the decoder gets through, alone.
    ways, note = plan.claim("d", StreamInfo("h264", 1920, 1080, 70))
    assert ways == [] and "more than the hardware H.264 decoder gets through (124)" in note
    assert note.endswith("set the camera to a lower frame rate or to H.265 to decode it in hardware")
    # A board without an HEVC decoder has nothing better to suggest than the size.
    only = DecodePlan({"h264": {"ways": [{"decoder": "h264_v4l2m2m"}], "budget_mpx": 55.9,
                                **hardware.DECODER_LIMITS["bcm2835-codec-decode"]}})
    assert only.claim("a", StreamInfo("h264", 3840, 2160, 13))[1].endswith("set the camera to 1920x1080 or less to decode it in hardware")


def test_a_pi_5_says_its_h264_cameras_would_decode_in_hardware_in_h265():
    plan = DecodePlan({"hevc": {"ways": [{"hwaccel": "drm"}], "budget_mpx": 497.7, **hardware.DECODER_LIMITS["rpi-hevc-dec"]}})
    ways, note = plan.claim("a", StreamInfo("h264", 1920, 1080, 30))
    assert ways == [] and "no hardware H.264 decoder" in note and "H.265" in note


def test_the_h264_decoder_takes_two_1080p30_cameras_and_the_third_decodes_in_software():
    plan = pi4_plan()
    cam = StreamInfo("h264", 1920, 1080, 30)
    assert plan.claim("a", cam) == ([{"decoder": "h264_v4l2m2m"}], None)
    assert plan.claim("b", cam)[0]
    ways, note = plan.claim("c", cam)
    assert ways == [] and note == ("the hardware H.264 decoder is full (other cameras take 124 of its 124 megapixels "
                                   "a second, this one needs 62): this camera decodes in software")
    # At 15 fps four fit; a camera that goes frees its share.
    plan.release("a")
    assert plan.claim("c", cam)[0]
    assert plan.usage()["h264"]["used_mpx"] == pytest.approx(124.4, abs=0.1)


def test_four_1080p30_h265_cameras_all_decode_in_hardware():
    plan = pi4_plan()
    for c in "abcd":
        assert plan.claim(c, StreamInfo("hevc", 1920, 1080, 30))[0] == [{"hwaccel": "drm"}]
    assert plan.usage()["hevc"]["used_mpx"] == pytest.approx(248.8, abs=0.1)
    # A codec the device has no decoder for, or an unknown stream: software, nothing to say.
    assert plan.claim("e", StreamInfo("mjpeg", 1280, 720, 15)) == ([], None)
    assert plan.claim("f", None) == ([], None)


def test_ffprobe_says_what_a_stream_carries():
    out = json.dumps({"streams": [{"codec_type": "video", "codec_name": "hevc", "width": 1920, "height": 1080,
                                   "avg_frame_rate": "0/0", "r_frame_rate": "25/1"}]})
    info = parse_probe(out)
    assert (info.codec, info.width, info.height, info.fps) == ("hevc", 1920, 1080, 25.0)
    assert info.mpx == pytest.approx(51.84)
    assert parse_probe("not json") is None and parse_probe('{"streams": []}') is None


# ── the FFmpeg command ───────────────────────────────────────────────────

def test_the_command_decodes_in_hardware_and_lets_only_the_wanted_frames_out():
    url = "rtsp://u:p@10.0.0.9/stream"
    h264 = ffmpeg_args("ffmpeg", url, 5, {"decoder": "h264_v4l2m2m"}, major=5)
    assert h264.index("-c:v") < h264.index("-i") and h264[h264.index("-c:v") + 1] == "h264_v4l2m2m"
    assert h264[h264.index("-rtsp_transport") + 1] == "tcp" and "-timeout" in h264
    vf = h264[h264.index("-vf") + 1]
    assert vf.startswith("fps=5,") and "min(iw,1920)" in vf and vf.endswith("format=yuv420p")
    assert h264[-5:] == ["-f", "yuv4mpegpipe", "-pix_fmt", "yuv420p", "pipe:1"]
    hevc = ffmpeg_args("ffmpeg", url, 15, {"hwaccel": "drm"}, major=6)
    assert hevc[hevc.index("-hwaccel") + 1] == "drm" and "fps=15" in hevc[hevc.index("-vf") + 1]
    # Software: no loop filter, two threads; FFmpeg 4 has the socket timeout under another name.
    sw = ffmpeg_args("ffmpeg", url, 5, None, threads=2, major=4)
    assert sw[sw.index("-skip_loop_filter") + 1] == "all" and sw[sw.index("-threads") + 1] == "2"
    assert "-stimeout" in sw and "-timeout" not in sw
    # A recording: in real time, round and round.
    rec = ffmpeg_args("ffmpeg", "/videos/door.mp4", 5, None)
    assert rec[rec.index("-stream_loop") + 1] == "-1" and "-re" in rec and "-rtsp_transport" not in rec


# ── YUV4MPEG frames ──────────────────────────────────────────────────────

class Trickle(io.RawIOBase):
    """A pipe that hands over at most `n` bytes a read."""

    def __init__(self, data, n=1000):
        self._b = io.BytesIO(data)
        self._n = n

    def read(self, size=-1):
        return self._b.read(min(self._n, size if size >= 0 else self._n))


def y4m(frames, w=8, h=4):
    head = f"YUV4MPEG2 W{w} H{h} F5:1 Ip A1:1 C420jpeg XYSCSS=420JPEG\n".encode()
    return head + b"".join(b"FRAME\n" + f for f in frames)


def test_frames_are_read_whole_however_the_pipe_hands_them_over():
    size = 8 * 4 * 3 // 2
    data = y4m([bytes([1]) * size, bytes([2]) * size])
    r = Y4MReader(Trickle(data, n=7))
    assert r.header() and (r.width, r.height, r.frame_bytes) == (8, 4, 48)
    assert r.frame() == bytes([1]) * size and r.frame() == bytes([2]) * size
    assert r.frame() is None
    # Half a frame at the end is no frame.
    cut = Y4MReader(io.BytesIO(data[:-10]))
    assert cut.header() and cut.frame() is not None and cut.frame() is None
    with pytest.raises(ValueError):
        Y4MReader(io.BytesIO(b"YUV4MPEG2 W7 H4 C420\n")).header()       # odd: not 4:2:0


@pytest.mark.skipif(not HAS_CV2, reason="needs OpenCV")
def test_a_frame_is_converted_to_colour_once_and_its_grey_needs_no_conversion():
    import cv2

    bgr = np.zeros((36, 64, 3), np.uint8)
    bgr[:, :32] = (255, 0, 0)
    bgr[:, 32:] = (0, 0, 255)
    yuv = cv2.cvtColor(bgr, cv2.COLOR_BGR2YUV_I420)
    f = Frame(yuv.tobytes(), 64, 36, 0.0, 1)
    back = f.bgr()
    assert back.shape == (36, 64, 3) and f.bgr() is back
    assert np.abs(back.astype(int) - bgr.astype(int)).mean() < 6
    assert f.gray().shape == (36, 64) and f.gray()[0, 0] == yuv[0, 0]


# ── FFmpeg's process: hardware first, software when it fails ─────────────

class FakeProc:
    """An FFmpeg run: writes `frames` YUV4MPEG frames (one every `every` s), or
    fails at once with an error; with `hang`, it then writes nothing more and
    stays until it is killed (no frames at all: not even the header, which
    FFmpeg writes with the first decoded frame)."""

    def __init__(self, args, frames=0, error=None, every=0.01, w=8, h=4, hang=False):
        self.args = args
        self.hang = hang
        r_out, w_out = os.pipe()
        r_err, w_err = os.pipe()
        self.stdout = os.fdopen(r_out, "rb", buffering=1 << 16)
        self.stderr = os.fdopen(r_err, "rb")
        self._out = os.fdopen(w_out, "wb", buffering=0)
        self._err = os.fdopen(w_err, "wb", buffering=0)
        self._stop = threading.Event()
        self.killed = False
        threading.Thread(target=self._run, args=(frames, error, every, w, h), daemon=True).start()

    def _run(self, frames, error, every, w, h):
        try:
            if error:
                self._err.write(error.encode() + b"\n")
                return
            if frames or not self.hang:
                self._out.write(f"YUV4MPEG2 W{w} H{h} F5:1 C420jpeg\n".encode())
            for i in range(frames):
                if self._stop.wait(every):
                    return
                self._out.write(b"FRAME\n" + bytes([i % 256]) * (w * h * 3 // 2))
            if self.hang:
                self._stop.wait()
        except (BrokenPipeError, ValueError, OSError):
            pass
        finally:
            for f in (self._out, self._err):
                try:
                    f.close()
                except Exception:
                    pass

    def kill(self):
        self.killed = True
        self._stop.set()

    def wait(self, timeout=None):
        return 0


def test_a_hardware_way_that_fails_gives_way_to_the_next_and_software_last():
    runs = []

    def popen(args, **kw):
        runs.append(args)
        if "-c:v" in args or "-hwaccel" in args:
            return FakeProc(args, error="[h264_v4l2m2m] Could not find a valid device")
        return FakeProc(args, frames=50)

    src = FfmpegSource("rtsp://cam/live", "ffmpeg", 5, ways=[{"hwaccel": "drm"}, {"decoder": "hevc_v4l2m2m"}],
                       info=StreamInfo("hevc", 8, 4, 30), popen=popen)
    src.start()
    try:
        frame, why = src.next(0, timeout=5)
        assert why is None and frame is not None and (frame.width, frame.height) == (8, 4)
        assert len(runs) == 3 and "-hwaccel" in runs[0] and "-c:v" in runs[1] and "-skip_loop_filter" in runs[2]
        assert src.describe() == "software H.265" and not src.hardware
        # The newest frame each time, never one already taken.
        later, _ = src.next(frame.seq, timeout=5)
        assert later.seq > frame.seq
    finally:
        src.close()


def test_ffmpegs_errors_never_carry_the_cameras_login():
    url = "rtsp://admin:s3cret%40pw@10.0.0.9:554/Streaming/Channels/101"
    src = FfmpegSource(url, "ffmpeg", 5, popen=lambda args, **kw: FakeProc(
        args, error=f"[tcp @ 0x5588] Connection to tcp://10.0.0.9:554 failed: Connection refused\n{url}: Connection refused"))
    src.start()
    try:
        frame, why = src.next(0, timeout=3)
        assert frame is None
        assert "s3cret" not in why and "admin" not in why and "10.0.0.9:554/Streaming" in why
    finally:
        src.close()
    assert capture.masked("open rtsp://u:p@cam/x and http://a:b@h/y") == "open rtsp://***:***@cam/x and http://***:***@h/y"
    assert capture.masked("tcp://10.0.0.9:554 failed") == "tcp://10.0.0.9:554 failed"


def test_a_hardware_decoder_that_gives_no_picture_gives_way_to_software_within_the_first_frame_timeout():
    # 2b4b0bca on the test server: its 4K H.264 camera went to the 1080p H.264
    # decoder, which took the stream and gave nothing; the worker's 10 s wait
    # for a frame ran out before the 20 s for a first one, and it connected
    # again to the same decoder, and again.
    runs, told = [], []

    def popen(args, **kw):
        runs.append(args)
        return FakeProc(args, hang=True) if "-c:v" in args else FakeProc(args, frames=50)

    src = FfmpegSource("rtsp://cam/live", "ffmpeg", 5, ways=[{"decoder": "h264_v4l2m2m"}], info=StreamInfo("h264", 8, 4, 13),
                       popen=popen, first_frame_timeout=1.5, on_software=told.append)
    src.start()
    try:
        t0 = time.monotonic()
        frame, why = src.next(0, timeout=0.5)          # the worker's wait, shorter than the first frame's
        assert why is None and frame is not None, why
        assert 1.4 <= time.monotonic() - t0 < 6
        assert len(runs) == 2 and "-skip_loop_filter" in runs[1] and src.describe() == "software H.264"
        assert told == ["no picture in 1 s"]
    finally:
        src.close()


def test_a_camera_that_gives_no_picture_or_stops_giving_them_says_so():
    src = FfmpegSource("rtsp://cam/live", "ffmpeg", 5, popen=lambda args, **kw: FakeProc(args, hang=True), first_frame_timeout=1.0)
    src.start()
    try:
        t0 = time.monotonic()
        frame, why = src.next(0, timeout=0.3)
        assert frame is None and why == "no picture in 1 s" and time.monotonic() - t0 >= 0.95
    finally:
        src.close()
    # Frames, then none: after the worker's wait (not the first frame's).
    src = FfmpegSource("rtsp://cam/live", "ffmpeg", 5, popen=lambda args, **kw: FakeProc(args, frames=3, hang=True),
                       first_frame_timeout=30)
    src.start()
    try:
        frame, why = src.next(0, timeout=5)
        assert frame is not None
        last = frame.seq
        while True:
            t0 = time.monotonic()
            frame, why = src.next(last, timeout=1)
            if frame is None:
                break
            last = frame.seq
        assert why == "no frame for 1 s" and 0.9 <= time.monotonic() - t0 < 5
    finally:
        src.close()


def test_the_manager_remembers_a_hardware_decoder_that_gave_a_camera_no_picture(tmp_path, monkeypatch):
    from gateway.service.edge.manager import EdgeManager

    root = pi4_root(tmp_path, coral=False, throttled=None)
    device = hardware.Device("Raspberry Pi 4 Model B", "rpi4", 4, True, None, hardware.v4l2_decoders(root), PI_FFMPEG, [], None)
    m = EdgeManager(SimpleNamespace(gateway_id="gw-1", engine_url=None), request=lambda *a, **k: (200, {}), device=device)
    m.cameras = {"cam": {}}
    stream = {"info": StreamInfo("h264", 1920, 1080, 25)}
    probed = []
    monkeypatch.setattr(capture, "ffmpeg_path", lambda: "/usr/bin/ffmpeg")
    monkeypatch.setattr(capture, "probe", lambda url, ffprobe=None, timeout=15.0, major=0: probed.append(url) or stream["info"])

    class Source:
        def __init__(self, url, ffmpeg, rate, ways, info, threads=2, major=0, on_software=None):
            self.ways, self.info, self.threads, self.on_software = ways, info, threads, on_software

        def start(self):
            pass

    monkeypatch.setattr(capture, "FfmpegSource", Source)
    open_source = m.source_for("cam", "rtsp://cam/live")
    first = open_source(5)
    assert first.ways == [{"decoder": "h264_v4l2m2m"}] and first.threads == 2
    assert m.decode_plan.usage()["h264"]["used_mpx"] == pytest.approx(51.8, abs=0.1)
    # The decoder took the stream and gave nothing: software, and its share is free again.
    first.on_software("no picture in 20 s")
    note = m.decode_notes["cam"]
    assert note == "the hardware H.264 decoder gave this camera no picture (no picture in 20 s): it decodes in software"
    assert m.decode_plan.usage()["h264"]["used_mpx"] == 0
    # The next connection: software at once, not the decoder again.
    again = open_source(5)
    assert again.ways == [] and again.on_software is None and m.decode_notes["cam"] == note
    # The camera set to H.265 (it is probed at each connection): the hardware again.
    stream["info"] = StreamInfo("hevc", 1920, 1080, 25)
    third = open_source(5)
    assert third.ways[0] == {"hwaccel": "drm"} and "cam" not in m.decode_notes and len(probed) == 3
    # A 4K H.264 stream never goes to the H.264 decoder, and the console says why.
    stream["info"] = StreamInfo("h264", 3840, 2160, 13)
    fourth = open_source(5)
    assert fourth.ways == [] and "(1920x1080 at most)" in m.decode_notes["cam"]
    assert m.decode_plan.usage() == {"h264": {"used_mpx": 0, "budget_mpx": 124.4}, "hevc": {"used_mpx": 0, "budget_mpx": 497.7}}
    # A probe that fails keeps what the stream carried last.
    stream["info"] = None
    assert open_source(5).info.width == 3840


def test_a_working_hardware_decoder_is_kept():
    src = FfmpegSource("rtsp://cam/live", "ffmpeg", 5, ways=[{"decoder": "h264_v4l2m2m"}], info=StreamInfo("h264", 8, 4, 30),
                       popen=lambda args, **kw: FakeProc(args, frames=50))
    src.start()
    try:
        frame, why = src.next(0, timeout=5)
        assert frame is not None and src.describe() == "hardware H.264 (h264_v4l2m2m)"
    finally:
        src.close()


def test_more_frames_at_once_for_live_view_and_fewer_only_after_a_while(monkeypatch):
    runs = []
    src = FfmpegSource("rtsp://cam/live", "ffmpeg", 5, popen=lambda args, **kw: runs.append(args) or FakeProc(args, frames=500))
    src.start()
    try:
        src.want_rate(15, now=100.0)
        assert src.rate == 15 and "fps=15" in runs[-1][runs[-1].index("-vf") + 1] and len(runs) == 2
        src.want_rate(5, now=101.0)                      # they may look again in a moment
        src.want_rate(5, now=101.0 + capture.RATE_DOWN_AFTER - 1)
        assert src.rate == 15 and len(runs) == 2
        src.want_rate(5, now=101.0 + capture.RATE_DOWN_AFTER)
        assert src.rate == 5 and len(runs) == 3 and src.restarts == 2
        frame, _ = src.next(0, timeout=5)
        assert frame is not None
    finally:
        src.close()


def test_a_stream_that_stops_says_so():
    src = FfmpegSource("rtsp://cam/live", "ffmpeg", 5, popen=lambda args, **kw: FakeProc(args, frames=2))
    src.start()
    try:
        seen, last = 0, 0
        while True:
            frame, why = src.next(last, timeout=3)
            if frame is None:
                break
            seen, last = seen + 1, frame.seq
        assert seen >= 1 and why == "the stream ended"
    finally:
        src.close()


@pytest.mark.skipif(not (FFMPEG and HAS_CV2), reason="needs ffmpeg and OpenCV")
def test_the_real_ffmpeg_decodes_a_recording_a_few_frames_a_second(tmp_path):
    clip = tmp_path / "door.mp4"
    made = subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25",
                           "-t", "2", "-pix_fmt", "yuv420p", str(clip)], capture_output=True)
    if made.returncode != 0:
        pytest.skip("this ffmpeg cannot encode a test clip")
    src = FfmpegSource(str(clip), FFMPEG, 5)
    src.start()
    try:
        frames, last = [], 0
        t0 = time.monotonic()
        while len(frames) < 7:
            frame, why = src.next(last, timeout=10)
            assert frame is not None, why
            frames.append(frame)
            last = frame.seq
        elapsed = time.monotonic() - t0
        assert all((f.width, f.height) == (320, 240) for f in frames)
        assert frames[-1].bgr().shape == (240, 320, 3) and frames[-1].bgr().std() > 10     # a picture, in colour
        # Five a second, in real time: 1.2 s of the clip (FFmpeg reads its first
        # half second at once, then at the clip's own pace).
        assert elapsed > 0.5, elapsed
    finally:
        src.close()


# ── searching only when something moved ──────────────────────────────────

@pytest.mark.skipif(not HAS_CV2, reason="needs OpenCV")
def test_a_still_picture_is_searched_only_now_and_then():
    gate = MotionGate(every=2.0)
    still = np.full((1080, 1920), 90, np.uint8)
    assert gate.due(still, 0.0, following=False)           # the first
    assert not gate.due(still.copy(), 0.2, following=False)
    assert not gate.due(still.copy(), 1.9, following=False)
    assert gate.due(still.copy(), 2.0, following=False)    # every couple of seconds regardless
    assert gate.due(still.copy(), 2.2, following=True)     # somebody is being followed
    moved = still.copy()
    moved[400:700, 900:1000] = 200                         # somebody walks in
    assert gate.due(moved, 2.4, following=False)
    assert gate.skipped == 2
    # Noise (a night picture's grain) is not movement.
    quiet = MotionGate(every=2.0)
    assert quiet.due(still, 0.0, following=False)
    noisy = (still.astype(int) + np.random.default_rng(1).integers(-4, 5, still.shape)).clip(0, 255).astype(np.uint8)
    assert not quiet.due(noisy, 0.5, following=False)


# ── the camera's worker, on FFmpeg's frames ──────────────────────────────

class FakeFrame:
    def __init__(self, seq, moved):
        self.seq, self.moved, self.width, self.height = seq, moved, 64, 36

    def bgr(self):
        return f"image-{self.seq}"

    def gray(self):
        return self.moved


class FakeSource:
    def __init__(self, frames):
        self.info = StreamInfo("hevc", 1920, 1080, 30)
        self._frames = list(frames)
        self.rates = []
        self.closed = False

    def describe(self):
        return "hardware H.265 (drm)"

    def want_rate(self, rate, now=None):
        self.rates.append(rate)

    def next(self, after, timeout=10.0):
        time.sleep(0.05)  # a little slower than the searches' 25 a second: each frame is up for one
        if not self._frames:
            return None, "the stream ended"
        return self._frames.pop(0), None

    def close(self):
        self.closed = True


class FakeGate:
    def __init__(self):
        self.skipped = 0

    def due(self, gray, now, following):
        if gray:
            return True
        self.skipped += 1
        return False


def test_the_worker_searches_frames_where_something_moved_and_asks_for_more_while_watched():
    searched = []

    class Detector:
        def detect(self, frame):
            searched.append(frame)
            return []

    # Frame 1 moves, 2-9 do not, 10 moves; then the stream ends.
    sources = [FakeSource([FakeFrame(i, i in (1, 10)) for i in range(1, 11)]), FakeSource([])]
    opened = []

    def open_source(rate):
        opened.append(rate)
        return sources[min(len(opened) - 1, 1)]

    w = CameraWorker("cam", "rtsp://x", on_report=lambda *a: None, detector_factory=Detector, crop=lambda f, d: None,
                     fps=25.0, label="Door", encode=lambda frame, width, q: (b"jpeg", 1.0, 64, 36),
                     source=open_source, preview_fps=15.0, gate=FakeGate())
    w.want_preview()
    w.start()
    try:
        for _ in range(300):
            if len(opened) >= 2:
                break
            time.sleep(0.02)
    finally:
        w.stop()
        w.join(5)
    assert searched[:2] == ["image-1", "image-10"] and len(searched) == 2
    assert w.stats["still_skipped"] == 8
    assert w.stats["decoder"] == "hardware H.265 (drm)" and w.stats["stream"]["codec"] == "hevc"
    # Watched: live view's rate, never above what the camera sends.
    assert opened[0] == 25.0 and set(sources[0].rates) == {25.0}
    assert sources[0].closed and w.stats["reconnects"] >= 1
    assert w.wanted_rate(30.0) == 25.0 and w.wanted_rate(10.0) == 10.0


@pytest.mark.skipif(not (FFMPEG and HAS_CV2), reason="needs ffmpeg and OpenCV")
def test_the_real_ffmpeg_falls_back_to_software_where_the_hardware_decoder_is_missing(tmp_path):
    clip = tmp_path / "door.mp4"
    made = subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25",
                           "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(clip)], capture_output=True)
    if made.returncode != 0:
        pytest.skip("this ffmpeg cannot encode H.264")
    # This machine has no V4L2 decoder, nor a DRM device: both hardware ways fail, as a busy one would.
    src = FfmpegSource(str(clip), FFMPEG, 5, ways=[{"decoder": "h264_v4l2m2m"}, {"hwaccel": "drm"}],
                       info=StreamInfo("h264", 320, 240, 25), first_frame_timeout=8)
    src.start()
    try:
        frame, why = src.next(0, timeout=30)
        assert frame is not None, why
        assert src.describe() == "software H.264" and frame.bgr().shape == (240, 320, 3)
    finally:
        src.close()
