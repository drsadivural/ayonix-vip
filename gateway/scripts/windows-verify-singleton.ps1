# Verifies that only ONE Ayonix Camera Gateway service, service runtime
# process, tray process, and tray startup path exist.
# Exit code 0 = pass, 1 = fail.

$ErrorActionPreference = 'Stop'

# The PyInstaller onefile bootloader needs a moment after `sc start` before
# the actual gateway runtime process becomes visible to Get-Process. Poll
# for up to ~60s so post-install verification is not racing the bootloader.
$svc = @()
$proc = @()
$deadline = (Get-Date).AddSeconds(60)
while ($true) {
    $svc = @(Get-CimInstance Win32_Service | Where-Object {
        ($_.Name -like '*Ayonix*') -or
        ($_.DisplayName -like '*Ayonix*')
    })
    $proc = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
        ($_.ProcessName -eq 'AyonixGatewayService') -or
        ($_.ProcessName -eq 'AyonixCameraGateway') -or
        ($_.ProcessName -eq 'gateway')
    })
    if ($svc.Count -ge 1 -and $proc.Count -ge 1) { break }
    if ((Get-Date) -ge $deadline) { break }
    Start-Sleep -Seconds 2
}

$trayProc = @(Get-Process -Name 'AyonixGatewayTray' -ErrorAction SilentlyContinue)

$runEntries = @()
foreach ($path in @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'
)) {
    if (Test-Path $path) {
        $props = (Get-ItemProperty -Path $path).PSObject.Properties | Where-Object {
            ($_.Name -eq 'AyonixGatewayTray') -or ([string]$_.Value -like '*AyonixGatewayTray*')
        }
        foreach ($p in $props) { $runEntries += [pscustomobject]@{ Path=$path; Name=$p.Name; Value=[string]$p.Value } }
    }
}

$startupLinks = @()
foreach ($folder in @([Environment]::GetFolderPath('Startup'), [Environment]::GetFolderPath('CommonStartup'))) {
    if ($folder -and (Test-Path $folder)) {
        $startupLinks += @(Get-ChildItem -Path $folder -Filter '*Ayonix*Gateway*Tray*.lnk' -Force -ErrorAction SilentlyContinue)
    }
}

$trayTasks = @(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object {
    ($_.TaskName -like '*Ayonix*Gateway*Tray*') -or ($_.TaskPath -like '*Ayonix*Gateway*Tray*')
})

$installRoots = @(
    (Join-Path $env:ProgramFiles 'Ayonix Camera Gateway'),
    (Join-Path ${env:ProgramFiles(x86)} 'Ayonix Camera Gateway')
) | Where-Object { $_ -and (Test-Path $_) }
foreach ($s in @($svc)) {
    if ($s.PathName) {
        $exePath = ([string]$s.PathName).Trim('"') -replace '^"([^" ]+.*?\.exe)".*$', '$1' -replace '^([^" ].*?\.exe)\s+.*$', '$1'
        try {
            $svcDir = Split-Path -Parent $exePath
            if ($svcDir -and (Test-Path $svcDir) -and ($installRoots -notcontains $svcDir)) { $installRoots += $svcDir }
        } catch {}
    }
}
$legacyBins = @()
foreach ($root in $installRoots) {
    # Legacy = old service binary names that must NOT be present alongside
    # the canonical AyonixGatewayService.exe. The canonical name itself is
    # explicitly excluded so we don't flag the current build as legacy.
    $legacyBins += @(Get-ChildItem -Path $root -File -ErrorAction SilentlyContinue | Where-Object {
        ($_.Name -ieq 'AyonixCameraGateway.exe') -or
        ($_.Name -ieq 'gateway.exe') -or
        ($_.Name -imatch '^AyonixGatewayService\..+\.exe$')
    })
}
$requiredBins = @()
foreach ($root in $installRoots) {
    foreach ($rel in @('AyonixGatewayService.exe','AyonixGatewayTray.exe','ffmpeg\ffmpeg.exe','ffmpeg\ffprobe.exe')) {
        $requiredBins += [pscustomobject]@{ Root=$root; RelativePath=$rel; Exists=(Test-Path (Join-Path $root $rel)) }
    }
}
$missingRequiredBins = @($requiredBins | Where-Object { -not $_.Exists })

Write-Host "── Ayonix Gateway singleton verification ──"
Write-Host "Services found: $($svc.Count)"
$svc | Select-Object Name, DisplayName, State | Format-Table -AutoSize
Write-Host "Processes found: $($proc.Count)"
$proc | Select-Object Id, ProcessName, Path | Format-Table -AutoSize
Write-Host "Tray processes found: $($trayProc.Count)"
$trayProc | Select-Object Id, ProcessName, Path | Format-Table -AutoSize
Write-Host "Tray Run entries found: $($runEntries.Count)"
$runEntries | Format-Table -AutoSize
Write-Host "Tray Startup shortcuts found: $($startupLinks.Count)"
$startupLinks | Select-Object FullName | Format-Table -AutoSize
Write-Host "Tray Scheduled Tasks found: $($trayTasks.Count)"
$trayTasks | Select-Object TaskName, TaskPath, State | Format-Table -AutoSize
Write-Host "Legacy service binaries found in install folder: $($legacyBins.Count)"
$legacyBins | Select-Object FullName, Length | Format-Table -AutoSize
Write-Host "Missing canonical payload files: $($missingRequiredBins.Count)"
$missingRequiredBins | Select-Object Root, RelativePath | Format-Table -AutoSize

$ok = $true
if ($svc.Count -ne 1)              { Write-Host "FAIL: expected exactly 1 service" -ForegroundColor Red; $ok = $false }
elseif ($svc[0].Name -ne 'AyonixCameraGateway') { Write-Host "FAIL: service name is '$($svc[0].Name)', expected 'AyonixCameraGateway'" -ForegroundColor Red; $ok = $false }
# PyInstaller onefile bootloader spawns a child process, so the canonical
# AyonixGatewayService.exe legitimately appears as 1 (parent) or 2
# (parent + bootloader child) entries for a single SCM service instance.
if ($proc.Count -lt 1 -or $proc.Count -gt 2) { Write-Host "FAIL: expected 1-2 gateway runtime processes (got $($proc.Count))" -ForegroundColor Red; $ok = $false }
else {
    $badProc = @($proc | Where-Object { $_.ProcessName -ne 'AyonixGatewayService' -and $_.ProcessName -ne 'AyonixCameraGateway' })
    if ($badProc.Count -gt 0) { Write-Host "FAIL: unexpected gateway runtime process names: $(($badProc | ForEach-Object { $_.ProcessName }) -join ', ')" -ForegroundColor Red; $ok = $false }
}
# Tray is started on user logon via HKCU Run; in headless CI it may not be
# running. Allow 0 or 1 tray processes, but never more than 1.
if ($trayProc.Count -gt 1)         { Write-Host "FAIL: expected at most 1 AyonixGatewayTray process (got $($trayProc.Count))" -ForegroundColor Red; $ok = $false }
if ($runEntries.Count -ne 1)       { Write-Host "FAIL: expected exactly 1 tray startup Run entry" -ForegroundColor Red; $ok = $false }
elseif ($runEntries[0].Path -ne 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -or $runEntries[0].Name -ne 'AyonixGatewayTray') { Write-Host "FAIL: tray startup must be HKCU Run value AyonixGatewayTray" -ForegroundColor Red; $ok = $false }
if ($startupLinks.Count -ne 0)     { Write-Host "FAIL: expected 0 tray Startup-folder shortcuts" -ForegroundColor Red; $ok = $false }
if ($trayTasks.Count -ne 0)        { Write-Host "FAIL: expected 0 tray scheduled tasks" -ForegroundColor Red; $ok = $false }
if ($legacyBins.Count -ne 0)       { Write-Host "FAIL: expected 0 legacy service binaries (AyonixCameraGateway.exe / gateway.exe / AyonixGatewayService.<suffix>.exe) in install folder" -ForegroundColor Red; $ok = $false }
if ($missingRequiredBins.Count -ne 0) { Write-Host "FAIL: expected canonical payload files: AyonixGatewayService.exe, AyonixGatewayTray.exe, ffmpeg\ffmpeg.exe, ffmpeg\ffprobe.exe" -ForegroundColor Red; $ok = $false }

if ($ok) { Write-Host "PASS" -ForegroundColor Green; exit 0 } else { exit 1 }