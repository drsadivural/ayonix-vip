; Inno Setup Script for Ayonix Camera Gateway (Windows)
; Builds: AyonixCameraGateway-Setup-{version}.exe

#define MyAppName "Ayonix Camera Gateway"
#define MyAppVersion "1.0.82"
#define MyAppPublisher "Ayonix Corporation"
#define MyAppURL "https://frs.ayonix.com"
#define MyAppExeName "AyonixGatewayTray.exe"
#define MyServiceExeName "AyonixGatewayService.exe"
#define MyServiceName "AyonixCameraGateway"
#define MyServiceDisplayName "Ayonix Camera Gateway"
#define BuildCommit "dev"
#define BuildTimestamp "dev"
#define BuildMode "local"

[Setup]
AppId={{A7B3C4D5-E6F7-8901-2345-6789ABCDEF01}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
DefaultDirName={autopf}\{#MyAppName}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
OutputDir=..\..\dist\windows
OutputBaseFilename=AyonixCameraGateway-Setup-{#MyAppVersion}
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
VersionInfoVersion={#MyAppVersion}
VersionInfoCompany={#MyAppPublisher}
VersionInfoDescription={#MyAppName} Installer {#MyAppVersion} {#BuildCommit}
VersionInfoProductName={#MyAppName}
VersionInfoProductVersion={#MyAppVersion}
; SetupIconFile=..\assets\icon.ico  ; Disabled: icon.ico not present in packaging/assets

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
; Main executables (from PyInstaller output). The release pipeline cleans
; dist/build first, rebuilds these EXEs, and fails if --version/timestamps do
; not match this installer identity.
Source: "..\..\dist\pyinstaller\AyonixGatewayService.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\dist\pyinstaller\AyonixGatewayTray.exe"; DestDir: "{app}"; Flags: ignoreversion

; Bundled FFmpeg
Source: "..\..\dist\ffmpeg\ffmpeg.exe"; DestDir: "{app}\ffmpeg"; Flags: ignoreversion
Source: "..\..\dist\ffmpeg\ffprobe.exe"; DestDir: "{app}\ffmpeg"; Flags: ignoreversion

[InstallDelete]
; Legacy service binaries must never remain in the install directory. Their
; presence can trigger old startup/recovery paths that self-register services.
Type: files; Name: "{app}\gateway.exe"
Type: files; Name: "{app}\AyonixCameraGateway.exe"

[Dirs]
; Application trace log directory. Must be writable by both the LocalSystem
; service account and the interactive user (for tray "Open Service Log").
Name: "{app}\logs"; Permissions: system-full admins-full users-modify

[UninstallDelete]
; Wipe the install-directory trace logs on uninstall.
Type: filesandordirs; Name: "{app}\logs"

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\AyonixGatewayTray.exe"
Name: "{group}\Uninstall {#MyAppName}"; Filename: "{uninstallexe}"

[Run]
; Register the SINGLE canonical Windows Service. The pre-install [Code]
; cleanup deletes every Ayonix service (including any prior canonical
; install) so this `sc create` is the ONLY service-creation command in
; the entire product. No suffixes, timestamps, camera IDs, worker names,
; stream names, or version numbers may ever appear in the service name.
Filename: "{sys}\sc.exe"; Parameters: "create AyonixCameraGateway binPath= ""\""{app}\{#MyServiceExeName}\"""" DisplayName= ""{#MyServiceDisplayName}"" start= auto"; Flags: runhidden
Filename: "{sys}\sc.exe"; Parameters: "config {#MyServiceName} binPath= ""\""{app}\{#MyServiceExeName}\"""" DisplayName= ""{#MyServiceDisplayName}"" start= auto"; Flags: runhidden
Filename: "{sys}\sc.exe"; Parameters: "description {#MyServiceName} ""Local agent that bridges ONVIF/RTSP cameras to the Ayonix cloud."""; Flags: runhidden
Filename: "{sys}\sc.exe"; Parameters: "failure {#MyServiceName} reset= 86400 actions= restart/5000/restart/15000/restart/60000"; Flags: runhidden
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Ayonix Camera Gateway HTTP 17610"""; Flags: runhidden
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Ayonix Camera Gateway HTTPS 17611"""; Flags: runhidden
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Ayonix Camera Gateway HTTP 17610"" dir=in action=allow protocol=TCP localport=17610 profile=private,domain"; Flags: runhidden
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Ayonix Camera Gateway HTTPS 17611"" dir=in action=allow protocol=TCP localport=17611 profile=private,domain"; Flags: runhidden
Filename: "{sys}\sc.exe"; Parameters: "start {#MyServiceName}"; Flags: runhidden

; Launch the tray UI immediately so the user sees the notification-area icon
; without needing to log out / reboot. Runs as the original (non-elevated)
; interactive user so the icon appears in *their* tray, not SYSTEM's.
; nowait + skipifdoesntexist + postinstall keeps the installer responsive
; and tolerant if the tray fails to launch.
Filename: "{app}\{#MyAppExeName}"; Description: "Launch {#MyAppName}"; Flags: nowait postinstall skipifsilent runasoriginaluser

[Registry]
; ONE startup mechanism only: HKCU Run. Installer cleanup removes Startup
; shortcuts and scheduled tasks so no second tray launch path can coexist.
; Tray singleton runtime contract: AyonixGatewayTray.exe acquires the named
; mutex Global\AyonixGatewayTraySingleton on first line of execution and
; exits immediately if another instance already holds it. This HKCU Run
; entry is the single, canonical autostart mechanism for the tray.
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "AyonixGatewayTray"; ValueData: """{app}\{#MyAppExeName}"""; Flags: uninsdeletevalue

[UninstallRun]
; 1) Stop + delete canonical service.
Filename: "{sys}\sc.exe"; Parameters: "stop {#MyServiceName}"; Flags: runhidden
Filename: "{sys}\sc.exe"; Parameters: "delete {#MyServiceName}"; Flags: runhidden
; 2) Sweep + delete EVERY Ayonix service (legacy + duplicates).
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -Command ""& {{ $ErrorActionPreference='SilentlyContinue'; Get-Service | Where-Object {{ $_.Name -like '*Ayonix*' -or $_.DisplayName -like '*Ayonix*' }} | ForEach-Object {{ Stop-Service $_.Name -Force -ErrorAction SilentlyContinue; sc.exe delete $_.Name | Out-Null }}; Get-Process | Where-Object {{ @('AyonixGatewayTray','AyonixGatewayService','AyonixCameraGateway','gateway') -contains $_.ProcessName }} | Stop-Process -Force -ErrorAction SilentlyContinue }}"""; Flags: runhidden
; 2a) Remove Windows Firewall rules created by the installer.
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Ayonix Camera Gateway HTTP 17610"""; Flags: runhidden
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Ayonix Camera Gateway HTTPS 17611"""; Flags: runhidden
; 3) Remove scheduled tasks for Ayonix gateway, if any.
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -Command ""& {{ $ErrorActionPreference='SilentlyContinue'; Get-ScheduledTask | Where-Object {{ ($_.TaskName -like '*Ayonix*') -or ($_.TaskPath -like '*Ayonix*') }} | ForEach-Object {{ & schtasks.exe /Delete /TN $_.TaskName /F | Out-Null }} }}"""; Flags: runhidden
; 4) Kill any lingering tray/service/orphan gateway processes.
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM AyonixGatewayTray.exe"; Flags: runhidden
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM ""Ayonix Camera Gateway.exe"""; Flags: runhidden
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM AyonixGatewayService.exe"; Flags: runhidden
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM AyonixCameraGateway.exe"; Flags: runhidden
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM gateway.exe"; Flags: runhidden
; 5) Remove Startup shortcuts + Run-key entries that could spawn duplicates.
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -Command ""& {{ $ErrorActionPreference='SilentlyContinue'; $paths = @([Environment]::GetFolderPath('Startup'), [Environment]::GetFolderPath('CommonStartup')); foreach ($p in $paths) {{ if ($p) {{ Get-ChildItem -Path $p -Filter '*Ayonix*Gateway*Tray*.lnk' -Force | Remove-Item -Force }} }}; $roots = @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Run','HKLM:\Software\Microsoft\Windows\CurrentVersion\Run','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'); foreach ($r in $roots) {{ if (Test-Path $r) {{ (Get-ItemProperty -Path $r).PSObject.Properties | Where-Object {{ ($_.Name -like '*Ayonix*') -or ([string]$_.Value -like '*Ayonix*') }} | ForEach-Object {{ Remove-ItemProperty -Path $r -Name $_.Name -Force }} }} }} }}"""; Flags: runhidden

[Code]
// ── Pre-install cleanup ─────────────────────────────────────
// Run a single deterministic PowerShell pass that:
//   1. Stops + deletes EVERY Ayonix gateway Windows Service, including any
//      stale canonical service, then [Run] recreates exactly one service.
//   2. Kills all duplicate tray processes before recreating one tray launch.
//   3. Removes tray scheduled tasks.
//   4. Removes duplicate tray Startup shortcuts and Run-key entries.
//   5. Kills any orphan gateway processes so install can overwrite EXEs.
// We never create services with suffixes, timestamps, version numbers, or
// camera IDs — the canonical service name is fixed.
procedure CleanupDuplicateServices();
var
  ResultCode: Integer;
  PsScript: String;
begin
  // Stop the canonical service (if present) so files and registration
  // can be replaced.
  Exec(ExpandConstant('{sys}\sc.exe'), 'stop "{#MyServiceName}"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  PsScript :=
    '-NoProfile -ExecutionPolicy Bypass -Command "& { ' +
    '$ErrorActionPreference=''SilentlyContinue''; ' +
    // 1. Emergency cleanup: stop/delete EVERY Ayonix service, including
    //    any prior canonical install. The [Run] section will recreate
    //    exactly one canonical service.
    '$matches = @(Get-Service | Where-Object { ($_.Name -like ''*Ayonix*'') -or ($_.DisplayName -like ''*Ayonix*'') }); ' +
    '$matches | ForEach-Object { Stop-Service $_.Name -Force -ErrorAction SilentlyContinue; & sc.exe delete $_.Name | Out-Null }; Start-Sleep -Seconds 2; ' +
    '& netsh.exe advfirewall firewall delete rule name="Ayonix Camera Gateway HTTP 17610" | Out-Null; ' +
    '& netsh.exe advfirewall firewall delete rule name="Ayonix Camera Gateway HTTPS 17611" | Out-Null; ' +
    '$pnames = @(''Ayonix Camera Gateway'',''AyonixGatewayTray'',''AyonixGatewayService'',''AyonixCameraGateway'',''gateway''); ' +
    'Get-Process | Where-Object { $pnames -contains $_.ProcessName } | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1; ' +
    // 1a. Kill ONLY ffmpeg/ffprobe whose parent is a gateway process; we
    //     never touch arbitrary FFmpeg processes belonging to other apps.
    '$gwPids = @(Get-Process | Where-Object { $pnames -contains $_.ProcessName } | Select-Object -ExpandProperty Id); ' +
    'Get-CimInstance Win32_Process | Where-Object { ($_.Name -in @(''ffmpeg.exe'',''ffprobe.exe'')) -and ($gwPids -contains $_.ParentProcessId) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; ' +
    'for ($i=0; $i -lt 20; $i++) { $left = @(Get-Service | Where-Object { ($_.Name -like ''*Ayonix*'') -or ($_.DisplayName -like ''*Ayonix*'') }); if ($left.Count -eq 0) { break }; Start-Sleep -Milliseconds 500 }; ' +
    // 2. Tray scheduled tasks. The tray uses HKCU Run only.
    'Get-ScheduledTask | Where-Object { ($_.TaskName -like ''*Ayonix*'') -or ($_.TaskPath -like ''*Ayonix*'') } | ' +
    'ForEach-Object { & schtasks.exe /Delete /TN $_.TaskName /F | Out-Null }; ' +
    // 3. Tray Startup shortcuts + Run-key entries.
    '$paths = @([Environment]::GetFolderPath(''Startup''), [Environment]::GetFolderPath(''CommonStartup'')); ' +
    'foreach ($p in $paths) { if ($p) { Get-ChildItem -Path $p -Filter ''*Ayonix*Gateway*Tray*.lnk'' -Force | Remove-Item -Force } }; ' +
    '$roots = @(''HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'',''HKLM:\Software\Microsoft\Windows\CurrentVersion\Run'',''HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run''); ' +
    'foreach ($r in $roots) { if (Test-Path $r) { (Get-ItemProperty -Path $r).PSObject.Properties | Where-Object { ' +
    '($_.Name -like ''*Ayonix*'') -or ([string]$_.Value -like ''*Ayonix*'') } | ' +
    'ForEach-Object { Remove-ItemProperty -Path $r -Name $_.Name -Force } } } } "';
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), PsScript, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  // 4. Kill orphan gateway processes so installer can overwrite EXEs and
  //    clear duplicate tray icons.
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM AyonixGatewayTray.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM "Ayonix Camera Gateway.exe"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM AyonixGatewayService.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM AyonixCameraGateway.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM gateway.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

procedure ValidateSingletonAfterInstall();
var
  ResultCode: Integer;
  PsScript: String;
  TmpFile: String;
  Lines: TArrayOfString;
  Count: Integer;
begin
  TmpFile := ExpandConstant('{tmp}\ayonix-svc-count.txt');
  PsScript :=
    '-NoProfile -ExecutionPolicy Bypass -Command "& { ' +
    '$ErrorActionPreference=''SilentlyContinue''; ' +
    '$svc = @(Get-CimInstance Win32_Service | Where-Object { ($_.Name -like ''*Ayonix*'') -or ($_.DisplayName -like ''*Ayonix*'') }); ' +
    '$bad = @($svc | Where-Object { $_.Name -ne ''{#MyServiceName}'' }); ' +
    'if ($bad.Count -gt 0) { $bad | ForEach-Object { Stop-Service $_.Name -Force -ErrorAction SilentlyContinue; & sc.exe delete $_.Name | Out-Null } }; ' +
    '$svc = @(Get-CimInstance Win32_Service | Where-Object { ($_.Name -like ''*Ayonix*'') -or ($_.DisplayName -like ''*Ayonix*'') }); ' +
    'Set-Content -Path ''' + TmpFile + ''' -Value $svc.Count } "';
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), PsScript, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  Count := -1;
  if LoadStringsFromFile(TmpFile, Lines) and (GetArrayLength(Lines) > 0) then begin
    Count := StrToIntDef(Trim(Lines[0]), -1);
  end;
  DeleteFile(TmpFile);

  if Count <> 1 then begin
    MsgBox('Ayonix Camera Gateway installation aborted: expected exactly 1 Windows Service named "{#MyServiceName}", but found ' + IntToStr(Count) + '. All duplicate services have been removed; please reinstall.', mbCriticalError, MB_OK);
    RaiseException('Singleton validation failed: AyonixCameraGateway service count = ' + IntToStr(Count));
  end;
end;

procedure ValidateTrayStartupAfterInstall();
var
  ResultCode: Integer;
  PsScript: String;
  TmpFile: String;
  TrayExe: String;
  Lines: TArrayOfString;
  Count: Integer;
begin
  TmpFile := ExpandConstant('{tmp}\ayonix-tray-startup-count.txt');
  TrayExe := ExpandConstant('{app}\{#MyAppExeName}');
  PsScript :=
    '-NoProfile -ExecutionPolicy Bypass -Command "& { ' +
    '$ErrorActionPreference=''SilentlyContinue''; ' +
    'taskkill /F /IM AyonixGatewayTray.exe | Out-Null; ' +
    '$roots0 = @(''HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'',''HKLM:\Software\Microsoft\Windows\CurrentVersion\Run'',''HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run''); ' +
    'foreach ($r0 in $roots0) { if (Test-Path $r0) { (Get-ItemProperty -Path $r0).PSObject.Properties | Where-Object { ($_.Name -like ''*Ayonix*'') -or ([string]$_.Value -like ''*Ayonix*'') } | ForEach-Object { Remove-ItemProperty -Path $r0 -Name $_.Name -Force } } }; ' +
    '$paths = @([Environment]::GetFolderPath(''Startup''), [Environment]::GetFolderPath(''CommonStartup'')); ' +
    'foreach ($p in $paths) { if ($p) { Get-ChildItem -Path $p -Filter ''*Ayonix*Gateway*Tray*.lnk'' -Force | Remove-Item -Force } }; ' +
    'Get-ScheduledTask | Where-Object { ($_.TaskName -like ''*Ayonix*'') -or ($_.TaskPath -like ''*Ayonix*'') } | ForEach-Object { & schtasks.exe /Delete /TN $_.TaskName /F | Out-Null }; ' +
    'New-Item -Path ''HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'' -Force | Out-Null; ' +
    'Set-ItemProperty -Path ''HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'' -Name ''AyonixGatewayTray'' -Value ''""' + TrayExe + '""''; ' +
    '$run = @(); foreach ($r in @(''HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'',''HKLM:\Software\Microsoft\Windows\CurrentVersion\Run'',''HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'')) { if (Test-Path $r) { $run += @((Get-ItemProperty -Path $r).PSObject.Properties | Where-Object { ($_.Name -eq ''AyonixGatewayTray'') -or ([string]$_.Value -like ''*AyonixGatewayTray*'') }) } }; ' +
    '$links = @(); foreach ($p in $paths) { if ($p) { $links += @(Get-ChildItem -Path $p -Filter ''*Ayonix*Gateway*Tray*.lnk'' -Force -ErrorAction SilentlyContinue) } }; ' +
    '$tasks = @(Get-ScheduledTask | Where-Object { ($_.TaskName -like ''*Ayonix*Gateway*Tray*'') -or ($_.TaskPath -like ''*Ayonix*Gateway*Tray*'') }); ' +
    'Set-Content -Path ''' + TmpFile + ''' -Value ($run.Count + $links.Count + $tasks.Count) } "';
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), PsScript, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  Count := -1;
  if LoadStringsFromFile(TmpFile, Lines) and (GetArrayLength(Lines) > 0) then begin
    Count := StrToIntDef(Trim(Lines[0]), -1);
  end;
  DeleteFile(TmpFile);

  if Count <> 1 then begin
    MsgBox('Ayonix Camera Gateway installation aborted: expected exactly 1 tray startup entry for "{#MyAppExeName}", but found ' + IntToStr(Count) + '.', mbCriticalError, MB_OK);
    RaiseException('Tray startup singleton validation failed: startup count = ' + IntToStr(Count));
  end;
end;

procedure InitializeAndValidateInstallLog();
var
  LogDir: String;
  LogFile: String;
begin
  LogDir := ExpandConstant('{app}\logs');
  LogFile := LogDir + '\AyonixGatewayService.log';
  if not DirExists(LogDir) then begin
    if not ForceDirectories(LogDir) then begin
      MsgBox('Ayonix Camera Gateway installation aborted: could not create logs folder: ' + LogDir, mbCriticalError, MB_OK);
      RaiseException('Log directory validation failed');
    end;
  end;
  if not FileExists(LogFile) then begin
    SaveStringToFile(LogFile, 'BUILD_IDENTITY schema=ayonix-build-identity-v1 executable=AyonixGatewayService app_version={#MyAppVersion} installer_version={#MyAppVersion} git_commit={#BuildCommit} build_timestamp={#BuildTimestamp} build_mode={#BuildMode}' + #13#10, False);
  end;
  if (not DirExists(LogDir)) or (not FileExists(LogFile)) then begin
    MsgBox('Ayonix Camera Gateway installation aborted: required service log is missing: ' + LogFile, mbCriticalError, MB_OK);
    RaiseException('Service log validation failed');
  end;
end;

procedure ValidateExecutableBuildIdentityAfterInstall();
var
  ResultCode: Integer;
  TmpService: String;
  TmpTray: String;
  ServiceLines: TArrayOfString;
  TrayLines: TArrayOfString;
  ServiceText: String;
  TrayText: String;
  PsScript: String;
begin
  TmpService := ExpandConstant('{tmp}\ayonix-service-version.txt');
  TmpTray := ExpandConstant('{tmp}\ayonix-tray-version.txt');
  // Use PowerShell to launch each EXE with a bounded timeout so a windowed
  // PyInstaller binary that fails to write the version file (or hangs) cannot
  // stall the installer. We trust the output file written by the EXE rather
  // than its process exit code, because windowed binaries may exit non-zero
  // for reasons unrelated to --version (e.g. Win32 console detach quirks).
  PsScript :=
    '-NoProfile -ExecutionPolicy Bypass -Command "& { ' +
    '$ErrorActionPreference=''SilentlyContinue''; ' +
    'Remove-Item -Path ''' + TmpService + ''' -Force -ErrorAction SilentlyContinue; ' +
    '$env:AYONIX_VERSION_OUTPUT_FILE = ''' + TmpService + '''; ' +
    '$p = Start-Process -FilePath ''' + ExpandConstant('{app}\{#MyServiceExeName}') + ''' -ArgumentList ''--version'' -PassThru -WindowStyle Hidden; ' +
    'if (-not $p.WaitForExit(30000)) { try { $p.Kill() } catch {} } ' +
    '} "';
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), PsScript, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  PsScript :=
    '-NoProfile -ExecutionPolicy Bypass -Command "& { ' +
    '$ErrorActionPreference=''SilentlyContinue''; ' +
    'Remove-Item -Path ''' + TmpTray + ''' -Force -ErrorAction SilentlyContinue; ' +
    '$env:AYONIX_VERSION_OUTPUT_FILE = ''' + TmpTray + '''; ' +
    '$p = Start-Process -FilePath ''' + ExpandConstant('{app}\{#MyAppExeName}') + ''' -ArgumentList ''--version'' -PassThru -WindowStyle Hidden; ' +
    'if (-not $p.WaitForExit(30000)) { try { $p.Kill() } catch {} } ' +
    '} "';
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), PsScript, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  if not FileExists(TmpService) then begin
    MsgBox('Ayonix Camera Gateway installation aborted: {#MyServiceExeName} --version did not produce a build identity file within 30 seconds.', mbCriticalError, MB_OK);
    RaiseException('Service executable version validation failed (no output file)');
  end;
  if not FileExists(TmpTray) then begin
    MsgBox('Ayonix Camera Gateway installation aborted: {#MyAppExeName} --version did not produce a build identity file within 30 seconds.', mbCriticalError, MB_OK);
    RaiseException('Tray executable version validation failed (no output file)');
  end;
  if LoadStringsFromFile(TmpService, ServiceLines) and (GetArrayLength(ServiceLines) > 0) then ServiceText := ServiceLines[0];
  if LoadStringsFromFile(TmpTray, TrayLines) and (GetArrayLength(TrayLines) > 0) then TrayText := TrayLines[0];
  DeleteFile(TmpService);
  DeleteFile(TmpTray);
  if (Pos('app_version={#MyAppVersion}', ServiceText) = 0) or (Pos('installer_version={#MyAppVersion}', ServiceText) = 0) or (Pos('git_commit={#BuildCommit}', ServiceText) = 0) or (Pos('build_mode={#BuildMode}', ServiceText) = 0) then begin
    MsgBox('Ayonix Camera Gateway installation aborted: service executable build identity does not match this installer. Output: ' + ServiceText, mbCriticalError, MB_OK);
    RaiseException('Service executable build identity mismatch');
  end;
  if (Pos('app_version={#MyAppVersion}', TrayText) = 0) or (Pos('installer_version={#MyAppVersion}', TrayText) = 0) or (Pos('git_commit={#BuildCommit}', TrayText) = 0) or (Pos('build_mode={#BuildMode}', TrayText) = 0) then begin
    MsgBox('Ayonix Camera Gateway installation aborted: tray executable build identity does not match this installer. Output: ' + TrayText, mbCriticalError, MB_OK);
    RaiseException('Tray executable build identity mismatch');
  end;
end;

procedure ValidateInstallDirectoryAfterInstall();
var
  ResultCode: Integer;
  PsScript: String;
  TmpFile: String;
  Lines: TArrayOfString;
  Count: Integer;
begin
  TmpFile := ExpandConstant('{tmp}\ayonix-install-dir-validation.txt');
  PsScript :=
    '-NoProfile -ExecutionPolicy Bypass -Command "& { ' +
    '$ErrorActionPreference=''SilentlyContinue''; ' +
    '$app = ''' + ExpandConstant('{app}') + '''; ' +
    '$legacy = @(Get-ChildItem -Path $app -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -match ''^(AyonixCameraGateway.*|gateway)\.exe$'' }); ' +
    '$legacy | Remove-Item -Force -ErrorAction SilentlyContinue; ' +
    '$legacy = @(Get-ChildItem -Path $app -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -match ''^(AyonixCameraGateway.*|gateway)\.exe$'' }); ' +
    '$required = @((Join-Path $app ''AyonixGatewayService.exe''),(Join-Path $app ''AyonixGatewayTray.exe''),(Join-Path $app ''ffmpeg\ffmpeg.exe''),(Join-Path $app ''ffmpeg\ffprobe.exe'')); ' +
    '$missing = @($required | Where-Object { -not (Test-Path $_) }); ' +
    'Set-Content -Path ''' + TmpFile + ''' -Value ($legacy.Count + $missing.Count) } "';
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), PsScript, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  Count := -1;
  if LoadStringsFromFile(TmpFile, Lines) and (GetArrayLength(Lines) > 0) then begin
    Count := StrToIntDef(Trim(Lines[0]), -1);
  end;
  DeleteFile(TmpFile);

  if Count <> 0 then begin
    MsgBox('Ayonix Camera Gateway installation aborted: install directory must contain only canonical binaries: AyonixGatewayService.exe, AyonixGatewayTray.exe, ffmpeg\ffmpeg.exe, and ffmpeg\ffprobe.exe. Legacy AyonixCameraGateway.exe/gateway.exe is not allowed.', mbCriticalError, MB_OK);
    RaiseException('Install directory canonical binary validation failed: count = ' + IntToStr(Count));
  end;
end;

procedure LaunchTrayAsInteractiveUser();
var
  ResultCode: Integer;
  TrayExe: String;
begin
  // Use explorer.exe to spawn the tray. explorer runs as the interactive
  // user, so the child process inherits that (non-elevated) token and the
  // tray icon appears in the user's notification area immediately — no
  // logout / reboot required. Failures are non-fatal: HKCU Run will still
  // start the tray on next logon.
  TrayExe := ExpandConstant('{app}\{#MyAppExeName}');
  if FileExists(TrayExe) then begin
    Exec(ExpandConstant('{win}\explorer.exe'), '"' + TrayExe + '"', '', SW_SHOWNORMAL, ewNoWait, ResultCode);
  end;
end;

// ── Connect to Ayonix FRS (pairing) ─────────────────────────
// Shown after the files are installed and the service has started: pairing
// runs the installed AyonixGatewayService.exe with its `pair` command, which
// redeems the code with the cloud and writes config.json into the service
// account's state folder. The running service notices within seconds and
// connects; no restart. Skipped when this PC is already paired (an update).
//
// Silent: /VERYSILENT /SUPPRESSMSGBOXES /CODE=ABCD2345 [/NAME="Front office"]
//         [/API=https://...]. Without /CODE a silent install stays unpaired.
// A silent install whose pairing fails exits with 10 + the `pair` exit code:
// 12 code rejected, 13 cloud unreachable, 11 other failure.
var
  ConnectPage: TInputQueryWizardPage;
  PairLaterBox: TNewCheckBox;
  PairExitCode: Integer;
  PairedTenant: String;

function ServiceStateDir(): String;
begin
  // The service runs as LocalSystem; its profile, not the administrator's
  // running setup, holds the gateway's state (service/cli.py agrees).
  Result := ExpandConstant('{sys}\config\systemprofile\.ayonix-gateway');
end;

function IsPaired(): Boolean;
var
  S: AnsiString;
begin
  Result := False;
  if LoadStringFromFile(ServiceStateDir() + '\config.json', S) then
    Result := (Pos('"gateway_token"', S) > 0) and (Pos('"gateway_token": null', S) = 0);
end;

// The value of a top-level string field in the small JSON `pair` writes.
function JsonField(const Json, Key: String): String;
var
  P: Integer;
  Rest: String;
begin
  Result := '';
  P := Pos('"' + Key + '": "', Json);
  if P = 0 then Exit;
  Rest := Copy(Json, P + Length(Key) + 5, Length(Json));
  P := Pos('"', Rest);
  if P > 0 then Result := Copy(Rest, 1, P - 1);
end;

function ValidCode(const Code: String): Boolean;
var
  I, N: Integer;
  C: Char;
begin
  N := 0;
  Result := True;
  for I := 1 to Length(Code) do
  begin
    C := Code[I];
    if ((C >= 'A') and (C <= 'Z')) or ((C >= 'a') and (C <= 'z')) or ((C >= '0') and (C <= '9')) then
      N := N + 1
    else if (C <> '-') and (C <> ' ') then
      Result := False;
  end;
  Result := Result and (N >= 4) and (N <= 32);
end;

function CleanArg(const S: String): String;
begin
  Result := Trim(S);
  StringChangeEx(Result, '"', '', True);
end;

// Runs `AyonixGatewayService.exe pair`; on failure returns the message to show.
function PairGateway(const Code, Name: String; var Msg: String): Boolean;
var
  ResultFile, Params, Api: String;
  Text: AnsiString;
begin
  ResultFile := ExpandConstant('{tmp}\ayonix-pair-result.json');
  DeleteFile(ResultFile);
  Params := 'pair --code "' + CleanArg(Code) + '" --name "' + Copy(CleanArg(Name), 1, 100) + '"' +
    ' --config-dir "' + ServiceStateDir() + '" --result-file "' + ResultFile + '"';
  Api := CleanArg(ExpandConstant('{param:API|}'));
  if Api <> '' then Params := Params + ' --api "' + Api + '"';
  if not Exec(ExpandConstant('{app}\{#MyServiceExeName}'), Params, '', SW_HIDE, ewWaitUntilTerminated, PairExitCode) then
    PairExitCode := 1;
  Log('pair exit code ' + IntToStr(PairExitCode));
  Text := '';
  LoadStringFromFile(ResultFile, Text);
  DeleteFile(ResultFile);
  Result := PairExitCode = 0;
  if Result then
    PairedTenant := JsonField(String(Text), 'tenant_name')
  else if PairExitCode = 2 then
    Msg := 'Ayonix FRS did not accept this pairing code. It may be mistyped, already used, or expired (codes are valid for 10 minutes).' + #13#10#13#10 +
      'Generate a new code in frs.ayonix.com > Settings > Gateways and enter it here.'
  else if PairExitCode = 3 then
    Msg := 'Ayonix FRS could not be reached. Check this PC''s internet connection (and proxy), then try again.'
  else begin
    Msg := JsonField(String(Text), 'message');
    if Msg = '' then Msg := 'Pairing failed (exit code ' + IntToStr(PairExitCode) + ').';
  end;
end;

procedure PairLaterClick(Sender: TObject);
begin
  ConnectPage.Edits[0].Enabled := not PairLaterBox.Checked;
  ConnectPage.Edits[1].Enabled := not PairLaterBox.Checked;
end;

procedure InitializeWizard();
var
  GatewayName: String;
begin
  ConnectPage := CreateInputQueryPage(wpInstalling,
    'Connect to Ayonix FRS',
    'Pair this gateway with your FRS account.',
    'In frs.ayonix.com open Settings > Gateways and click "Generate Pairing Code", then enter it below. ' +
    'The code works once and is valid for 10 minutes.');
  ConnectPage.Add('Pairing code:', False);
  ConnectPage.Add('Gateway name (how this PC is listed in the console):', False);
  ConnectPage.Values[0] := ExpandConstant('{param:CODE|}');
  GatewayName := ExpandConstant('{param:NAME|}');
  if GatewayName = '' then GatewayName := GetComputerNameString();
  ConnectPage.Values[1] := GatewayName;

  PairLaterBox := TNewCheckBox.Create(ConnectPage);
  PairLaterBox.Parent := ConnectPage.Surface;
  PairLaterBox.Top := ConnectPage.Edits[1].Top + ConnectPage.Edits[1].Height + ScaleY(16);
  PairLaterBox.Width := ConnectPage.SurfaceWidth;
  PairLaterBox.Height := ScaleY(20);
  PairLaterBox.Caption := '&Pair later (from the tray icon''s console, or by running this setup again)';
  PairLaterBox.OnClick := @PairLaterClick;
  PairExitCode := 0;
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (PageID = ConnectPage.ID) and IsPaired();
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Code, Msg: String;
begin
  Result := True;
  if CurPageID <> ConnectPage.ID then Exit;
  Code := Trim(ConnectPage.Values[0]);
  if PairLaterBox.Checked or (WizardSilent() and (Code = '')) then Exit;
  if not ValidCode(Code) then
  begin
    SuppressibleMsgBox('Enter the pairing code shown in frs.ayonix.com > Settings > Gateways (for example ABCD2345).', mbError, MB_OK, IDOK);
    Result := WizardSilent();
    if WizardSilent() then PairExitCode := 2;
    Exit;
  end;
  if Trim(ConnectPage.Values[1]) = '' then
    ConnectPage.Values[1] := GetComputerNameString();
  WizardForm.NextButton.Enabled := False;
  try
    if not PairGateway(Code, ConnectPage.Values[1], Msg) then
    begin
      Log('pairing failed: ' + Msg);
      SuppressibleMsgBox(Msg, mbError, MB_OK, IDOK);
      // Stay on the page so another code can be entered; a silent install
      // carries on unpaired and reports it in its exit code.
      Result := WizardSilent();
    end;
  finally
    WizardForm.NextButton.Enabled := True;
  end;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID <> wpFinished then Exit;
  if IsPaired() then
  begin
    if PairedTenant <> '' then
      WizardForm.FinishedLabel.Caption := 'Ayonix Camera Gateway is installed and connected to ' + PairedTenant + '.'
    else
      WizardForm.FinishedLabel.Caption := 'Ayonix Camera Gateway is installed and connected to Ayonix FRS.';
    WizardForm.FinishedLabel.Caption := WizardForm.FinishedLabel.Caption + #13#10#13#10 +
      'Next, in frs.ayonix.com > Cameras, use Auto Scan to find the cameras this PC can reach and add them. ' +
      'Live view streams through this gateway.';
  end
  else
    WizardForm.FinishedLabel.Caption := 'Ayonix Camera Gateway is installed but not yet connected.' + #13#10#13#10 +
      'To connect it, generate a pairing code in frs.ayonix.com > Settings > Gateways and run this setup again, ' +
      'or open the gateway console from the tray icon.';
end;

function GetCustomSetupExitCode(): Integer;
begin
  if WizardSilent() and (PairExitCode <> 0) then
    Result := 10 + PairExitCode
  else
    Result := 0;
end;

// Set FFmpeg in PATH for the service
procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then
  begin
    CleanupDuplicateServices();
  end;
  if CurStep = ssPostInstall then
  begin
    InitializeAndValidateInstallLog();
    ValidateExecutableBuildIdentityAfterInstall();
    ValidateInstallDirectoryAfterInstall();
    ValidateSingletonAfterInstall();
    ValidateTrayStartupAfterInstall();
  end;
end;
