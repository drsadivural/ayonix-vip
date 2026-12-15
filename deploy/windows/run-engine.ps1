<#
Runs the Ayonix FRS engine service (inference-server/app) in the foreground.
The scheduled task "Ayonix FRS engine" starts this; engine.ps1 installs it as
<engine folder>\run-engine.ps1 next to engine.env, which holds the settings
(and the API key, so only SYSTEM and administrators can read it).
Output goes to logs\engine.log in the same folder.
#>
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
Set-Location $root

foreach ($line in Get-Content (Join-Path $root 'engine.env')) {
  if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') {
    [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process')
  }
}
$port = if ($env:AYONIX_ENGINE_PORT) { $env:AYONIX_ENGINE_PORT } else { '8100' }

$logs = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$log = Join-Path $logs 'engine.log'
# Keep one previous log; start a new one past 20 MB.
if ((Test-Path $log) -and (Get-Item $log).Length -gt 20MB) { Move-Item -Force $log "$log.1" }

$python = Join-Path $root 'venv\Scripts\python.exe'
"$(Get-Date -Format 's') starting the engine on port $port" | Out-File -Append -Encoding utf8 $log
# Through cmd so the engine's own output (both streams) is appended to the
# log byte for byte, whatever PowerShell would do with it.
& cmd.exe /d /c "`"$python`" -m uvicorn app.main:app --host 0.0.0.0 --port $port --workers 1 >> `"$log`" 2>&1"
"$(Get-Date -Format 's') the engine exited ($LASTEXITCODE)" | Out-File -Append -Encoding utf8 $log
exit $LASTEXITCODE
