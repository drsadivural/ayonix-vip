<#
Ayonix FRS - add this Windows computer as an AI box or NVR.

The console's Gateways -> Add NVR / AI box -> Windows downloads
ayonix-edge-setup.cmd: this script, with the server's address, the
connection code and (for a server with a self-signed certificate) that
certificate written in above it.
Opening that file asks Windows for administrator rights and shows the
connection code the console wrote in, to confirm. It can also run on its own:

  $env:AYX_URL = 'https://frs.example.com'; $env:AYX_CODE = 'ABCD-EFGH-JKLM'
  powershell -ExecutionPolicy Bypass -File install.ps1

Settings: $AyxUrl / $env:AYX_URL (required), $AyxCaPem / $env:AYX_CA (a PEM
file), $AyxCode / $env:AYX_CODE or $env:AYX_KEY (the code is shown to
confirm, or asked for when there is none),
$AyxName / $env:AYX_NAME, $AyxKind / $env:AYX_KIND, $env:AYX_ENGINE (this
computer's own Ayonix FRS engine, e.g. http://127.0.0.1:8100) and
$env:AYX_ENGINE_TOKEN_FILE.

Installs Python 3.12 privately (from python.org, signature checked), the
agent with face processing (OpenCV) in C:\Program Files\Ayonix\Edge, its
state in C:\ProgramData\Ayonix\Edge (administrators and the agent only), and
a scheduled task, "Ayonix Edge", that runs it as LOCAL SERVICE from startup.
Running it again updates the software and keeps the pairing.
#>
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Get-Setting([string]$Var, [string]$EnvName) {
  $v = Get-Variable -Name $Var -ValueOnly -ErrorAction SilentlyContinue
  if ($v) { return [string]$v }
  return [string][Environment]::GetEnvironmentVariable($EnvName)
}

$url = (Get-Setting 'AyxUrl' 'AYX_URL').Trim().TrimEnd('/')
$kind = Get-Setting 'AyxKind' 'AYX_KIND'
$name = Get-Setting 'AyxName' 'AYX_NAME'
$caPem = Get-Setting 'AyxCaPem' 'AYX_CA_PEM'
if (-not $caPem -and $env:AYX_CA) { $caPem = Get-Content -Raw $env:AYX_CA }
if (-not $url) { throw 'No server address: download the installer again from the console (Gateways -> Add NVR / AI box).' }
if ($url -notmatch '^https://') { throw "The server address must start with https:// (got $url)" }

$Root = Join-Path $env:ProgramFiles 'Ayonix\Edge'
$State = Join-Path $env:ProgramData 'Ayonix\Edge'
$task = 'Ayonix Edge'
$port = 17610
$pythonVersion = '3.12.10'
$python = Join-Path $Root 'python\python.exe'
$venvPy = Join-Path $Root 'venv\Scripts\python.exe'
$entry = Join-Path $Root 'src\service_entry.py'
$api = "$url/functions/v1/gateway-api"
# Well-known SIDs, so the names do not depend on the language of Windows.
$SYSTEM = '*S-1-5-18'; $ADMINS = '*S-1-5-32-544'; $LOCALSERVICE = '*S-1-5-19'

$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this as administrator (right-click the file, Run as administrator).'
}

# A program judged by its exit code (Windows PowerShell would turn its stderr into errors).
function Invoke-Native([string]$What, [string]$Exe, [string[]]$Arguments) {
  $saved = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & $Exe @Arguments 2>&1 | ForEach-Object { "$_" } } finally { $ErrorActionPreference = $saved }
  if ($LASTEXITCODE -ne 0) { throw "$What failed (exit code $LASTEXITCODE)" }
}

# -- The server: its certificate ----------------------------------------------
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$caFile = $null
if ($caPem) {
  # A server with its own certificate authority: trust exactly that one, for
  # this script's downloads (the agent itself is given the same file).
  New-Item -ItemType Directory -Force -Path $State | Out-Null
  $caFile = Join-Path $State 'server-ca.pem'
  Set-Content -Path $caFile -Value $caPem.Trim() -Encoding ascii
  $global:AyxCa = New-Object Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList $caFile
  [Net.ServicePointManager]::ServerCertificateValidationCallback = {
    param($sender, $certificate, $chain, $errors)
    if ($errors -eq [Net.Security.SslPolicyErrors]::None) { return $true }
    if ($errors -band [Net.Security.SslPolicyErrors]::RemoteCertificateNameMismatch) { return $false }
    $c = New-Object Security.Cryptography.X509Certificates.X509Chain
    $c.ChainPolicy.RevocationMode = [Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck
    $c.ChainPolicy.VerificationFlags = [Security.Cryptography.X509Certificates.X509VerificationFlags]::AllowUnknownCertificateAuthority
    [void]$c.ChainPolicy.ExtraStore.Add($global:AyxCa)
    $built = $c.Build((New-Object Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList $certificate))
    $top = $c.ChainElements[$c.ChainElements.Count - 1].Certificate
    return ($built -and $top.Thumbprint -eq $global:AyxCa.Thumbprint)
  }
}
$web = New-Object Net.WebClient

# A file under /edge/ on the server, checked against the .sha256 beside it.
function Get-FromServer([string]$Path, [string]$File) {
  try {
    $web.DownloadFile("$url/edge/$Path", $File)
    $want = ($web.DownloadString("$url/edge/$Path.sha256")).Trim().Substring(0, 64)
  } catch { throw "Could not download $url/edge/$Path : $($_.Exception.InnerException.Message)" }
  $got = (Get-FileHash -Algorithm SHA256 $File).Hash
  if ($got -ne $want.ToUpperInvariant()) { throw "$Path did not download intact; run the installer again" }
}

# A download from the internet that must be signed by the given publisher.
function Get-Signed([string]$Url, [string]$File, [string]$Signer) {
  & curl.exe -fsSL --retry 3 -o $File $Url
  if ($LASTEXITCODE -ne 0) { throw "could not download $Url (is this computer on the internet?)" }
  $sig = Get-AuthenticodeSignature $File
  if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch [regex]::Escape($Signer)) {
    Remove-Item -Force $File
    throw "$Url is not signed by $Signer ($($sig.Status))"
  }
}

# -- The connection code ------------------------------------------------------
$key = [string]$env:AYX_KEY
$code = Get-Setting 'AyxCode' 'AYX_CODE'
$paired = $false
if (Test-Path (Join-Path $State 'config.json')) {
  try { $paired = [bool]((Get-Content -Raw (Join-Path $State 'config.json') | ConvertFrom-Json).gateway_token) } catch { }
}
"Ayonix FRS: adding this computer to $url"
if (-not $paired -and -not $key) {
  if ($code) {
    # The console wrote it in: check it, or type another.
    $typed = Read-Host "Connection code: $code  (press Enter to install with it, or type another)"
    if ($typed -and $typed.Trim()) { $code = $typed.Trim() }
  } else {
    $code = Read-Host 'Connection code (from the console, e.g. ABCD-EFGH-JKLM)'
  }
  if (-not $code) { throw 'No connection code: create one in the console (Gateways -> Add NVR / AI box).' }
}

# -- 1. Stop a running agent for the update ------------------------------------
if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
  Disable-ScheduledTask -TaskName $task | Out-Null
  Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process |
    Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($Root + '\', [StringComparison]::OrdinalIgnoreCase) } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
New-Item -ItemType Directory -Force -Path $Root, $State, (Join-Path $State 'logs'), (Join-Path $Root 'models') | Out-Null

# -- 2. Python ----------------------------------------------------------------
if (-not (Test-Path $python)) {
  "installing Python $pythonVersion into $Root\python (not on PATH)"
  $pyFile = Join-Path $env:TEMP "python-$pythonVersion-amd64.exe"
  Get-Signed "https://www.python.org/ftp/python/$pythonVersion/python-$pythonVersion-amd64.exe" $pyFile 'Python Software Foundation'
  $p = Start-Process -FilePath $pyFile -Wait -PassThru -ArgumentList '/quiet', 'InstallAllUsers=1', "TargetDir=$Root\python",
    'PrependPath=0', 'Include_launcher=0', 'Include_test=0', 'Include_doc=0', 'Include_tcltk=0', 'AssociateFiles=0', 'Shortcuts=0', 'Include_pip=1'
  Remove-Item -Force $pyFile
  if ($p.ExitCode -ne 0 -or -not (Test-Path $python)) { throw "the Python installer failed ($($p.ExitCode))" }
}

# -- 3. The agent -------------------------------------------------------------
"downloading the agent from $url"
$work = Join-Path $env:TEMP ("ayonix-edge-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $work | Out-Null
try {
  Get-FromServer 'ayonix-edge.tar.gz' (Join-Path $work 'agent.tar.gz')
  Get-FromServer 'models/yunet.onnx' (Join-Path $Root 'models\yunet.onnx')
  Invoke-Native 'unpacking the agent' 'tar.exe' @('-xzf', (Join-Path $work 'agent.tar.gz'), '-C', $work) | Out-Null
  $pkg = Join-Path $work 'ayonix-edge'
  if (-not (Test-Path (Join-Path $pkg 'service_entry.py'))) { throw 'the agent package is incomplete' }
  & robocopy.exe $pkg (Join-Path $Root 'src') /MIR /XD __pycache__ installer /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "copying the agent failed (robocopy $LASTEXITCODE)" }
} finally { Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue }

if (-not (Test-Path $venvPy)) { Invoke-Native 'making the venv' $python @('-m', 'venv', (Join-Path $Root 'venv')) }
# netifaces has no Windows build for this Python and is optional (the camera
# scan falls back to the main network without it); pystray and Pillow are the
# tray app's, which the agent does not run.
$wanted = @(Get-Content (Join-Path $Root 'src\requirements.txt'), (Join-Path $Root 'src\requirements-edge.txt') |
  Where-Object { $_ -notmatch '^\s*(#|$)' -and $_ -notmatch '^\s*(netifaces|pystray|Pillow)\b' } | ForEach-Object { $_.Trim() })
$stamp = Join-Path $Root 'venv\requirements.installed'
if (-not (Test-Path $stamp) -or (Get-Content -Raw $stamp) -ne ($wanted -join "`n")) {
  'installing the Python packages (a few minutes the first time)'
  $req = Join-Path $Root 'requirements.txt'
  Set-Content -Path $req -Value $wanted -Encoding ascii
  Invoke-Native 'installing the Python packages' $venvPy @('-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '-q', '-r', $req) |
    Where-Object { $_ -match '(?i)error' }
  Set-Content -Path $stamp -Value ($wanted -join "`n") -NoNewline -Encoding ascii
}
# The built-in face engine runs on onnxruntime where there is a build for
# this PC, else on OpenCV: optional, so a failure here stops nothing.
$engineReq = Join-Path $Root 'src\requirements-engine.txt'
if (Test-Path $engineReq) {
  try {
    Invoke-Native 'installing onnxruntime' $venvPy @('-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '-q', '-r', $engineReq) | Out-Null
  } catch {
    'no onnxruntime for this PC: its face engine runs on OpenCV'
  }
}

# -- 4. How it runs -----------------------------------------------------------
$run = Join-Path $Root 'run-edge.ps1'
$runText = @'
# Runs the Ayonix edge agent (the scheduled task "Ayonix Edge"), output to logs\agent.log.
$env:AYONIX_GATEWAY_HOME = '__STATE__'
$env:AYONIX_GATEWAY_PORT = '__PORT__'
$log = '__STATE__\logs\agent.log'
if ((Test-Path $log) -and (Get-Item $log).Length -gt 20MB) { Move-Item -Force $log "$log.1" }
& cmd.exe /d /c "`"__PY__`" `"__ENTRY__`" >> `"$log`" 2>&1"
exit $LASTEXITCODE
'@
Set-Content -Path $run -Encoding ascii -Value $runText.Replace('__STATE__', $State).Replace('__PORT__', "$port").Replace('__PY__', $venvPy).Replace('__ENTRY__', $entry)
# Administrators and SYSTEM own the program; the agent reads and runs it and
# writes only its state.
Invoke-Native 'locking the program folder' 'icacls.exe' @($Root, '/inheritance:r', '/grant:r',
  "${SYSTEM}:(OI)(CI)F", "${ADMINS}:(OI)(CI)F", "${LOCALSERVICE}:(OI)(CI)RX") | Out-Null
Invoke-Native 'locking the state folder' 'icacls.exe' @($State, '/inheritance:r', '/grant:r',
  "${SYSTEM}:(OI)(CI)F", "${ADMINS}:(OI)(CI)F", "${LOCALSERVICE}:(OI)(CI)M") | Out-Null

$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
  -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$run`""
$atBoot = New-ScheduledTaskTrigger -AtStartup
$everyMinute = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
$localService = (New-Object Security.Principal.SecurityIdentifier 'S-1-5-19').Translate([Security.Principal.NTAccount]).Value
$principal = New-ScheduledTaskPrincipal -UserId $localService -LogonType ServiceAccount
Register-ScheduledTask -TaskName $task -Action $action -Trigger @($atBoot, $everyMinute) -Settings $settings `
  -Principal $principal -Force -Description 'The Ayonix FRS edge agent (AI box): cameras, face processing, and the connection to the server.' | Out-Null
Start-ScheduledTask -TaskName $task
'starting the agent'
$deadline = (Get-Date).AddMinutes(2)
do {
  Start-Sleep -Seconds 3
  try { $health = Invoke-RestMethod -UseBasicParsing -TimeoutSec 3 "http://127.0.0.1:$port/health" } catch { $health = $null }
} until ($health -or (Get-Date) -gt $deadline)
if (-not $health) {
  Get-Content (Join-Path $State 'logs\agent.log') -Tail 30 -ErrorAction SilentlyContinue
  throw "the agent did not start; its log is $State\logs\agent.log"
}

# -- 5. Pair --------------------------------------------------------------------
$env:AYONIX_GATEWAY_HOME = $State
$env:AYONIX_GATEWAY_PORT = "$port"
if ($paired) {
  'already paired: keeping it (to pair again, remove C:\ProgramData\Ayonix\Edge\config.json and run this again)'
} else {
  $pairArgs = @($entry, 'pair', '--api', $api)
  if ($key) { $env:AYX_KEY = $key } else { $pairArgs += @('--code', $code) }
  if ($caFile) { $pairArgs += @('--ca-file', $caFile) }
  if ($name) { $pairArgs += @('--name', $name) }
  if ($kind) { $pairArgs += @('--kind', $kind) }
  Invoke-Native 'pairing' $venvPy $pairArgs
}
if ($env:AYX_ENGINE) {
  if ($env:AYX_ENGINE_TOKEN_FILE) { $env:AYONIX_ENGINE_TOKEN = (Get-Content -Raw $env:AYX_ENGINE_TOKEN_FILE).Trim() }
  Invoke-Native 'setting the engine' $venvPy @($entry, 'engine', '--url', $env:AYX_ENGINE)
}
''
'Done. In the console -> Gateways, scan this computer''s network for cameras, add them, and choose'
'what it does with each one''s faces: detection, feature extraction or recognition.'
"  Agent log: $State\logs\agent.log"
"  Remove:    Unregister-ScheduledTask -TaskName '$task'; then delete $Root and $State"
