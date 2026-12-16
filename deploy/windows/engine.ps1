<#
Runs the Ayonix FRS face engine natively on this Windows machine, from the
Ayonix FRS 1:N package for Windows (ayonix_frs_1n_win64.zip), for the server in
the AyonixFRS WSL distro (README.md next to this script).

Everything goes under C:\AyonixFRS\engine (-Root):
  ayonix_frs_1n\  the package: embed_server.exe, the models, the calibration
  python\         Python 3.12 for the engine alone (not on PATH)
  venv\           the engine's Python packages
  app\            the engine service (inference-server\app of this repository)
  data\           its own small database
  logs\engine.log
  engine.env      its settings, with the server's API key (administrators and
                  the engine's account only)
Only administrators, SYSTEM and the engine's account can open the folder; the
engine's account can write only data\ and logs\.
A scheduled task, "Ayonix FRS engine", runs it as LOCAL SERVICE from boot, and
again within a minute if it stops. A firewall rule lets only the WSL distro
reach it, on TCP 8100.

Run in PowerShell as an administrator, as the account that owns the distro.
Safe to run again: it brings the package, the code and the Python packages up
to date and restarts the engine.

  powershell -ExecutionPolicy Bypass -File engine.ps1 -Package C:\Users\me\ayonix_frs_1n_win64.zip
  powershell -ExecutionPolicy Bypass -File engine.ps1 -Remove

-Code is this repository: by default the checkout this script is in. The copy
in the distro works too: \\wsl.localhost\AyonixFRS\root\Ayonix-FRSHUB
-Device: auto (CUDA when its libraries are installed, else DirectML, which is
any DirectX 12 GPU), dml, cuda or cpu.

Then point the server at the engine, in the distro:
  wsl -d AyonixFRS -u root -- ayonix-frs use-engine ayonix --url http://<this PC's address>:8100
#>
param(
  [string]$Package,
  [string]$Code = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)),
  [string]$Distro = 'AyonixFRS',
  [ValidateSet('auto', 'dml', 'cuda', 'cpu')][string]$Device = 'auto',
  [ValidateRange(1024, 65535)][int]$Port = 8100,
  [string]$Root = 'C:\AyonixFRS\engine',
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$task = 'Ayonix FRS engine'
$rule = "Ayonix FRS engine (TCP $Port, WSL only)"
$pkg = Join-Path $Root 'ayonix_frs_1n'
$python = Join-Path $Root 'python\python.exe'
$venvPy = Join-Path $Root 'venv\Scripts\python.exe'
$pythonVersion = '3.12.10'
# Well-known SIDs, so the names do not depend on the language of Windows.
$SYSTEM = '*S-1-5-18'; $ADMINS = '*S-1-5-32-544'; $LOCALSERVICE = '*S-1-5-19'

$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'run this in PowerShell as an administrator'
}

function Stop-Engine {
  if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
  }
  # The engine and its embed_server run from under $Root; nothing else does.
  Get-CimInstance Win32_Process |
    Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($Root + '\', [StringComparison]::OrdinalIgnoreCase) } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

if ($Remove) {
  Stop-Engine
  if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $task -Confirm:$false
    "removed the task '$task'"
  }
  if (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue) {
    Remove-NetFirewallRule -DisplayName $rule
    "removed the firewall rule '$rule'"
  }
  "the engine is stopped; its files are still in $Root (delete the folder to remove them)."
  "Point the server at another engine first: wsl -d $Distro -u root -- ayonix-frs use-engine arcface"
  return
}

# A download that must be signed by the given publisher.
function Get-Signed([string]$Url, [string]$File, [string]$Signer) {
  & curl.exe -fsSL --retry 3 -o $File $Url
  if ($LASTEXITCODE -ne 0) { throw "could not download $Url" }
  $sig = Get-AuthenticodeSignature $File
  if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch [regex]::Escape($Signer)) {
    Remove-Item -Force $File
    throw "$Url is not signed by $Signer ($($sig.Status))"
  }
}

function Get-PackageVersion([string]$Text) { ($Text -split ' \(', 2)[0].Trim() }

# A program judged by its exit code. Windows PowerShell turns whatever a program
# writes to stderr (pip's warnings, say) into errors, which $ErrorActionPreference
# 'Stop' would make fatal when this script's output is redirected.
function Invoke-Native([string]$What, [string]$Exe, [string[]]$Arguments) {
  $saved = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & $Exe @Arguments 2>&1 | ForEach-Object { "$_" } } finally { $ErrorActionPreference = $saved }
  if ($LASTEXITCODE -ne 0) { throw "$What failed (exit code $LASTEXITCODE)" }
}

New-Item -ItemType Directory -Force -Path $Root, (Join-Path $Root 'data'), (Join-Path $Root 'logs') | Out-Null
# Stopped for the update, and kept from restarting by its minute trigger.
$hadTask = [bool](Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue)
if ($hadTask) { Disable-ScheduledTask -TaskName $task | Out-Null; Stop-Engine }

# -- 1. The package ---------------------------------------------------------
$installed = if (Test-Path (Join-Path $pkg 'VERSION')) { Get-PackageVersion (Get-Content -Raw (Join-Path $pkg 'VERSION')) } else { '' }
if ($Package) {
  if (-not (Test-Path $Package)) { throw "no such file: $Package" }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [IO.Compression.ZipFile]::OpenRead((Resolve-Path $Package).Path)
  try {
    $versionEntry = $zip.GetEntry('ayonix_frs_1n/VERSION')
    if (-not $versionEntry) { throw "$Package is not an ayonix_frs_1n package (it has no ayonix_frs_1n/VERSION)" }
    $reader = New-Object IO.StreamReader($versionEntry.Open())
    try { $offered = Get-PackageVersion $reader.ReadToEnd() } finally { $reader.Close() }
    foreach ($need in 'bin/embed_server.exe', 'bin-directml/embed_server.exe', 'python/ayonix_frs.py', 'config/config.json', 'config/models/det_10g.onnx') {
      if (-not $zip.GetEntry("ayonix_frs_1n/$need")) { throw "$Package has no ayonix_frs_1n/$need. Is it the Windows package?" }
    }
    if ($offered -eq $installed) { "package: $installed, installed already" }
    else {
      "package: unpacking $offered (installed: $(if ($installed) { $installed } else { 'none' }))"
      $new = "$pkg.new"
      if (Test-Path $new) { Remove-Item -Recurse -Force $new }
      foreach ($entry in $zip.Entries) {
        if (-not $entry.Name -or -not $entry.FullName.StartsWith('ayonix_frs_1n/')) { continue }
        $rel = $entry.FullName.Substring('ayonix_frs_1n/'.Length)
        if ($rel -match '(^|[\\/])\.\.([\\/]|$)' -or $rel -match '^[\\/]' -or $rel -match ':') { throw "the package has an unsafe path: $($entry.FullName)" }
        $dest = Join-Path $new ($rel -replace '/', '\')
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $true)
      }
      if (Test-Path $pkg) { Remove-Item -Recurse -Force $pkg }
      Move-Item $new $pkg
      $installed = $offered
    }
  } finally { $zip.Dispose() }
} elseif (-not $installed) {
  throw 'no engine package yet: give -Package <path to ayonix_frs_1n_win64.zip>'
}

# -- 2. Runtimes --------------------------------------------------------------
# The package's binaries need the Visual C++ 2015-2022 runtime.
$vc = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\X64' -ErrorAction SilentlyContinue
if (-not $vc -or $vc.Installed -ne 1 -or [int]$vc.Minor -lt 30) {
  'installing the Visual C++ 2015-2022 runtime (x64)'
  $vcFile = Join-Path $env:TEMP 'vc_redist.x64.exe'
  Get-Signed 'https://aka.ms/vs/17/release/vc_redist.x64.exe' $vcFile 'Microsoft Corporation'
  $p = Start-Process -FilePath $vcFile -ArgumentList '/install', '/quiet', '/norestart' -Wait -PassThru
  Remove-Item -Force $vcFile
  if ($p.ExitCode -notin 0, 1638, 3010) { throw "the Visual C++ runtime installer failed ($($p.ExitCode))" }
} else { "Visual C++ runtime: $($vc.Version)" }

if (-not (Test-Path $python)) {
  "installing Python $pythonVersion into $Root\python (not on PATH)"
  $pyFile = Join-Path $env:TEMP "python-$pythonVersion-amd64.exe"
  Get-Signed "https://www.python.org/ftp/python/$pythonVersion/python-$pythonVersion-amd64.exe" $pyFile 'Python Software Foundation'
  $p = Start-Process -FilePath $pyFile -Wait -PassThru -ArgumentList '/quiet', 'InstallAllUsers=1', "TargetDir=$Root\python",
    'PrependPath=0', 'Include_launcher=0', 'Include_test=0', 'Include_doc=0', 'Include_tcltk=0', 'AssociateFiles=0', 'Shortcuts=0', 'Include_pip=1'
  Remove-Item -Force $pyFile
  if ($p.ExitCode -ne 0 -or -not (Test-Path $python)) { throw "the Python installer failed ($($p.ExitCode)); is Python $pythonVersion installed elsewhere already?" }
}
"python: $(Invoke-Native 'Python' $python @('--version'))"

# -- 3. The engine service and its Python packages ---------------------------
$src = Join-Path $Code 'inference-server\app'
if (-not (Test-Path (Join-Path $src 'main.py'))) { throw "no inference-server\app\main.py under $Code; pass -Code <this repository>" }
& robocopy.exe $src (Join-Path $Root 'app') /MIR /XD __pycache__ /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "copying the engine code failed (robocopy $LASTEXITCODE)" }
Copy-Item -Force (Join-Path $PSScriptRoot 'run-engine.ps1') (Join-Path $Root 'run-engine.ps1')
"code: $src"

if (-not (Test-Path $venvPy)) { Invoke-Native 'making the venv' $python @('-m', 'venv', (Join-Path $Root 'venv')) }
# The Linux image's list, less two packages that have no Windows build for this
# Python and would need a C compiler: insightface (the online model downloader,
# which this engine never imports) and netifaces (camera discovery's interface
# list, which falls back without it).
$wanted = @(Get-Content (Join-Path $Code 'inference-server\requirements.txt') |
  Where-Object { $_ -notmatch '^\s*(#|$)' -and $_ -notmatch '^\s*(insightface|netifaces)\b' } | ForEach-Object { $_.Trim() })
$stamp = Join-Path $Root 'venv\requirements.installed'
if (-not (Test-Path $stamp) -or (Get-Content -Raw $stamp) -ne ($wanted -join "`n")) {
  'installing the engine packages (a few minutes the first time)'
  $req = Join-Path $Root 'requirements.txt'
  Set-Content -Path $req -Value $wanted -Encoding ascii
  Invoke-Native 'installing the engine packages' $venvPy @('-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '-q', '-r', $req) |
    Where-Object { $_ -match '(?i)error|warning' }
  Set-Content -Path $stamp -Value ($wanted -join "`n") -NoNewline -Encoding ascii
} else { 'engine packages: up to date' }
Invoke-Native 'compiling the engine code' $venvPy @('-m', 'compileall', '-q', (Join-Path $Root 'app')) | Out-Null

# -- 4. Settings --------------------------------------------------------------
# The server's API key, which its functions present to the engine.
$key = & wsl.exe -d $Distro -u root --exec sed -n 's/^AYONIX_API_KEY=//p' /opt/ayonix-frs/.env | Select-Object -Last 1
if (-not $key -or $key.Trim().Length -lt 20) {
  throw "could not read AYONIX_API_KEY from /opt/ayonix-frs/.env in the $Distro distro: deploy the server there first"
}
$envFile = Join-Path $Root 'engine.env'
Set-Content -Path $envFile -Encoding ascii -Value @(
  "AYONIX_API_KEY=$($key.Trim())",
  'OFFLINE_MODE=true',
  'GPU_ENABLED=false',
  'FACE_ENGINE=ayonix',
  "AYONIX_FRS_HOME=$pkg",
  'AYONIX_PROFILE=general',
  "AYONIX_DEVICE=$Device",
  "DB_PATH=$Root\data\ayonix.db",
  "ENROLLMENT_DIR=$Root\data\enrollment",
  "MODELS_DIR=$pkg\config\models",
  "AYONIX_ENGINE_PORT=$Port",
  'PYTHONUNBUFFERED=1'
)
& icacls.exe $envFile /inheritance:r /grant:r "${SYSTEM}:F" "${ADMINS}:F" "${LOCALSERVICE}:R" | Out-Null
# Not what it inherits: a folder under C:\ gives every signed-in user Modify
# (Authenticated Users, from the drive), which here would let any account on
# the PC change the code the engine runs as a service. Administrators and
# SYSTEM, and the engine's account to read and run it; it writes only data
# and logs.
Invoke-Native 'locking the engine folder' 'icacls.exe' @($Root, '/inheritance:r', '/grant:r',
  "${SYSTEM}:(OI)(CI)F", "${ADMINS}:(OI)(CI)F", "${LOCALSERVICE}:(OI)(CI)RX") | Out-Null
foreach ($dir in 'data', 'logs') {
  & icacls.exe (Join-Path $Root $dir) /grant "${LOCALSERVICE}:(OI)(CI)M" | Out-Null
}

# -- 5. Run it from boot, open it to the distro only ------------------------
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
  -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Root\run-engine.ps1`""
$atBoot = New-ScheduledTaskTrigger -AtStartup
$everyMinute = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
# LOCAL SERVICE: the engine needs no rights beyond its own folder. Named from
# its SID, as Windows translates account names.
$localService = (New-Object Security.Principal.SecurityIdentifier 'S-1-5-19').Translate([Security.Principal.NTAccount]).Value
$principal = New-ScheduledTaskPrincipal -UserId $localService -LogonType ServiceAccount
Register-ScheduledTask -TaskName $task -Action $action -Trigger @($atBoot, $everyMinute) -Settings $settings `
  -Principal $principal -Force -Description 'The Ayonix FRS face engine for the server in the AyonixFRS WSL distro: at startup, and again within a minute whenever it stops.' | Out-Null

# WSL's virtual network is in 172.16.0.0/12. A connection from the distro to
# this PC's own network address arrives translated, from that address, so this
# PC's addresses are allowed too: only this PC can open a connection from them.
# Nothing on the network may reach the engine.
$own = @(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.)' } | ForEach-Object { $_.IPAddress })
$remote = @('172.16.0.0/12') + $own
if (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue) {
  Set-NetFirewallRule -DisplayName $rule -RemoteAddress $remote
} else {
  New-NetFirewallRule -DisplayName $rule -Description 'The Ayonix FRS engine, for the server in the WSL distro only.' `
    -Direction Inbound -Protocol TCP -LocalPort $Port -RemoteAddress $remote -Action Allow -Profile Any | Out-Null
}
"firewall: TCP $Port open to the WSL distro and this PC only"

Start-ScheduledTask -TaskName $task
'starting the engine'
$deadline = (Get-Date).AddMinutes(4)
do {
  Start-Sleep -Seconds 5
  try { $health = Invoke-RestMethod -UseBasicParsing -TimeoutSec 5 "http://127.0.0.1:$Port/health" } catch { $health = $null }
  $state = if ($health) { $health.recognition.state } else { 'not answering' }
} until ($state -in 'ready', 'failed' -or (Get-Date) -gt $deadline)
if ($state -ne 'ready') {
  "the engine is $state. The end of its log:"
  Get-Content (Join-Path $Root 'logs\engine.log') -Tail 30
  throw 'the engine did not start'
}
$r = $health.recognition
"engine: $($r.engine) $($r.id), package $($r.version), on $($r.provider), started in $($r.startup_seconds) s"
# The address on the network the default route leaves by.
$route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Sort-Object RouteMetric | Select-Object -First 1
$address = if ($route) { (Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $route.InterfaceIndex | Select-Object -First 1).IPAddress } else { '<this PC address>' }
'Point the server at it, in the distro:'
"  wsl -d $Distro -u root -- ayonix-frs use-engine ayonix --url http://${address}:$Port"
