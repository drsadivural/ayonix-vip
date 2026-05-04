param(
    [Parameter(Mandatory=$true)] [string] $Version,
    [Parameter(Mandatory=$true)] [string] $Commit,
    [Parameter(Mandatory=$true)] [string] $Timestamp,
    [string] $BuildMode = 'release'
)

$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..')
$versionParts = @($Version.Split('.') + @('0','0','0','0'))[0..3]
$fileVersion = ($versionParts | ForEach-Object { [int]$_ }) -join '.'

@"
"""Auto-generated Windows build identity. Do not edit packaged artifacts."""
APP_VERSION = "$Version"
GIT_COMMIT = "$Commit"
BUILD_TIMESTAMP = "$Timestamp"
BUILD_MODE = "$BuildMode"
INSTALLER_VERSION = "$Version"
BUILD_SCHEMA = "ayonix-build-identity-v1"
from _build_info_runtime import *  # noqa: F401,F403
"@ | Set-Content -Path (Join-Path $root 'build_info.py') -Encoding UTF8

function Write-VersionResource($Path, $Description, $InternalName, $OriginalName) {
@"
VSVersionInfo(
  ffi=FixedFileInfo(filevers=($($fileVersion.Replace('.', ','))), prodvers=($($fileVersion.Replace('.', ','))), mask=0x3f, flags=0x0, OS=0x40004, fileType=0x1, subtype=0x0, date=(0, 0)),
  kids=[StringFileInfo([StringTable('040904B0', [
    StringStruct('CompanyName', 'Ayonix Corporation'),
    StringStruct('FileDescription', '$Description'),
    StringStruct('FileVersion', '$Version'),
    StringStruct('InternalName', '$InternalName'),
    StringStruct('OriginalFilename', '$OriginalName'),
    StringStruct('ProductName', 'Ayonix Camera Gateway'),
    StringStruct('ProductVersion', '$Version'),
    StringStruct('Comments', 'commit=$Commit timestamp=$Timestamp mode=$BuildMode installer=$Version')
  ])]), VarFileInfo([VarStruct('Translation', [1033, 1200])])]
)
"@ | Set-Content -Path $Path -Encoding UTF8
}

$out = Join-Path $root 'build/version-info'
New-Item -ItemType Directory -Force -Path $out | Out-Null
Write-VersionResource (Join-Path $out 'service-version.txt') 'Ayonix Gateway Service' 'AyonixGatewayService' 'AyonixGatewayService.exe'
Write-VersionResource (Join-Path $out 'tray-version.txt') 'Ayonix Gateway Tray' 'AyonixGatewayTray' 'AyonixGatewayTray.exe'