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
(INSTALL-WINDOWS.cmd does). Running it again updates the server and keeps its
data, settings and licence.

  powershell -ExecutionPolicy Bypass -File Install-AyonixFRS.ps1 [-Address 192.168.1.20] [-HttpsPort 443]
#>
param(
  [string]$Distro = 'AyonixFRS',
  [string]$Location = 'C:\AyonixFRS',
  # This PC's address on the network: cameras, AI boxes and browsers reach the console there.
  [string]$Address = '',
  # 0: 443 when it is free on this PC, else 9443 (IIS often has 443). Likewise 80, else 9080.
  [int]$HttpsPort = 0,
  [int]$HttpPort = 0,
  [string]$AdminEmail = '',
  [string]$Company = '',
  # An Ubuntu 24.04 WSL image (.tar.gz) to install from, for a PC without internet.
  [string]$Rootfs = '',
  [switch]$Yes
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$here = Split-Path -Parent $PSCommandPath
$package = Split-Path -Parent $here
$wsl = Join-Path $env:SystemRoot 'System32\wsl.exe'
$env:WSL_UTF8 = '1'

function Step([string]$Text) { Write-Host ""; Write-Host "-- $Text" -ForegroundColor Cyan }
function Fail([string]$Text) { Write-Host ""; Write-Host "error: $Text" -ForegroundColor Red; exit 1 }
function In-Distro([string]$Command) {
  & $wsl -d $Distro -u root --exec /bin/bash -lc $Command
  if ($LASTEXITCODE -ne 0) { Fail "in the distro, this failed (exit code $LASTEXITCODE): $Command" }
}

$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Fail 'run this as an administrator: right-click INSTALL-WINDOWS.cmd, Run as administrator'
}
foreach ($f in @('install.sh', 'server.tar.gz', 'images.tar.gz', 'VERSION')) {
  if (-not (Test-Path (Join-Path $package $f))) { Fail "$f is not in the package folder ($package): copy the whole package, as it came" }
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
& $wsl --status *> $null
if ($LASTEXITCODE -ne 0) {
  Step 'Installing WSL (Windows Subsystem for Linux)'
  & $wsl --install --no-distribution
  Write-Host ''
  Write-Host 'WSL is installed. Restart Windows, then run INSTALL-WINDOWS.cmd again.' -ForegroundColor Yellow
  exit 0
}
& $wsl --set-default-version 2 *> $null

# This PC's address and the console's ports.
if (-not $Address) {
  $cfg = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1
  if ($cfg) { $Address = @($cfg.IPv4Address)[0].IPAddress }
  if (-not $Address) { Fail 'could not find this PC''s network address: give it, -Address 192.168.1.20' }
}
if ($Address -notmatch '^\d{1,3}(\.\d{1,3}){3}$') { Fail "-Address is an IPv4 address, not '$Address'" }
function Test-Busy([int]$Port) { [bool](Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) }
$existing = @(& $wsl --list --quiet | ForEach-Object { $_.Trim() } | Where-Object { $_ }) -contains $Distro
if ($HttpsPort -eq 0) {
  # An update keeps the ports the server has (in its .env).
  if ($existing) {
    $kept = & $wsl -d $Distro -u root --exec /bin/sh -c "sed -n 's/^AYONIX_HTTPS_PORT=//p' /opt/ayonix-frs/.env 2>/dev/null | tail -n1"
    if ($kept) { $HttpsPort = [int]$kept }
  }
  if ($HttpsPort -eq 0) { $HttpsPort = if (Test-Busy 443) { 9443 } else { 443 } }
}
if ($HttpPort -eq 0) {
  if ($existing) {
    $kept = & $wsl -d $Distro -u root --exec /bin/sh -c "sed -n 's/^AYONIX_HTTP_PORT=//p' /opt/ayonix-frs/.env 2>/dev/null | tail -n1"
    if ($kept) { $HttpPort = [int]$kept }
  }
  if ($HttpPort -eq 0) { $HttpPort = if (Test-Busy 80) { 9080 } else { 80 } }
}
$url = if ($HttpsPort -eq 443) { "https://$Address" } else { "https://${Address}:$HttpsPort" }
"the console will be at $url"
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
    & $wsl --import $Distro $Location $Rootfs --version 2
  } else {
    & $wsl --install Ubuntu-24.04 --name $Distro --location $Location --no-launch --web-download
  }
  if ($LASTEXITCODE -ne 0) {
    Fail "WSL could not make the distro (exit code $LASTEXITCODE). Without internet, give an Ubuntu 24.04 WSL image: -Rootfs <file>.rootfs.tar.gz. If WSL is old: wsl --update, then run this again."
  }
}
# systemd (for Docker), root by default, no Windows PATH inside.
$conf = "[boot]`nsystemd=true`n[user]`ndefault=root`n[interop]`nappendWindowsPath=false`n"
$conf | & $wsl -d $Distro -u root --exec /bin/sh -c 'cat > /etc/wsl.conf.new && if ! cmp -s /etc/wsl.conf.new /etc/wsl.conf; then mv /etc/wsl.conf.new /etc/wsl.conf; echo changed; else rm /etc/wsl.conf.new; fi' |
  ForEach-Object { if ($_ -eq 'changed') { & $wsl --terminate $Distro | Out-Null } }

# -- 3. Keep it running, and say which PC this is ----------------------------
Step 'Keeping the server running from startup'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'keep-running.ps1') -Distro $Distro
if ($LASTEXITCODE -ne 0) { Fail 'keep-running.ps1 failed' }
Start-Sleep -Seconds 5

# -- 4. The server, inside ---------------------------------------------------
Step 'Installing the server in the distro (several minutes)'
$linuxPackage = (& $wsl -d $Distro -u root --exec wslpath -a $package | Select-Object -First 1).Trim()
if (-not $linuxPackage) { Fail "the distro cannot see the package's folder ($package)" }
$installArgs = @('--yes', '--site', $Address, '--https-port', "$HttpsPort", '--http-port', "$HttpPort")
if ($AdminEmail) { $installArgs += @('--admin-email', $AdminEmail) }
if ($Company) { $installArgs += @('--company', $Company) }
& $wsl -d $Distro -u root --exec /bin/bash "$linuxPackage/install.sh" @installArgs
if ($LASTEXITCODE -ne 0) { Fail "the server's installation failed (exit code $LASTEXITCODE): see above" }

# -- 5. Open the console to the network --------------------------------------
Step "Opening the console on $Address, TCP $HttpsPort"
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'open-port.ps1') -Address $Address -Port $HttpsPort
if ($LASTEXITCODE -ne 0) { Fail 'open-port.ps1 failed' }

$email = (& $wsl -d $Distro -u root --exec /bin/sh -c 'sed -n 1p /opt/ayonix-frs/admin-login').Trim()
Write-Host ''
Write-Host "Ayonix FRS $version is installed." -ForegroundColor Green
Write-Host ''
Write-Host "  Console:   $url"
Write-Host "  Sign in:   $email, with the password from (PowerShell, as an administrator):"
Write-Host "             wsl -d $Distro -u root -- ayonix-frs login"
Write-Host '             Change it in the console: your name, top right, Change password.'
Write-Host ''
Write-Host "  The licence: open the console's License page, copy this machine's code and send it"
Write-Host '  to Ayonix. Paste the licence key you get back on the same page.'
Write-Host ''
Write-Host '  The certificate is the server''s own: the browser warns once.'
