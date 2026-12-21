<#
Tests open-port.ps1 and watch-port.ps1 without changing this PC. Every command
they run that reads or changes the network, the firewall, a service or a
scheduled task is replaced here by a stand-in that keeps a pretend state. The
test looks at every command each script runs before it runs either, and stops
if one has no stand-in and is not harmless. Only the test's own folder, under
the temporary folder, is written.

Windows PowerShell 5.1 (or 7), on Windows. open-port.ps1 checks for an
administrator, so its cases run only in an elevated PowerShell.

  powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\test-port-forward.ps1
#>
$ErrorActionPreference = 'Stop'
$watchScript = Join-Path $PSScriptRoot 'watch-port.ps1'
$openScript = Join-Path $PSScriptRoot 'open-port.ps1'
$script:passed = 0
$script:failed = 0
$script:threw = $null

function Check([bool]$Ok, [string]$What) {
  if ($Ok) { $script:passed++; "ok: $What" } else { $script:failed++; "FAILED: $What" }
}

# -- The pretend PC -----------------------------------------------------------
function Reset-PC {
  $script:FakePC = @{
    Addresses   = @{ '100.112.54.44' = 'Preferred'; '127.0.0.1' = 'Preferred' }
    # WSL's own relay listens on localhost only.
    Listening   = @(@{ Address = '127.0.0.1'; Port = 9443 })
    Rules       = [ordered]@{}      # 'address/port' = 'connect address/port'
    AddFailures = 0                 # how many adds fail before one works
    BindOnAdd   = $true             # whether IP Helper opens the socket on an add
    ProbeFails  = $false
    ShowFails   = $false
    Firewall    = [ordered]@{}
    Helper      = @{ Status = 'Running'; StartType = 'Automatic' }
    Tasks       = [ordered]@{}
    Calls       = New-Object System.Collections.ArrayList
    Events      = New-Object System.Collections.ArrayList
    Acl         = New-Object System.Collections.ArrayList
  }
}
function Note([string]$Call) { [void]$FakePC.Calls.Add($Call) }
function Called([string]$Like) { @($FakePC.Calls | Where-Object { $_ -like $Like }).Count }
function Test-FakeListening([string]$Address = '100.112.54.44', [int]$Port = 9443) {
  @($FakePC.Listening | Where-Object { $_.Address -eq $Address -and $_.Port -eq $Port }).Count -gt 0
}

# -- Stand-ins ----------------------------------------------------------------
function Get-NetIPAddress {
  [CmdletBinding()] param([string]$AddressFamily, [string]$IPAddress)
  Note "Get-NetIPAddress $IPAddress"
  if ($FakePC.Addresses.Contains($IPAddress)) {
    return [pscustomobject]@{ IPAddress = $IPAddress; AddressState = $FakePC.Addresses[$IPAddress]; InterfaceIndex = 7 }
  }
  Write-Error -Category ObjectNotFound -Message "No MSFT_NetIPAddress objects found with property 'IPAddress' equal to '$IPAddress'."
}
function Get-NetIPInterface {
  [CmdletBinding()] param($InterfaceIndex, [string]$AddressFamily)
  [pscustomobject]@{ InterfaceIndex = $InterfaceIndex; Dhcp = 'Disabled' }
}
function Get-NetTCPConnection {
  [CmdletBinding()] param([string]$State, [int]$LocalPort)
  Note "Get-NetTCPConnection $LocalPort"
  if ($FakePC.ProbeFails) { Write-Error -Category InvalidOperation -Message 'The WMI provider failed.'; return }
  $found = @($FakePC.Listening | Where-Object { $_.Port -eq $LocalPort })
  if ($found.Count -eq 0) {
    Write-Error -Category ObjectNotFound -Message "No MSFT_NetTCPConnection objects found with property 'LocalPort' equal to '$LocalPort'."
    return
  }
  foreach ($l in $found) { [pscustomobject]@{ LocalAddress = $l.Address; LocalPort = $l.Port; State = 'Listen' } }
}
function netsh {
  $line = $args -join ' '
  Note "netsh $line"
  if ($line -eq 'interface portproxy show v4tov4') {
    if ($FakePC.ShowFails) { $global:LASTEXITCODE = 1; 'The IP Helper service is not running.'; return }
    $global:LASTEXITCODE = 0
    ''
    'Listen on ipv4:             Connect to ipv4:'
    ''
    'Address         Port        Address         Port'
    '--------------- ----------  --------------- ----------'
    foreach ($key in @($FakePC.Rules.Keys)) {
      $l = $key -split '/'; $c = $FakePC.Rules[$key] -split '/'
      '{0,-15} {1,-11} {2,-15} {3}' -f $l[0], $l[1], $c[0], $c[1]
    }
    ''
    return
  }
  if ($line -match '^interface portproxy delete v4tov4 listenaddress=(\S+) listenport=(\d+)$') {
    $key = "$($Matches[1])/$($Matches[2])"
    if ($FakePC.Rules.Contains($key)) {
      $FakePC.Rules.Remove($key)
      $FakePC.Listening = @($FakePC.Listening | Where-Object { "$($_.Address)/$($_.Port)" -ne $key })
      $global:LASTEXITCODE = 0
    } else { $global:LASTEXITCODE = 1; 'The system cannot find the file specified.' }
    return
  }
  if ($line -match '^interface portproxy add v4tov4 listenaddress=(\S+) listenport=(\d+) connectaddress=(\S+) connectport=(\d+)$') {
    $listen = $Matches[1]; $port = [int]$Matches[2]; $to = "$($Matches[3])/$($Matches[4])"
    if ($FakePC.AddFailures -gt 0) { $FakePC.AddFailures--; $global:LASTEXITCODE = 1; 'The requested operation failed.'; return }
    $FakePC.Rules["$listen/$port"] = $to
    # Adding a rule is when IP Helper opens its socket, if the address is up.
    if ($FakePC.BindOnAdd -and $FakePC.Addresses[$listen] -eq 'Preferred' -and -not (Test-FakeListening $listen $port)) {
      $FakePC.Listening = @($FakePC.Listening) + @(@{ Address = $listen; Port = $port })
    }
    $global:LASTEXITCODE = 0
    return
  }
  throw "the netsh stand-in was asked for something it does not know: netsh $line"
}
function eventcreate.exe {
  Note "eventcreate $($args -join ' ')"
  [void]$FakePC.Events.Add(@{ Type = $args[1]; Id = [int]$args[3]; Source = $args[7]; Message = $args[9] })
  $global:LASTEXITCODE = 0
}
function icacls.exe {
  Note "icacls $($args -join ' ')"
  [void]$FakePC.Acl.Add(($args -join ' '))
  $global:LASTEXITCODE = 0
}
function Start-Sleep { [CmdletBinding()] param([int]$Seconds, [int]$Milliseconds) Note "Start-Sleep $Seconds" }
function Get-Service {
  [CmdletBinding()] param([Parameter(Position = 0)][string]$Name)
  [pscustomobject]@{ Name = $Name; Status = $FakePC.Helper.Status; StartType = $FakePC.Helper.StartType }
}
function Set-Service {
  [CmdletBinding()] param([Parameter(Position = 0)][string]$Name, [string]$StartupType)
  Note "Set-Service $Name $StartupType"; $FakePC.Helper.StartType = $StartupType
}
function Start-Service {
  [CmdletBinding()] param([Parameter(Position = 0)][string]$Name)
  Note "Start-Service $Name"; $FakePC.Helper.Status = 'Running'
}
function Get-NetFirewallRule {
  [CmdletBinding()] param([string]$DisplayName)
  if ($FakePC.Firewall.Contains($DisplayName)) { return $FakePC.Firewall[$DisplayName] }
  Write-Error -Category ObjectNotFound -Message "No MSFT_NetFirewallRule objects found with property 'DisplayName' equal to '$DisplayName'."
}
function New-NetFirewallRule {
  [CmdletBinding()] param([string]$DisplayName, [string]$Description, [string]$Direction, [string]$Protocol,
    [string]$LocalAddress, $LocalPort, [string]$Action, [Alias('Profile')][string]$NetProfile)
  Note "New-NetFirewallRule $DisplayName"
  $FakePC.Firewall[$DisplayName] = [pscustomobject]@{ DisplayName = $DisplayName; LocalAddress = $LocalAddress; LocalPort = $LocalPort; Direction = $Direction; Action = $Action }
}
function Get-NetFirewallAddressFilter {
  [CmdletBinding()] param([Parameter(ValueFromPipeline = $true)]$AssociatedNetFirewallRule)
  process { Note 'Get-NetFirewallAddressFilter'; [pscustomobject]@{ LocalAddress = $AssociatedNetFirewallRule.LocalAddress } }
}
function Set-NetFirewallRule {
  [CmdletBinding()] param([string]$DisplayName, $LocalAddress)
  Note "Set-NetFirewallRule $DisplayName $(@($LocalAddress) -join ',')"
  $FakePC.Firewall[$DisplayName].LocalAddress = $LocalAddress
}
function Remove-NetFirewallRule {
  [CmdletBinding()] param([string]$DisplayName)
  Note "Remove-NetFirewallRule $DisplayName"; $FakePC.Firewall.Remove($DisplayName)
}
function New-ScheduledTaskAction {
  [CmdletBinding()] param([string]$Execute, [string]$Argument)
  [pscustomobject]@{ Execute = $Execute; Arguments = $Argument }
}
function New-ScheduledTaskTrigger {
  [CmdletBinding()] param([switch]$AtStartup, [switch]$Once, $At, $RepetitionInterval)
  [pscustomobject]@{ AtStartup = [bool]$AtStartup; Once = [bool]$Once; Every = $RepetitionInterval }
}
function New-ScheduledTaskSettingsSet {
  [CmdletBinding()] param($ExecutionTimeLimit, [string]$MultipleInstances, [switch]$AllowStartIfOnBatteries,
    [switch]$DontStopIfGoingOnBatteries, [switch]$StartWhenAvailable)
  [pscustomobject]@{ TimeLimit = $ExecutionTimeLimit; MultipleInstances = $MultipleInstances }
}
function New-ScheduledTaskPrincipal {
  [CmdletBinding()] param([string]$UserId, [string]$LogonType, [string]$RunLevel)
  [pscustomobject]@{ UserId = $UserId; LogonType = $LogonType; RunLevel = $RunLevel }
}
function Register-ScheduledTask {
  [CmdletBinding()] param([string]$TaskName, $Action, $Trigger, $Settings, $Principal, [switch]$Force, [string]$Description)
  Note "Register-ScheduledTask $TaskName"
  $FakePC.Tasks[$TaskName] = @{ Action = $Action; Trigger = @($Trigger); Settings = $Settings; Principal = $Principal
    Description = $Description; State = 'Ready'; Result = 267011 }
}
function Get-ScheduledTask {
  [CmdletBinding()] param([string]$TaskName)
  $names = @(@($FakePC.Tasks.Keys) | Where-Object { $_ -like $TaskName })
  if ($names.Count -eq 0) {
    Write-Error -Category ObjectNotFound -Message "No MSFT_ScheduledTask objects found with property 'TaskName' equal to '$TaskName'."
    return
  }
  foreach ($n in $names) { [pscustomobject]@{ TaskName = $n; State = $FakePC.Tasks[$n].State } }
}
function Start-ScheduledTask {
  [CmdletBinding()] param([string]$TaskName)
  Note "Start-ScheduledTask $TaskName"
  $t = $FakePC.Tasks[$TaskName]
  # What Task Scheduler would run: the -File script, with the arguments after it.
  if ($t.Action.Arguments -notmatch '-File "([^"]+)" -Address (\S+) -Port (\d+)$') { $t.Result = 2; return }
  $file = $Matches[1]; $address = $Matches[2]; $port = [int]$Matches[3]
  try { & $file -Address $address -Port $port | Out-Null; $t.Result = 0 } catch { $t.Result = 1 }
}
function Stop-ScheduledTask { [CmdletBinding()] param([string]$TaskName) Note "Stop-ScheduledTask $TaskName" }
function Unregister-ScheduledTask {
  [CmdletBinding(SupportsShouldProcess = $true)] param([string]$TaskName)
  Note "Unregister-ScheduledTask $TaskName"; $FakePC.Tasks.Remove($TaskName)
}
function Get-ScheduledTaskInfo {
  [CmdletBinding()] param([string]$TaskName)
  [pscustomobject]@{ TaskName = $TaskName; LastTaskResult = $FakePC.Tasks[$TaskName].Result; LastRunTime = Get-Date }
}

# -- Nothing real is run --------------------------------------------------------
# Harmless, or (the file commands) only ever given the test's own folder.
$harmless = @('Join-Path', 'Select-String', 'Where-Object', 'ForEach-Object', 'Out-Null', 'Write-Warning', 'Get-Date',
  'New-TimeSpan', 'New-Object', 'Test-Path', 'New-Item', 'Copy-Item', 'Remove-Item', 'Get-ChildItem')
function Assert-Contained([string]$Path) {
  $tokens = $null; $errors = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseFile($Path, [ref]$tokens, [ref]$errors)
  $leaf = Split-Path -Leaf $Path
  if ($errors.Count) { throw "$leaf does not parse: $($errors[0].Message) (line $($errors[0].Extent.StartLineNumber))" }
  $own = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true) | ForEach-Object { $_.Name })
  $names = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] }, $true) |
    ForEach-Object { $_.GetCommandName() } | Where-Object { $_ } | Sort-Object -Unique)
  foreach ($name in $names) {
    if ($own -contains $name -or $harmless -contains $name) { continue }
    $cmd = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $cmd -or "$($cmd.CommandType)" -ne 'Function') {
      throw "$leaf runs '$name', which has no stand-in here: stopping before anything runs"
    }
  }
  "ok: $leaf parses, and each of the $($names.Count) commands it runs is a stand-in, harmless or its own"
}
Reset-PC
Assert-Contained $watchScript
Assert-Contained $openScript
# Called by a name held in a variable, so not seen above: they must be stand-ins too.
foreach ($name in 'icacls.exe', 'eventcreate.exe', 'netsh') {
  if ("$((Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1).CommandType)" -ne 'Function') {
    throw "'$name' is not the stand-in here: stopping before anything runs"
  }
}

function Invoke-Watch {
  param([string]$Address = '100.112.54.44', [int]$Port = 9443, [switch]$WhatIf)
  $FakePC.Calls.Clear()
  $script:threw = $null
  try { $out = @(& $watchScript -Address $Address -Port $Port -WhatIf:$WhatIf 2>&1) } catch { $script:threw = "$_"; $out = @() }
  ($out | ForEach-Object { "$_" }) -join "`n"
}

# -- watch-port.ps1 ---------------------------------------------------------------
'-- watch-port.ps1'
$rule = '100.112.54.44/9443'

Reset-PC; $FakePC.Rules[$rule] = '127.0.0.1/9443'; $FakePC.Addresses.Remove('100.112.54.44')
$o = Invoke-Watch
Check ($o -like '*is not up*' -and (Called 'netsh*') -eq 0) 'the address not up yet: nothing is done'

Reset-PC; $FakePC.Rules[$rule] = '127.0.0.1/9443'; $FakePC.Addresses['100.112.54.44'] = 'Tentative'
$o = Invoke-Watch
Check ($o -like '*is not up*' -and (Called 'netsh*') -eq 0) 'an address still being checked (tentative) counts as not up'

Reset-PC; $FakePC.Rules[$rule] = '127.0.0.1/9443'; $FakePC.Listening += @{ Address = '100.112.54.44'; Port = 9443 }
$o = Invoke-Watch
Check ($o -eq '100.112.54.44:9443 is listening' -and (Called 'netsh*') -eq 0) 'it listens: nothing is done'

Reset-PC; $FakePC.Rules[$rule] = '127.0.0.1/9443'; $FakePC.Listening += @{ Address = '0.0.0.0'; Port = 9443 }
$o = Invoke-Watch
Check ($o -like '*is listening' -and (Called 'netsh*') -eq 0) 'something listening on every address counts'

Reset-PC
$o = Invoke-Watch
Check ($o -like '*no forward for it*' -and (Called 'netsh interface portproxy delete*') -eq 0 -and (Called 'netsh interface portproxy add*') -eq 0) 'no rule (someone removed it): left so'

Reset-PC; $FakePC.Rules['100.112.54.44/9080'] = '127.0.0.1/9080'; $FakePC.Rules['192.168.1.18/9443'] = '127.0.0.1/9443'
$o = Invoke-Watch
Check ($o -like '*no forward for it*' -and (Called 'netsh interface portproxy add*') -eq 0) 'a rule for another port or another address is not this forward'

Reset-PC; $FakePC.Rules[$rule] = '127.0.0.1/9443'
$o = Invoke-Watch -WhatIf
Check ((Called 'netsh interface portproxy delete*') -eq 0 -and (Called 'netsh interface portproxy add*') -eq 0 -and $FakePC.Events.Count -eq 0 -and $FakePC.Rules.Contains($rule)) '-WhatIf: finds the dead forward, changes and logs nothing'

Reset-PC; $FakePC.Rules[$rule] = '127.0.0.1/9443'
$o = Invoke-Watch
$changes = @($FakePC.Calls | Where-Object { $_ -like 'netsh interface portproxy *' -and $_ -notlike '*show*' })
Check ($changes.Count -eq 2 -and $changes[0] -eq 'netsh interface portproxy delete v4tov4 listenaddress=100.112.54.44 listenport=9443' -and
  $changes[1] -eq 'netsh interface portproxy add v4tov4 listenaddress=100.112.54.44 listenport=9443 connectaddress=127.0.0.1 connectport=9443') 'nothing listens on it: the rule is taken out and added back as it was'
Check (Test-FakeListening) 'and the forward listens again'
Check ($FakePC.Events.Count -eq 1 -and $FakePC.Events[0].Type -eq 'WARNING' -and $FakePC.Events[0].Id -eq 100 -and $FakePC.Events[0].Source -eq 'Ayonix FRS console forward') 'the event log says so (warning 100)'
Check ($o -like '*listens now*' -and -not $threw) 'and so does its output'

Reset-PC; $FakePC.Rules[$rule] = '127.0.0.1/8443'
$o = Invoke-Watch
Check ($FakePC.Rules[$rule] -eq '127.0.0.1/8443') 'a forward to another place is added back to that place'

Reset-PC; $FakePC.Rules[$rule] = '127.0.0.1/9443'; $FakePC.AddFailures = 2
$o = Invoke-Watch
Check ((Called 'netsh interface portproxy add*') -eq 3 -and (Test-FakeListening) -and -not $threw) 'adding fails twice: the third try works'

Reset-PC; $FakePC.Rules[$rule] = '127.0.0.1/9443'; $FakePC.AddFailures = 5
$o = Invoke-Watch
Check ((Called 'netsh interface portproxy add*') -eq 3 -and $threw -like '*failed three times*' -and $FakePC.Events[-1].Type -eq 'ERROR' -and $FakePC.Events[-1].Id -eq 101) 'adding fails three times: it stops with an error, and logs error 101'

Reset-PC; $FakePC.Rules[$rule] = '127.0.0.1/9443'; $FakePC.BindOnAdd = $false
$o = Invoke-Watch
Check ($o -like '*still does not listen*' -and $FakePC.Events[-1].Type -eq 'ERROR' -and $FakePC.Events[-1].Id -eq 102 -and $FakePC.Rules.Contains($rule)) 'added back but still not listening: error 102, the rule is kept for the next try'

Reset-PC; $FakePC.Rules[$rule] = '127.0.0.1/9443'; $FakePC.ProbeFails = $true
$o = Invoke-Watch
Check ($threw -like '*could not list the listening sockets*' -and (Called 'netsh*') -eq 0) 'it cannot tell whether it listens: it stops before touching the rule'

Reset-PC; $FakePC.Rules[$rule] = '127.0.0.1/9443'; $FakePC.ShowFails = $true
$o = Invoke-Watch
Check ($threw -like '*netsh could not list*' -and (Called 'netsh interface portproxy delete*') -eq 0) 'netsh cannot list the forwards: nothing is changed'

$refused = $false
try { & $watchScript -Address '1.2.3.4 -Command x' | Out-Null } catch { $refused = $true }
Check $refused 'an address that is not an IPv4 address is refused'

# -- open-port.ps1 ----------------------------------------------------------------
'-- open-port.ps1'
$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  'skipped: open-port.ps1 checks for an administrator; run this in an elevated PowerShell to test it'
} else {
  $root = Join-Path ([IO.Path]::GetTempPath()) ('ayonix-forward-test-' + [guid]::NewGuid().ToString('N'))
  $task = 'Ayonix FRS console forward (100.112.54.44, TCP 9443)'
  $firewall = 'Ayonix FRS console (TCP 9443)'
  $system = (New-Object Security.Principal.SecurityIdentifier 'S-1-5-18').Translate([Security.Principal.NTAccount]).Value
  function Invoke-Open([hashtable]$Arguments, [string]$Script = $openScript) {
    $FakePC.Calls.Clear()
    $script:threw = $null
    # Always the test's own folder.
    $Arguments.Root = $root
    try { $out = @(& $Script @Arguments 2>&1 3>&1) } catch { $script:threw = "$_"; $out = @() }
    ($out | ForEach-Object { "$_" }) -join "`n"
  }
  try {
    Reset-PC
    $o = Invoke-Open @{ Address = '100.112.54.44' }
    Check (-not $threw) "a first run completes$(if ($threw) { ": $threw" })"
    Check ($FakePC.Rules[$rule] -eq '127.0.0.1/9443') 'it forwards the address to localhost'
    Check ($FakePC.Firewall.Contains($firewall) -and $FakePC.Firewall[$firewall].LocalAddress -eq '100.112.54.44') 'and allows the port on that address through the firewall'
    $installed = Join-Path $root 'watch-port.ps1'
    Check ((Test-Path -LiteralPath $installed) -and (Get-Content -Raw $installed) -eq (Get-Content -Raw $watchScript)) 'it installs watch-port.ps1 into its folder'
    $acl = $FakePC.Acl -join ' | '
    Check ($acl -like "*$root /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F*" -and $acl -like "*$root /setowner *S-1-5-32-544 /T /C /Q*") 'it locks that folder to SYSTEM and Administrators, and makes Administrators its owner'
    $t = $FakePC.Tasks[$task]
    Check ($null -ne $t) "it registers the task '$task'"
    Check ($t.Principal.UserId -eq $system -and $t.Principal.LogonType -eq 'ServiceAccount') 'which runs as SYSTEM'
    Check (@($t.Trigger | Where-Object { $_.AtStartup }).Count -eq 1 -and @($t.Trigger | Where-Object { $_.Once -and $_.Every -eq (New-TimeSpan -Minutes 1) }).Count -eq 1) 'at startup, and every minute'
    Check ($t.Action.Execute -like '*\System32\WindowsPowerShell\v1.0\powershell.exe' -and $t.Action.Arguments -like "*-File `"$installed`" -Address 100.112.54.44 -Port 9443") 'running the installed watch-port.ps1 for this address and port'
    Check ($t.Settings.MultipleInstances -eq 'IgnoreNew') 'one run at a time'
    Check ($t.Result -eq 0 -and $o -like '*checks the forward as SYSTEM*') 'its first run, with those arguments, works'
    Check ($o -like '*100.112.54.44:9443 is listening*' -and $o -like '*the console: https://100.112.54.44:9443*') 'it reports the forward listening, and the console address'

    # After a restart: the rule is there, nothing listens on it.
    Reset-PC; $FakePC.Rules[$rule] = '127.0.0.1/9443'; $FakePC.Firewall[$firewall] = [pscustomobject]@{ LocalAddress = '100.112.54.44' }
    $o = Invoke-Open @{ Address = '100.112.54.44' }
    Check ($o -like '*forwarded already*' -and $o -like '*listens now*' -and (Test-FakeListening)) 'run again where the forward stopped listening: it is put back at once'
    Check ((Called 'New-NetFirewallRule*') -eq 0 -and (Called 'Set-Service*') -eq 0 -and (Called 'Start-Service*') -eq 0) 'the firewall rule and IP Helper are left as they were'

    $o = Invoke-Open @{ Address = '100.112.54.44'; Remove = $true }
    $calls = @($FakePC.Calls)
    $unregister = [array]::IndexOf($calls, "Unregister-ScheduledTask $task")
    $delete = [array]::IndexOf($calls, 'netsh interface portproxy delete v4tov4 listenaddress=100.112.54.44 listenport=9443')
    Check ($unregister -ge 0 -and $delete -gt $unregister) '-Remove: the task goes before the forward (so it cannot add it back)'
    Check (-not $FakePC.Rules.Contains($rule) -and -not $FakePC.Firewall.Contains($firewall) -and $FakePC.Tasks.Count -eq 0) 'the forward, the firewall rule and the task are gone'
    Check (-not (Test-Path -LiteralPath $root)) 'and the watcher and its folder, which no other forward uses'

    Reset-PC
    $o = Invoke-Open @{ Address = '100.112.54.44' }
    $FakePC.Tasks['Ayonix FRS console forward (192.168.1.18, TCP 9443)'] = @{ State = 'Ready'; Result = 0 }
    $o = Invoke-Open @{ Address = '100.112.54.44'; Remove = $true }
    Check (Test-Path -LiteralPath (Join-Path $root 'watch-port.ps1')) '-Remove keeps the watcher while another forward uses it'
    Remove-Item -LiteralPath $root -Recurse -Force

    # Two addresses on one port (a LAN and a Tailscale address): a forward and
    # a task each, and the port's one firewall rule allowing both.
    Reset-PC; $FakePC.Addresses['192.168.1.18'] = 'Preferred'
    $lan = 'Ayonix FRS console forward (192.168.1.18, TCP 9443)'
    $o = Invoke-Open @{ Address = '100.112.54.44' }
    $o = Invoke-Open @{ Address = '192.168.1.18' }
    $allowed = @($FakePC.Firewall[$firewall].LocalAddress)
    Check (-not $threw -and $FakePC.Rules['192.168.1.18/9443'] -eq '127.0.0.1/9443' -and $FakePC.Rules[$rule] -eq '127.0.0.1/9443') 'a second address: both are forwarded'
    Check ($allowed.Count -eq 2 -and $allowed -contains '100.112.54.44' -and $allowed -contains '192.168.1.18' -and $o -like '*added 192.168.1.18 to the firewall rule*') 'and the port''s firewall rule allows both'
    Check ((Called 'New-NetFirewallRule*') -eq 0 -and $FakePC.Tasks.Contains($task) -and $FakePC.Tasks.Contains($lan)) 'with no second rule, and a task for each'
    $o = Invoke-Open @{ Address = '192.168.1.18' }
    Check ($o -like '*allows 192.168.1.18 already*' -and (Called 'Set-NetFirewallRule*') -eq 0) 'run again: the rule is left as it is'
    $o = Invoke-Open @{ Address = '192.168.1.18'; Remove = $true }
    Check (-not $FakePC.Rules.Contains('192.168.1.18/9443') -and -not $FakePC.Tasks.Contains($lan)) '-Remove for one of them: its forward and task go'
    Check (((@($FakePC.Firewall[$firewall].LocalAddress)) -join ',') -eq '100.112.54.44' -and $FakePC.Rules.Contains($rule) -and $FakePC.Tasks.Contains($task)) 'the other keeps its forward, its task, and the rule, for it alone'
    $o = Invoke-Open @{ Address = '100.112.54.44'; Remove = $true }
    Check (-not $FakePC.Firewall.Contains($firewall) -and $FakePC.Tasks.Count -eq 0 -and $FakePC.Rules.Count -eq 0) 'and -Remove for the last one removes the rule too'
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue

    Reset-PC; $FakePC.Rules[$rule] = '127.0.0.1/9443'; $FakePC.Addresses.Remove('100.112.54.44')
    $o = Invoke-Open @{ Address = '100.112.54.44'; Remove = $true }
    Check (-not $threw -and -not $FakePC.Rules.Contains($rule)) '-Remove works when the address is no longer on the PC'

    Reset-PC; $FakePC.Addresses.Remove('100.112.54.44')
    $o = Invoke-Open @{ Address = '100.112.54.44' }
    Check ($threw -like '*has no address 100.112.54.44*' -and $FakePC.Tasks.Count -eq 0 -and $FakePC.Rules.Count -eq 0) 'an address the PC does not have: refused, nothing set up'

    Reset-PC; $FakePC.Helper = @{ Status = 'Stopped'; StartType = 'Manual' }
    $o = Invoke-Open @{ Address = '100.112.54.44' }
    Check ($FakePC.Helper.StartType -eq 'Automatic' -and $FakePC.Helper.Status -eq 'Running') 'IP Helper is set to start at boot, and started'
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue

    $lonely = Join-Path ([IO.Path]::GetTempPath()) ('ayonix-forward-lonely-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $lonely | Out-Null
    Copy-Item -LiteralPath $openScript -Destination $lonely
    Reset-PC
    $o = Invoke-Open @{ Address = '100.112.54.44' } (Join-Path $lonely 'open-port.ps1')
    Check ($threw -like '*watch-port.ps1 is not next to this script*' -and $FakePC.Tasks.Count -eq 0 -and $FakePC.Rules.Count -eq 0 -and $FakePC.Firewall.Count -eq 0) 'without watch-port.ps1 next to it: refused before anything is changed'
    Remove-Item -LiteralPath $lonely -Recurse -Force
  } finally {
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
  }
}

"$script:passed passed, $script:failed failed"
if ($script:failed -gt 0) { exit 1 }
