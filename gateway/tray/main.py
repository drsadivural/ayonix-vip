"""
Ayonix Camera Gateway — System Tray (Windows) / Menu Bar (macOS) UI

Uses pystray for cross-platform tray icon with a simple menu:
  - Status indicator (paired / unpaired, online / offline)
  - Pair / Re-pair action (enter pairing code)
  - Open SaaS Portal
  - Diagnostics (copy log path)
  - Quit

The tray app connects to the existing local FastAPI service.
"""

import builtins
import sys
import platform
import time
from pathlib import Path

try:
    from build_info import emit_version_if_requested, identity_dict, identity_line
    if emit_version_if_requested(sys.argv, "AyonixGatewayTray"):
        sys.exit(0)
except SystemExit:
    raise
except Exception:
    def identity_dict(executable: str = "AyonixGatewayTray") -> dict[str, str]:
        return {"executable": executable, "build_identity": "unavailable"}

    def identity_line(executable: str = "AyonixGatewayTray") -> str:
        return f"BUILD_IDENTITY executable={executable} unavailable=true"

CONFIG_DIR = Path.home() / ".ayonix-gateway"
LOG_FILE = CONFIG_DIR / "gateway.log"
TRAY_LOG = CONFIG_DIR / "tray.log"
TRAY_MUTEX_NAME = "Global\\AyonixGatewayTraySingleton"
TRAY_PID_FILE = CONFIG_DIR / "tray.pid"


def _log(msg: str):
    """Best-effort early logging to a file so failures aren't silent."""
    try:
        CONFIG_DIR.mkdir(parents=True, exist_ok=True)
        with open(TRAY_LOG, "a", encoding="utf-8") as f:
            f.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}\n")
    except Exception:
        pass


def _pid_alive(pid: int) -> bool:
    """Return True if a process with the given pid is currently running."""
    if pid <= 0:
        return False
    try:
        if platform.system() == "Windows":
            import ctypes
            from ctypes import wintypes
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            STILL_ACTIVE = 259
            kernel32 = ctypes.windll.kernel32
            kernel32.OpenProcess.restype = wintypes.HANDLE
            kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
            if not h:
                return False
            try:
                code = wintypes.DWORD()
                if not kernel32.GetExitCodeProcess(h, ctypes.byref(code)):
                    return False
                return code.value == STILL_ACTIVE
            finally:
                kernel32.CloseHandle(h)
        else:
            import os as _os
            _os.kill(pid, 0)
            return True
    except Exception:
        return False


def _check_pid_file() -> bool:
    """Return True if we can claim the PID file (no live tray owns it)."""
    try:
        if TRAY_PID_FILE.exists():
            try:
                existing = int(TRAY_PID_FILE.read_text(encoding="utf-8").strip() or "0")
            except Exception:
                existing = 0
            if existing and existing != _os_getpid() and _pid_alive(existing):
                _log(
                    f"DUPLICATE TRAY START BLOCKED: live tray pid={existing} owns "
                    f"{TRAY_PID_FILE}; this attempt pid={_os_getpid()} will exit"
                )
                return False
            if existing:
                _log(f"Reclaiming stale tray pid file (prev pid={existing} not alive)")
    except Exception as e:
        _log(f"PID file check error (continuing): {e}")
    return True


def _write_pid_file() -> None:
    try:
        CONFIG_DIR.mkdir(parents=True, exist_ok=True)
        TRAY_PID_FILE.write_text(str(_os_getpid()), encoding="utf-8")
        _log(f"Tray PID file written pid={_os_getpid()} path={TRAY_PID_FILE}")
    except Exception as e:
        _log(f"Tray PID file write failed: {e}")


def _os_getpid() -> int:
    import os
    return os.getpid()


# ── Mandatory tray singleton (first runtime side effect) ──────
# Prevents multiple tray processes/icons. Duplicates must exit immediately
# before importing UI libraries, opening windows, starting services, or retrying.
_TRAY_MUTEX_HANDLE = None


def _acquire_tray_singleton() -> bool:
    global _TRAY_MUTEX_HANDLE
    if platform.system() != "Windows":
        return True
    pre_acquired = getattr(builtins, "_AYONIX_TRAY_MUTEX_HANDLE", None)
    if pre_acquired is not None:
        _TRAY_MUTEX_HANDLE = pre_acquired
        _log(f"Tray singleton pre-acquired at executable entry ({TRAY_MUTEX_NAME})")
        return True
    try:
        import ctypes
        from ctypes import wintypes

        ERROR_ALREADY_EXISTS = 183
        kernel32 = ctypes.windll.kernel32
        kernel32.CreateMutexW.restype = wintypes.HANDLE
        kernel32.CreateMutexW.argtypes = [wintypes.LPCVOID, wintypes.BOOL, wintypes.LPCWSTR]
        kernel32.SetLastError(0)
        handle = kernel32.CreateMutexW(None, True, TRAY_MUTEX_NAME)
        last_err = kernel32.GetLastError()
        if handle and last_err == ERROR_ALREADY_EXISTS:
            kernel32.CloseHandle(handle)
            _log(
                f"DUPLICATE TRAY START BLOCKED: Global mutex {TRAY_MUTEX_NAME} "
                f"already held; attempting pid={_os_getpid()} exits fail-closed"
            )
            return False
        if handle:
            _TRAY_MUTEX_HANDLE = handle
            _log(f"Tray singleton acquired ({TRAY_MUTEX_NAME})")
            return True
        _log(f"Tray singleton mutex create failed last_err={last_err}; exiting fail-closed")
        return False
    except Exception as e:
        _log(f"Tray singleton mutex failed; exiting fail-closed: {e}")
        return False


# Layer 1: Cross-process PID file gate (covers non-Windows + extra defense-in-depth on Windows).
if not _check_pid_file():
    sys.exit(0)

# Layer 2: Windows Global mutex gate (kernel-level singleton).
if not _acquire_tray_singleton():
    _log("Tray already running")
    sys.exit(0)

# Both gates passed — record our PID and clean up on exit.
_write_pid_file()

import atexit as _atexit


def _release_pid_file() -> None:
    try:
        if TRAY_PID_FILE.exists():
            try:
                owner = int(TRAY_PID_FILE.read_text(encoding="utf-8").strip() or "0")
            except Exception:
                owner = 0
            if owner == _os_getpid():
                TRAY_PID_FILE.unlink()
                _log(f"Tray PID file released pid={_os_getpid()}")
    except Exception as e:
        _log(f"Tray PID file release failed: {e}")


_atexit.register(_release_pid_file)


import subprocess
import threading
import traceback
import webbrowser

try:
    from service.service_creation_guard import install_runtime_service_creation_guard
    install_runtime_service_creation_guard()
except Exception:
    # The tray must remain usable even if diagnostics guard logging is not available.
    pass

try:
    import pystray
    from PIL import Image, ImageDraw
except ImportError:
    print("ERROR: pystray and Pillow are required. Install with: pip install pystray Pillow")
    sys.exit(1)

try:
    import httpx
except ImportError:
    print("ERROR: httpx is required. Install with: pip install httpx")
    sys.exit(1)


# ── Constants ────────────────────────────────────────────────

SERVICE_URL = "http://127.0.0.1:17610"
POLL_SEC = 5


# ── Icon generation ──────────────────────────────────────────

def _create_icon(color: str = "#2563eb") -> Image.Image:
    """Create a simple 64x64 tray icon."""
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    # Camera-lens style circle
    draw.ellipse([4, 4, 60, 60], fill=color, outline="#ffffff", width=2)
    draw.ellipse([20, 20, 44, 44], fill="#ffffff")
    draw.ellipse([26, 26, 38, 38], fill=color)
    return img


ICON_ONLINE = _create_icon("#22c55e")   # green
ICON_OFFLINE = _create_icon("#ef4444")  # red
ICON_UNPAIRED = _create_icon("#6b7280") # gray


# ── Service management ───────────────────────────────────────

class ServiceManager:
    """Connects to the already-installed local FastAPI service."""

    def __init__(self):
        self._process = None

    def is_running(self) -> bool:
        try:
            resp = httpx.get(f"{SERVICE_URL}/health", timeout=2.0)
            return resp.status_code == 200
        except Exception:
            return False

    def stop(self):
        # The service is managed independently of the user-mode tray.
        self._process = None


# ── Status polling ───────────────────────────────────────────

class StatusPoller:
    def __init__(self):
        self.paired = False
        self.online = False
        self.tenant_name = ""
        self.gateway_id = ""
        self.version = ""
        self.build = identity_dict("AyonixGatewayTray")

    def poll(self):
        try:
            resp = httpx.get(f"{SERVICE_URL}/status", timeout=2.0)
            if resp.status_code == 200:
                data = resp.json()
                self.paired = data.get("paired", False)
                self.tenant_name = data.get("tenant_name", "")
                self.gateway_id = data.get("gateway_id", "")
                self.version = data.get("version", "")
                service_build = data.get("build")
                if isinstance(service_build, dict):
                    self.build = service_build
                self.online = True
                return
        except Exception:
            pass
        self.online = False


# ── Pairing dialog ───────────────────────────────────────────

def _pair_dialog():
    """Simple pairing input — uses tkinter for cross-platform simplicity."""
    try:
        import tkinter as tk
        from tkinter import messagebox

        root = tk.Tk()
        root.title("Ayonix Gateway — Pair")
        root.geometry("400x200")
        root.resizable(False, False)

        tk.Label(root, text="Enter Pairing Code", font=("Arial", 14)).pack(pady=(20, 5))
        tk.Label(root, text="Get this code from Settings → Gateways in the Ayonix portal", font=("Arial", 9), fg="gray").pack()

        entry = tk.Entry(root, font=("Courier", 18), justify="center", width=12)
        entry.pack(pady=15)
        entry.focus()

        def submit():
            code = entry.get().strip()
            if not code:
                return
            try:
                resp = httpx.post(f"{SERVICE_URL}/pair", json={"pairing_code": code}, timeout=10.0)
                if resp.status_code == 200:
                    data = resp.json()
                    messagebox.showinfo("Paired", f"Successfully paired to {data.get('tenant_name', 'tenant')}!")
                    root.destroy()
                else:
                    err = resp.json().get("detail", "Pairing failed")
                    messagebox.showerror("Error", str(err))
            except Exception as e:
                messagebox.showerror("Error", str(e))

        tk.Button(root, text="Pair", command=submit, font=("Arial", 11), width=12).pack()

        root.mainloop()
    except Exception as e:
        print(f"Dialog error: {e}")


# ── Tray application ────────────────────────────────────────

class TrayApp:
    def __init__(self):
        self.svc = ServiceManager()
        self.poller = StatusPoller()
        self.icon = None
        self._stop_event = threading.Event()

    def _get_icon_image(self) -> Image.Image:
        if not self.poller.online:
            return ICON_OFFLINE
        if not self.poller.paired:
            return ICON_UNPAIRED
        return ICON_ONLINE

    def _build_menu_items(self):
        status_text = "● Online" if self.poller.online else "○ Offline"
        build = self.poller.build or identity_dict("AyonixGatewayTray")
        version = build.get("app_version") or self.poller.version or "1.0.82"
        commit = build.get("git_commit") or "unknown"
        timestamp = build.get("build_timestamp") or "unknown"
        mode = build.get("build_mode") or "unknown"
        installer = build.get("installer_version") or "unknown"
        if self.poller.paired:
            status_text += f" — {self.poller.tenant_name}"
        else:
            status_text += " — Not paired"

        items = [
            pystray.MenuItem(f"Ayonix Gateway v{version}", None, enabled=False),
            pystray.MenuItem(f"About — commit {commit[:12]} · {timestamp} · {mode} · installer {installer}", None, enabled=False),
            pystray.MenuItem(status_text, None, enabled=False),
            pystray.Menu.SEPARATOR,
        ]

        if self.poller.paired:
            items.append(pystray.MenuItem("Open Ayonix Portal", self._open_portal))
            items.append(pystray.MenuItem("Re-pair...", self._pair))
        else:
            items.append(pystray.MenuItem("Pair Gateway...", self._pair))

        items.extend([
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Open Web UI", self._open_webui),
            pystray.MenuItem("Check for Updates...", self._check_update),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Diagnostics — Copy Log Path", self._copy_logs),
            pystray.MenuItem("Open Service Log", self._open_service_log),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Quit", self._quit),
        ])

        return items

    def _pair(self, icon=None, item=None):
        if not self.svc.is_running():
            _log("Pair requested but service API is unavailable; tray will not spawn or restart anything.")
        threading.Thread(target=_pair_dialog, daemon=True).start()

    def _open_portal(self, icon=None, item=None):
        # Open the SaaS portal in default browser
        webbrowser.open("https://frs.ayonix.com")

    def _open_webui(self, icon=None, item=None):
        webbrowser.open(SERVICE_URL)

    def _check_update(self, icon=None, item=None):
        """Check the cloud release manifest and offer to install if newer."""
        def _worker():
            try:
                import tkinter as tk
                from tkinter import messagebox
            except Exception as e:
                _log(f"Update dialog tkinter unavailable: {e}")
                return
            try:
                resp = httpx.get(f"{SERVICE_URL}/v1/update/check", timeout=20.0)
                if resp.status_code != 200:
                    messagebox.showerror("Update", f"Update check failed: HTTP {resp.status_code}\n{resp.text[:300]}")
                    return
                info = resp.json()
                current = info.get("current") or "unknown"
                latest = info.get("latest") or "unknown"
                if not info.get("update_available"):
                    messagebox.showinfo("Ayonix Gateway", f"You are up to date.\n\nInstalled: v{current}\nLatest: v{latest}")
                    return
                if not messagebox.askyesno(
                    "Update available",
                    f"A new version is available.\n\nInstalled: v{current}\nLatest:    v{latest}\n\n"
                    "Download and install now? The service will briefly restart.\n"
                    "Pairing and cameras are preserved.",
                ):
                    return
                apply_resp = httpx.post(f"{SERVICE_URL}/v1/update/apply", json={}, timeout=None)
                if apply_resp.status_code != 200:
                    messagebox.showerror("Update", f"Install failed: HTTP {apply_resp.status_code}\n{apply_resp.text[:300]}")
                    return
                data = apply_resp.json()
                messagebox.showinfo("Update", data.get("message") or "Update launched.")
            except Exception as e:
                _log(f"Update flow error: {e}")
                try:
                    messagebox.showerror("Update", f"Update failed: {e}")
                except Exception:
                    pass
        threading.Thread(target=_worker, daemon=True).start()

    def _copy_logs(self, icon=None, item=None):
        log_path = str(LOG_FILE)
        try:
            if platform.system() == "Darwin":
                subprocess.run(["pbcopy"], input=log_path.encode(), check=True)
            elif platform.system() == "Windows":
                subprocess.run(["clip"], input=log_path.encode(), check=True)
            else:
                subprocess.run(["xclip", "-selection", "clipboard"], input=log_path.encode(), check=True)
        except Exception:
            pass  # Silently fail if clipboard tool not available

    def _open_service_log(self, icon=None, item=None):
        """Open <InstallDir>\\logs\\AyonixGatewayService.log for support."""
        try:
            if getattr(sys, "frozen", False):
                install_dir = Path(sys.executable).resolve().parent
            else:
                install_dir = Path(__file__).resolve().parents[2]
            log_path = install_dir / "logs" / "AyonixGatewayService.log"
            if not log_path.exists():
                _log(f"Service log not yet present at {log_path}")
                return
            if platform.system() == "Windows":
                import os as _os
                _os.startfile(str(log_path))  # type: ignore[attr-defined]
            elif platform.system() == "Darwin":
                subprocess.Popen(["open", str(log_path)])
            else:
                subprocess.Popen(["xdg-open", str(log_path)])
        except Exception as e:
            _log(f"Open Service Log failed: {e}")

    def _quit(self, icon=None, item=None):
        self._stop_event.set()
        self.svc.stop()
        if self.icon:
            self.icon.stop()

    def _poll_loop(self):
        """Background thread to poll service status and update icon."""
        last_image = None
        while not self._stop_event.is_set():
            self.poller.poll()
            if self.icon:
                new_img = self._get_icon_image()
                if new_img is not last_image:
                    self.icon.icon = new_img
                    last_image = new_img
                # Refresh menu in place — do NOT reassign .menu, that creates
                # a new shell notification icon on Windows each time.
                try:
                    self.icon.update_menu()
                except Exception:
                    pass
            time.sleep(POLL_SEC)

    def run(self):
        # Initial poll
        self.poller.poll()

        # Start background polling
        poll_thread = threading.Thread(target=self._poll_loop, daemon=True)
        poll_thread.start()

        # Create and run tray icon
        self.icon = pystray.Icon(
            "ayonix-gateway",
            self._get_icon_image(),
            "Ayonix Camera Gateway",
            # Pass a callable so pystray re-evaluates items on update_menu()
            # without us ever reassigning .menu (which duplicates the icon
            # in the Windows notification area).
            pystray.Menu(lambda: self._build_menu_items()),
        )
        self.icon.run()


def main():
    _log(identity_line("AyonixGatewayTray"))
    _log(f"Tray starting (frozen={getattr(sys, 'frozen', False)}, exe={sys.executable})")
    try:
        app = TrayApp()
        app.run()
    except Exception as e:
        _log(f"Fatal tray error: {e}\n{traceback.format_exc()}")
        raise


if __name__ == "__main__":
    main()
