"""
What this device has for video and faces, read once: its board (a Raspberry
Pi's, from its device tree), its processor (cores, NEON), the hardware video
decoders Linux offers (V4L2) and whether the FFmpeg here can use them, AI
accelerators, and whether the board is being slowed down (a Raspberry Pi's
firmware says when it throttles: too hot, or too little power). Nothing is
installed or changed.

A Raspberry Pi 4 has no NPU and no "TOPS" of its own. What it has besides its
four Cortex-A72 cores (NEON, which OpenCV and ONNX Runtime use) is in its
VideoCore VI: an H.264 decoder, about 1080p60 in all and no picture bigger
than 1080p (V4L2 M2M, /dev/video10, "bcm2835-codec-decode": a 4K H.264
camera decodes in software), and an HEVC decoder good for 4Kp60 ("rpivid",
/dev/video19). Decoding a camera's 1080p stream in software takes one to
three of the four cores (H.265 the most): that, not finding faces, is what
fills a Raspberry Pi. An accelerator is an add-on: a Coral USB Accelerator
(an Edge TPU, 4 TOPS) on a USB 3 port; a Raspberry Pi 5 takes a Hailo-8L
(13 TOPS) on PCIe, and has the HEVC decoder only (no H.264 one).
"""
from __future__ import annotations

import glob
import os
import platform
import shutil
import subprocess
from typing import Any, Dict, List, Optional

# The decoders' names in /sys/class/video4linux/*/name, and what they decode.
V4L2_DECODERS = {
    "bcm2835-codec-decode": "h264",   # Raspberry Pi 3 and 4: stateful, V4L2 M2M
    "rpivid": "hevc",                 # Raspberry Pi 4: stateless (V4L2 request API)
    "rpi-hevc-dec": "hevc",           # Raspberry Pi 4 and 5, newer kernels
}

# What each board's decoders get through in all, in megapixels a second.
_P1080 = 1920 * 1080 / 1e6
DECODE_BUDGET = {
    "rpi3": {"h264": _P1080 * 30},
    "rpi4": {"h264": _P1080 * 60, "hevc": _P1080 * 4 * 60},
    "rpi5": {"hevc": _P1080 * 4 * 60},
}

# The biggest picture each decoder takes (its driver's limits). The Raspberry
# Pi's H.264 decoder is 1080p's (H.264 level 4.2, at most 1920 on a side):
# however few frames a 4K H.264 camera sends, it does not decode them. The
# HEVC decoder takes up to 4096 on a side.
_H264_1080P = {"max_width": 1920, "max_height": 1920, "max_pixels": 1920 * 1088, "max_size": "1920x1080"}
_HEVC_4K = {"max_width": 4096, "max_height": 4096, "max_pixels": 4096 * 4096, "max_size": "4096x4096"}
DECODER_LIMITS = {
    "bcm2835-codec-decode": _H264_1080P,
    "rpivid": _HEVC_4K,
    "rpi-hevc-dec": _HEVC_4K,
}

# The FFmpeg decoders that use them (FFmpeg's own names).
FFMPEG_DECODERS = {"h264": "h264_v4l2m2m", "hevc": "hevc_v4l2m2m"}

# USB ids of a Coral USB Accelerator, before and after its firmware loads.
_CORAL_USB = {("1a6e", "089a"), ("18d1", "9302")}

# The Raspberry Pi firmware's throttling flags (vcgencmd get_throttled).
_THROTTLE_FLAGS = {
    0: "under-voltage now",
    1: "frequency capped now",
    2: "throttled now",
    3: "soft temperature limit now",
    16: "under-voltage since boot",
    17: "frequency capped since boot",
    18: "throttled since boot",
    19: "soft temperature limit since boot",
}


def _read(path: str) -> Optional[str]:
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read().replace("\x00", "").strip()
    except OSError:
        return None


def model(root: str = "/") -> Optional[str]:
    """The board's name, as its device tree or firmware tables give it."""
    for p in ("proc/device-tree/model", "sys/firmware/devicetree/base/model"):
        text = _read(os.path.join(root, p))
        if text:
            return text[:120]
    return None


def board(name: Optional[str]) -> str:
    """rpi5, rpi4, rpi3, rpi (another Raspberry Pi), jetson or generic."""
    low = (name or "").lower()
    if "raspberry pi" in low:
        for n in ("5", "4", "3"):
            if f"raspberry pi {n}" in low or f"raspberry pi compute module {n}" in low or f"raspberry pi {n}00" in low:
                return f"rpi{n}"
        if "raspberry pi 400" in low:
            return "rpi4"
        return "rpi"
    if "jetson" in low or "nvidia" in low:
        return "jetson"
    return "generic"


def neon(root: str = "/") -> bool:
    """Whether the processor has NEON (ARM's SIMD): always on 64-bit ARM."""
    machine = platform.machine().lower()
    if machine in ("aarch64", "arm64"):
        return True
    if machine.startswith("arm"):
        info = (_read(os.path.join(root, "proc/cpuinfo")) or "").lower()
        return any(line.startswith("features") and " neon" in line for line in info.splitlines())
    return False


def v4l2_decoders(root: str = "/") -> List[Dict[str, Any]]:
    """The hardware video decoders Linux has: their codec, device, and whether
    this account may open them (the video group)."""
    out = []
    for d in sorted(glob.glob(os.path.join(root, "sys/class/video4linux/video*"))):
        name = _read(os.path.join(d, "name")) or ""
        codec = V4L2_DECODERS.get(name)
        if not codec:
            continue
        dev = os.path.join(root, "dev", os.path.basename(d))
        out.append({
            "codec": codec,
            "name": name,
            "device": "/dev/" + os.path.basename(d),
            "usable": os.access(dev, os.R_OK | os.W_OK),
        })
    return out


def ffmpeg_info(ffmpeg: Optional[str] = None, timeout: float = 8.0) -> Dict[str, Any]:
    """The FFmpeg program here: its path, version, decoders and hardware
    accelerations ({} without one)."""
    exe = ffmpeg or shutil.which("ffmpeg")
    if not exe:
        return {}
    info: Dict[str, Any] = {"path": exe, "decoders": [], "hwaccels": []}

    def run(*args: str) -> str:
        try:
            return subprocess.run([exe, "-hide_banner", *args], capture_output=True, text=True, timeout=timeout).stdout
        except Exception:
            return ""

    version = run("-version").splitlines()[:1]
    if version:
        info["version"] = version[0].replace("ffmpeg version ", "")[:80]
    wanted = set(FFMPEG_DECODERS.values()) | {"h264", "hevc"}
    for line in run("-decoders").splitlines():
        parts = line.split()
        if len(parts) >= 2 and parts[0].startswith("V") and parts[1] in wanted:
            info["decoders"].append(parts[1])
    lines = run("-hwaccels").splitlines()
    if lines and lines[0].lower().startswith("hardware acceleration methods"):
        lines = lines[1:]
    info["hwaccels"] = [l.strip() for l in lines if l.strip()]
    probe = shutil.which("ffprobe") or (os.path.join(os.path.dirname(exe), "ffprobe") if os.path.isfile(os.path.join(os.path.dirname(exe), "ffprobe")) else None)
    if probe:
        info["ffprobe"] = probe
    return info


def accelerators(root: str = "/") -> List[Dict[str, Any]]:
    """AI accelerators attached: a Coral Edge TPU (USB or PCIe), a Hailo."""
    out: List[Dict[str, Any]] = []
    for d in glob.glob(os.path.join(root, "sys/bus/usb/devices/*")):
        ids = ((_read(os.path.join(d, "idVendor")) or "").lower(), (_read(os.path.join(d, "idProduct")) or "").lower())
        if ids in _CORAL_USB:
            speed = _read(os.path.join(d, "speed"))
            item = {"kind": "edgetpu", "name": "Coral USB Accelerator", "bus": "usb", "tops": 4}
            if speed and speed.isdigit():
                item["usb_mbps"] = int(speed)
            out.append(item)
    for dev in sorted(glob.glob(os.path.join(root, "dev/apex_*"))):
        out.append({"kind": "edgetpu", "name": "Coral Edge TPU (PCIe)", "bus": "pcie", "device": "/dev/" + os.path.basename(dev), "tops": 4})
    for dev in sorted(glob.glob(os.path.join(root, "dev/hailo*"))):
        out.append({"kind": "hailo", "name": "Hailo AI accelerator", "bus": "pcie", "device": "/dev/" + os.path.basename(dev)})
    return out


def throttled(root: str = "/") -> Optional[Dict[str, Any]]:
    """A Raspberry Pi's firmware flags, when it says: too hot or too little power."""
    raw = _read(os.path.join(root, "sys/devices/platform/soc/soc:firmware/get_throttled"))
    if raw is None:
        return None
    try:
        value = int(raw, 16)
    except ValueError:
        return None
    return {"value": hex(value), "flags": [text for bit, text in _THROTTLE_FLAGS.items() if value & (1 << bit)]}


def memory_mb(root: str = "/") -> Optional[int]:
    for line in (_read(os.path.join(root, "proc/meminfo")) or "").splitlines():
        if line.startswith("MemTotal:"):
            try:
                return int(line.split()[1]) // 1024
            except (IndexError, ValueError):
                return None
    return None


class Device:
    """What this device has (read once: `Device.read()`)."""

    def __init__(self, name: Optional[str], kind: str, cores: int, has_neon: bool, mem_mb: Optional[int],
                 decoders: List[Dict[str, Any]], ffmpeg: Dict[str, Any], accel: List[Dict[str, Any]],
                 throttle: Optional[Dict[str, Any]] = None, root: Optional[str] = None):
        self.name = name
        # Where /sys is read from again (throttling changes as the board warms); None: never.
        self.root = root
        self.kind = kind
        self.cores = max(1, cores)
        self.neon = has_neon
        self.memory_mb = mem_mb
        self.decoders = decoders
        self.ffmpeg = ffmpeg
        self.accelerators = accel
        self.throttle = throttle

    @classmethod
    def read(cls, root: str = "/", ffmpeg: Optional[str] = None) -> "Device":
        name = model(root)
        return cls(name, board(name), os.cpu_count() or 1, neon(root), memory_mb(root),
                   v4l2_decoders(root), ffmpeg_info(ffmpeg), accelerators(root), throttled(root), root=root)

    @property
    def small(self) -> bool:
        """A board with a few slow cores (a Raspberry Pi's): frames are searched smaller."""
        return self.kind in ("rpi3", "rpi4", "rpi") or (self.kind == "generic" and self.cores <= 4 and platform.machine().lower().startswith(("arm", "aarch")))

    def hardware_codecs(self) -> Dict[str, Dict[str, Any]]:
        """The codecs this device decodes in hardware, and how FFmpeg reaches
        each: {"h264": {"ways": [{"decoder": "h264_v4l2m2m"}], "budget_mpx": ...,
        "max_width": ...}, "hevc": {"ways": [{"hwaccel": "drm"}, ...], ...}}.
        Only those whose device this account may open and this FFmpeg can drive."""
        if not self.ffmpeg:
            return {}
        decoders = set(self.ffmpeg.get("decoders") or [])
        hwaccels = set(self.ffmpeg.get("hwaccels") or [])
        out: Dict[str, Dict[str, Any]] = {}
        budget = DECODE_BUDGET.get(self.kind, {})
        for d in self.decoders:
            if not d.get("usable"):
                continue
            codec = d["codec"]
            ways: List[Dict[str, Any]] = []
            if codec == "hevc":
                # The stateless HEVC decoder: Raspberry Pi's FFmpeg reaches it
                # through its DRM hardware acceleration (V4L2 requests).
                for accel in ("drm", "v4l2request"):
                    if accel in hwaccels:
                        ways.append({"hwaccel": accel})
            if FFMPEG_DECODERS[codec] in decoders:
                ways.append({"decoder": FFMPEG_DECODERS[codec]})
            if ways and codec not in out:
                out[codec] = {"ways": ways, "device": d["device"],
                              "budget_mpx": round(budget.get(codec, _P1080 * 60), 1),
                              **DECODER_LIMITS.get(d.get("name", ""), {})}
        return out

    def describe(self) -> Dict[str, Any]:
        """For the heartbeat: what the console shows about the device's hardware."""
        if self.root is not None:
            self.throttle = throttled(self.root)
        hw = self.hardware_codecs()
        out: Dict[str, Any] = {
            "board": self.name,
            "kind": self.kind,
            "cores": self.cores,
            "neon": self.neon,
            "decoders": [
                {**{k: d[k] for k in ("codec", "device", "usable")},
                 "used": d["codec"] in hw,
                 **({"budget_mpx": hw[d["codec"]]["budget_mpx"]} if d["codec"] in hw else {}),
                 **({"max_size": DECODER_LIMITS[d["name"]]["max_size"]} if d.get("name") in DECODER_LIMITS else {})}
                for d in self.decoders
            ],
            "ffmpeg": (self.ffmpeg.get("version") or "yes") if self.ffmpeg else None,
            "accelerators": self.accelerators,
        }
        if self.memory_mb:
            out["memory_mb"] = self.memory_mb
        if self.throttle:
            out["throttled"] = self.throttle
        notes = []
        if any(not d.get("usable") for d in self.decoders):
            notes.append("this device's video decoders are not open to the gateway's account: run the installer again (it adds it to the video group)")
        if self.decoders and not self.ffmpeg:
            notes.append("no FFmpeg here: streams decode in software (apt install ffmpeg)")
        if self.kind.startswith("rpi") and not self.accelerators:
            notes.append("no AI accelerator: faces are found on the processor (NEON)")
        if self.throttle and any("now" in f for f in self.throttle.get("flags", [])):
            notes.append("the board is slowing itself down (" + ", ".join(f for f in self.throttle["flags"] if "now" in f)
                         + "): give it a heatsink or fan and a 5 V 3 A supply")
        if notes:
            out["notes"] = notes
        return out
