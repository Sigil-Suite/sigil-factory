# Copyright 2026 Michael Liang
# SPDX-License-Identifier: Apache-2.0
# Shared by the Windows service and admin command: loads factory.env into the
# environment of the current process.

function Import-FactorySettings {
  param([Parameter(Mandatory = $true)][string]$ConfigDir)

  $envFile = Join-Path $ConfigDir 'factory.env'
  if (-not (Test-Path $envFile)) {
    throw "Sigil Factory is not configured: $envFile does not exist. Run deploy\install-windows.ps1 first."
  }
  foreach ($line in Get-Content $envFile) {
    $text = $line.Trim()
    if ($text -eq '' -or $text.StartsWith('#')) { continue }
    $at = $text.IndexOf('=')
    if ($at -lt 1) { continue }
    [Environment]::SetEnvironmentVariable($text.Substring(0, $at), $text.Substring($at + 1), 'Process')
  }
}
