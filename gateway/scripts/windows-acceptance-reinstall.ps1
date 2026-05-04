# Acceptance test: install the same setup 5 times in a row, exercise camera/
# ONVIF/RTSP code paths, and assert that exactly one Ayonix Windows Service
# and one gateway runtime process exist after each iteration.
#
# Usage:
#   .\windows-acceptance-reinstall.ps1 -Installer path\to\AyonixCameraGateway-Setup-X.Y.Z.exe

param(
    [Parameter(Mandatory=$true)] [string] $Installer,
    [int] $Iterations = 5,
    [int] $IdleSeconds = 600,
    [int] $TrayLaunches = 10
)

$ErrorActionPreference = 'Stop'
$verifier = Join-Path $PSScriptRoot 'windows-verify-singleton.ps1'
if (-not (Test-Path $verifier)) { throw "missing $verifier" }
if (-not (Test-Path $Installer)) { throw "missing installer $Installer" }

$installDir = Join-Path $env:ProgramFiles 'Ayonix Camera Gateway'

function Wait-Service($name, $state, $timeoutSec = 60) {
    for ($i = 0; $i -lt $timeoutSec; $i++) {
        $svc = Get-CimInstance Win32_Service | Where-Object { $_.Name -eq $name }
        if ($svc -and $svc.State -eq $state) { return $true }
        Start-Sleep -Seconds 1
    }
    return $false
}

function Exercise-Gateway() {
    Write-Host "Exercising local gateway API on http://127.0.0.1:17610 ..."
    for ($i = 0; $i -lt 30; $i++) {
        try {
            $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:17610/health' -TimeoutSec 2
            if ($r.StatusCode -eq 200) { break }
        } catch {}
        Start-Sleep -Seconds 1
    }
    try { Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:17610/status' -TimeoutSec 5 | Out-Null } catch {}
    try {
        Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:17610/v1/onvif/discover' -Method POST `
            -ContentType 'application/json' -Body '{"timeoutSec":2}' -TimeoutSec 10 | Out-Null
    } catch {}
}

function Assert-Singleton($label) {
    Write-Host "Verifying singleton: $label" -ForegroundColor Cyan
    & $verifier
    if ($LASTEXITCODE -ne 0) { throw "Singleton verification failed: $label" }
}

function Wait-And-Assert-Stable($seconds, $label) {
    if ($seconds -le 0) { return }
    Write-Host "Waiting $seconds second(s) for auto-spawn regression check: $label" -ForegroundColor Cyan
    $deadline = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds ([Math]::Min(30, [Math]::Max(1, [int]($deadline - (Get-Date)).TotalSeconds)))
        Assert-Singleton "$label idle poll"
    }
}

function Launch-Tray-And-Assert($count) {
    if ($count -le 0) { return }
    $tray = Join-Path $installDir 'AyonixGatewayTray.exe'
    if (-not (Test-Path $tray)) {
        Write-Host "Tray exe not found at $tray; skipping tray launch stress." -ForegroundColor Yellow
        return
    }
    for ($i = 1; $i -le $count; $i++) {
        Write-Host "Tray launch stress $i / $count"
        try { Start-Process -FilePath $tray | Out-Null } catch { Write-Host "Tray launch failed: $_" -ForegroundColor Yellow }
        Start-Sleep -Seconds 2
        Assert-Singleton "after tray launch $i"
    }
}

for ($iter = 1; $iter -le $Iterations; $iter++) {
    Write-Host "── Install iteration $iter / $Iterations ──" -ForegroundColor Cyan
    $p = Start-Process -FilePath $Installer -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART') -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "Installer iteration $iter failed with exit code $($p.ExitCode)" }
    if (-not (Wait-Service 'AyonixCameraGateway' 'Running' 60)) {
        throw "AyonixCameraGateway did not reach Running state in iteration $iter"
    }
    Exercise-Gateway
    Assert-Singleton "after install iteration $iter"
}

Wait-And-Assert-Stable $IdleSeconds "post-install untouched"
Launch-Tray-And-Assert $TrayLaunches
Wait-And-Assert-Stable $IdleSeconds "post-tray untouched"

Write-Host "All $Iterations install iterations, idle checks, and tray launch checks passed singleton verification." -ForegroundColor Green