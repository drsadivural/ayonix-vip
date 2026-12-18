"""The device's own state for the dashboard (gateway/service/edge/sysinfo.py)."""
from __future__ import annotations

import sys
import time
from types import SimpleNamespace

import pytest

from gateway.service.edge import sysinfo


@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="reads /proc")
def test_a_linux_device_reports_processor_memory_and_disk(tmp_path):
    mon = sysinfo.SystemMonitor(disk_path=str(tmp_path))
    first = mon.snapshot()
    assert first["cpu"]["cores"] >= 1 and first["cpu"]["percent"] is None   # nothing to compare with yet
    assert first["memory"]["total"] > first["memory"]["available"] > 0
    assert first["disk"]["total"] > 0 and first["disk"]["path"] == str(tmp_path)
    # /proc/stat counts in ticks (a hundredth of a second): measure over a few.
    for _ in range(40):
        time.sleep(0.05)
        second = mon.snapshot()
        if second["cpu"]["percent"] is not None:
            break
    assert 0.0 <= second["cpu"]["percent"] <= 100.0


def test_graphics_and_ai_accelerators_report_their_load(monkeypatch):
    sysfs = {
        "/sys/class/devfreq/fb000000.gpu/load": "12@300000000Hz",
        "/sys/class/devfreq/fdab0000.npu/load": "35@1000000000Hz",
        "/sys/class/devfreq/dmc/load": "50@2112000000Hz",       # memory clock: not an accelerator
    }
    monkeypatch.setattr(sysinfo.glob, "glob", lambda pattern: sorted({p.rsplit("/", 1)[0] for p in sysfs})
                        if pattern == "/sys/class/devfreq/*" else [])
    monkeypatch.setattr(sysinfo, "_read", lambda path: sysfs.get(path))
    monkeypatch.setattr(sysinfo.shutil, "which", lambda name: None)
    assert sysinfo.SystemMonitor.accelerators(sysinfo.SystemMonitor.__new__(sysinfo.SystemMonitor)) == [
        {"name": "fb000000.gpu", "kind": "gpu", "percent": 12.0},
        {"name": "fdab0000.npu", "kind": "npu", "percent": 35.0},
    ]


def test_an_nvidia_card_reports_its_use_memory_and_temperature(monkeypatch):
    monkeypatch.setattr(sysinfo.shutil, "which", lambda name: "/usr/bin/nvidia-smi")
    monkeypatch.setattr(sysinfo.subprocess, "run", lambda *a, **k: SimpleNamespace(
        stdout="NVIDIA RTX A2000, 37, 1024, 6144, 55\n"))
    (gpu,) = sysinfo.SystemMonitor._nvidia()
    assert gpu == {"name": "NVIDIA RTX A2000", "kind": "gpu", "percent": 37.0,
                   "memory_used": 1024 * 2**20, "memory_total": 6144 * 2**20, "temperature": 55.0}


def test_the_processor_temperature_prefers_the_cpu_zone(monkeypatch):
    zones = {"/sys/class/thermal/thermal_zone0/type": "gpu-thermal", "/sys/class/thermal/thermal_zone0/temp": "61000",
             "/sys/class/thermal/thermal_zone1/type": "cpu-thermal", "/sys/class/thermal/thermal_zone1/temp": "48250"}
    monkeypatch.setattr(sysinfo.glob, "glob", lambda pattern: ["/sys/class/thermal/thermal_zone0",
                                                              "/sys/class/thermal/thermal_zone1"])
    monkeypatch.setattr(sysinfo, "_read", lambda path: zones.get(path))
    assert sysinfo.SystemMonitor.cpu_temperature() == 48.2
