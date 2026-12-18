"""
How the device itself is doing, for the console's dashboard: processor, memory,
disk, graphics or AI accelerator, and temperature. Sent with each heartbeat
(stats.system).

Read from the operating system directly (/proc and /sys on Linux), with
psutil where it happens to be installed (Windows, macOS), so nothing new has
to be installed on the device. Every reading is optional: a value the device
does not give is left out, never guessed.
"""
from __future__ import annotations

import glob
import os
import platform
import shutil
import subprocess
import time
from typing import Any, Dict, List, Optional, Tuple


def _read(path: str) -> Optional[str]:
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read().strip()
    except OSError:
        return None


def _psutil():
    try:
        import psutil  # type: ignore

        return psutil
    except Exception:
        return None


class SystemMonitor:
    """`snapshot()` -> the device's state now. Processor use is measured
    between two snapshots (the first one reads it over a short moment)."""

    def __init__(self, disk_path: Optional[str] = None):
        self.disk_path = disk_path or os.path.expanduser("~")
        self._cpu_prev: Optional[Tuple[int, int]] = None
        self._model = self._device_model()

    # ── processor ────────────────────────────────────────────
    @staticmethod
    def _proc_stat() -> Optional[Tuple[int, int]]:
        """(idle, total) jiffies from /proc/stat's first line."""
        line = (_read("/proc/stat") or "").splitlines()[:1]
        if not line or not line[0].startswith("cpu "):
            return None
        try:
            values = [int(v) for v in line[0].split()[1:]]
        except ValueError:
            return None
        idle = values[3] + (values[4] if len(values) > 4 else 0)  # idle + iowait
        return idle, sum(values[:8])

    def cpu_percent(self) -> Optional[float]:
        """Use since the last call; None on the first (nothing to measure against
        yet, and waiting here would hold up the heartbeat)."""
        now = self._proc_stat()
        if now is not None:
            prev, self._cpu_prev = self._cpu_prev, now
            if prev is None:
                return None
            d_total, d_idle = now[1] - prev[1], now[0] - prev[0]
            if d_total <= 0:
                return None
            return round(max(0.0, min(100.0, 100.0 * (d_total - d_idle) / d_total)), 1)
        ps = _psutil()
        if ps is not None:
            first = self._cpu_prev is None
            self._cpu_prev = (0, 0)
            try:
                value = float(ps.cpu_percent(interval=None))
            except Exception:
                return None
            return None if first else round(value, 1)
        return None

    # ── memory ───────────────────────────────────────────────
    @staticmethod
    def memory() -> Optional[Dict[str, Any]]:
        text = _read("/proc/meminfo")
        if text:
            info: Dict[str, int] = {}
            for line in text.splitlines():
                parts = line.replace(":", " ").split()
                if len(parts) >= 2 and parts[1].isdigit():
                    info[parts[0]] = int(parts[1]) * 1024
            total = info.get("MemTotal")
            avail = info.get("MemAvailable", info.get("MemFree"))
            if total and avail is not None:
                used = total - avail
                return {"total": total, "available": avail, "used": used, "percent": round(100.0 * used / total, 1)}
        ps = _psutil()
        if ps is not None:
            try:
                vm = ps.virtual_memory()
                return {"total": int(vm.total), "available": int(vm.available), "used": int(vm.total - vm.available),
                        "percent": round(float(vm.percent), 1)}
            except Exception:
                return None
        return None

    # ── disk ─────────────────────────────────────────────────
    def disk(self) -> Optional[Dict[str, Any]]:
        try:
            du = shutil.disk_usage(self.disk_path)
        except OSError:
            return None
        used = du.total - du.free
        return {"path": self.disk_path, "total": int(du.total), "free": int(du.free), "used": int(used),
                "percent": round(100.0 * used / du.total, 1) if du.total else None}

    # ── graphics / AI accelerators ───────────────────────────
    @staticmethod
    def _nvidia() -> List[Dict[str, Any]]:
        exe = shutil.which("nvidia-smi")
        if not exe:
            return []
        try:
            out = subprocess.run(
                [exe, "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu",
                 "--format=csv,noheader,nounits"],
                capture_output=True, text=True, timeout=3,
            ).stdout
        except Exception:
            return []
        gpus = []
        for line in out.splitlines():
            parts = [p.strip() for p in line.split(",")]
            if len(parts) < 5:
                continue

            def num(s: str) -> Optional[float]:
                try:
                    return float(s)
                except ValueError:
                    return None

            used, total = num(parts[2]), num(parts[3])
            gpus.append({
                "name": parts[0][:80], "kind": "gpu", "percent": num(parts[1]),
                "memory_used": int(used * 1024 * 1024) if used is not None else None,
                "memory_total": int(total * 1024 * 1024) if total is not None else None,
                "temperature": num(parts[4]),
            })
        return gpus

    @staticmethod
    def _devfreq() -> List[Dict[str, Any]]:
        """GPUs and NPUs that Linux runs at a varying clock (Mali, Rockchip NPU,
        Jetson): their load, "45@800000000Hz" in /sys/class/devfreq/*/load."""
        out = []
        for dev in sorted(glob.glob("/sys/class/devfreq/*")):
            name = os.path.basename(dev)
            low = name.lower()
            kind = "npu" if "npu" in low else "gpu" if ("gpu" in low or "mali" in low) else None
            if kind is None:
                continue
            load = _read(os.path.join(dev, "load"))
            percent = None
            if load:
                head = load.split("@", 1)[0].strip()
                try:
                    percent = float(head)
                    if percent > 100:  # some report per-mille
                        percent = percent / 10.0
                except ValueError:
                    percent = None
            out.append({"name": name[:80], "kind": kind, "percent": percent})
        for path in ("/sys/devices/gpu.0/load", "/sys/devices/platform/gpu.0/load"):  # Jetson: 0-1000
            load = _read(path)
            if load and load.isdigit():
                out.append({"name": "Jetson GPU", "kind": "gpu", "percent": round(int(load) / 10.0, 1)})
                break
        return out

    def accelerators(self) -> List[Dict[str, Any]]:
        return (self._nvidia() + self._devfreq())[:8]

    # ── temperature ──────────────────────────────────────────
    @staticmethod
    def cpu_temperature() -> Optional[float]:
        best = None
        for zone in sorted(glob.glob("/sys/class/thermal/thermal_zone*")):
            kind = (_read(os.path.join(zone, "type")) or "").lower()
            raw = _read(os.path.join(zone, "temp"))
            if not raw or not raw.lstrip("-").isdigit():
                continue
            c = int(raw) / 1000.0
            if "cpu" in kind or "soc" in kind or "x86_pkg" in kind:
                return round(c, 1)
            if best is None:
                best = c
        if best is not None:
            return round(best, 1)
        ps = _psutil()
        if ps is not None and hasattr(ps, "sensors_temperatures"):
            try:
                for entries in (ps.sensors_temperatures() or {}).values():
                    for e in entries:
                        if e.current:
                            return round(float(e.current), 1)
            except Exception:
                return None
        return None

    @staticmethod
    def _device_model() -> Optional[str]:
        model = _read("/proc/device-tree/model") or _read("/sys/firmware/devicetree/base/model")
        if model:
            return model.replace("\x00", "").strip()[:120] or None
        vendor, product = _read("/sys/class/dmi/id/sys_vendor"), _read("/sys/class/dmi/id/product_name")
        both = " ".join(x for x in (vendor, product) if x and x.lower() not in ("default string", "to be filled by o.e.m."))
        return both[:120] or None

    @staticmethod
    def uptime() -> Optional[int]:
        text = _read("/proc/uptime")
        if text:
            try:
                return int(float(text.split()[0]))
            except (ValueError, IndexError):
                return None
        ps = _psutil()
        if ps is not None:
            try:
                return int(time.time() - ps.boot_time())
            except Exception:
                return None
        return None

    def snapshot(self) -> Dict[str, Any]:
        cores = os.cpu_count() or None
        cpu: Dict[str, Any] = {"percent": self.cpu_percent(), "cores": cores}
        try:
            cpu["load1"] = round(os.getloadavg()[0], 2)
        except (AttributeError, OSError):
            pass
        snap: Dict[str, Any] = {
            "cpu": cpu,
            "memory": self.memory(),
            "disk": self.disk(),
            "accelerators": self.accelerators(),
            "temperature": self.cpu_temperature(),
            "uptime": self.uptime(),
            "model": self._model,
            "machine": platform.machine(),
            "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        return {k: v for k, v in snap.items() if v is not None}
