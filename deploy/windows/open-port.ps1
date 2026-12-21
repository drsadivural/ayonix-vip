<#
Opens the Ayonix FRS console, served from a WSL distro, to the network.

WSL hands the distro's ports to this machine's localhost only. This forwards
ADDRESS:PORT (this machine's own network address) to the same port on
localhost, and allows that one port through Windows Firewall. Nothing else
in the distro (the database, the engine, Studio) is opened.

It also keeps the forward listening. Windows opens it only if ADDRESS is on
the PC when the IP Helper service starts or the rule is added; after a
restart an address that comes up a little later (Tailscale's does) gets no
listener, and nothing tries again. So this installs watch-port.ps1 into
-Root (C:\AyonixFRS\forward; only SYSTEM and Administrators can change it)
and a scheduled task, "Ayonix FRS console forward (ADDRESS, TCP PORT)", that
runs it as SYSTEM at startup and every minute. It adds the rule back when the
address is up and nothing listens on it, and leaves everything else alone
(watch-port.ps1 says more).

Run in PowerShell as an administrator. Safe to run again: it also puts back a
forward that has stopped listening.

  powershell -ExecutionPolicy Bypass -File deploy\windows\open-port.ps1 -Address 192.168.3.10 [-Port 9443]
  powershell -ExecutionPolicy Bypass -File deploy\windows\open-port.ps1 -Address 192.168.3.10 [-Port 9443] -Remove

Forward from the address itself, not 0.0.0.0: a listener on every address
would also take localhost:PORT, where WSL's own forwarding has to listen.
Run it once per address for a console on two (a LAN and a Tailscale address,
deploy.sh --also): each gets its forward and task, and the port's one
firewall rule allows each address; -Remove takes out only its own.
If the address comes from DHCP, give the machine a reservation: the console's
certificate and links name this address.
#>
param(
  [Parameter(Mandatory = $true)][ValidatePattern('^\d{1,3}(\.\d{1,3}){3}$')][string]$Address,
  [ValidateRange(1, 65535)][int]$Port = 9443,
  [string]$Root = 'C:\AyonixFRS\forward',
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$rule = "Ayonix FRS console (TCP $Port)"
# A task name is a file name: no colon.
$task = "Ayonix FRS console forward ($Address, TCP $Port)"
$watcher = Join-Path $Root 'watch-port.ps1'
# Well-known SIDs, so the names do not depend on the language of Windows.
$SYSTEM = '*S-1-5-18'; $ADMINS = '*S-1-5-32-544'

$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'run this in PowerShell as an administrator'
}

# The local addresses the port's firewall rule allows ("Any" if it is not limited).
function Get-RuleAddresses([string]$Name) {
  $all = @()
  foreach ($r in @(Get-NetFirewallRule -DisplayName $Name -ErrorAction SilentlyContinue)) {
    foreach ($a in @(($r | Get-NetFirewallAddressFilter).LocalAddress)) {
      if ($a -and $all -notcontains $a) { $all += "$a" }
    }
  }
  $all
}

# A program judged by its exit code.
function Invoke-Native([string]$What, [string]$Exe, [string[]]$Arguments) {
  $saved = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $out = & $Exe @Arguments 2>&1 | ForEach-Object { "$_" } } finally { $ErrorActionPreference = $saved }
  if ($LASTEXITCODE -ne 0) { throw "$What failed (exit code $LASTEXITCODE): $($out -join ' ')" }
}

$forwarded = netsh interface portproxy show v4tov4 |
  Select-String -Pattern ('^\s*' + [regex]::Escape($Address) + '\s+' + $Port + '\s')

if ($Remove) {
  # The task first, so it cannot add back the rule removed below.
  if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $task -Confirm:$false
    "removed the task '$task'"
  }
  if ($forwarded) {
    netsh interface portproxy delete v4tov4 listenaddress=$Address listenport=$Port | Out-Null
    "stopped forwarding $Address`:$Port"
  }
  # The port's rule may allow other addresses forwarded on it: only this one goes.
  if (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue) {
    $others = @(Get-RuleAddresses $rule | Where-Object { $_ -ne $Address -and $_ -ne 'Any' })
    if ($others.Count -gt 0) {
      Set-NetFirewallRule -DisplayName $rule -LocalAddress $others
      "took $Address out of the firewall rule '$rule'; it still allows $($others -join ', ')"
    } else {
      Remove-NetFirewallRule -DisplayName $rule
      "removed the firewall rule '$rule'"
    }
  }
  # The watcher goes with the last forward that uses it.
  if (-not (Get-ScheduledTask -TaskName 'Ayonix FRS console forward (*' -ErrorAction SilentlyContinue)) {
    if (Test-Path -LiteralPath $watcher) { Remove-Item -LiteralPath $watcher -Force; "removed $watcher" }
    if ((Test-Path -LiteralPath $Root) -and -not (Get-ChildItem -LiteralPath $Root -Force)) { Remove-Item -LiteralPath $Root -Force }
  }
  return
}

# The watcher is installed from next to this script: check before changing anything.
$source = Join-Path $PSScriptRoot 'watch-port.ps1'
if (-not (Test-Path -LiteralPath $source)) { throw "watch-port.ps1 is not next to this script, in $PSScriptRoot" }

$nic = Get-NetIPAddress -AddressFamily IPv4 -IPAddress $Address -ErrorAction SilentlyContinue
if (-not $nic) { throw "this machine has no address $Address" }

$dhcp = (Get-NetIPInterface -InterfaceIndex $nic.InterfaceIndex -AddressFamily IPv4).Dhcp
if ($dhcp -eq 'Enabled') { "note: $Address comes from DHCP; reserve it, or the forward stops when it changes" }

if ($forwarded) { "$Address`:$Port is forwarded already" }
else {
  netsh interface portproxy add v4tov4 listenaddress=$Address listenport=$Port connectaddress=127.0.0.1 connectport=$Port | Out-Null
  "forwarding $Address`:$Port to 127.0.0.1:$Port (WSL takes it from there)"
}
# The forwarding is the IP Helper service's: it must run, and start at boot.
$helper = Get-Service iphlpsvc
if ($helper.StartType -ne 'Automatic') { Set-Service iphlpsvc -StartupType Automatic }
if ($helper.Status -ne 'Running') { Start-Service iphlpsvc }

# One rule for the port, allowing each address forwarded on it.
if (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue) {
  $allowed = @(Get-RuleAddresses $rule)
  if ($allowed -contains $Address -or $allowed -contains 'Any') { "the firewall rule '$rule' allows $Address already" }
  else {
    Set-NetFirewallRule -DisplayName $rule -LocalAddress (@($allowed) + $Address)
    "added $Address to the firewall rule '$rule' (TCP $Port on $((@($allowed) + $Address) -join ', '))"
  }
}
else {
  New-NetFirewallRule -DisplayName $rule -Description 'The Ayonix FRS console, served from its WSL distro.' `
    -Direction Inbound -Protocol TCP -LocalAddress $Address -LocalPort $Port -Action Allow -Profile Any | Out-Null
  "allowed TCP $Port on $Address through Windows Firewall (every network profile)"
}

# -- Keep it listening --------------------------------------------------------
New-Item -ItemType Directory -Force -Path $Root | Out-Null
# SYSTEM runs what is in this folder, so only SYSTEM and Administrators may
# change it: not what it would inherit, and not whoever made it before.
Invoke-Native "locking $Root" 'icacls.exe' @($Root, '/inheritance:r', '/grant:r', "${SYSTEM}:(OI)(CI)F", "${ADMINS}:(OI)(CI)F")
Invoke-Native "locking $Root" 'icacls.exe' @($Root, '/setowner', $ADMINS, '/T', '/C', '/Q')
# A new copy, so it takes the folder's permissions alone.
if (Test-Path -LiteralPath $watcher) { Remove-Item -LiteralPath $watcher -Force }
Copy-Item -LiteralPath $source -Destination $watcher

$system = (New-Object Security.Principal.SecurityIdentifier 'S-1-5-18').Translate([Security.Principal.NTAccount]).Value
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
  -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$watcher`" -Address $Address -Port $Port"
$atBoot = New-ScheduledTaskTrigger -AtStartup
$everyMinute = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId $system -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $task -Action $action -Trigger @($atBoot, $everyMinute) -Settings $settings `
  -Principal $principal -Force `
  -Description "Keeps the Ayonix FRS console's forward on $Address`:$Port listening: when the address is up and nothing listens on it, adds the forward back (an address that comes up after IP Helper starts gets no listener)." | Out-Null

# Now, as well: a forward that has stopped listening is put back here.
try { & $watcher -Address $Address -Port $Port } catch { Write-Warning "checking the forward failed: $_" }

Start-ScheduledTask -TaskName $task
Start-Sleep -Seconds 3
$deadline = (Get-Date).AddSeconds(30)
while ((Get-ScheduledTask -TaskName $task).State -eq 'Running' -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 2 }
$result = (Get-ScheduledTaskInfo -TaskName $task).LastTaskResult
if ($result -eq 0) { "the task '$task' checks the forward as SYSTEM, at startup and every minute" }
else { Write-Warning "the task '$task' is set up, but its first run ended with code $result (see its history in Task Scheduler)" }
"the console: https://$Address`:$Port"
