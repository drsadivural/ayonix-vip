$ErrorActionPreference = 'Stop'

$root = Resolve-Path (Join-Path $PSScriptRoot '..')
$installer = Join-Path $root 'packaging/windows/installer.iss'
$allowedServiceName = 'AyonixCameraGateway'
$allowedDisplayName = 'Ayonix Camera Gateway'

function Fail($message) {
    Write-Error "WINDOWS SINGLETON RELEASE BLOCK: $message"
    exit 1
}

if (-not (Test-Path $installer)) { Fail "installer.iss not found" }

$installerText = Get-Content $installer -Raw
if ($installerText -notmatch '#define MyServiceName "AyonixCameraGateway"') {
    Fail "installer must define the fixed ServiceName '$allowedServiceName'"
}
if ($installerText -notmatch '#define MyServiceDisplayName "Ayonix Camera Gateway"') {
    Fail "installer must define the fixed DisplayName '$allowedDisplayName'"
}
if (($installerText | Select-String -Pattern 'sc\.exe"; Parameters: "create' -AllMatches).Matches.Count -ne 1) {
    Fail "installer must contain exactly one service creation command"
}

$forbiddenPatterns = @(
    'sc\s+create',
    'New-Service',
    'node-windows',
    'node-windows\.Service',
    'winsw',
    'NSSM',
    'createService',
    'installService'
)

$files = Get-ChildItem $root -Recurse -File | Where-Object {
    $_.FullName -notlike '*\build\*' -and
    $_.FullName -notlike '*\dist\*' -and
    $_.FullName -notlike '*\__pycache__\*' -and
    $_.FullName -ne $installer -and
    $_.FullName -ne $PSCommandPath
}

foreach ($pattern in $forbiddenPatterns) {
    $hits = $files | Select-String -Pattern $pattern -CaseSensitive:$false
    if ($hits) {
        $hits | ForEach-Object { Write-Host "$($_.Path):$($_.LineNumber): $($_.Line.Trim())" -ForegroundColor Yellow }
        Fail "forbidden runtime service creation pattern found: $pattern"
    }
}

$entry = Join-Path $root 'service_entry.py'
$entryText = Get-Content $entry -Raw
if ($entryText -notmatch 'validate_service_name\(SERVICE_NAME\)') {
    Fail "service_entry.py must fatal-guard the canonical service name"
}
if ($entryText -notmatch 'Runtime Windows Service control/creation is disabled') {
    Fail "service_entry.py must block direct install/update service creation commands"
}
if ($entryText -notmatch 'Global\\AyonixCameraGatewaySingleton' -and (Get-Content (Join-Path $root 'service/windows_service_manager.py') -Raw) -notmatch 'Global\\AyonixCameraGatewaySingleton') {
    Fail "global singleton mutex is missing"
}

Write-Host "Windows singleton release validation passed: only installer bootstrap may create $allowedServiceName." -ForegroundColor Green