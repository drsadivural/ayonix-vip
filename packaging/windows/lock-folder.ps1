<#
The setup program runs this before it puts anything in its folder: the
folder (made if need be) becomes open to SYSTEM, Administrators and this
account only, and stops inheriting what the drive allows.

A folder made directly under a drive takes the drive's permissions, which let
every account on the PC change what is in it (Authenticated Users: modify).
What is in this one runs as an administrator and as SYSTEM: the installer,
the uninstaller, and the scripts of the scheduled tasks. What was in the
folder already keeps its own explicit entries (the distro's disk has the
VM's); the inherited ones come from the folder alone from now on.

  powershell -ExecutionPolicy Bypass -File lock-folder.ps1 -Path C:\AyonixFRS
#>
param([Parameter(Mandatory = $true)][string]$Path)
$ErrorActionPreference = 'Stop'

$me = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'error: run this as an administrator'
  exit 1
}
if (-not (Split-Path -Parent $Path)) {
  Write-Host "error: $Path is the root of a drive: its permissions are left as they are"
  exit 1
}
New-Item -ItemType Directory -Force -Path $Path | Out-Null
$owner = $me.User.Value
$ErrorActionPreference = 'Continue'
$out = & icacls.exe $Path /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "*${owner}:(OI)(CI)F" 2>&1
if ($LASTEXITCODE -ne 0) {
  Write-Host "error: icacls failed (exit code $LASTEXITCODE): $($out -join ' ')"
  exit 1
}
# Entries set on the folder itself for everybody go too (inherited ones are gone).
$null = & icacls.exe $Path /remove:g '*S-1-1-0' '*S-1-5-11' '*S-1-5-32-545' '*S-1-5-4' '*S-1-5-32-546' 2>&1
"$Path is open to SYSTEM, Administrators and $($me.Name) only"
exit 0
