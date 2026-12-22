; ──────────────────────────────────────────────────────────────
; Ayonix FRS: the setup program for Windows (AyonixFRS-Setup-<version>.exe).
;
; packaging/build-package.sh builds it from the package folder:
;   makensis -DVERSION=2026.12.21 -DVIVERSION=2026.12.21.0 -DPKG=<package folder>
;            -DOUTFILE=<exe> -DICON=<.ico> setup.nsi
;
; As an administrator, it:
;   1. makes its folder (C:\AyonixFRS unless chosen) open to SYSTEM,
;      Administrators and this account only, then puts the package in
;      <folder>\package;
;   2. runs windows\Install-AyonixFRS.ps1 from there, the installer that
;      INSTALL-WINDOWS.cmd runs: WSL, the server's own Ubuntu in
;      <folder>\distro, the server in it, the console's port;
;   3. adds Ayonix FRS to Windows' installed apps with an uninstaller, and to
;      the Start menu: the console, the administrator's sign-in, the manual.
; Run again (or a newer version), it updates the server and keeps its data.
;
; Unattended:
;   AyonixFRS-Setup.exe /S [/ADDRESS=192.168.1.20] [/HTTPSPORT=443]
;                       [/EMAIL=admin@example.com] [/COMPANY=Name] [/D=C:\AyonixFRS]
; (/D last, as NSIS reads it.) Exit code: 0 installed; 3010 Windows must
; restart to finish installing WSL, then run it again; 1 or 2 failed
; (<folder>\install.log says why).
; ──────────────────────────────────────────────────────────────
Unicode true
Target amd64-unicode
ManifestDPIAware true
ManifestSupportedOS all
RequestExecutionLevel admin
SetCompressor /FINAL lzma
CRCCheck on

!macro NEED NAME
  !ifndef ${NAME}
    !error "makensis -DVERSION=... -DVIVERSION=... -DPKG=... -DOUTFILE=... -DICON=... setup.nsi (no ${NAME})"
  !endif
!macroend
!insertmacro NEED VERSION
!insertmacro NEED PKG
!insertmacro NEED OUTFILE
!insertmacro NEED ICON
!ifndef VIVERSION
  !define VIVERSION "0.0.0.0"
!endif

!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "WinVer.nsh"
!include "x64.nsh"

!define PRODUCT "Ayonix FRS"
!define DISTRO "AyonixFRS"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\AyonixFRS"
; The 64-bit Windows PowerShell (this program is 64-bit too: no redirection).
!define PS '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"'
; About 30 GB besides the package: the distro, the images loaded, the data.
!define EXTRA_KB 31457280

Name "${PRODUCT} ${VERSION}"
OutFile "${OUTFILE}"
InstallDir "C:\AyonixFRS"
InstallDirRegKey HKLM "${UNINST_KEY}" "InstallLocation"
BrandingText "${PRODUCT} ${VERSION}"
ShowInstDetails show
ShowUninstDetails show

VIProductVersion "${VIVERSION}"
VIFileVersion "${VIVERSION}"
VIAddVersionKey "ProductName" "${PRODUCT}"
VIAddVersionKey "CompanyName" "Ayonix"
VIAddVersionKey "FileDescription" "${PRODUCT} setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Ayonix"

Var Address
Var HttpsPort
Var Email
Var Company
Var Probed
Var Existing
Var Installed
Var WslReady
Var ConsoleUrl
Var AdminEmail
Var FinishText
Var FinishTitle
Var Dialog
Var AddressField
Var PortField
Var EmailField
Var CompanyField
Var KeepBackup
Var BackupBox

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_ABORTWARNING_TEXT "Stop installing ${PRODUCT}?"

!define MUI_WELCOMEPAGE_TITLE "${PRODUCT} ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "This installs the ${PRODUCT} face recognition server on this PC, or updates it and keeps its data, settings and licence.$\r$\n$\r$\nThe server runs in WSL 2 (Windows Subsystem for Linux), in an Ubuntu of its own, and keeps running from startup, whether anyone is signed in or not. Only its console's port is opened to the network.$\r$\n$\r$\nThis PC needs: Windows 10 22H2 or Windows 11, 64-bit; virtualisation on in the BIOS/UEFI; 8 GB of memory or more; about 40 GB free. The first install downloads WSL and Ubuntu from Microsoft: it needs the internet.$\r$\n$\r$\nIt takes 10 to 20 minutes."
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE DirectoryLeave
!define MUI_DIRECTORYPAGE_TEXT_TOP "The server's files go here: its Ubuntu (with all its data), the package and the uninstaller. Setup makes the folder open to Administrators and this account only."
!insertmacro MUI_PAGE_DIRECTORY
Page custom SettingsPage SettingsLeave
!insertmacro MUI_PAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_PRE FinishPre
!define MUI_FINISHPAGE_TITLE "$FinishTitle"
!define MUI_FINISHPAGE_TEXT "$FinishText"
!define MUI_FINISHPAGE_TEXT_LARGE
!define MUI_FINISHPAGE_TEXT_REBOOT "WSL (Windows Subsystem for Linux) is installed: Windows must restart to finish it.$\r$\n$\r$\nAfter the restart, run this setup again: it carries on from there."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open the console"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenConsole
!define MUI_FINISHPAGE_SHOWREADME
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Show the administrator's sign-in"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION ShowSignIn
; It shows the password: only when asked.
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!insertmacro MUI_PAGE_FINISH

!define MUI_UNCONFIRMPAGE_TEXT_TOP "This removes ${PRODUCT} from this PC: the server and everything in it (people, faces, events, settings and the licence), the tasks that keep it running and its console's port."
!insertmacro MUI_UNPAGE_CONFIRM
UninstPage custom un.BackupPage un.BackupLeave
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH

!insertmacro MUI_LANGUAGE "English"

; ── Helpers ───────────────────────────────────────────────

; Pushes 1 if the string on the stack is an IPv4 address (four numbers 0-255), else 0.
Function IsIPv4
  Exch $0 ; the string
  Push $1 ; where
  Push $2 ; dots so far
  Push $3 ; this number's digits
  Push $4 ; a character
  Push $5
  StrCpy $1 0
  StrCpy $2 0
  StrCpy $3 ""
  ${Do}
    StrCpy $4 $0 1 $1
    ${If} $4 == "."
    ${OrIf} $4 == ""
      ; A number ends: 1 to 3 digits, at most 255.
      StrLen $5 $3
      ${If} $5 < 1
      ${OrIf} $5 > 3
        StrCpy $0 0
        ${Break}
      ${EndIf}
      ${If} $3 > 255
        StrCpy $0 0
        ${Break}
      ${EndIf}
      ${If} $4 == ""
        ${If} $2 = 3
          StrCpy $0 1
        ${Else}
          StrCpy $0 0
        ${EndIf}
        ${Break}
      ${EndIf}
      IntOp $2 $2 + 1
      StrCpy $3 ""
    ${Else}
      ; A digit is the number it reads as.
      IntOp $5 $4 + 0
      ${If} "$5" != "$4"
        StrCpy $0 0
        ${Break}
      ${EndIf}
      StrCpy $3 "$3$4"
    ${EndIf}
    IntOp $1 $1 + 1
  ${Loop}
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; Pushes 1 if the string on the stack has character $R9 in it, else 0.
Function HasChar
  Exch $0
  Push $1
  Push $2
  StrCpy $1 0
  ${Do}
    StrCpy $2 $0 1 $1
    ${If} $2 == ""
      StrCpy $0 0
      ${Break}
    ${EndIf}
    ${If} $2 == $R9
      StrCpy $0 1
      ${Break}
    ${EndIf}
    IntOp $1 $1 + 1
  ${Loop}
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; What this PC has already (Install-AyonixFRS.ps1 -Probe): WSL, the server,
; its address and ports. Changes nothing.
Function Probe
  ${If} $Probed == 1
    Return
  ${EndIf}
  StrCpy $Probed 1
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "/oname=$PLUGINSDIR\Install-AyonixFRS.ps1" "${PKG}\windows\Install-AyonixFRS.ps1"
  nsExec::Exec /TIMEOUT=120000 '${PS} -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\Install-AyonixFRS.ps1" -Probe "$PLUGINSDIR\probe.ini"'
  Pop $0
  ReadINIStr $WslReady "$PLUGINSDIR\probe.ini" probe wsl
  ReadINIStr $Existing "$PLUGINSDIR\probe.ini" probe existing
  ReadINIStr $Installed "$PLUGINSDIR\probe.ini" probe version
  ${If} $Address == ""
    ReadINIStr $Address "$PLUGINSDIR\probe.ini" probe address
  ${EndIf}
  ${If} $HttpsPort == ""
  ${AndIf} $Existing == 1
    ReadINIStr $HttpsPort "$PLUGINSDIR\probe.ini" probe https_port
  ${EndIf}
FunctionEnd

Function .onInit
  ${IfNot} ${IsNativeAMD64}
    MessageBox MB_OK|MB_ICONSTOP "${PRODUCT} is for 64-bit Intel or AMD PCs (x86-64)." /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  ${IfNot} ${AtLeastBuild} 19045
    MessageBox MB_OK|MB_ICONSTOP "${PRODUCT} needs Windows 10 22H2 (build 19045) or Windows 11." /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  ; One setup at a time.
  System::Call 'kernel32::CreateMutex(p 0, i 0, t "AyonixFRSSetup") p .r1 ?e'
  Pop $0
  ${If} $0 == 183
    MessageBox MB_OK|MB_ICONEXCLAMATION "The ${PRODUCT} setup is running already." /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  SetRegView 64
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/ADDRESS=" $Address
  ClearErrors
  ${GetOptions} $R0 "/HTTPSPORT=" $HttpsPort
  ClearErrors
  ${GetOptions} $R0 "/EMAIL=" $Email
  ClearErrors
  ${GetOptions} $R0 "/COMPANY=" $Company
  ClearErrors
FunctionEnd

; A new folder, an empty one, or this setup's own (an earlier install).
Function DirectoryLeave
  StrLen $0 $INSTDIR
  ${If} $0 <= 3
    MessageBox MB_OK|MB_ICONEXCLAMATION "Choose a folder, not the root of a drive." /SD IDOK
    Abort
  ${EndIf}
  Push $INSTDIR
  StrCpy $R9 '"'
  Call HasChar
  Pop $0
  ${If} $0 == 1
    MessageBox MB_OK|MB_ICONEXCLAMATION "Choose a folder without quotes in its name." /SD IDOK
    Abort
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\*.*"
    ${IfNot} ${FileExists} "$INSTDIR\uninstall.exe"
    ${AndIfNot} ${FileExists} "$INSTDIR\package\VERSION"
    ${AndIfNot} ${FileExists} "$INSTDIR\ext4.vhdx"
    ${AndIfNot} ${FileExists} "$INSTDIR\distro\ext4.vhdx"
    ${AndIfNot} ${FileExists} "$INSTDIR\bin\machine-id.ps1"
      FindFirst $0 $1 "$INSTDIR\*.*"
      StrCpy $2 0
      ${DoWhile} $1 != ""
        ${If} $1 != "."
        ${AndIf} $1 != ".."
          StrCpy $2 1
        ${EndIf}
        FindNext $0 $1
      ${Loop}
      FindClose $0
      ${If} $2 == 1
        MessageBox MB_OK|MB_ICONEXCLAMATION "$INSTDIR has other files in it. Choose a new or empty folder: setup makes it open to Administrators only." /SD IDOK
        Abort
      ${EndIf}
    ${EndIf}
  ${EndIf}
FunctionEnd

; ── The settings page ─────────────────────────────────────
Function SettingsPage
  Call Probe
  ${If} $Existing == 1
  ${AndIf} $Installed != ""
    !insertmacro MUI_HEADER_TEXT "Updating the server" "${PRODUCT} $Installed is on this PC: it becomes ${VERSION}, with its data, settings and licence."
  ${ElseIf} $Existing == 1
    !insertmacro MUI_HEADER_TEXT "Updating the server" "The ${PRODUCT} server on this PC becomes ${VERSION}, with its data, settings and licence."
  ${Else}
    !insertmacro MUI_HEADER_TEXT "The server's settings" "Where cameras, AI boxes and browsers reach this PC."
  ${EndIf}
  nsDialogs::Create 1018
  Pop $Dialog
  ${If} $Dialog == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 20u "This PC's address on the network, and the console's port. Give the PC a fixed address (a DHCP reservation): the console's certificate and links name it."
  Pop $0
  ${NSD_CreateLabel} 0 28u 34% 12u "This PC's address:"
  Pop $0
  ${NSD_CreateText} 36% 26u 30% 12u "$Address"
  Pop $AddressField
  ${NSD_CreateLabel} 0 46u 34% 12u "The console's port (HTTPS):"
  Pop $0
  ${NSD_CreateNumber} 36% 44u 15% 12u "$HttpsPort"
  Pop $PortField
  ${NSD_CreateLabel} 53% 46u 47% 12u "empty: 443, or 9443 if 443 is in use"
  Pop $0
  ${NSD_CreateLabel} 0 70u 34% 12u "Administrator's email:"
  Pop $0
  ${NSD_CreateText} 36% 68u 64% 12u "$Email"
  Pop $EmailField
  ${NSD_Edit_SetCueBannerText} $EmailField 0 "admin@ayonix.local"
  ${NSD_CreateLabel} 0 88u 34% 12u "Company:"
  Pop $0
  ${NSD_CreateText} 36% 86u 64% 12u "$Company"
  Pop $CompanyField
  ${If} $Existing == 1
    ${NSD_CreateLabel} 0 106u 100% 20u "The administrator and the company are set already: change them in the console."
    Pop $0
    EnableWindow $EmailField 0
    EnableWindow $CompanyField 0
  ${ElseIf} $WslReady != 1
    ${NSD_CreateLabel} 0 106u 100% 28u "WSL is not on this PC yet: setup installs it, then Windows must restart once. After the restart, run this setup again to finish."
    Pop $0
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function SettingsLeave
  ${NSD_GetText} $AddressField $Address
  ${NSD_GetText} $PortField $HttpsPort
  ${NSD_GetText} $EmailField $Email
  ${NSD_GetText} $CompanyField $Company
  ${If} $Address != ""
    Push $Address
    Call IsIPv4
    Pop $0
    ${If} $0 != 1
      MessageBox MB_OK|MB_ICONEXCLAMATION "The address is four numbers with dots, like 192.168.1.20 (or empty: this PC's own)." /SD IDOK
      Abort
    ${EndIf}
  ${EndIf}
  ${If} $HttpsPort != ""
    ${If} $HttpsPort < 1
    ${OrIf} $HttpsPort > 65535
      MessageBox MB_OK|MB_ICONEXCLAMATION "The port is a number from 1 to 65535 (or empty)." /SD IDOK
      Abort
    ${EndIf}
  ${EndIf}
  ${If} $Email != ""
    Push $Email
    StrCpy $R9 "@"
    Call HasChar
    Pop $0
    Push $Email
    StrCpy $R9 " "
    Call HasChar
    Pop $1
    Push $Email
    StrCpy $R9 '"'
    Call HasChar
    Pop $2
    ${If} $0 != 1
    ${OrIf} $1 == 1
    ${OrIf} $2 == 1
      MessageBox MB_OK|MB_ICONEXCLAMATION "The administrator's email is like name@example.com (or empty)." /SD IDOK
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd

; ── Installing ────────────────────────────────────────────
Section "${PRODUCT}" SecMain
  SectionIn RO
  AddSize ${EXTRA_KB}
  SetRegView 64

  ; The folder, before anything is in it: SYSTEM runs what is in here.
  DetailPrint "Making $INSTDIR open to SYSTEM, Administrators and this account only"
  CreateDirectory "$INSTDIR"
  InitPluginsDir
  File "/oname=$PLUGINSDIR\lock-folder.ps1" "${PKG}\windows\lock-folder.ps1"
  nsExec::ExecToLog '${PS} -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\lock-folder.ps1" -Path "$INSTDIR"'
  Pop $0
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "Setup could not restrict $INSTDIR ($0): nothing was installed." /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}

  ; The package: an earlier version's goes (the server's data is in the distro).
  DetailPrint "Copying the package to $INSTDIR\package (a few minutes)"
  RMDir /r "$INSTDIR\package"
  SetOutPath "$INSTDIR\package"
  SetDetailsPrint textonly
  ; The images are compressed already (zstd layers).
  SetCompress off
  File "${PKG}\images.tar"
  SetCompress auto
  File /r /x images.tar "${PKG}\*.*"
  SetDetailsPrint both

  ; In Windows' installed apps, with its uninstaller, whatever happens next.
  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINST_KEY}" "Publisher" "Ayonix"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\uninstall.exe"
  WriteRegStr HKLM "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINST_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKLM "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR\package" "/S=0K" $0 $1 $2
  IntOp $0 $0 + ${EXTRA_KB}
  WriteRegDWORD HKLM "${UNINST_KEY}" "EstimatedSize" $0

  ; The server.
  DetailPrint "Installing the server: its window shows the progress (10 to 20 minutes)"
  StrCpy $1 '-Yes -Folder "$INSTDIR" -Location "$INSTDIR\distro" -Log "$INSTDIR\install.log" -ResultFile "$PLUGINSDIR\result.ini"'
  ${If} $Address != ""
    StrCpy $1 '$1 -Address $Address'
  ${EndIf}
  ${If} $HttpsPort != ""
    StrCpy $1 '$1 -HttpsPort $HttpsPort'
  ${EndIf}
  ${If} $Email != ""
    StrCpy $1 '$1 -AdminEmail "$Email"'
  ${EndIf}
  ; Any text: through the environment, not the command line.
  StrCpy $9 $Company
  System::Call 'kernel32::SetEnvironmentVariable(t "AYONIX_SETUP_COMPANY", t r9) i'
  Delete "$PLUGINSDIR\result.ini"
  ExecWait '${PS} -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\package\windows\Install-AyonixFRS.ps1" $1' $0
  ReadINIStr $2 "$PLUGINSDIR\result.ini" result status

  ${If} $0 == 3010
  ${OrIf} $2 == "restart"
    DetailPrint "WSL is installed: restart Windows, then run this setup again"
    SetRebootFlag true
    SetErrorLevel 3010
    Return
  ${EndIf}
  ${If} $0 != 0
  ${OrIf} $2 != "ok"
    ReadINIStr $3 "$PLUGINSDIR\result.ini" result error
    ${If} $3 == ""
      StrCpy $3 "the installer stopped (exit code $0)"
    ${EndIf}
    DetailPrint "Not installed: $3"
    MessageBox MB_OK|MB_ICONSTOP "${PRODUCT} could not be installed:$\r$\n$\r$\n$3$\r$\n$\r$\nThe details are in $INSTDIR\install.log. Once the cause is fixed, run this setup again: it carries on, and keeps whatever the server has." /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}

  ReadINIStr $ConsoleUrl "$PLUGINSDIR\result.ini" result url
  ReadINIStr $AdminEmail "$PLUGINSDIR\result.ini" result email
  WriteRegStr HKLM "${UNINST_KEY}" "URLInfoAbout" "$ConsoleUrl"

  ; The Start menu, for everyone on this PC; the console on the desktop.
  SetShellVarContext all
  RMDir /r "$SMPROGRAMS\${PRODUCT}"
  CreateDirectory "$SMPROGRAMS\${PRODUCT}"
  WriteINIStr "$SMPROGRAMS\${PRODUCT}\${PRODUCT} console.url" InternetShortcut URL "$ConsoleUrl"
  WriteINIStr "$DESKTOP\${PRODUCT} console.url" InternetShortcut URL "$ConsoleUrl"
  CreateShortCut "$SMPROGRAMS\${PRODUCT}\Administrator sign-in.lnk" "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" \
    '-NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\package\windows\Show-SignIn.ps1"' "$INSTDIR\uninstall.exe" 0
  ${If} ${FileExists} "$INSTDIR\package\docs\User-Manual.pdf"
    CreateShortCut "$SMPROGRAMS\${PRODUCT}\User manual.lnk" "$INSTDIR\package\docs\User-Manual.pdf"
  ${Else}
    CreateShortCut "$SMPROGRAMS\${PRODUCT}\User manual.lnk" "$INSTDIR\package\docs\User-Manual.html"
  ${EndIf}
  CreateShortCut "$SMPROGRAMS\${PRODUCT}\Uninstall ${PRODUCT}.lnk" "$INSTDIR\uninstall.exe"

  ; The images are loaded into the server: their copy here is not needed.
  Delete "$INSTDIR\package\images.tar"
  DetailPrint "${PRODUCT} ${VERSION} is installed: $ConsoleUrl"
SectionEnd

Function FinishPre
  StrCpy $FinishTitle "${PRODUCT} is installed"
  IfRebootFlag 0 +2
    StrCpy $FinishTitle "Restart Windows to go on"
  StrCpy $FinishText "${PRODUCT} ${VERSION} is running on this PC.$\r$\n$\r$\nConsole:  $ConsoleUrl$\r$\nSign in:  $AdminEmail; the password: Start menu, ${PRODUCT}, Administrator sign-in. Change it in the console (your name, top right).$\r$\n$\r$\nThe licence: open the console's License page, copy this machine's code and send it to Ayonix; paste the licence key you get back on the same page.$\r$\n$\r$\nThe console's certificate is the server's own: the browser warns once."
FunctionEnd

Function OpenConsole
  ExecShell "open" "$ConsoleUrl"
FunctionEnd

Function ShowSignIn
  Exec '${PS} -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\package\windows\Show-SignIn.ps1"'
FunctionEnd

; ── Uninstalling ──────────────────────────────────────────
Function un.onInit
  SetRegView 64
  StrCpy $KeepBackup 1
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/NOBACKUP" $0
  ${IfNot} ${Errors}
    StrCpy $KeepBackup 0
  ${EndIf}
FunctionEnd

Function un.BackupPage
  !insertmacro MUI_HEADER_TEXT "The server's data" "Uninstalling deletes it, unless it is saved first."
  nsDialogs::Create 1018
  Pop $Dialog
  ${If} $Dialog == error
    Abort
  ${EndIf}
  ${NSD_CreateCheckbox} 0 0 100% 12u "Save a backup of the data first, in C:\AyonixFRS-backups"
  Pop $BackupBox
  ${If} $KeepBackup == 1
    ${NSD_Check} $BackupBox
  ${EndIf}
  ${NSD_CreateLabel} 0 20u 100% 40u "The backup holds everyone's faces and the sign-ins: only Administrators can open it. Keep it private, and delete it when it is not needed. A new install can take it back (ayonix-frs restore)."
  Pop $0
  nsDialogs::Show
FunctionEnd

Function un.BackupLeave
  ${NSD_GetState} $BackupBox $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $KeepBackup 1
  ${Else}
    StrCpy $KeepBackup 0
  ${EndIf}
FunctionEnd

Section "Uninstall"
  SetRegView 64
  ; The server goes first (its distro, tasks, port); then this setup's files.
  ${IfNot} ${FileExists} "$INSTDIR\package\windows\Uninstall-AyonixFRS.ps1"
    MessageBox MB_OK|MB_ICONSTOP "The server's own uninstaller is missing ($INSTDIR\package\windows): nothing was removed. Run the ${PRODUCT} setup program again, which puts it back, then uninstall." /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  StrCpy $1 '-Yes -Folder "$INSTDIR" -Log "$TEMP\AyonixFRS-uninstall.log"'
  ${If} $KeepBackup == 1
    StrCpy $1 '$1 -Backup "C:\AyonixFRS-backups"'
  ${EndIf}
  DetailPrint "Removing the server: its window shows the progress"
  ExecWait '${PS} -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\package\windows\Uninstall-AyonixFRS.ps1" $1' $0
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "${PRODUCT} could not be removed completely (exit code $0): see $TEMP\AyonixFRS-uninstall.log. Nothing else was removed: run the uninstaller again once the cause is fixed." /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}

  SetShellVarContext all
  RMDir /r "$SMPROGRAMS\${PRODUCT}"
  Delete "$DESKTOP\${PRODUCT} console.url"
  RMDir /r "$INSTDIR\package"
  RMDir /r "$INSTDIR\distro"
  RMDir /r "$INSTDIR\bin"
  RMDir /r "$INSTDIR\forward"
  Delete "$INSTDIR\install.log"
  Delete "$INSTDIR\install-server.log"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKLM "${UNINST_KEY}"
SectionEnd
