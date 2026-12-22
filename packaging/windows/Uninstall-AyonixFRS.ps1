<#
Removes Ayonix FRS from this Windows PC: its WSL distro, which is the whole
server with all its data (people, faces, events, settings, the licence), the
scheduled tasks that keep it running and its console's port open, the port
forwards and the firewall rule. The setup program's uninstaller runs it.

  powershell -ExecutionPolicy Bypass -File Uninstall-AyonixFRS.ps1 [-Backup C:\AyonixFRS-backups] [-Yes]

-Backup DIR saves a backup of the data first (ayonix-frs backup), in
DIR\<date>, open to SYSTEM and Administrators only: everyone's faces and the
sign-ins are in it. If the backup fails, nothing is removed. A new server
takes it back with ayonix-frs restore.

Run it as an administrator, as the Windows account that installed the server
(a WSL distro belongs to one account). Exit code: 0 removed, 1 failed.
#>
param(
  [string]$Distro = 'AyonixFRS',
  # The server's folder on Windows (the scheduled tasks' scripts are in Folder\bin and Folder\forward).
  [string]$Folder = 'C:\AyonixFRS',
  [string]$Backup = '',
  [string]$Log = '',
  [switch]$Yes
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$here = Split-Path -Parent $PSCommandPath
$wsl = Join-Path $env:SystemRoot 'System32\wsl.exe'
$env:WSL_UTF8 = '1'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }

function Stop-Log { if ($Log) { try { Stop-Transcript | Out-Null } catch { } } }
function Step([string]$Text) { Write-Host ""; Write-Host "-- $Text" -ForegroundColor Cyan }
function Fail([string]$Text) {
  Write-Host ""
  Write-Host "error: $Text" -ForegroundColor Red
  Stop-Log
  exit 1
}
# A program, its output shown (and so in the log). Returns its exit code.
function Invoke-Shown([string]$Exe, [string[]]$Arguments) {
  $ErrorActionPreference = 'Continue'
  & $Exe @Arguments 2>&1 | ForEach-Object { "$_" } | Out-Host
  return $LASTEXITCODE
}
function Test-Existing {
  $ErrorActionPreference = 'Continue'
  $names = @(& $wsl --list --quiet 2>$null | ForEach-Object { "$_".Trim() } | Where-Object { $_ })
  return ($names -contains $Distro)
}
function Invoke-Script([string]$Name, [string[]]$Arguments) {
  $path = Join-Path $here $Name
  if (-not (Test-Path -LiteralPath $path)) { Fail "$Name is not next to this script, in $here" }
  return Invoke-Shown 'powershell.exe' (@('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $path) + $Arguments)
}

$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Fail 'run this as an administrator'
}
if (-not $Yes) {
  Write-Host "This deletes the Ayonix FRS server on this PC and all its data: people, faces, events, settings and the licence." -ForegroundColor Yellow
  if (-not $Backup) { Write-Host 'No backup is made (-Backup DIR makes one first).' -ForegroundColor Yellow }
  $answer = Read-Host 'Type REMOVE to go on'
  if ($answer -ne 'REMOVE') { Fail 'stopped: nothing was changed' }
}
if ($Log) {
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Log) | Out-Null
  try { Start-Transcript -LiteralPath $Log -Append -Force | Out-Null } catch { Write-Warning "no log: $_" }
}
$existing = Test-Existing

# -- 1. A backup, first ------------------------------------------------------
if ($Backup -and $existing) {
  Step "Saving a backup of the data in $Backup"
  $ErrorActionPreference = 'Continue'
  $said = @(& $wsl -d $Distro -u root --exec /usr/local/bin/ayonix-frs backup 2>&1 | ForEach-Object { "$_" })
  $code = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  $said | Out-Host
  $source = ($said | Select-String -Pattern '^backup: (/opt/ayonix-frs/backups/[0-9-]+)\b' | Select-Object -First 1)
  if ($code -ne 0 -or -not $source) { Fail "the backup failed (exit code $code): nothing was removed. Without a backup: -Backup ''" }
  $source = $source.Matches[0].Groups[1].Value
  # Only SYSTEM and Administrators: it holds everyone's faces and sign-ins.
  New-Item -ItemType Directory -Force -Path $Backup | Out-Null
  $ErrorActionPreference = 'Continue'
  $null = & icacls.exe $Backup /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' 2>&1
  $locked = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($locked -ne 0) { Fail "could not restrict $Backup (icacls exit code $locked): nothing was removed" }
  $target = Join-Path $Backup (Split-Path -Leaf $source)
  New-Item -ItemType Directory -Force -Path $target | Out-Null
  $linuxTarget = "$(& $wsl -d $Distro -u root --exec wslpath -a $target | Select-Object -First 1)".Trim()
  if (-not $linuxTarget) { Fail "the distro cannot see ${target}: nothing was removed" }
  $code = Invoke-Shown $wsl @('-d', $Distro, '-u', 'root', '--exec', '/bin/cp', '-R', "$source/.", "$linuxTarget/")
  if ($code -ne 0) { Fail "copying the backup to $target failed (exit code $code): nothing was removed" }
  $want = "$(& $wsl -d $Distro -u root --exec /usr/bin/find $source -type f -printf '%s\n' | Measure-Object -Sum | ForEach-Object { '{0} {1}' -f $_.Count, $_.Sum })"
  $have = "$(Get-ChildItem -LiteralPath $target -Recurse -File | Measure-Object -Property Length -Sum | ForEach-Object { '{0} {1}' -f $_.Count, $_.Sum })"
  if ($want -ne $have) { Fail "the copy in $target does not match the backup (files and bytes: $have, not $want): nothing was removed" }
  "backup: $target ($(($have -split ' ')[0]) files)"
}

# -- 2. The tasks, the forwards, the firewall --------------------------------
Step 'Removing the scheduled tasks, the console''s port and its firewall rule'
# The task that keeps the distro running goes first: it would start it again.
$code = Invoke-Script 'keep-running.ps1' @('-Remove')
if ($code -ne 0) { Fail 'keep-running.ps1 -Remove failed' }
foreach ($task in @(Get-ScheduledTask -TaskName 'Ayonix FRS console forward (*' -ErrorAction SilentlyContinue)) {
  if ($task.TaskName -match '^Ayonix FRS console forward \((\d{1,3}(?:\.\d{1,3}){3}), TCP (\d+)\)$') {
    $code = Invoke-Script 'open-port.ps1' @('-Address', $Matches[1], '-Port', $Matches[2], '-Remove', '-Root', (Join-Path $Folder 'forward'))
    if ($code -ne 0) { Fail "open-port.ps1 -Remove failed for '$($task.TaskName)'" }
  }
}
foreach ($rule in @(Get-NetFirewallRule -DisplayName 'Ayonix FRS console (TCP *)' -ErrorAction SilentlyContinue)) {
  Remove-NetFirewallRule -Name $rule.Name
  "removed the firewall rule '$($rule.DisplayName)'"
}

# -- 3. The distro: the server and its data ----------------------------------
if ($existing) {
  Step "Deleting the distro '$Distro' (the server and all its data)"
  $null = Invoke-Shown $wsl @('--terminate', $Distro)
  $code = Invoke-Shown $wsl @('--unregister', $Distro)
  if ($code -ne 0) { Fail "wsl --unregister $Distro failed (exit code $code)" }
} else {
  Write-Warning "this Windows account ($env:USERNAME) has no distro '$Distro': if another account installed the server, sign in as that one and run this again"
}
foreach ($dir in @((Join-Path $Folder 'bin'), (Join-Path $Folder 'forward'))) {
  if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force; "removed $dir" }
}

Write-Host ''
Write-Host 'Ayonix FRS is removed from this PC.' -ForegroundColor Green
if ($Backup -and $existing) { Write-Host "Its data is saved in ${Backup}: keep it private, and delete it when it is not needed." }
Stop-Log
exit 0
