<#
Keeps the Ayonix FRS server's WSL distro running on this Windows machine.

WSL stops a distro a few seconds after the last Windows program using it
exits, and Docker and the whole server stop with it. This registers a
scheduled task, "Ayonix FRS (WSL)", that starts the distro at boot and again
within a minute whenever it stops (wsl --shutdown, a WSL update, a crash),
whether anyone is signed in or not. It stores no password (S4U), so changing
the account's password does not break it.

Run in PowerShell as an administrator, as the account that installed the
distro (WSL distros belong to one Windows account). Safe to run again.

  powershell -ExecutionPolicy Bypass -File deploy\windows\keep-running.ps1 [-Distro AyonixFRS]
  powershell -ExecutionPolicy Bypass -File deploy\windows\keep-running.ps1 -Remove
#>
param(
  [string]$Distro = 'AyonixFRS',
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$name = 'Ayonix FRS (WSL)'
$wsl = Join-Path $env:SystemRoot 'System32\wsl.exe'

$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'run this in PowerShell as an administrator'
}

if ($Remove) {
  if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
    "removed the task '$name' (the distro keeps running until WSL stops it)"
  } else { "there is no task '$name'" }
  return
}

$env:WSL_UTF8 = '1'
$distros = & $wsl --list --quiet | ForEach-Object { $_.Trim() } | Where-Object { $_ }
if ($distros -notcontains $Distro) {
  throw "this account has no WSL distro '$Distro' (it has: $($distros -join ', '))"
}

$existing = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if ($existing) { "the task '$name' exists (state $($existing.State)): updating it" }
$action = New-ScheduledTaskAction -Execute $wsl -Argument "-d $Distro -u root --exec /bin/sleep infinity"
$atBoot = New-ScheduledTaskTrigger -AtStartup
# Every minute, for good; while the distro runs, the task is already running
# and the repeat does nothing (IgnoreNew).
$everyMinute = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId $me.Identity.Name -LogonType S4U -RunLevel Highest
Register-ScheduledTask -TaskName $name -Action $action -Trigger @($atBoot, $everyMinute) -Settings $settings `
  -Principal $principal -Force `
  -Description "Keeps the $Distro WSL distro (the Ayonix FRS server) running: at startup, and again within a minute whenever it stops." | Out-Null

if ((Get-ScheduledTask -TaskName $name).State -ne 'Running') {
  Start-ScheduledTask -TaskName $name
  Start-Sleep -Seconds 10
}
$info = Get-ScheduledTaskInfo -TaskName $name
"task '$name': $((Get-ScheduledTask -TaskName $name).State) (started $($info.LastRunTime)), keeping '$Distro' running"
& $wsl --list --verbose
