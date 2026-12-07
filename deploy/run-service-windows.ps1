# Copyright 2026 Michael Liang
# SPDX-License-Identifier: Apache-2.0
<#
.SYNOPSIS
Runs the Sigil Factory service in the foreground. Started by the "Sigil Factory"
scheduled task; can also be run by hand.

.PARAMETER ConfigDir
The folder holding factory.env, master.key and the logs folder.
#>
[CmdletBinding()]
param(
  [string]$ConfigDir = (Join-Path $env:ProgramData 'Sigil Factory')
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'settings-windows.ps1')
Import-FactorySettings -ConfigDir $ConfigDir

$logDir = Join-Path $ConfigDir 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'service.log'
# Keep one earlier log once the current one passes 20 MB.
if ((Test-Path $log) -and (Get-Item $log).Length -gt 20MB) {
  Move-Item -Force $log (Join-Path $logDir 'service.previous.log')
}

$env:NODE_ENV = 'production'
$entry = Join-Path (Split-Path -Parent $PSScriptRoot) 'apps\server\dist\index.js'
# cmd appends plain UTF-8 lines; PowerShell's own redirection would re-encode them. The
# paths go through the environment so that their spaces need no quoting here.
$env:SIGIL_FACTORY_RUN_NODE = (Get-Command node.exe).Source
$env:SIGIL_FACTORY_RUN_ENTRY = $entry
$env:SIGIL_FACTORY_RUN_LOG = $log
& cmd.exe /d /s /c --% ""%SIGIL_FACTORY_RUN_NODE%" "%SIGIL_FACTORY_RUN_ENTRY%" >> "%SIGIL_FACTORY_RUN_LOG%" 2>&1"
exit $LASTEXITCODE
