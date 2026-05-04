# Verifies that only ONE Ayonix Camera Gateway service and process exist.
# Exit code 0 = pass, 1 = fail.

$ErrorActionPreference = 'Stop'

$svc = Get-CimInstance Win32_Service | Where-Object {
    ($_.Name -like '*Ayonix*') -or
    ($_.DisplayName -like '*Ayonix*')
}

$proc = Get-Process | Where-Object {
    ($_.ProcessName -eq 'AyonixGatewayService') -or
    ($_.ProcessName -eq 'AyonixCameraGateway') -or
    ($_.ProcessName -eq 'gateway')
}

Write-Host "── Ayonix Gateway singleton verification ──"
Write-Host "Services found: $($svc.Count)"
$svc | Select-Object Name, DisplayName, State | Format-Table -AutoSize
Write-Host "Processes found: $($proc.Count)"
$proc | Select-Object Id, ProcessName, Path | Format-Table -AutoSize

$ok = $true
if ($svc.Count -ne 1)              { Write-Host "FAIL: expected exactly 1 service" -ForegroundColor Red; $ok = $false }
elseif ($svc[0].Name -ne 'AyonixCameraGateway') { Write-Host "FAIL: service name is '$($svc[0].Name)', expected 'AyonixCameraGateway'" -ForegroundColor Red; $ok = $false }
if ($proc.Count -ne 1)             { Write-Host "FAIL: expected exactly 1 gateway runtime process" -ForegroundColor Red; $ok = $false }

if ($ok) { Write-Host "PASS" -ForegroundColor Green; exit 0 } else { exit 1 }