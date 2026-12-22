<#
Shows the Ayonix FRS administrator's sign-in: the console's address, the
email and the password the server was installed with. The Start menu's
"Ayonix FRS > Administrator sign-in" runs it; it asks Windows for an
administrator first.

  powershell -ExecutionPolicy Bypass -File Show-SignIn.ps1
#>
param([string]$Distro = 'AyonixFRS')
$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs `
    -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-Distro', $Distro)
  exit 0
}
$env:WSL_UTF8 = '1'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
$Host.UI.RawUI.WindowTitle = 'Ayonix FRS: administrator sign-in'
Write-Host 'Ayonix FRS: the administrator''s sign-in' -ForegroundColor Cyan
Write-Host ''
& (Join-Path $env:SystemRoot 'System32\wsl.exe') -d $Distro -u root --exec /usr/local/bin/ayonix-frs login
if ($LASTEXITCODE -ne 0) {
  Write-Host ''
  Write-Host "The server did not answer (exit code $LASTEXITCODE): is the '$Distro' distro installed for this Windows account?" -ForegroundColor Yellow
}
Write-Host ''
Write-Host 'Change the password in the console: your name, top right, Change password.'
Write-Host 'Keep this window to yourself, and close it when you have signed in.'
Write-Host ''
Read-Host 'Press Enter to close' | Out-Null
