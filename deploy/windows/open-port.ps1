<#
Opens the Ayonix FRS console, served from a WSL distro, to the network.

WSL hands the distro's ports to this machine's localhost only. This forwards
ADDRESS:PORT (this machine's own network address) to the same port on
localhost, and allows that one port through Windows Firewall. Nothing else
in the distro (the database, the engine, Studio) is opened.

Run in PowerShell as an administrator. Safe to run again.

  powershell -ExecutionPolicy Bypass -File deploy\windows\open-port.ps1 -Address 192.168.3.10 [-Port 9443]
  powershell -ExecutionPolicy Bypass -File deploy\windows\open-port.ps1 -Address 192.168.3.10 [-Port 9443] -Remove

Forward from the address itself, not 0.0.0.0: a listener on every address
would also take localhost:PORT, where WSL's own forwarding has to listen.
If the address comes from DHCP, give the machine a reservation: the console's
certificate and links name this address.
#>
param(
  [Parameter(Mandatory = $true)][string]$Address,
  [ValidateRange(1, 65535)][int]$Port = 9443,
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$rule = "Ayonix FRS console (TCP $Port)"

$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'run this in PowerShell as an administrator'
}
$nic = Get-NetIPAddress -AddressFamily IPv4 -IPAddress $Address -ErrorAction SilentlyContinue
if (-not $nic) { throw "this machine has no address $Address" }

$forwarded = netsh interface portproxy show v4tov4 |
  Select-String -Pattern ('^\s*' + [regex]::Escape($Address) + '\s+' + $Port + '\s')

if ($Remove) {
  if ($forwarded) {
    netsh interface portproxy delete v4tov4 listenaddress=$Address listenport=$Port | Out-Null
    "stopped forwarding $Address`:$Port"
  }
  if (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue) {
    Remove-NetFirewallRule -DisplayName $rule
    "removed the firewall rule '$rule'"
  }
  return
}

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

if (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue) { "the firewall rule '$rule' exists already" }
else {
  New-NetFirewallRule -DisplayName $rule -Description 'The Ayonix FRS console, served from its WSL distro.' `
    -Direction Inbound -Protocol TCP -LocalAddress $Address -LocalPort $Port -Action Allow -Profile Any | Out-Null
  "allowed TCP $Port on $Address through Windows Firewall (every network profile)"
}
"the console: https://$Address`:$Port"
