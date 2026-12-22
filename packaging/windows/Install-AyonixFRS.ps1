<#
Installs (or updates) Ayonix FRS on this Windows PC.

The server runs in WSL 2, in an Ubuntu distro of its own ("AyonixFRS"), with
Docker inside it: the same server as on an Ubuntu PC (install.sh, next to
this package's INSTALL-WINDOWS.cmd). Around it, Windows:
  - keeps the distro running from startup, whether anyone is signed in or not
    (the scheduled task "Ayonix FRS (WSL)", keep-running.ps1), and tells the
    server which PC this is, for its licence (machine-id.ps1);
  - opens the console's one port to the network (open-port.ps1), and nothing
    else of the server.

Windows 10 22H2 or Windows 11, with virtualisation on in the firmware, an
administrator account, and about 40 GB free on C:. Run as an administrator
(INSTALL-WINDOWS.cmd does; so does the setup program, AyonixFRS-Setup.exe).
Running it again updates the server and keeps its data, settings and licence.

  powershell -ExecutionPolicy Bypass -File Install-AyonixFRS.ps1 [-Address 192.168.1.20] [-HttpsPort 443]

Exit code: 0 installed; 3010 WSL was installed and Windows must restart, then
run this again; 1 failed.
#>
param(
  [string]$Distro = 'AyonixFRS',
  # The server's folder on Windows: the scripts its scheduled tasks run
  # (Folder\bin, Folder\forward) and, unless -Location says otherwise, a new
  # distro's disk.
  [string]$Folder = 'C:\AyonixFRS',
  # Where a new distro's disk goes (default: -Folder). An existing distro stays where it is.
  [string]$Location = '',
  # This PC's address on the network: cameras, AI boxes and browsers reach the console there.
  # Default: an update keeps the server's; else this PC's address on its default route.
  [string]$Address = '',
  # 0: 443 when it is free on this PC, else 9443 (IIS often has 443). Likewise 80, else 9080.
  # An update keeps the server's ports.
  [int]$HttpsPort = 0,
  [int]$HttpPort = 0,
  [string]$AdminEmail = '',
  # The company's name in the console (or the environment's AYONIX_SETUP_COMPANY: the setup program's).
  [string]$Company = '',
  # An Ubuntu 24.04 WSL image (.tar.gz) to install from, for a PC without internet.
  [string]$Rootfs = '',
  # A log of everything this shows, the server's installation included.
  [string]$Log = '',
  # The outcome, for the setup program: an INI file, [result] status=ok|restart|failed, url, email, error.
  [string]$ResultFile = '',
  # Only looks, and writes what it finds to this INI file ([probe] wsl, existing, version, address,
  # https_port, http_port): the setup program fills in its settings page with it.
  [string]$Probe = '',
  [switch]$Yes
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$here = Split-Path -Parent $PSCommandPath
$package = Split-Path -Parent $here
$wsl = Join-Path $env:SystemRoot 'System32\wsl.exe'
$env:WSL_UTF8 = '1'
# Linux programs write UTF-8.
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
if (-not $Location) { $Location = $Folder }
if (-not $Company -and $env:AYONIX_SETUP_COMPANY) { $Company = $env:AYONIX_SETUP_COMPANY }
# Windows PowerShell passes a double quote inside an argument on wrongly.
$Company = $Company -replace '"', "'"
$script:url = ''
$script:email = ''

function Write-Ini([string]$Path, [string]$Section, [Collections.IDictionary]$Values) {
  if (-not $Path) { return }
  $lines = @("[$Section]")
  foreach ($key in $Values.Keys) {
    # One line each: an INI value cannot hold a line break.
    $lines += "$key=$((("$($Values[$key])") -replace '[\r\n]+', ' ').Trim())"
  }
  # UTF-16 with a BOM: what Windows' INI functions read whatever the text.
  Set-Content -LiteralPath $Path -Value $lines -Encoding Unicode
}
function Stop-Log { if ($Log) { try { Stop-Transcript | Out-Null } catch { } } }
function Step([string]$Text) { Write-Host ""; Write-Host "-- $Text" -ForegroundColor Cyan }
function Fail([string]$Text) {
  Write-Host ""
  Write-Host "error: $Text" -ForegroundColor Red
  Write-Ini $ResultFile 'result' ([ordered]@{ status = 'failed'; error = $Text })
  Stop-Log
  exit 1
}
# A program, its output shown (and so in the log: a program's own writes
# would pass the transcript by). Returns its exit code.
function Invoke-Shown([string]$Exe, [string[]]$Arguments) {
  $saved = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & $Exe @Arguments 2>&1 | ForEach-Object { "$_" } | Out-Host } finally { $ErrorActionPreference = $saved }
  return $LASTEXITCODE
}
# A value of the server's .env, or nothing.
function Get-ServerEnv([string]$Name) {
  $value = & $wsl -d $Distro -u root --exec /bin/sh -c "sed -n 's/^${Name}=//p' /opt/ayonix-frs/.env 2>/dev/null | tail -n1"
  if ($value) { return "$value".Trim() } else { return '' }
}
# (Windows PowerShell stops on a program's redirected stderr under 'Stop':
# these only look, so they run under 'Continue'.)
function Test-WslReady {
  $ErrorActionPreference = 'Continue'
  & $wsl --status *> $null
  return ($LASTEXITCODE -eq 0)
}
function Test-Existing {
  $ErrorActionPreference = 'Continue'
  $names = @(& $wsl --list --quiet 2>$null | ForEach-Object { "$_".Trim() } | Where-Object { $_ })
  return ($names -contains $Distro)
}
function Test-LocalAddress([string]$Ip) {
  [bool](Get-NetIPAddress -AddressFamily IPv4 -IPAddress $Ip -ErrorAction SilentlyContinue)
}
# This PC's address on its default route.
function Find-Address {
  $cfg = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1
  if ($cfg) { return @($cfg.IPv4Address)[0].IPAddress }
  return ''
}
# An update's address: the server's, while this PC still has it.
function Get-KeptAddress {
  $kept = Get-ServerEnv 'AYONIX_SITE'
  if ($kept -match '^\d{1,3}(\.\d{1,3}){3}$' -and (Test-LocalAddress $kept)) { return $kept }
  return ''
}

# -- Only looking (the setup program's settings page) -------------------------
if ($Probe) {
  $found = [ordered]@{ wsl = 0; existing = 0; version = ''; address = ''; https_port = ''; http_port = '' }
  try {
    if (Test-WslReady) {
      $found.wsl = 1
      if (Test-Existing) {
        $found.existing = 1
        $found.version = "$(& $wsl -d $Distro -u root --exec /bin/sh -c 'cat /opt/ayonix-frs/VERSION 2>/dev/null')".Trim()
        $found.address = Get-KeptAddress
        $found.https_port = Get-ServerEnv 'AYONIX_HTTPS_PORT'
        $found.http_port = Get-ServerEnv 'AYONIX_HTTP_PORT'
      }
    }
    if (-not $found.address) { $found.address = Find-Address }
  } catch { }
  Write-Ini $Probe 'probe' $found
  exit 0
}

if ($Log) {
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Log) | Out-Null
  try { Start-Transcript -LiteralPath $Log -Append -Force | Out-Null } catch { Write-Warning "no log: $_" }
}

$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Fail 'run this as an administrator: right-click INSTALL-WINDOWS.cmd, Run as administrator'
}
foreach ($f in @('install.sh', 'server.tar.gz', 'VERSION')) {
  if (-not (Test-Path (Join-Path $package $f))) { Fail "$f is not in the package folder ($package): copy the whole package, as it came" }
}
if (-not ((Test-Path (Join-Path $package 'images.tar')) -or (Test-Path (Join-Path $package 'images.tar.gz')))) {
  Fail "images.tar is not in the package folder ($package): copy the whole package, as it came"
}
$version = (Get-Content (Join-Path $package 'VERSION') -Raw).Trim()
Write-Host "Ayonix FRS $version" -ForegroundColor Green

# -- 1. This PC ------------------------------------------------------------
Step 'Checking this PC'
$os = Get-CimInstance Win32_OperatingSystem
if ([int]$os.BuildNumber -lt 19045) { Fail "Windows 10 22H2 (build 19045) or Windows 11 is needed; this is build $($os.BuildNumber)" }
if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { Fail "this package is for x86-64 PCs (Intel or AMD); this one is $env:PROCESSOR_ARCHITECTURE" }
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$memGb = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
$freeGb = [math]::Round((Get-PSDrive -Name ($Location.Substring(0, 1))).Free / 1GB)
"$($os.Caption) (build $($os.BuildNumber)); $($cpu.Name); $memGb GB memory; $freeGb GB free on $($Location.Substring(0, 2))"
if ($memGb -lt 8) { Write-Warning '8 GB of memory or more are recommended (WSL takes up to half)' }
if ($freeGb -lt 40) { Fail "$freeGb GB free: the server needs about 40 GB" }

# WSL 2.
if (-not (Test-WslReady)) {
  Step 'Installing WSL (Windows Subsystem for Linux)'
  $code = Invoke-Shown $wsl @('--install', '--no-distribution')
  # 3010 and 1641: installed, and a restart is due.
  if (@(0, 3010, 1641) -notcontains $code) {
    Fail "WSL could not be installed (exit code $code). Turn virtualisation on in the BIOS/UEFI, check the internet connection, and run this again."
  }
  Write-Host ''
  Write-Host 'WSL is installed. Restart Windows, then run the setup (or INSTALL-WINDOWS.cmd) again.' -ForegroundColor Yellow
  Write-Ini $ResultFile 'result' ([ordered]@{ status = 'restart' })
  Stop-Log
  exit 3010
}
$null = & { $ErrorActionPreference = 'Continue'; & $wsl --set-default-version 2 *> $null }

# This PC's address and the console's ports.
$existing = Test-Existing
if (-not $Address -and $existing) {
  $Address = Get-KeptAddress
  if ($Address) { "keeping the server's address, $Address" }
}
if (-not $Address) {
  $Address = Find-Address
  if (-not $Address) { Fail 'could not find this PC''s network address: give it, -Address 192.168.1.20' }
}
if ($Address -notmatch '^\d{1,3}(\.\d{1,3}){3}$') { Fail "-Address is an IPv4 address, not '$Address'" }
if (-not (Test-LocalAddress $Address)) { Fail "this PC has no address $Address" }
function Test-Busy([int]$Port) { [bool](Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) }
if ($HttpsPort -eq 0) {
  # An update keeps the ports the server has (in its .env).
  if ($existing) {
    $kept = Get-ServerEnv 'AYONIX_HTTPS_PORT'
    if ($kept) { $HttpsPort = [int]$kept }
  }
  if ($HttpsPort -eq 0) { $HttpsPort = if (Test-Busy 443) { 9443 } else { 443 } }
}
if ($HttpPort -eq 0) {
  if ($existing) {
    $kept = Get-ServerEnv 'AYONIX_HTTP_PORT'
    if ($kept) { $HttpPort = [int]$kept }
  }
  if ($HttpPort -eq 0) { $HttpPort = if (Test-Busy 80) { 9080 } else { 80 } }
}
$script:url = if ($HttpsPort -eq 443) { "https://$Address" } else { "https://${Address}:$HttpsPort" }
"the console will be at $($script:url)"
if (-not $Yes) {
  $answer = Read-Host "Install Ayonix FRS $version on this PC? [Y/n]"
  if ($answer -and $answer -notmatch '^(y|yes)$') { Fail 'stopped: nothing was changed' }
}

# -- 2. The distro -----------------------------------------------------------
if ($existing) {
  Step "The distro '$Distro' is there: updating the server in it"
} else {
  Step "Making the distro '$Distro' (Ubuntu 24.04) in $Location"
  if (-not $Rootfs) {
    $bundled = Get-ChildItem -Path $here -Filter '*.rootfs.tar.gz' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($bundled) { $Rootfs = $bundled.FullName }
  }
  New-Item -ItemType Directory -Force -Path $Location | Out-Null
  if ($Rootfs) {
    $code = Invoke-Shown $wsl @('--import', $Distro, $Location, $Rootfs, '--version', '2')
  } else {
    $code = Invoke-Shown $wsl @('--install', 'Ubuntu-24.04', '--name', $Distro, '--location', $Location, '--no-launch', '--web-download')
  }
  if ($code -ne 0) {
    Fail "WSL could not make the distro (exit code $code). Without internet, give an Ubuntu 24.04 WSL image: -Rootfs <file>.rootfs.tar.gz. If WSL is old: wsl --update, then run this again."
  }
}
# systemd (for Docker), root by default, no Windows PATH inside.
$conf = "[boot]`nsystemd=true`n[user]`ndefault=root`n[interop]`nappendWindowsPath=false`n"
$conf | & $wsl -d $Distro -u root --exec /bin/sh -c 'cat > /etc/wsl.conf.new && if ! cmp -s /etc/wsl.conf.new /etc/wsl.conf; then mv /etc/wsl.conf.new /etc/wsl.conf; echo changed; else rm /etc/wsl.conf.new; fi' |
  ForEach-Object { if ($_ -eq 'changed') { & $wsl --terminate $Distro | Out-Null } }

# -- 3. Keep it running, and say which PC this is ----------------------------
Step 'Keeping the server running from startup'
$code = Invoke-Shown 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $here 'keep-running.ps1'),
  '-Distro', $Distro, '-Root', (Join-Path $Folder 'bin'))
if ($code -ne 0) { Fail 'keep-running.ps1 failed' }
Start-Sleep -Seconds 5

# -- 4. The server, inside ---------------------------------------------------
Step 'Installing the server in the distro (several minutes)'
$linuxPackage = "$(& $wsl -d $Distro -u root --exec wslpath -a $package | Select-Object -First 1)".Trim()
if (-not $linuxPackage) { Fail "the distro cannot see the package's folder ($package)" }
$installArgs = @('--yes', '--site', $Address, '--https-port', "$HttpsPort", '--http-port', "$HttpPort")
if ($AdminEmail) { $installArgs += @('--admin-email', $AdminEmail) }
if ($Company) { $installArgs += @('--company', $Company) }
$code = Invoke-Shown $wsl (@('-d', $Distro, '-u', 'root', '--exec', '/bin/bash', "$linuxPackage/install.sh") + $installArgs)
if ($code -ne 0) { Fail "the server's installation failed (exit code $code): see above" }

# -- 5. Open the console to the network --------------------------------------
Step "Opening the console on $Address, TCP $HttpsPort"
$code = Invoke-Shown 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $here 'open-port.ps1'),
  '-Address', $Address, '-Port', "$HttpsPort", '-Root', (Join-Path $Folder 'forward'))
if ($code -ne 0) { Fail 'open-port.ps1 failed' }

$script:email = "$(& $wsl -d $Distro -u root --exec /bin/sh -c 'sed -n 1p /opt/ayonix-frs/admin-login')".Trim()
Write-Host ''
Write-Host "Ayonix FRS $version is installed." -ForegroundColor Green
Write-Host ''
Write-Host "  Console:   $($script:url)"
Write-Host "  Sign in:   $($script:email), with the password from (PowerShell, as an administrator):"
Write-Host "             wsl -d $Distro -u root -- ayonix-frs login"
Write-Host '             Change it in the console: your name, top right, Change password.'
Write-Host ''
Write-Host "  The licence: open the console's License page, copy this machine's code and send it"
Write-Host '  to Ayonix. Paste the licence key you get back on the same page.'
Write-Host ''
Write-Host '  The certificate is the server''s own: the browser warns once.'
Write-Ini $ResultFile 'result' ([ordered]@{ status = 'ok'; url = $script:url; email = $script:email; address = $Address; https_port = $HttpsPort })
Stop-Log
exit 0
