$ErrorActionPreference = 'Stop'

$root = Resolve-Path (Join-Path $PSScriptRoot '..')
$installer = Join-Path $root 'packaging/windows/installer.iss'
$guard = Join-Path $root 'service/service_creation_guard.py'
$serviceSpec = Join-Path $root 'packaging/pyinstaller/service.spec'
$traySpec = Join-Path $root 'packaging/pyinstaller/tray.spec'
$serviceHook = Join-Path $root 'packaging/pyinstaller/runtime_hook_service_singleton.py'
$trayHook = Join-Path $root 'packaging/pyinstaller/runtime_hook_tray_singleton.py'
$allowedServiceName = 'AyonixCameraGateway'
$allowedDisplayName = 'Ayonix Camera Gateway'

function Fail($message) {
    Write-Error "WINDOWS SINGLETON RELEASE BLOCK: $message"
    exit 1
}

if (-not (Test-Path $installer)) { Fail "installer.iss not found" }
foreach ($requiredPath in @($serviceSpec, $traySpec, $serviceHook, $trayHook)) {
    if (-not (Test-Path $requiredPath)) { Fail "required singleton entry artifact missing: $requiredPath" }
}

$installerText = Get-Content $installer -Raw
if ($installerText -notmatch '#define MyServiceExeName "AyonixGatewayService.exe"') {
    Fail "installer must install the service executable as AyonixGatewayService.exe"
}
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
if ($installerText -notmatch 'ValidateInstallDirectoryAfterInstall\(\)') {
    Fail "installer must remove/fail on legacy service binaries in the install directory"
}
if ($installerText -notmatch 'ValidateSingletonAfterInstall\(\)') {
    Fail "installer must invoke ValidateSingletonAfterInstall() in CurStepChanged"
}
if ($installerText -notmatch 'sc\.exe"; Parameters: "create AyonixCameraGateway') {
    Fail "installer's single service creation must target the canonical name 'AyonixCameraGateway'"
}
if (-not (Test-Path $guard)) { Fail "central service creation guard is missing" }
$guardText = Get-Content $guard -Raw
foreach ($required in @('assertServiceCreationAllowed', 'INSTALLER_MODE_ENV', 'Blocked Windows Service creation outside installer mode', 'Blocked runtime launch of AyonixGatewayTray.exe', 'stack')) {
    if ($guardText -notmatch [regex]::Escape($required)) { Fail "service_creation_guard.py missing required guard marker: $required" }
}

if ($installerText -notmatch [regex]::Escape('Global\AyonixGatewayTraySingleton')) {
    Fail "installer must document/enforce the tray singleton startup contract"
}
if (($installerText | Select-String -Pattern 'Root:\s*HKCU;\s*Subkey:\s*"Software\\Microsoft\\Windows\\CurrentVersion\\Run";[^\r\n]*ValueName:\s*"AyonixGatewayTray"' -AllMatches).Matches.Count -ne 1) {
    Fail "installer must create exactly one tray startup entry: HKCU Run value AyonixGatewayTray"
}
if (($installerText | Select-String -Pattern 'Filename:\s*"\{app\}\\\{#MyAppExeName\}"' -AllMatches).Matches.Count -gt 1) {
    Fail "installer must launch the tray at most once after install"
}
if ($installerText -match 'Source:\s*"[^\r\n]*AyonixCameraGateway.*\.exe"' -or $installerText -match 'Source:\s*"[^\r\n]*(?:\\|/)gateway\.exe"') {
    Fail "installer must not package legacy service binaries such as AyonixCameraGateway.exe or gateway.exe"
}
foreach ($requiredDelete in @('Type: files; Name: "{app}\AyonixCameraGateway.exe"', 'Type: files; Name: "{app}\gateway.exe"')) {
    if ($installerText -notmatch [regex]::Escape($requiredDelete)) { Fail "installer missing legacy binary removal rule: $requiredDelete" }
}
if (($installerText | Select-String -Pattern '\[Tasks\]|Register-ScheduledTask|\{(?:common|user)startup\}|CreateShortcut\([^\r\n]*AyonixGatewayTray' -AllMatches).Matches.Count -gt 0) {
    Fail "tray startup registration exists outside the single HKCU Run method"
}

$serviceSpecText = Get-Content $serviceSpec -Raw
$traySpecText = Get-Content $traySpec -Raw
if ($serviceSpecText -notmatch "name='AyonixGatewayService'" -or $serviceSpecText -notmatch 'runtime_hook_service_singleton.py') {
    Fail "service.spec must build AyonixGatewayService.exe with the first-entry singleton runtime hook"
}
foreach ($requiredServiceModule in @('service.onvif_handler', 'service.rtsp_handler', 'service.camera_registry', 'service.main')) {
    if ($serviceSpecText -notmatch [regex]::Escape($requiredServiceModule)) {
        Fail "service.spec must force-bundle required service module: $requiredServiceModule"
    }
}
$serviceInit = Join-Path $root 'service/__init__.py'
$serviceInitText = Get-Content $serviceInit -Raw
foreach ($requiredServiceModule in @('onvif_handler', 'rtsp_handler', 'camera_registry', 'windows_service_manager')) {
    if ($serviceInitText -notmatch "from \. import $requiredServiceModule") {
        Fail "service/__init__.py must expose service.$requiredServiceModule as a real package attribute for frozen imports"
    }
}
if ($traySpecText -notmatch "name='AyonixGatewayTray'" -or $traySpecText -notmatch 'runtime_hook_tray_singleton.py') {
    Fail "tray.spec must build AyonixGatewayTray.exe with the first-entry singleton runtime hook"
}
foreach ($hookCheck in @(
    @{ Path=$serviceHook; Mutex='Global\\AyonixGatewayServiceSingleton'; Marker='duplicate instance blocked' },
    @{ Path=$trayHook; Mutex='Global\\AyonixGatewayTraySingleton'; Marker='duplicate instance blocked' }
)) {
    $hookPath = $hookCheck['Path']
    $hookText = Get-Content $hookPath -Raw
    if ($hookText -notmatch [regex]::Escape($hookCheck['Mutex']) -or $hookText -notmatch $hookCheck['Marker'] -or $hookText -notmatch 'sys.exit\(0\)') {
        Fail "runtime hook must acquire mutex and exit duplicates immediately: $hookPath"
    }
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
    'Service\.install\s*\(',
    'autoInstallService',
    'ensureServiceInstalled',
    'registerService',
    'win32serviceutil\.InstallService',
    'win32serviceutil\.HandleCommandLine'
)

$sourceExtensions = @(
    '.bat', '.cmd', '.iss', '.js', '.json', '.md', '.ps1', '.psd1', '.psm1',
    '.py', '.sh', '.spec', '.toml', '.ts', '.txt', '.yaml', '.yml'
)

$files = Get-ChildItem $root -Recurse -File | Where-Object {
    $_.FullName -notlike '*\build\*' -and
    $_.FullName -notlike '*\dist\*' -and
    $_.FullName -notlike '*\__pycache__\*' -and
    $_.FullName -ne $installer -and
    $_.FullName -ne $guard -and
    $_.FullName -ne $PSCommandPath -and
    $sourceExtensions -contains $_.Extension.ToLowerInvariant()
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
    (Join-Path $root 'service/onvif_handler.py'),
    (Join-Path $root 'service/rtsp_handler.py'),
    (Join-Path $root 'service/camera_registry.py'),
    (Join-Path $root 'tray/main.py')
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
if ($entryText -notmatch '_acquire_process_singleton_first_line\(\)' -or $entryText -notmatch 'duplicate instance blocked') {
    Fail "service_entry.py must acquire Global\AyonixGatewayServiceSingleton before service imports and log duplicate instance blocked"
}
if ($entryText -notmatch 'validate_service_name\(SERVICE_NAME\)') {
    Fail "service_entry.py must fatal-guard the canonical service name"
}
if ($entryText -notmatch 'Runtime Windows Service control/creation is disabled') {
    Fail "service_entry.py must block direct install/update service creation commands"
}
if ($entryText.IndexOf('_acquire_singleton()') -lt 0 -or $entryText.IndexOf('cleanup_duplicate_services()') -lt 0) {
    Fail "service_entry.py must explicitly perform singleton acquisition and duplicate cleanup"
}
if ($entryText -notmatch 'Global\\AyonixGatewayServiceSingleton' -and (Get-Content (Join-Path $root 'service/windows_service_manager.py') -Raw) -notmatch 'Global\\AyonixGatewayServiceSingleton') {
    Fail "global singleton mutex is missing"
}

$mainText = Get-Content (Join-Path $root 'service/main.py') -Raw
if ($mainText -notmatch 'Duplicate gateway runtime blocked') {
    Fail "service/main.py must log duplicate runtime blocks before startup"
}
$trayText = Get-Content (Join-Path $root 'tray/main.py') -Raw
if ($trayText -notmatch 'TRAY_MUTEX_NAME = "Global\\\\AyonixGatewayTraySingleton"' -or $trayText -notmatch 'Tray already running') {
    Fail "tray/main.py must acquire Global\AyonixGatewayTraySingleton and log 'Tray already running' before startup side effects"
}
if ($trayText -match 'AyonixGatewayService"?\]' -or $trayText -match 'Popen\([^\r\n]*(AyonixGatewayService|service\.main)') {
    Fail "tray/main.py must not spawn service executables or service.main"
}

$serviceCodeFiles = Get-ChildItem (Join-Path $root 'service') -Recurse -File -Include *.py | Where-Object { $_.FullName -notlike '*\__pycache__\*' }
$serviceCodeFiles += Get-Item (Join-Path $root 'service_entry.py')
foreach ($pattern in @('spawn\([^\r\n]*AyonixGatewayTray\.exe', 'Popen\([^\r\n]*AyonixGatewayTray', 'Start-Process[^\r\n]*AyonixGatewayTray', 'ShellExecute[^\r\n]*AyonixGatewayTray')) {
    $hits = $serviceCodeFiles | Select-String -Pattern $pattern -CaseSensitive:$false
    if ($hits) {
        $hits | ForEach-Object { Write-Host "$($_.Path):$($_.LineNumber): $($_.Line.Trim())" -ForegroundColor Yellow }
        Fail "service code must never launch AyonixGatewayTray.exe: $pattern"
    }
}

Write-Host "Windows singleton release validation passed: only installer bootstrap may create $allowedServiceName." -ForegroundColor Green