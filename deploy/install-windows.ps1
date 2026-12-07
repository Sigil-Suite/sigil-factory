# Copyright 2026 Michael Liang
# SPDX-License-Identifier: Apache-2.0
<#
.SYNOPSIS
Installs or upgrades Sigil Factory on Windows as a service that starts with the machine.

.DESCRIPTION
Run it from a checkout of the repository, in PowerShell opened as administrator:

    powershell -ExecutionPolicy Bypass -File deploy\install-windows.ps1

It makes the package from the checkout (scripts\package.mjs) and installs that. Or give it
a package made on Windows with -Package, as a .tar.gz or its unpacked folder, or run it
from inside an unpacked package. It is safe to run again: it never overwrites the settings
file, the master key, the data folder or the work folder; it only adds a setting the settings
file lacks.

An upgrade of a running service drains it before the stop: the installed admin command
(sigil-factory.cmd drain) holds the queue and waits for the running jobs to finish, for up
to -DrainMinutes (30 by default, 1 to 240). At that deadline the service cancels what is
still running, and the upgrade goes on. -NoDrain skips the wait.

Node.js 24 or later and Git for Windows must already be installed. The service is a
scheduled task named "Sigil Factory" that starts at boot and runs as the user who ran
this script, whether or not they are signed in. Agents therefore run as that user.

What it sets up
    C:\Program Files\Sigil Factory            the package: the built application (replaced on every run)
    C:\ProgramData\Sigil Factory\factory.env  non-secret settings (kept)
    C:\ProgramData\Sigil Factory\master.key   the master key (created once, kept)
    C:\ProgramData\Sigil Factory\data         the data folder (kept)
    C:\ProgramData\Sigil Factory\work         the work folder: repo clones and job workspaces (kept)
    C:\ProgramData\Sigil Factory\logs         the service log
    "Sigil Factory" scheduled task            the service
    C:\Program Files\Sigil Factory\sigil-factory.cmd   the admin command

No credential is ever written by this script. The service listens on 127.0.0.1 only;
this script does not set up HTTPS.

.PARAMETER InstallDir
Where the built application goes.

.PARAMETER ConfigDir
Where the settings file, master key, logs and (by default) the data and work folders go.

.PARAMETER DataDir
Where the database, with the credentials sealed in it, goes. Defaults to a folder in ConfigDir.

.PARAMETER WorkDir
Where the cloned repos and job workspaces go, which is where the agents work. It must be
outside the data folder and must not hold it or the master key. Defaults to a folder in
ConfigDir.

.PARAMETER Package
A package to install instead of making one from the checkout: a .tar.gz holding the folder
sigil-factory, or that folder unpacked. It must have been made on Windows.

.PARAMETER SkipService
Copy the package and write settings, but do not register or start the scheduled task. Does
not need administrator rights when the folders are ones you can write to.

.PARAMETER DrainMinutes
On an upgrade of a running service, how long to let the running jobs finish before the stop,
from 1 to 240 minutes. At the end the service cancels what is still running.

.PARAMETER NoDrain
On an upgrade, stop the service at once, cancelling the running jobs, without draining it.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:ProgramFiles 'Sigil Factory'),
  [string]$ConfigDir = (Join-Path $env:ProgramData 'Sigil Factory'),
  [string]$DataDir = '',
  [string]$WorkDir = '',
  [string]$Package = '',
  [switch]$SkipService,
  [ValidateRange(1, 240)][int]$DrainMinutes = 30,
  [switch]$NoDrain
)

$ErrorActionPreference = 'Stop'
$TaskName = 'Sigil Factory'
$MinNodeMajor = 24
$PackageInfo = 'sigil-factory-package.json'
if (-not $DataDir) { $DataDir = Join-Path $ConfigDir 'data' }
if (-not $WorkDir) { $WorkDir = Join-Path $ConfigDir 'work' }

function Say([string]$Text) { Write-Host ''; Write-Host "== $Text" }

function Invoke-Checked([string]$What, [scriptblock]$Command) {
  & $Command
  if ($LASTEXITCODE -ne 0) { throw "$What failed with exit code $LASTEXITCODE." }
}

# The node.exe processes of the installed server, which stopping the scheduled task leaves running.
function Get-FactoryServer([string]$Entry) {
  Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($Entry) }
}

# Stops the service before its code is replaced, and says whether it was installed. A running
# server is drained first, unless -NoDrain was given: the installed admin command holds the
# queue and waits for the running jobs, up to -DrainMinutes, and the service cancels what is
# still running at that deadline. A drain that does not end with every job finished (the
# deadline, or an admin command too old to drain) is no reason to stop the upgrade: the stop
# follows, and cancels what is left. A fresh install has nothing to stop.
function Stop-FactoryForUpgrade([string]$Entry, [string]$AdminCommand) {
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if (-not $NoDrain -and @(Get-FactoryServer $Entry).Count -gt 0 -and (Test-Path $AdminCommand)) {
    Say "Draining: letting running jobs finish, for up to $DrainMinutes minutes"
    & $AdminCommand drain --deadline $DrainMinutes --reason 'Upgrade by deploy\install-windows.ps1' | Out-Host
    if ($LASTEXITCODE -ne 0) {
      Write-Host 'The drain did not end with every job finished (see above). The upgrade goes on; the stop cancels whatever is still running.'
    }
  }
  if ($task) { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue }
  # Stopping the task ends its PowerShell host; end the server it started as well.
  Get-FactoryServer $Entry | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  return [bool]$task
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$isAdmin = (New-Object Security.Principal.WindowsPrincipal $identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $SkipService -and -not $isAdmin) {
  throw 'Run this script in PowerShell opened as administrator (or pass -SkipService to only copy the package).'
}

$SourceDir = Split-Path -Parent $PSScriptRoot
# Run from inside an unpacked package, the package is the folder it is in.
if (-not $Package -and (Test-Path (Join-Path $SourceDir $PackageInfo))) { $Package = $SourceDir }
if (-not $Package -and (-not (Test-Path (Join-Path $SourceDir 'scripts\package.mjs')) -or -not (Test-Path (Join-Path $SourceDir 'apps\server')))) {
  throw 'Run this script from a checkout of the Sigil Factory repository, or give it a package with -Package.'
}
if ($Package -and -not (Test-Path $Package)) { throw "$Package does not exist." }

$node = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $node) { throw "Node.js $MinNodeMajor or later was not found. Install it from https://nodejs.org first." }
$nodeMajor = [int]((& $node.Source --version) -replace '^v(\d+).*', '$1')
if ($nodeMajor -lt $MinNodeMajor) { throw "Node.js $MinNodeMajor or later is needed; found $(& $node.Source --version)." }
$git = Get-Command git.exe -ErrorAction SilentlyContinue
if (-not $git) { throw 'Git for Windows was not found. Install it from https://git-scm.com first.' }
# The agent runs shell commands through Git for Windows' bash.
$gitRoot = Split-Path -Parent (Split-Path -Parent $git.Source)
$bash = @((Join-Path $gitRoot 'bin\bash.exe'), (Join-Path (Split-Path -Parent $gitRoot) 'bin\bash.exe'), (Join-Path $env:ProgramFiles 'Git\bin\bash.exe')) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $bash) { throw 'bash.exe from Git for Windows was not found; the agent needs it to run commands.' }
Write-Host "Node.js $(& $node.Source --version), $(& $git.Source --version), bash at $bash"
# Claude Code's sandbox, which confines the shell commands an agent runs, does not run on native Windows.
Write-Host ''
Write-Host "WARNING: the agent's sandbox does not run on native Windows. Implement, fix, address and test"
Write-Host 'are refused here unless an administrator switches on "Agents on a machine with no sandbox"'
Write-Host '(allow-unsandboxed-agents), and then their shell commands run unconfined, as the service''s'
Write-Host 'account. To have them confined, run the factory under WSL2 or on Linux or macOS instead.'
Write-Host 'See docs/playbooks/windows.md.'

# What is installed is the package and nothing else: scripts\package.mjs decides what is in
# it, for all three installers. It is made, or unpacked, before the service is stopped.
$tempDir = Join-Path ([IO.Path]::GetTempPath()) "sigil-factory-install-$([Guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Force -Path $tempDir | Out-Null
try {
  if (-not $Package) {
    Say "Making the package from $SourceDir"
    $packageDir = Join-Path $tempDir 'sigil-factory'
    Invoke-Checked 'Making the package' { & $node.Source (Join-Path $SourceDir 'scripts\package.mjs') --build --out $packageDir }
  } elseif (Test-Path $Package -PathType Container) {
    $packageDir = (Resolve-Path $Package).Path
  } else {
    Say "Unpacking $Package"
    Invoke-Checked 'Unpacking the package' { & tar.exe -xzf $Package -C $tempDir }
    # A tarball the pipeline's way holds one folder, sigil-factory.
    $packageDir = Join-Path $tempDir 'sigil-factory'
  }
  $infoFile = Join-Path $packageDir $PackageInfo
  if (-not (Test-Path $infoFile)) { throw "$Package is not a Sigil Factory package: it has no $PackageInfo." }
  # Some of the packages it holds are built for one operating system and processor.
  $info = Get-Content -Raw $infoFile | ConvertFrom-Json
  $hostArch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  if ($info.platform -ne 'win32' -or $info.arch -ne $hostArch) {
    throw "The package was made for $($info.platform) $($info.arch); this machine is win32 $hostArch."
  }

  Say 'Stopping the service if it is running'
  $entry = Join-Path $InstallDir 'apps\server\dist\index.js'
  $wasInstalled = $false
  if (-not $SkipService) {
    $wasInstalled = Stop-FactoryForUpgrade -Entry $entry -AdminCommand (Join-Path $InstallDir 'sigil-factory.cmd')
  }

  Say 'Copying the application'
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  # Exit codes below 8 mean robocopy succeeded. The admin command, written below, is kept.
  & robocopy.exe $packageDir $InstallDir /MIR /NFL /NDL /NJH /NJS /NP /R:2 /W:1 /XF sigil-factory.cmd | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Copying the application failed (robocopy exit code $LASTEXITCODE)." }
} finally {
  try { Remove-Item -Recurse -Force -Path $tempDir } catch { Write-Warning "The temporary folder $tempDir could not be removed: $_" }
}

Say 'Writing settings'
$LogDir = Join-Path $ConfigDir 'logs'
New-Item -ItemType Directory -Force -Path $ConfigDir, $DataDir, $LogDir | Out-Null
$envFile = Join-Path $ConfigDir 'factory.env'
$keyFile = Join-Path $ConfigDir 'master.key'
if (-not (Test-Path $envFile)) {
  @(
    '# Sigil Factory bootstrap settings: the few things the service must know before it can'
    '# open its database. Nothing here is secret. Credentials are stored encrypted in the'
    '# database from the dashboard or with the admin command.'
    '#'
    "# Restart the service after changing this file: stop and start the `"$TaskName`" scheduled task."
    ''
    '# Where the service listens. It does not speak HTTPS itself.'
    'SIGIL_FACTORY_HOST=127.0.0.1'
    'SIGIL_FACTORY_PORT=8787'
    ''
    '# The database, with the credentials sealed in it.'
    "SIGIL_FACTORY_DATA_DIR=$DataDir"
    ''
    '# The cloned repos and the job workspaces, where the agents work. It is kept apart from'
    '# the data folder so that an agent''s working directory is not beside the database and'
    '# its sealed credentials; the service refuses a work folder inside the data folder, or'
    '# one that holds it or the master key.'
    "SIGIL_FACTORY_WORK_DIR=$WorkDir"
    ''
    '# The file holding the master key (the path, never the key itself).'
    "SIGIL_FACTORY_MASTER_KEY_FILE=$keyFile"
    ''
    '# fatal, error, warn, info, debug, trace or silent'
    'SIGIL_FACTORY_LOG_LEVEL=info'
    ''
    '# The shell the agent runs commands with.'
    "CLAUDE_CODE_GIT_BASH_PATH=$bash"
  ) | Set-Content -Path $envFile -Encoding ascii
  Write-Host "Created $envFile"
} else {
  Write-Host "Kept $envFile"
  # Settings files written before the work folder existed lack it; the service would put it beside the data folder anyway.
  if (-not (Get-Content $envFile | Where-Object { $_ -match '^SIGIL_FACTORY_WORK_DIR=' })) {
    @('', '# The cloned repos and the job workspaces, apart from the data folder. Added by deploy\install-windows.ps1.', "SIGIL_FACTORY_WORK_DIR=$WorkDir") | Add-Content -Path $envFile -Encoding ascii
    Write-Host "Added SIGIL_FACTORY_WORK_DIR=$WorkDir to $envFile"
  }
}
# The work folder the settings name.
$workLine = Get-Content $envFile | Where-Object { $_ -match '^SIGIL_FACTORY_WORK_DIR=' } | Select-Object -Last 1
if ($workLine -match '^SIGIL_FACTORY_WORK_DIR=(.+)$') { $WorkDir = $Matches[1].Trim() }
New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null
if (-not (Test-Path $keyFile)) {
  $bytes = New-Object byte[] 32
  $random = [Security.Cryptography.RandomNumberGenerator]::Create()
  $random.GetBytes($bytes)
  $random.Dispose()
  [IO.File]::WriteAllText($keyFile, [Convert]::ToBase64String($bytes))
  [Array]::Clear($bytes, 0, $bytes.Length)
  # Only this user, administrators and the system may read the key.
  $acl = New-Object Security.AccessControl.FileSecurity
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($who in @($identity.User, (New-Object Security.Principal.SecurityIdentifier 'S-1-5-32-544'), (New-Object Security.Principal.SecurityIdentifier 'S-1-5-18'))) {
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule $who, 'FullControl', 'Allow'))
  }
  [IO.File]::SetAccessControl($keyFile, $acl)
  Write-Host "Created $keyFile. Back it up somewhere safe: without it the stored credentials and sign-ins cannot be read."
} else {
  Write-Host "Kept $keyFile"
}

Say 'Installing the admin command'
$adminCommand = Join-Path $InstallDir 'sigil-factory.cmd'
$adminScript = Join-Path $InstallDir 'deploy\sigil-factory.ps1'
"@powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$adminScript`" -ConfigDir `"$ConfigDir`" %*" | Set-Content -Path $adminCommand -Encoding ascii
Write-Host "Admin command: `"$adminCommand`""

$port = 8787
$portLine = Get-Content $envFile | Where-Object { $_ -match '^SIGIL_FACTORY_PORT=(\d+)' } | Select-Object -Last 1
if ($portLine -match '=(\d+)') { $port = [int]$Matches[1] }
$logFile = Join-Path $LogDir 'service.log'

if ($SkipService) {
  Write-Host ''
  Write-Host 'Copied and configured. The service was not registered (-SkipService). Run it by hand with:'
  Write-Host "  powershell -ExecutionPolicy Bypass -File `"$(Join-Path $InstallDir 'deploy\run-service-windows.ps1')`" -ConfigDir `"$ConfigDir`""
  return
}

Say 'Registering and starting the service'
$runScript = Join-Path $InstallDir 'deploy\run-service-windows.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$runScript`" -ConfigDir `"$ConfigDir`"" -WorkingDirectory $DataDir
$trigger = New-ScheduledTaskTrigger -AtStartup
# S4U: runs whether or not the user is signed in, without storing their password.
$principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType S4U -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
  -Description 'Sigil Factory: runs Claude agents for tagged Azure DevOps work items.' -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Say 'Checking the service'
$healthy = $false
foreach ($attempt in 1..20) {
  try {
    Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$port/healthz" -TimeoutSec 3 | Out-Null
    $healthy = $true
    break
  } catch {
    Start-Sleep -Seconds 1
  }
}
if (-not $healthy) {
  throw "The service did not answer on http://127.0.0.1:$port/healthz. See the end of $logFile."
}
Write-Host "The service answers on http://127.0.0.1:$port/healthz"

Write-Host ''
if ($wasInstalled) {
  Write-Host 'Upgrade finished.'
} else {
  Write-Host "Installed. Open http://127.0.0.1:$port/ and enter the one-time setup code to create"
  Write-Host 'the first account and finish configuring there:'
  Write-Host ''
  Write-Host "  Select-String -Path `"$logFile`" -Pattern 'setupCode`":`"([A-Z0-9-]+)' | Select-Object -Last 1 | ForEach-Object { `$_.Matches[0].Groups[1].Value }"
  Write-Host ''
  Write-Host "Or configure it from this window with: & `"$adminCommand`" help"
}
