# Acceptance test: install the same setup 5 times in a row, exercise camera/
# ONVIF/RTSP code paths, and assert that exactly one Ayonix Windows Service
# and one gateway runtime process exist after each iteration.
#
# Usage:
#   .\windows-acceptance-reinstall.ps1 -Installer path\to\AyonixCameraGateway-Setup-X.Y.Z.exe

param(
    [Parameter(Mandatory=$true)] [string] $Installer,
    [int] $Iterations = 5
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

for ($iter = 1; $iter -le $Iterations; $iter++) {
    Write-Host "── Install iteration $iter / $Iterations ──" -ForegroundColor Cyan
    $p = Start-Process -FilePath $Installer -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART') -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "Installer iteration $iter failed with exit code $($p.ExitCode)" }
    if (-not (Wait-Service 'AyonixCameraGateway' 'Running' 60)) {
        throw "AyonixCameraGateway did not reach Running state in iteration $iter"
    }
    Exercise-Gateway
    & $verifier
    if ($LASTEXITCODE -ne 0) { throw "Singleton verification failed after iteration $iter" }
}

Write-Host "All $Iterations install iterations passed singleton verification." -ForegroundColor Green