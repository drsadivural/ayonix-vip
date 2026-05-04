I’ll implement a stricter installer/service architecture so the Windows installer is the only place that can create the service, and every install attempt proves that exactly one canonical service remains.

## Key changes

1. Harden the installer cleanup sequence
   - Change pre-install cleanup to stop and delete every Ayonix gateway service, including the existing canonical `AyonixCameraGateway` service.
   - Kill orphan gateway processes before files are replaced.
   - Kill only gateway-owned FFmpeg/FFprobe children, not arbitrary FFmpeg processes on the machine.
   - Remove old scheduled tasks, startup shortcuts, and Run-key entries that could relaunch duplicates.

2. Recreate only one fixed Windows Service
   - Installer will recreate exactly:
     - `ServiceName: AyonixCameraGateway`
     - `DisplayName: Ayonix Camera Gateway`
   - No suffixes, camera IDs, stream IDs, timestamps, worker names, or per-install names.

3. Add hard post-install validation and rollback
   - After service creation/start, installer will enumerate Ayonix services using CIM/PowerShell.
   - If service count is not exactly 1, or the service is not `AyonixCameraGateway`, it will:
     - stop the canonical service,
     - delete duplicate Ayonix services,
     - show an installer error,
     - fail the install so the bad setup is not accepted silently.

4. Remove runtime cleanup that preserves the canonical service during install-sensitive paths
   - Keep runtime code unable to create services.
   - Ensure runtime cleanup never creates/registers services and only removes duplicates.
   - Avoid duplicate singleton acquisition at module import time, so the SCM service wrapper owns the single mutex decision and logs it clearly.

5. Tighten tray behavior
   - The tray must never spawn the service EXE on Windows.
   - The tray may only request `sc start AyonixCameraGateway` if the canonical service exists.
   - It must not create, install, register, or launch alternate service processes.

6. Expand singleton enforcement
   - Keep `Global\AyonixCameraGatewaySingleton` as the gateway runtime mutex.
   - Ensure service startup exits before cameras, RTSP, FFmpeg, ONVIF scan, API server, or workers start if the mutex already exists.
   - Keep cameras/streams/ONVIF/tracking as internal workers or child processes inside the single gateway service only.

7. Strengthen release validation
   - Update the release validation script to fail if forbidden service creation patterns appear anywhere outside the installer’s one allowed `sc.exe create AyonixCameraGateway` command.
   - Add static checks proving ONVIF, RTSP, FFmpeg, camera registry, tray, and worker code do not contain service creation commands.
   - Add installer script checks for:
     - cleanup runs before creation,
     - exactly one service creation command,
     - post-install validation exists,
     - canonical service/display names match exactly.

8. Add a multi-install Windows release test
   - Update the Windows GitHub Action to install the same setup 5 times in a loop.
   - After each install, verify exactly one Ayonix service and one gateway runtime process.
   - Start representative camera/ONVIF/RTSP operations against the local gateway API where feasible in CI.
   - Re-run singleton verification after those operations.
   - Add a reboot/resume validation step where supported by the Windows runner; if full reboot is not supported reliably in GitHub Actions, add a documented local script that performs the reboot test on a Windows VM.

## Files I expect to update

- `gateway/packaging/windows/installer.iss`
- `gateway/service/windows_service_manager.py`
- `gateway/service_entry.py`
- `gateway/service/main.py`
- `gateway/tray/main.py`
- `gateway/scripts/windows-verify-singleton.ps1`
- `gateway/scripts/validate-windows-singleton-release.ps1`
- `.github/workflows/release.yml`
- Possibly add one Windows test script under `gateway/scripts/` for the 5x reinstall/reboot/camera-operation acceptance test.

## Acceptance criteria

After install, update, uninstall, reinstall, reboot, camera scan, and camera start:

- Exactly one Windows Service exists with `Name = AyonixCameraGateway`.
- Its display name is exactly `Ayonix Camera Gateway`.
- No camera, RTSP stream, FFmpeg process, ONVIF scan, tray icon, restart attempt, worker, or installer rerun creates a second Windows Service.
- Reinstalling the setup 5 times still leaves exactly one service.
- Runtime duplicate detection logs what it sees, but does not create services.
- Release workflow blocks any build that violates these rules.