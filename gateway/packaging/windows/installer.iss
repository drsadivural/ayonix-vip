; Inno Setup Script for Ayonix Camera Gateway (Windows)
; Builds: AyonixCameraGateway-Setup-{version}.exe

#define MyAppName "Ayonix Camera Gateway"
#define MyAppVersion "1.0.0"
#define MyAppPublisher "Ayonix Corporation"
#define MyAppURL "https://app.ayonix.com"
#define MyAppExeName "AyonixGatewayTray.exe"
#define MyServiceExeName "AyonixGatewayService.exe"
#define MyServiceName "AyonixCameraGateway"
#define MyServiceDisplayName "Ayonix Camera Gateway"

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
; SetupIconFile=..\assets\icon.ico  ; Disabled: icon.ico not present in packaging/assets

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
; Main executables (from PyInstaller output)
Source: "..\..\dist\pyinstaller\AyonixGatewayService.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\dist\pyinstaller\AyonixGatewayTray.exe"; DestDir: "{app}"; Flags: ignoreversion

; Bundled FFmpeg
Source: "..\..\dist\ffmpeg\ffmpeg.exe"; DestDir: "{app}\ffmpeg"; Flags: ignoreversion
Source: "..\..\dist\ffmpeg\ffprobe.exe"; DestDir: "{app}\ffmpeg"; Flags: ignoreversion

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{group}\Uninstall {#MyAppName}"; Filename: "{uninstallexe}"

[Run]
; Register / reconfigure the SINGLE canonical Windows Service. We always
; reuse {#MyServiceName} on upgrade — no suffixes, timestamps, or version
; numbers in the service name. Duplicate cleanup runs in [Code] before this.
Filename: "{sys}\sc.exe"; Parameters: "create {#MyServiceName} binPath= ""\""{app}\{#MyServiceExeName}\"""" DisplayName= ""{#MyServiceDisplayName}"" start= auto"; Flags: runhidden
Filename: "{sys}\sc.exe"; Parameters: "description {#MyServiceName} ""Local agent that bridges ONVIF/RTSP cameras to the Ayonix cloud."""; Flags: runhidden
Filename: "{sys}\sc.exe"; Parameters: "failure {#MyServiceName} reset= 86400 actions= restart/5000/restart/15000/restart/60000"; Flags: runhidden
Filename: "{sys}\sc.exe"; Parameters: "start {#MyServiceName}"; Flags: runhidden
; Do not auto-launch the tray. The gateway must run as exactly one Windows
; Service process after install/reinstall/reboot.

[UninstallRun]
; 1) Stop + delete canonical service.
Filename: "{sys}\sc.exe"; Parameters: "stop {#MyServiceName}"; Flags: runhidden
Filename: "{sys}\sc.exe"; Parameters: "delete {#MyServiceName}"; Flags: runhidden
; 2) Sweep + delete EVERY Ayonix gateway service (legacy + duplicates).
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -Command ""& { $ErrorActionPreference='SilentlyContinue'; $matches = @(Get-CimInstance Win32_Service | Where-Object { ($_.Name -like '*Ayonix*Gateway*') -or ($_.Name -like '*AyonixCameraGateway*') -or ($_.DisplayName -like '*Ayonix*Gateway*') -or ($_.DisplayName -like '*Ayonix Camera Gateway*') -or ($_.PathName -like '*AyonixGatewayService*') -or ($_.PathName -like '*AyonixCameraGateway*') -or ($_.PathName -like '*Ayonix Camera Gateway*') }); $matches | ForEach-Object { & sc.exe stop $_.Name | Out-Null }; Start-Sleep -Seconds 2; Get-Process | Where-Object { @('AyonixGatewayTray','AyonixGatewayService','AyonixCameraGateway','gateway') -contains $_.ProcessName } | Stop-Process -Force -ErrorAction SilentlyContinue; $matches | ForEach-Object { & sc.exe delete $_.Name | Out-Null } }"""; Flags: runhidden
; 3) Remove scheduled tasks for Ayonix gateway, if any.
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -Command ""& { $ErrorActionPreference='SilentlyContinue'; Get-ScheduledTask | Where-Object { ($_.TaskName -like '*Ayonix*Gateway*') -or ($_.TaskPath -like '*Ayonix*Gateway*') } | ForEach-Object { Unregister-ScheduledTask -TaskName $_.TaskName -TaskPath $_.TaskPath -Confirm:$false } }"""; Flags: runhidden
; 4) Kill any lingering tray/service/orphan gateway processes.
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM AyonixGatewayTray.exe"; Flags: runhidden
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM ""Ayonix Camera Gateway.exe"""; Flags: runhidden
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM AyonixGatewayService.exe"; Flags: runhidden
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM AyonixCameraGateway.exe"; Flags: runhidden
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM gateway.exe"; Flags: runhidden
; 5) Remove Startup shortcuts + Run-key entries that could spawn duplicates.
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -Command ""& { $ErrorActionPreference='SilentlyContinue'; $paths = @([Environment]::GetFolderPath('Startup'), [Environment]::GetFolderPath('CommonStartup')); foreach ($p in $paths) { if ($p) { Get-ChildItem -Path $p -Filter '*Ayonix*Gateway*.lnk' -Force | Remove-Item -Force } }; $roots = @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Run','HKLM:\Software\Microsoft\Windows\CurrentVersion\Run','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'); foreach ($r in $roots) { if (Test-Path $r) { (Get-ItemProperty -Path $r).PSObject.Properties | Where-Object { ($_.Name -like '*Ayonix*Gateway*') -or ([string]$_.Value -like '*AyonixGatewayTray*') -or ([string]$_.Value -like '*Ayonix Camera Gateway*') } | ForEach-Object { Remove-ItemProperty -Path $r -Name $_.Name -Force } } } }"""; Flags: runhidden

[Code]
// ── Pre-install cleanup ─────────────────────────────────────
// Run a single deterministic PowerShell pass that:
//   1. Stops + deletes EVERY Ayonix gateway Windows Service, including any
//      stale canonical service, then [Run] recreates exactly one service.
//   2. Removes Ayonix gateway scheduled tasks.
//   3. Removes duplicate Startup shortcuts and Run-key entries.
//   4. Kills any orphan gateway processes so install can overwrite EXEs.
// We never create services with suffixes, timestamps, version numbers, or
// camera IDs — the canonical service name is fixed.
procedure CleanupDuplicateServices();
var
  ResultCode: Integer;
  PsScript: String;
begin
  // Stop the canonical service first so files can be replaced.
  Exec(ExpandConstant('{sys}\sc.exe'), 'stop "{#MyServiceName}"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  PsScript :=
    '-NoProfile -ExecutionPolicy Bypass -Command "& { ' +
    '$ErrorActionPreference=''SilentlyContinue''; ' +
    // 1. Stop all matching services, kill all gateway processes, then delete
    //    all matching services. Recreate only the canonical service in [Run].
    '$matches = @(Get-CimInstance Win32_Service | Where-Object { ' +
    '($_.Name -like ''*Ayonix*Gateway*'') -or ($_.Name -like ''*AyonixCameraGateway*'') -or ' +
    '($_.DisplayName -like ''*Ayonix*Gateway*'') -or ($_.DisplayName -like ''*Ayonix Camera Gateway*'') -or ' +
    '($_.PathName -like ''*AyonixGatewayService*'') -or ($_.PathName -like ''*AyonixCameraGateway*'') -or ($_.PathName -like ''*Ayonix Camera Gateway*'') }); ' +
    '$matches | ForEach-Object { & sc.exe stop $_.Name | Out-Null }; Start-Sleep -Seconds 2; ' +
    '$pnames = @(''Ayonix Camera Gateway'',''AyonixGatewayTray'',''AyonixGatewayService'',''AyonixCameraGateway'',''gateway''); ' +
    'Get-Process | Where-Object { $pnames -contains $_.ProcessName } | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1; ' +
    '$matches | ForEach-Object { & sc.exe delete $_.Name | Out-Null }; ' +
    'for ($i=0; $i -lt 20; $i++) { $left = @(Get-CimInstance Win32_Service | Where-Object { ($_.Name -like ''*Ayonix*Gateway*'') -or ($_.Name -like ''*AyonixCameraGateway*'') -or ($_.DisplayName -like ''*Ayonix*Gateway*'') -or ($_.DisplayName -like ''*Ayonix Camera Gateway*'') -or ($_.PathName -like ''*AyonixGatewayService*'') -or ($_.PathName -like ''*AyonixCameraGateway*'') -or ($_.PathName -like ''*Ayonix Camera Gateway*'') }); if ($left.Count -eq 0) { break }; Start-Sleep -Milliseconds 500 }; ' +
    // 2. Scheduled tasks.
    'Get-ScheduledTask | Where-Object { ($_.TaskName -like ''*Ayonix*Gateway*'') -or ($_.TaskPath -like ''*Ayonix*Gateway*'') } | ' +
    'ForEach-Object { Unregister-ScheduledTask -TaskName $_.TaskName -TaskPath $_.TaskPath -Confirm:$false }; ' +
    // 3. Startup shortcuts + Run-key entries.
    '$paths = @([Environment]::GetFolderPath(''Startup''), [Environment]::GetFolderPath(''CommonStartup'')); ' +
    'foreach ($p in $paths) { if ($p) { Get-ChildItem -Path $p -Filter ''*Ayonix*Gateway*.lnk'' -Force | Remove-Item -Force } }; ' +
    '$roots = @(''HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'',''HKLM:\Software\Microsoft\Windows\CurrentVersion\Run'',''HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run''); ' +
    'foreach ($r in $roots) { if (Test-Path $r) { (Get-ItemProperty -Path $r).PSObject.Properties | Where-Object { ' +
    '($_.Name -like ''*Ayonix*Gateway*'') -or ([string]$_.Value -like ''*AyonixGatewayTray*'') -or ([string]$_.Value -like ''*Ayonix Camera Gateway*'') } | ' +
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

function IsCanonicalServiceInstalled(): Boolean;
begin
  Result := RegKeyExists(HKLM, 'SYSTEM\CurrentControlSet\Services\{#MyServiceName}');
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
    // Add ffmpeg dir to system PATH
    // (In production, use a more robust PATH manipulation)
  end;
end;
