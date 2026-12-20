<#
Keeps the console's port forward listening. open-port.ps1 installs this as
<folder>\watch-port.ps1, and a scheduled task runs it as SYSTEM at startup
and every minute after.

Windows' IP Helper service runs the forward (netsh interface portproxy). It
opens the forward's listening socket when the service starts, or when the
rule is added. If the forward's address is not on the PC at that moment, no
socket is opened and nothing tries again. After a restart that is what
happens to an address that comes up late, such as Tailscale's: its service
starts with IP Helper, and its address appears a few seconds later. The rule
is still there and the firewall still allows the port, so everything looks
right, but nothing on the network reaches the console.

So each run: when the address is up, the rule is there and nothing listens
on ADDRESS:PORT, it takes the rule out and adds it back as it was, and IP
Helper opens the socket. Otherwise it does nothing: not while the address is
down (the next run looks again), not when the rule is gone (someone removed
it), not when something already listens on the port. It never restarts IP
Helper: Tailscale's service depends on it, so a restart takes Tailscale down
too (and its connections with it) and starts the same race again.

  powershell -ExecutionPolicy Bypass -File watch-port.ps1 -Address 100.112.54.44 [-Port 9443] [-WhatIf]

-WhatIf says what it finds and what it would do, and changes nothing. When it
adds a rule back it says so in the Application event log, as "Ayonix FRS
console forward".
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [Parameter(Mandatory = $true)][ValidatePattern('^\d{1,3}(\.\d{1,3}){3}$')][string]$Address,
  [ValidateRange(1, 65535)][int]$Port = 9443
)
$ErrorActionPreference = 'Stop'
$source = 'Ayonix FRS console forward'
$where = "$Address`:$Port"

# The forward's rule as netsh lists it (listen address and port, then where
# it goes), or nothing when there is none.
function Get-Forward {
  $rows = netsh interface portproxy show v4tov4
  if ($LASTEXITCODE -ne 0) { throw "netsh could not list the forwards (exit code $LASTEXITCODE)" }
  $pattern = '^\s*' + [regex]::Escape($Address) + '\s+' + $Port + '\s+(\S+)\s+(\d+)\s*$'
  foreach ($row in $rows) {
    if ("$row" -match $pattern) { return @{ ConnectAddress = $Matches[1]; ConnectPort = [int]$Matches[2] } }
  }
  return $null
}

# Whether anything listens on the port, at the address or at every address.
function Test-Listening {
  $err = $null
  $found = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue -ErrorVariable err)
  # Finding none is reported as an error too (ObjectNotFound); any other error
  # means it cannot tell, and then it must not touch the rule.
  $failed = @($err | Where-Object { "$($_.CategoryInfo.Category)" -ne 'ObjectNotFound' })
  if ($failed.Count -gt 0) { throw "could not list the listening sockets: $($failed[0])" }
  $mine = @($found | Where-Object { @($Address, '0.0.0.0', '::') -contains "$($_.LocalAddress)" })
  return ($mine.Count -gt 0)
}

# A line in the Application event log. eventcreate adds the source the first
# time; a line that cannot be written is no reason to stop.
function Write-Note([string]$Type, [int]$Id, [string]$Message) {
  try { eventcreate.exe /T $Type /ID $Id /L APPLICATION /SO $source /D $Message 2>&1 | Out-Null } catch { }
}

$ip = @(Get-NetIPAddress -AddressFamily IPv4 -IPAddress $Address -ErrorAction SilentlyContinue |
  Where-Object { "$($_.AddressState)" -eq 'Preferred' })
if ($ip.Count -eq 0) {
  "$Address is not up on this PC: nothing to do until it is"
  return
}
if (Test-Listening) {
  "$where is listening"
  return
}
$forward = Get-Forward
if (-not $forward) {
  "nothing listens on $where, but there is no forward for it (it was removed): leaving it so"
  return
}
$to = "$($forward.ConnectAddress):$($forward.ConnectPort)"
if (-not $PSCmdlet.ShouldProcess("the forward $where -> $to", 'remove it and add it back (nothing listens on it)')) { return }

# Out and back in: adding the rule is what makes IP Helper open its socket.
netsh interface portproxy delete v4tov4 listenaddress=$Address listenport=$Port | Out-Null
$added = $false
for ($try = 1; $try -le 3 -and -not $added; $try++) {
  netsh interface portproxy add v4tov4 listenaddress=$Address listenport=$Port connectaddress=$($forward.ConnectAddress) connectport=$($forward.ConnectPort) | Out-Null
  if ($LASTEXITCODE -eq 0) { $added = $true } else { Start-Sleep -Seconds 1 }
}
if (-not $added) {
  $message = "Nothing listened on $where, the console's forward to $to. It was removed to be added back, and adding it failed three times: run open-port.ps1 again."
  Write-Note 'ERROR' 101 $message
  throw $message
}
Start-Sleep -Seconds 2
if (Test-Listening) {
  $message = "Nothing listened on $where, the console's forward to ${to}: it was added back, and it listens now."
  Write-Note 'WARNING' 100 $message
} else {
  $message = "Nothing listened on $where, the console's forward to ${to}: it was added back, and it still does not listen. The next run tries again."
  Write-Note 'ERROR' 102 $message
}
$message
