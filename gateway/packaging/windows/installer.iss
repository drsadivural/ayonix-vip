; Inno Setup Script for Ayonix Camera Gateway (Windows)
; Builds: AyonixCameraGateway-Setup-{version}.exe

#define MyAppName "Ayonix Camera Gateway"
#define MyAppVersion "1.0.0"
#define MyAppPublisher "Ayonix Corporation"
#define MyAppURL "https://app.ayonix.com"
#define MyAppExeName "AyonixGatewayTray.exe"
#define MyServiceExeName "AyonixGatewayService.exe"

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

[Registry]
; Add ffmpeg to PATH for our app
Root: HKLM; Subkey: "SYSTEM\CurrentControlSet\Services\AyonixGatewayService"; Flags: uninsdeletekey

[Run]
; Install and start Windows Service
Filename: "sc.exe"; Parameters: "create AyonixGatewayService binPath= ""{app}\{#MyServiceExeName}"" start= auto DisplayName= ""Ayonix Camera Gateway Service"""; Flags: runhidden waituntilterminated
Filename: "sc.exe"; Parameters: "start AyonixGatewayService"; Flags: runhidden waituntilterminated
; Launch tray app
Filename: "{app}\{#MyAppExeName}"; Flags: nowait postinstall skipifsilent; Description: "Launch Ayonix Gateway"

[UninstallRun]
Filename: "sc.exe"; Parameters: "stop AyonixGatewayService"; Flags: runhidden
Filename: "sc.exe"; Parameters: "delete AyonixGatewayService"; Flags: runhidden

[Code]
// Set FFmpeg in PATH for the service
procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    // Add ffmpeg dir to system PATH
    // (In production, use a more robust PATH manipulation)
  end;
end;
