## Goal

Add a comprehensive trace log file in the **installation directory** that records *everything* the `AyonixCameraGateway` service does — startup, singleton acquisition, SCM dispatch, HTTP requests, ONVIF/RTSP/FFmpeg activity, background loops, and uncaught exceptions — without disturbing the existing `~/.ayonix-gateway/gateway.log`.

## Where the file lives

- Path: `<InstallDir>\logs\AyonixGatewayService.log`
  - On a normal install: `C:\Program Files\Ayonix Camera Gateway\logs\AyonixGatewayService.log`
- Rotation: `RotatingFileHandler`, 10 MB per file, keep last 10 (`.1` … `.10`).
- Level: `DEBUG` (captures everything; root logger and all `ayonix.*` / `uvicorn` / `fastapi` / `asyncio` loggers).
- Format: `%(asctime)s.%(msecs)03d [PID %(process)d] [%(threadName)s] [%(name)s] %(levelname)s %(message)s` with ISO timestamps.
- Permissions: directory created with best-effort `mkdir(parents=True, exist_ok=True)`. If the install dir is not writable (e.g. running unfrozen as a non-admin), we silently fall back to logging only to `~/.ayonix-gateway/gateway.log` so we never crash the service.

## Implementation steps

### 1. New module: `gateway/service/install_logging.py`

A single helper `setup_install_dir_logging() -> Path | None` that:

- Resolves the install directory:
  - Frozen build: `Path(sys.executable).parent` (this is the install dir for `AyonixCameraGateway.exe`).
  - Dev/unfrozen: `Path(__file__).resolve().parents[2]` (repo root) so devs still get a trace file.
- Creates `<install_dir>/logs/`.
- Attaches a `RotatingFileHandler` to the **root logger** at `DEBUG` (so every module's logs are captured, not just `ayonix.service`).
- Also attaches handlers for `uvicorn`, `uvicorn.access`, `uvicorn.error`, `fastapi`, `asyncio`, `ayonix` so propagation gaps are covered.
- Installs a `sys.excepthook` and `threading.excepthook` that write full tracebacks to the same file.
- Hooks `faulthandler.enable(file=<install_log>)` so hard crashes (segfaults from ffmpeg/onvif C ext) are captured.
- Writes a one-line banner on startup: version, PID, executable path, argv, cwd, OS build, Python version, frozen flag.
- Returns the resolved log path (or `None` if setup failed).

### 2. Wire it in at the **earliest** possible points

- `gateway/service_entry.py`: call `setup_install_dir_logging()` immediately after the singleton mutex check (before importing `service.main`). Wrap in `try/except` — must never block service startup.
- `gateway/service/main.py`: call it again (idempotent) at the top of the logging block, so console (`AyonixCameraGateway.exe console`) and direct `python -m service.main` runs also get the install-dir trace.
- `_run_as_windows_service.SvcDoRun`: log SCM lifecycle events (`SERVICE_START_PENDING`, `SERVICE_RUNNING`, `SvcStop` requested, `SvcStop` completed) into the install-dir trace via the standard logger.
- `_crash_log` in `service_entry.py`: in addition to writing `service-crash.log` in the user profile, also append the traceback through the standard `logging` system so it lands in `AyonixGatewayService.log`.

### 3. Idempotency / duplicate-handler protection

`setup_install_dir_logging()` tags the handler with `handler._ayonix_install_trace = True` and returns early if a handler with that marker is already attached to the root logger. This prevents log duplication when the function is called from multiple entry points.

### 4. Installer changes (`gateway/packaging/windows/installer.iss`)

- Add `[Dirs] Name: "{app}\logs"; Permissions: users-modify` so the LocalSystem service account *and* interactive users can write to the log directory.
- Add `[UninstallDelete] Type: filesandordirs; Name: "{app}\logs"` so a clean uninstall removes the trace files.
- No new files shipped — the log is created at runtime.

### 5. Tray surface (small UX win, optional but cheap)

- Add a tray menu item "Open Service Log" that runs `os.startfile(<install_dir>/logs/AyonixGatewayService.log)` so support can grab it without hunting through Program Files. Falls back silently if missing.

## What gets logged (by virtue of attaching at root @ DEBUG)

- `service_entry`: singleton acquisition, SCM dispatch, console vs service mode, crashes.
- `service.main`: lifespan start/stop, pairing state, auto-discovery loop iterations and errors.
- `service.cloud_client`: every poll, heartbeat, command dispatch and HTTP error.
- `service.onvif_handler`: discovery scans, devices found, profile fetches.
- `service.rtsp_handler`: every ffprobe/ffmpeg invocation with full args + return code + stderr.
- `service.windows_service_manager` and `service.service_creation_guard`: any blocked service-creation attempts.
- `uvicorn.access`: every HTTP request hitting `127.0.0.1:17610`.
- Uncaught exceptions from any thread, asyncio task, or the main interpreter via `sys.excepthook` / `threading.excepthook` / `faulthandler`.

## Files to change

- `gateway/service/install_logging.py` (new)
- `gateway/service_entry.py` (call setup early; route crashes through logging)
- `gateway/service/main.py` (call setup; remove duplicate basicConfig handler conflict)
- `gateway/tray/main.py` (optional "Open Service Log" menu item)
- `gateway/packaging/windows/installer.iss` (`[Dirs]` + `[UninstallDelete]` for `{app}\logs`)

## Acceptance criteria

1. After install, starting the service creates `C:\Program Files\Ayonix Camera Gateway\logs\AyonixGatewayService.log` with a startup banner.
2. Hitting `http://127.0.0.1:17610/health` produces an entry in that file via `uvicorn.access`.
3. Triggering an ONVIF discovery and an RTSP test produces detailed handler logs in that file.
4. Killing the service mid-run (SvcStop) records `SvcStop requested` and `Gateway service stopped`.
5. A forced exception in any background task is captured with full traceback.
6. Log rotates at 10 MB; old files appear as `.1` … `.10`.
7. Uninstall removes `<InstallDir>\logs\` entirely.
8. If `<InstallDir>\logs\` cannot be written to, the service still starts and logs to `~/.ayonix-gateway/gateway.log` only (no crash, no duplicate process).
