I’ll fix this at three layers: installer/uninstaller cleanup, runtime singleton enforcement, and an operator-visible Service Manager page.

## Implementation Plan

### 1. Create a shared Windows Service Manager module
Add a Python module for Windows-specific service/process management that will be used by both the installer-facing service startup logic and the local API.

It will enforce these fixed identities only:

```text
ServiceName:  AyonixCameraGateway
DisplayName:  Ayonix Camera Gateway
Primary EXE:   AyonixGatewayService.exe
```

Capabilities:
- Enumerate Windows services via PowerShell/CIM where either `Name` or `DisplayName` matches Ayonix gateway patterns.
- Treat `AyonixCameraGateway` as canonical.
- Stop and delete every duplicate service whose name is not exactly `AyonixCameraGateway`.
- Detect and remove scheduled tasks related to Ayonix gateway.
- Count matching services and running gateway processes.
- Kill orphan/duplicate process names, including:
  - `AyonixCameraGateway.exe`
  - `AyonixGatewayService.exe`
  - `gateway.exe`
- Start/restart only the canonical service.
- Export relevant logs from the local config directory into a downloadable diagnostics bundle.

### 2. Replace fragile Inno Setup cleanup with a stronger pre-install script
Update `gateway/packaging/windows/installer.iss` so install/upgrade runs a deterministic cleanup before service creation.

Before installing it will:
1. Stop all services where service name or display name contains:
   - `Ayonix Camera Gateway`
   - `AyonixCameraGateway`
   - `Ayonix*Gateway*`
2. Delete every matching service except the canonical service when reusing it is safe.
3. Remove scheduled tasks related to Ayonix gateway.
4. Kill orphan gateway processes before service start.
5. Create or reconfigure exactly one service:

```text
sc.exe create AyonixCameraGateway ... DisplayName= "Ayonix Camera Gateway" start= auto
```

Upgrade behavior:
- If `AyonixCameraGateway` already exists, reuse it with `sc config`, not `sc create`.
- If duplicates exist, clean duplicates first, then start only `AyonixCameraGateway`.
- The installer will not generate any suffixes, timestamps, versioned service names, camera IDs, or random service names.

### 3. Harden uninstall cleanup
Update `[UninstallRun]` and uninstall code so uninstall does all required cleanup:
1. Stop `AyonixCameraGateway`.
2. Delete `AyonixCameraGateway`.
3. Scan and delete all duplicate Ayonix gateway services.
4. Remove scheduled tasks related to Ayonix gateway.
5. Kill orphan gateway processes.
6. Remove duplicate startup shortcuts/registry Run entries that can relaunch extra tray instances.

### 4. Enforce the required global gateway mutex at app startup
Update `gateway/service_entry.py` to use exactly:

```text
Global\AyonixCameraGatewaySingleton
```

Behavior if the mutex already exists:
- Log: `Another gateway instance is already running`
- Exit immediately.
- Do not start camera discovery.
- Do not start RTSP/FFmpeg work.
- Do not start the API server.

I’ll keep the mutex handle alive for the full service process lifetime and make startup fail closed instead of allowing duplicate service processes.

### 5. Make tray startup safe
Update `gateway/tray/main.py` so the tray does not blindly call `sc start` while duplicates exist.

Before starting:
- Query matching service count.
- If count > 1, run duplicate cleanup first.
- If canonical service is already running, do nothing.
- If canonical service is stopped, start only `AyonixCameraGateway`.
- Never spawn a fallback Windows service process from the tray in frozen Windows builds.

This prevents the tray from accidentally starting extra gateway processes.

### 6. Add local API endpoints for Service Manager UI
Add gateway-local endpoints under the existing FastAPI service, for example:

```text
GET  /v1/service-manager/status
POST /v1/service-manager/cleanup
POST /v1/service-manager/restart
GET  /v1/service-manager/logs/export
```

These endpoints will return:
- Matching Ayonix service count.
- Canonical service status.
- Duplicate service list.
- Gateway process count.
- Scheduled task matches.
- Last cleanup/restart action output.

Windows-only operations will be implemented for Windows; non-Windows will return a clear unsupported response.

### 7. Add Settings → Service Manager UI
Update the gateway UI settings page with a new “Service Manager” section.

It will show:
- Service count.
- Running process count.
- Canonical service status.
- Duplicate services detected.
- Scheduled task matches, if any.

Buttons:
- `Cleanup duplicates`
- `Restart single service`
- `Export service logs`

The UI will call the local gateway API and show success/error toast messages.

### 8. Add release/build verification scripts
Add a Windows verification script or documented commands to validate acceptance criteria:

```powershell
Get-Service | Where-Object { $_.Name -like '*Ayonix*Gateway*' -or $_.DisplayName -like '*Ayonix*Gateway*' }
Get-Process | Where-Object { $_.ProcessName -like '*Ayonix*Gateway*' -or $_.ProcessName -eq 'gateway' }
```

The expected result after install, repeated reinstall, and reboot:
- exactly one matching Windows service: `AyonixCameraGateway`
- exactly one gateway service process
- no duplicate scheduled tasks
- no duplicate tray startup entries

## Files I expect to modify

- `gateway/packaging/windows/installer.iss`
- `gateway/service_entry.py`
- `gateway/tray/main.py`
- `gateway/service/main.py`
- `gateway/ui/src/lib/api.ts`
- `gateway/ui/src/pages/Settings.tsx`

Potentially added:
- `gateway/service/windows_service_manager.py`
- `gateway/scripts/windows-verify-singleton.ps1`

## Important note

The current installer still has gaps: cleanup is split across Inno Pascal and inline PowerShell, the tray can still issue a plain `sc start`, and the runtime mutex name does not match your required `Global\AyonixCameraGatewaySingleton`. This plan consolidates cleanup and makes the service singleton enforced before any camera/API work can start.