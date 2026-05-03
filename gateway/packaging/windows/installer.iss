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
Name: "{userstartup}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Comment: "Start Ayonix Gateway at login"

[Run]
; Register and start the Windows Service (singleton, auto-start at boot).
Filename: "{sys}\sc.exe"; Parameters: "create {#MyServiceName} binPath= ""\""{app}\{#MyServiceExeName}\"""" DisplayName= ""{#MyServiceDisplayName}"" start= auto"; Flags: runhidden; Check: not IsCanonicalServiceInstalled
Filename: "{sys}\sc.exe"; Parameters: "config {#MyServiceName} binPath= ""\""{app}\{#MyServiceExeName}\"""" DisplayName= ""{#MyServiceDisplayName}"" start= auto"; Flags: runhidden; Check: IsCanonicalServiceInstalled
Filename: "{sys}\sc.exe"; Parameters: "description {#MyServiceName} ""Local agent that bridges ONVIF/RTSP cameras to the Ayonix cloud."""; Flags: runhidden
Filename: "{sys}\sc.exe"; Parameters: "failure {#MyServiceName} reset= 86400 actions= restart/5000/restart/15000/restart/60000"; Flags: runhidden
Filename: "{sys}\sc.exe"; Parameters: "start {#MyServiceName}"; Flags: runhidden
; Launch tray UI (which talks to the service over 127.0.0.1:17610).
Filename: "{app}\{#MyAppExeName}"; Flags: nowait postinstall skipifsilent; Description: "Launch Ayonix Gateway"

[UninstallRun]
; Best-effort cleanup if a previous version registered a Windows Service
Filename: "sc.exe"; Parameters: "stop AyonixGatewayService"; Flags: runhidden
Filename: "sc.exe"; Parameters: "delete AyonixGatewayService"; Flags: runhidden
Filename: "sc.exe"; Parameters: "stop {#MyServiceName}"; Flags: runhidden
Filename: "sc.exe"; Parameters: "delete {#MyServiceName}"; Flags: runhidden
; Kill any lingering tray/service processes so files can be removed
Filename: "taskkill.exe"; Parameters: "/F /IM AyonixGatewayTray.exe"; Flags: runhidden
Filename: "taskkill.exe"; Parameters: "/F /IM AyonixGatewayService.exe"; Flags: runhidden

[Code]
// ── Duplicate-service cleanup ─────────────────────────────────
// Older builds registered the gateway as a Windows Service under various
// names. Scan + remove every matching entry before installing so users
// don't see multiple "Ayonix Camera Gateway" rows in services.msc.
procedure CleanupDuplicateServices();
var
  ResultCode: Integer;
  ServiceNames: array[0..3] of String;
  i: Integer;
begin
  // Stop the canonical service so files can be replaced, but do NOT delete it.
  Exec(ExpandConstant('{sys}\sc.exe'), 'stop "{#MyServiceName}"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  // Remove known legacy service names only.
  ServiceNames[0] := 'AyonixGatewayService';
  ServiceNames[1] := 'AyonixCameraGatewayService';
  ServiceNames[2] := 'Ayonix Camera Gateway';
  ServiceNames[3] := 'AyonixGateway';
  for i := 0 to 3 do
  begin
    Exec(ExpandConstant('{sys}\sc.exe'), 'stop "' + ServiceNames[i] + '"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    Exec(ExpandConstant('{sys}\sc.exe'), 'delete "' + ServiceNames[i] + '"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  end;
  // Scan the Service Control Manager for any other Ayonix Gateway service
  // display/name and delete it when it is not the canonical fixed name.
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), '-NoProfile -ExecutionPolicy Bypass -Command "& { $ErrorActionPreference=''SilentlyContinue''; Get-CimInstance Win32_Service | Where-Object { (($_.Name -like ''*Ayonix*Gateway*'') -or ($_.DisplayName -like ''*Ayonix*Gateway*'') -or ($_.DisplayName -like ''*Ayonix Camera Gateway*'')) -and ($_.Name -ne ''{#MyServiceName}'') } | ForEach-Object { & sc.exe stop $_.Name | Out-Null; Start-Sleep -Milliseconds 500; & sc.exe delete $_.Name | Out-Null } }"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  // Delete duplicate Startup shortcuts from older installers. The [Icons]
  // section recreates exactly one fixed user-startup shortcut afterwards.
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), '-NoProfile -ExecutionPolicy Bypass -Command "& { $ErrorActionPreference=''SilentlyContinue''; $paths = @([Environment]::GetFolderPath(''Startup''), [Environment]::GetFolderPath(''CommonStartup'')); foreach ($p in $paths) { if ($p) { Get-ChildItem -Path $p -Filter ''*Ayonix*Gateway*.lnk'' -Force | Remove-Item -Force } } }"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  // Remove legacy registry Run entries that may launch extra tray copies.
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), '-NoProfile -ExecutionPolicy Bypass -Command "& { $ErrorActionPreference=''SilentlyContinue''; $roots = @(''HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'', ''HKLM:\Software\Microsoft\Windows\CurrentVersion\Run'', ''HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run''); foreach ($r in $roots) { if (Test-Path $r) { $props = Get-ItemProperty -Path $r; $props.PSObject.Properties | Where-Object { ($_.Name -like ''*Ayonix*Gateway*'') -or ([string]$_.Value -like ''*AyonixGatewayTray*'') -or ([string]$_.Value -like ''*Ayonix Camera Gateway*'') } | ForEach-Object { Remove-ItemProperty -Path $r -Name $_.Name -Force } } } }"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  // Also kill running processes so install can overwrite the EXEs and clear
  // duplicate tray icons/processes immediately.
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM AyonixGatewayTray.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM AyonixGatewayService.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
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
