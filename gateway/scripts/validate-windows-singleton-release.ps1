$ErrorActionPreference = 'Stop'

$root = Resolve-Path (Join-Path $PSScriptRoot '..')
$installer = Join-Path $root 'packaging/windows/installer.iss'
$guard = Join-Path $root 'service/service_creation_guard.py'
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
if ($installerText -notmatch 'CleanupDuplicateServices\(\)') {
    Fail "installer must invoke CleanupDuplicateServices() before [Run]"
}
if ($installerText -notmatch 'ValidateSingletonAfterInstall\(\)') {
    Fail "installer must invoke ValidateSingletonAfterInstall() in CurStepChanged"
}
if ($installerText -notmatch 'sc\.exe"; Parameters: "create AyonixCameraGateway') {
    Fail "installer's single service creation must target the canonical name 'AyonixCameraGateway'"
}
if (-not (Test-Path $guard)) { Fail "central service creation guard is missing" }
$guardText = Get-Content $guard -Raw
foreach ($required in @('assertServiceCreationAllowed', 'INSTALLER_MODE_ENV', 'Blocked Windows Service creation outside installer mode', 'stack')) {
    if ($guardText -notmatch [regex]::Escape($required)) { Fail "service_creation_guard.py missing required guard marker: $required" }
}

$forbiddenPatterns = @(
    'sc\s+create',
    'sc\.exe.*create',
    'New-Service',
    'CreateService',
    'node-windows',
    'node-windows\.Service',
    'electron-windows-service',
    'windows-service',
    'winsw',
    'NSSM',
    'createService',
    'installService',
    'Service\.install',
    'autoInstallService',
    'ensureServiceInstalled',
    'registerService',
    'win32serviceutil\.InstallService',
    'win32serviceutil\.HandleCommandLine'
)

$files = Get-ChildItem $root -Recurse -File | Where-Object {
    $_.FullName -notlike '*\build\*' -and
    $_.FullName -notlike '*\dist\*' -and
    $_.FullName -notlike '*\__pycache__\*' -and
    $_.FullName -ne $installer -and
    $_.FullName -ne $guard -and
    $_.FullName -ne $PSCommandPath
}

foreach ($pattern in $forbiddenPatterns) {
    $hits = $files | Select-String -Pattern $pattern -CaseSensitive:$false
    if ($hits) {
        $hits | ForEach-Object { Write-Host "$($_.Path):$($_.LineNumber): $($_.Line.Trim())" -ForegroundColor Yellow }
        Fail "forbidden runtime service creation pattern found: $pattern"
    }
}

# Static guarantee: ONVIF, RTSP, camera registry, and tray code must not
# contain any service-creation primitives (sc create, New-Service, etc.).
$sensitiveFiles = @(
    Join-Path $root 'service/onvif_handler.py',
    Join-Path $root 'service/rtsp_handler.py',
    Join-Path $root 'service/camera_registry.py',
    Join-Path $root 'tray/main.py'
)
foreach ($f in $sensitiveFiles) {
    if (Test-Path $f) {
        $txt = Get-Content $f -Raw
        foreach ($pattern in @('sc\.exe.*create', 'New-Service', 'win32serviceutil\.InstallService', 'CreateService\b')) {
            if ($txt -match $pattern) {
                Fail "$f contains forbidden service-creation pattern: $pattern"
            }
        }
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
if ($entryText -notmatch '_acquire_singleton\(\).*?cleanup_duplicate_services\(\)' -and $entryText -notmatch 'cleanup_duplicate_services\(\).*?_acquire_singleton\(\)') {
    Fail "service_entry.py must explicitly perform singleton acquisition and duplicate cleanup"
}
if ($entryText -notmatch 'Global\\AyonixCameraGatewaySingleton' -and (Get-Content (Join-Path $root 'service/windows_service_manager.py') -Raw) -notmatch 'Global\\AyonixCameraGatewaySingleton') {
    Fail "global singleton mutex is missing"
}

$mainText = Get-Content (Join-Path $root 'service/main.py') -Raw
if ($mainText -notmatch 'Duplicate gateway runtime blocked') {
    Fail "service/main.py must log duplicate runtime blocks before startup"
}
$trayText = Get-Content (Join-Path $root 'tray/main.py') -Raw
if ($trayText -match 'AyonixGatewayService"?\]' -or $trayText -match 'Popen\([^\r\n]*(AyonixGatewayService|service\.main)') {
    Fail "tray/main.py must not spawn service executables or service.main"
}

Write-Host "Windows singleton release validation passed: only installer bootstrap may create $allowedServiceName." -ForegroundColor Green