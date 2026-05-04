"""
Ayonix Camera Gateway — System Tray (Windows) / Menu Bar (macOS) UI

Uses pystray for cross-platform tray icon with a simple menu:
  - Status indicator (paired / unpaired, online / offline)
  - Pair / Re-pair action (enter pairing code)
  - Open SaaS Portal
  - Diagnostics (copy log path)
  - Quit

The tray app ensures the local FastAPI service is running.
"""

import os
import sys
import subprocess
import platform
import threading
import time
import traceback
import webbrowser
from pathlib import Path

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
CONFIG_DIR = Path.home() / ".ayonix-gateway"
LOG_FILE = CONFIG_DIR / "gateway.log"
TRAY_LOG = CONFIG_DIR / "tray.log"


def _log(msg: str):
    """Best-effort early logging to a file so failures aren't silent."""
    try:
        CONFIG_DIR.mkdir(parents=True, exist_ok=True)
        with open(TRAY_LOG, "a", encoding="utf-8") as f:
            f.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}\n")
    except Exception:
        pass


# ── Singleton lock (Windows) ─────────────────────────────────
# Prevents multiple tray instances (and therefore multiple icons in the
# notification area / multiple service launches).
_TRAY_MUTEX_HANDLE = None
_TRAY_LOCK_FILE_HANDLE = None


def _acquire_tray_singleton() -> bool:
    global _TRAY_MUTEX_HANDLE, _TRAY_LOCK_FILE_HANDLE
    if platform.system() != "Windows":
        return True
    try:
        import ctypes
        from ctypes import wintypes
        ERROR_ALREADY_EXISTS = 183
        kernel32 = ctypes.windll.kernel32
        kernel32.CreateMutexW.restype = wintypes.HANDLE
        kernel32.CreateMutexW.argtypes = [wintypes.LPCVOID, wintypes.BOOL, wintypes.LPCWSTR]
        # Local\ is reliable for normal user Startup shortcuts. Global\ can
        # fail for non-elevated processes depending on session privileges, and
        # that previous fail-open behavior is what allowed many tray icons.
        for name in ("Local\\AyonixCameraGatewayTrayLock", "Global\\AyonixCameraGatewayTrayLock"):
            kernel32.SetLastError(0)
            handle = kernel32.CreateMutexW(None, True, name)
            last_err = kernel32.GetLastError()
            if handle and last_err == ERROR_ALREADY_EXISTS:
                kernel32.CloseHandle(handle)
                return False
            if handle:
                _TRAY_MUTEX_HANDLE = handle
                return True
    except Exception as e:
        _log(f"Tray mutex failed, trying lock file: {e}")

    # Last-resort lock: Windows releases this byte-range lock automatically if
    # the process exits/crashes, so it does not leave a stale singleton behind.
    try:
        import msvcrt
        CONFIG_DIR.mkdir(parents=True, exist_ok=True)
        lock_file = open(CONFIG_DIR / "tray.lock", "a+b")
        lock_file.seek(0)
        msvcrt.locking(lock_file.fileno(), msvcrt.LK_NBLCK, 1)
        _TRAY_LOCK_FILE_HANDLE = lock_file
        return True
    except OSError:
        return False
    except Exception as e:
        _log(f"Tray lock file failed; refusing duplicate-prone startup: {e}")
        return False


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
    """Manages the local FastAPI service process."""

    def __init__(self):
        self._process = None

    def is_running(self) -> bool:
        try:
            resp = httpx.get(f"{SERVICE_URL}/health", timeout=2.0)
            return resp.status_code == 200
        except Exception:
            return False

    def start(self):
        if self.is_running():
            _log("Service already running")
            return
        # On Windows the service is registered with the SCM by the installer
        # (and ONLY by the installer) as "AyonixCameraGateway". The tray must
        # NEVER spawn the service EXE, install/register a service, or create
        # any alternate service process — doing so would create duplicate
        # Windows Services. The tray is allowed at most one `sc start` call
        # against the existing canonical service.
        frozen = getattr(sys, "frozen", False)
        try:
            if platform.system() == "Windows":
                _log("Tray requesting start of canonical service AyonixCameraGateway (no child spawn).")
                try:
                    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
                    from service.windows_service_manager import (
                        canonical_service_state,
                        cleanup_duplicate_services,
                    )
                    state = canonical_service_state()
                    _log(f"canonical_service_state={state}")
                    if state == "NotInstalled":
                        _log("Canonical service not installed — refusing to spawn or register. Reinstall the gateway.")
                        return
                    cleanup_duplicate_services()
                    if state != "Running":
                        rc = subprocess.run(
                            ["sc.exe", "start", "AyonixCameraGateway"],
                            capture_output=True, text=True,
                            creationflags=subprocess.CREATE_NO_WINDOW,
                        )
                        _log(f"sc start rc={rc.returncode} err={rc.stderr.strip()}")
                except Exception as e:
                    _log(f"Tray service-start path failed (non-fatal): {e}")
                return
            if frozen:
                exe_dir = Path(sys.executable).parent
                svc_name = "AyonixGatewayService"
                svc_path = exe_dir / svc_name
                if not svc_path.exists():
                    _log(f"Service exe not found at {svc_path}")
                    return
                _log(f"Launching service: {svc_path}")
                self._process = subprocess.Popen(
                    [str(svc_path)],
                    cwd=str(exe_dir),
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=0,
                )
            else:
                gateway_dir = Path(__file__).parent.parent
                _log(f"Launching service via python -m service.main from {gateway_dir}")
                self._process = subprocess.Popen(
                    [sys.executable, "-m", "service.main"],
                    cwd=str(gateway_dir),
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=subprocess.CREATE_NO_WINDOW if platform.system() == "Windows" else 0,
                )
        except Exception as e:
            _log(f"Failed to start service: {e}\n{traceback.format_exc()}")

    def stop(self):
        # Don't stop the Windows Service when the tray exits — the service
        # is managed by the SCM independently of the user-mode tray.
        if self._process:
            self._process.terminate()
            self._process = None


# ── Status polling ───────────────────────────────────────────

class StatusPoller:
    def __init__(self):
        self.paired = False
        self.online = False
        self.tenant_name = ""
        self.gateway_id = ""
        self.version = ""

    def poll(self):
        try:
            resp = httpx.get(f"{SERVICE_URL}/status", timeout=2.0)
            if resp.status_code == 200:
                data = resp.json()
                self.paired = data.get("paired", False)
                self.tenant_name = data.get("tenant_name", "")
                self.gateway_id = data.get("gateway_id", "")
                self.version = data.get("version", "")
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
        if self.poller.paired:
            status_text += f" — {self.poller.tenant_name}"
        else:
            status_text += " — Not paired"

        items = [
            pystray.MenuItem(f"Ayonix Gateway v{self.poller.version or '1.0.0'}", None, enabled=False),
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
            pystray.MenuItem("Diagnostics — Copy Log Path", self._copy_logs),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Quit", self._quit),
        ])

        return items

    def _pair(self, icon=None, item=None):
        # Make sure service is up first — otherwise pair dialog will hit WinError 10061.
        if not self.svc.is_running():
            _log("Pair requested but service not running — attempting restart")
            self.svc.start()
            for _ in range(20):  # wait up to ~10s
                if self.svc.is_running():
                    break
                time.sleep(0.5)
        threading.Thread(target=_pair_dialog, daemon=True).start()

    def _open_portal(self, icon=None, item=None):
        # Open the SaaS portal in default browser
        webbrowser.open("https://app.ayonix.com")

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
        # Ensure service is running
        self.svc.start()
        time.sleep(1)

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
    _log(f"Tray starting (frozen={getattr(sys, 'frozen', False)}, exe={sys.executable})")
    if not _acquire_tray_singleton():
        _log("Another tray instance is already running — exiting.")
        sys.exit(0)
    try:
        app = TrayApp()
        app.run()
    except Exception as e:
        _log(f"Fatal tray error: {e}\n{traceback.format_exc()}")
        raise


if __name__ == "__main__":
    main()
