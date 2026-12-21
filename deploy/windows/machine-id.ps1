<#
Tells the Ayonix FRS server in WSL which PC it runs on, for its licence.

A licence is made for one machine (its "machine code", on the console's
License page). Inside WSL the server sees a virtual machine that WSL makes
anew each time it starts, so Windows says which PC this is: the firmware's
system UUID, the board's and the PC's serial numbers, the TPM's endorsement
key, the disks' serial numbers, the network cards' own addresses, the
Windows installation's ID and the CPU's model. The server keeps only hashes
of them (inference-server/app/licence.py); this writes them where the
server's engine reads them, in the distro at /var/lib/ayonix/host/machine.json.

The scheduled task "Ayonix FRS (WSL)" (keep-running.ps1) runs this each time
it starts the distro: at boot, and whenever the distro had stopped. The same
values are read by the engine itself when it runs on Windows natively
(inference-server/app/licence.py, WINDOWS_PS): keep the two alike.

Run in PowerShell as an administrator (the TPM answers administrators only):

  powershell -ExecutionPolicy Bypass -File machine-id.ps1 [-Distro AyonixFRS]
  powershell -ExecutionPolicy Bypass -File machine-id.ps1 -Print    (what it found: kinds only)
#>
param(
  [string]$Distro = 'AyonixFRS',
  [switch]$Print
)
$ErrorActionPreference = 'SilentlyContinue'

$o = [ordered]@{ v = 1 }
$o.uuid = (Get-CimInstance Win32_ComputerSystemProduct).UUID
$o.board = (Get-CimInstance Win32_BaseBoard).SerialNumber
$o.serial = (Get-CimInstance Win32_BIOS).SerialNumber
$o.disk = @(Get-CimInstance Win32_DiskDrive | Where-Object { $_.InterfaceType -ne 'USB' -and $_.MediaType -notmatch 'Removable|External' } | ForEach-Object { $_.SerialNumber })
$o.nic = @(Get-NetAdapter -Physical | Where-Object { $_.PnPDeviceID -notmatch '^USB' } | ForEach-Object { if ($_.PermanentAddress) { $_.PermanentAddress } else { $_.MacAddress } })
$o.os = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Cryptography').MachineGuid
$o.cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1).Name
try { $o.tpm = (Get-TpmEndorsementKeyInfo -HashAlgorithm Sha256).PublicKeyHash } catch {}
$o.at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')

# Which kinds were found, never the values (they name this PC's hardware).
$found = @($o.Keys | Where-Object { $_ -notin @('v', 'at') -and $o[$_] -and (@($o[$_]) -join '').Trim() })
if ($Print) {
  "found: $($found -join ', ')"
  if ($found -notcontains 'tpm') { "no TPM key: run as an administrator, on a PC with a TPM" }
  return
}

$ErrorActionPreference = 'Stop'
$wsl = Join-Path $env:SystemRoot 'System32\wsl.exe'
$json = $o | ConvertTo-Json -Compress
# Written whole, then put in place: the engine never reads half a file.
$script = 'mkdir -p /var/lib/ayonix/host && cat > /var/lib/ayonix/host/machine.json.new && chmod 644 /var/lib/ayonix/host/machine.json.new && mv /var/lib/ayonix/host/machine.json.new /var/lib/ayonix/host/machine.json'
$json | & $wsl -d $Distro -u root --exec /bin/sh -c $script
if ($LASTEXITCODE -ne 0) { throw "could not write this PC's identity into the distro '$Distro' (exit code $LASTEXITCODE)" }
"told '$Distro' which PC this is ($($found -join ', '))"
