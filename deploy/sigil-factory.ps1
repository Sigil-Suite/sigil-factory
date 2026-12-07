# Copyright 2026 Michael Liang
# SPDX-License-Identifier: Apache-2.0
<#
.SYNOPSIS
The Sigil Factory admin command for Windows. Uses the service's own settings, so it
reads the same data folder and master key as the running service. Run it as the user
the service runs as; only that user and administrators can read the master key.

    sigil-factory.cmd status
    sigil-factory.cmd set-credential azure-devops-pat
    sigil-factory.cmd help
#>
param(
  [string]$ConfigDir = (Join-Path $env:ProgramData 'Sigil Factory'),
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'settings-windows.ps1')
Import-FactorySettings -ConfigDir $ConfigDir

$cli = Join-Path (Split-Path -Parent $PSScriptRoot) 'apps\server\dist\cli.js'
if (-not (Test-Path $cli)) {
  throw "Sigil Factory is not built at $cli. Run deploy\install-windows.ps1 first."
}
& node.exe $cli @Rest
exit $LASTEXITCODE
