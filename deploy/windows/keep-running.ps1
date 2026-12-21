<#
Keeps the Ayonix FRS server's WSL distro running on this Windows machine.

WSL stops a distro a few seconds after the last Windows program using it
exits, and Docker and the whole server stop with it. This registers a
scheduled task, "Ayonix FRS (WSL)", that starts the distro at boot and again
within a minute whenever it stops (wsl --shutdown, a WSL update, a crash),
whether anyone is signed in or not. It stores no password (S4U), so changing
the account's password does not break it.

It also restricts the distro's folder (where its disk image is) to SYSTEM,
Administrators and the distro's owner: see the comment at that step.

Each time it starts the distro, the task first tells the server which PC
this is, for its licence (machine-id.ps1, copied to -Root, which only
SYSTEM and Administrators can change, since the task runs it).

Run in PowerShell as an administrator, as the account that installed the
distro (WSL distros belong to one Windows account). Safe to run again.

  powershell -ExecutionPolicy Bypass -File deploy\windows\keep-running.ps1 [-Distro AyonixFRS]
  powershell -ExecutionPolicy Bypass -File deploy\windows\keep-running.ps1 -Remove
#>
param(
  [string]$Distro = 'AyonixFRS',
  [string]$Root = 'C:\AyonixFRS\bin',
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

# -- The distro's folder: its owner, Administrators and SYSTEM only ----------
# Its disk image (ext4.vhdx) is the whole server: the database with the face
# templates and the sign-in password hashes, the keys and the secrets. A
# folder made directly under a drive (wsl --install --location C:\AyonixFRS)
# takes the drive's permissions, which let every account on the PC read that
# disk and replace it (Users: read; Authenticated Users: modify) whenever
# the distro is stopped. WSL needs only SYSTEM (its service attaches the disk
# and grants the VM access to it) and the distro's owner. Explicit entries
# on the disk itself, the VM's among them, are kept; the engine's folder
# inside keeps the permissions engine.ps1 gives it (they are not inherited).
function Invoke-Native([string]$What, [string]$Exe, [string[]]$Arguments) {
  $saved = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $out = & $Exe @Arguments 2>&1 | ForEach-Object { "$_" } } finally { $ErrorActionPreference = $saved }
  if ($LASTEXITCODE -ne 0) { throw "$What failed (exit code $LASTEXITCODE): $($out -join ' ')" }
}

# Where WSL keeps the distro: its registration names the folder.
function Get-DistroFolder([string]$Name) {
  $lxss = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss'
  foreach ($key in (Get-ChildItem $lxss -ErrorAction SilentlyContinue)) {
    $props = Get-ItemProperty $key.PSPath -ErrorAction SilentlyContinue
    if ($props -and $props.DistributionName -eq $Name -and $props.BasePath) {
      $path = [string]$props.BasePath
      if ($path.StartsWith('\\?\')) { $path = $path.Substring(4) }
      return $path
    }
  }
  return $null
}

# The entries that let everybody in: Everyone, Authenticated Users, Users,
# Interactive, Guests.
$everybody = @('S-1-1-0', 'S-1-5-11', 'S-1-5-32-545', 'S-1-5-4', 'S-1-5-32-546')
function Get-OpenGrants([string]$Path) {
  $rules = (Get-Acl -LiteralPath $Path).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
  @($rules | Where-Object { $_.AccessControlType -eq 'Allow' -and $everybody -contains $_.IdentityReference.Value })
}

# Allow entries for those SIDs on the folder and on the disk, inherited or not.
function Get-OpenGrantsAll([string]$Folder, [string]$Disk) {
  $found = @(Get-OpenGrants $Folder)
  if ($Disk) { $found += @(Get-OpenGrants $Disk) }
  $found
}

# Run before the task, but a failure here does not stop the task being set up.
try {
  $folder = Get-DistroFolder $Distro
  $owner = $me.Identity.User.Value
  if (-not $folder -or -not (Test-Path -LiteralPath $folder -PathType Container)) {
    "could not find the folder of '$Distro' from its registration: its permissions are unchanged"
  } elseif (-not (Split-Path -Parent $folder)) {
    Write-Warning "'$Distro' is stored at the root of a drive ($folder): not changing that drive's permissions"
  } else {
    $disk = Join-Path $folder 'ext4.vhdx'
    if (-not (Test-Path -LiteralPath $disk -PathType Leaf)) { $disk = $null }
    if (@(Get-OpenGrantsAll $folder $disk).Count -eq 0) {
      "the folder of '$Distro' ($folder) is already for its owner, Administrators and SYSTEM only"
    } else {
      # Not inherited from the drive any more; the three get full control, on
      # the folder and everything that inherits from it.
      Invoke-Native "restricting $folder" 'icacls.exe' @($folder, '/inheritance:r', '/grant:r',
        '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', "*${owner}:(OI)(CI)F")
      # Anything still letting everybody in was set on purpose, here or on the
      # disk itself: remove those entries (the VM's own is not one of them).
      $removeArgs = @('/remove:g') + ($everybody | ForEach-Object { "*$_" })
      Invoke-Native "restricting $folder" 'icacls.exe' (@($folder) + $removeArgs)
      if ($disk) { Invoke-Native "restricting $disk" 'icacls.exe' (@($disk) + $removeArgs) }
      $left = @(Get-OpenGrantsAll $folder $disk)
      if ($left.Count -gt 0) {
        Write-Warning "$folder still lets everybody in: $(($left | ForEach-Object { $_.IdentityReference.Value }) -join ', ')"
      } else {
        "restricted '$folder' (the distro's disk) to $($me.Identity.Name), Administrators and SYSTEM"
      }
    }
  }
} catch {
  Write-Warning "could not restrict the folder of '$Distro': $_"
}

# -- Which PC this is, for the licence: machine-id.ps1, run by the task -----
# Only SYSTEM and Administrators can change what the task runs; it reads.
$machineId = Join-Path $Root 'machine-id.ps1'
New-Item -ItemType Directory -Force -Path $Root | Out-Null
Copy-Item -Force (Join-Path $PSScriptRoot 'machine-id.ps1') $machineId
Invoke-Native "restricting $Root" 'icacls.exe' @($Root, '/inheritance:r', '/grant:r',
  '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', "*$($me.Identity.User.Value):(OI)(CI)RX")
try { & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $machineId -Distro $Distro } catch { Write-Warning "machine-id.ps1: $_" }

$existing = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if ($existing) { "the task '$name' exists (state $($existing.State)): updating it" }
$identify = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') `
  -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$machineId`" -Distro $Distro"
$action = New-ScheduledTaskAction -Execute $wsl -Argument "-d $Distro -u root --exec /bin/sleep infinity"
$atBoot = New-ScheduledTaskTrigger -AtStartup
# Every minute, for good; while the distro runs, the task is already running
# and the repeat does nothing (IgnoreNew).
$everyMinute = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId $me.Identity.Name -LogonType S4U -RunLevel Highest
Register-ScheduledTask -TaskName $name -Action @($identify, $action) -Trigger @($atBoot, $everyMinute) -Settings $settings `
  -Principal $principal -Force `
  -Description "Keeps the $Distro WSL distro (the Ayonix FRS server) running: at startup, and again within a minute whenever it stops." | Out-Null

if ((Get-ScheduledTask -TaskName $name).State -ne 'Running') {
  Start-ScheduledTask -TaskName $name
  Start-Sleep -Seconds 10
}
$info = Get-ScheduledTaskInfo -TaskName $name
"task '$name': $((Get-ScheduledTask -TaskName $name).State) (started $($info.LastRunTime)), keeping '$Distro' running"
& $wsl --list --verbose
