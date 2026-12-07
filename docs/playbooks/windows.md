# Playbook: Windows

Install, run, upgrade and remove Sigil Factory on Windows, as a scheduled task that starts
with the machine.

**Partly verified.** The copy, build, settings, master key permissions, service script and
admin command have been run on Windows 11, before the script installed
[the package](../installing.md#the-package) in place of building in its install folder; it
has not been run since that change. Registering and starting the scheduled task has not
been run yet. Read the installer's output the first time, and report what does not
work.

For a Linux install on the same machine instead, see [Linux and WSL2](linux.md). That is
the better choice unless your repos need Windows build tools.

## Before you start

- Windows 10 or 11, or Windows Server 2019 or later.
- [Node.js](https://nodejs.org) 24 or later.
- [Git for Windows](https://git-scm.com). The agent runs its shell commands through the
  bash that comes with it.
- Outbound HTTPS to `dev.azure.com`, `api.anthropic.com` and `registry.npmjs.org`.
- Disk for the repos' warm caches, if you give a repo a warm-up
  ([Warm-ups](../using-the-factory.md#warm-ups)): up to "Most disk all warm caches may use"
  (8 GB unless set) in the work folder, on top of the clones and the jobs' workspaces. A Rust
  repo whose cache holds its registry and toolchain needs a few GB; raise the limits to match.
  On native Windows no sandbox keeps a job's read paths read-only: see
  [Warm-ups](../using-the-factory.md#warm-ups).

The service runs as the Windows user who runs the installer, whether or not that user is
signed in, and so do the agents. Prefer an account used for nothing else.

## Install

In PowerShell opened **as administrator**:

```powershell
git clone https://github.com/Sigil-Suite/sigil-factory.git sigil-factory
cd sigil-factory
powershell -ExecutionPolicy Bypass -File deploy\install-windows.ps1
```

The script makes the package from the checkout and copies it into place (see
[The package](../installing.md#the-package); `-Package <file or folder>` installs one made
on another Windows machine), writes the settings, creates the master key, registers
a scheduled task named "Sigil Factory", starts it, and ends by checking that it answers.
It is safe to run again.

| Path | What it is | Replaced on upgrade |
|---|---|---|
| `C:\Program Files\Sigil Factory` | The built application and `sigil-factory.cmd` | Yes |
| `C:\ProgramData\Sigil Factory\factory.env` | Non-secret settings | No |
| `C:\ProgramData\Sigil Factory\master.key` | The master key, readable only by the installing user and administrators | No |
| `C:\ProgramData\Sigil Factory\data` | The data folder: the database, with the credentials sealed in it | No |
| `C:\ProgramData\Sigil Factory\work` | The work folder: cloned repos and job workspaces, where the agents work | No |
| `C:\ProgramData\Sigil Factory\logs\service.log` | The service log | No |

Back up `master.key` somewhere safe as soon as it exists. Without it nothing stored can be
read.

Other folders: `-InstallDir`, `-ConfigDir`, `-DataDir` and `-WorkDir` choose them. The work
folder must be outside the data folder and must not hold it or the master key; the service
refuses to start otherwise. `-SkipService`
copies the package and writes the settings without registering the task, and then needs no
administrator rights if you can write to the folders.

## First sign-in

Print the setup code:

```powershell
Select-String -Path "C:\ProgramData\Sigil Factory\logs\service.log" -Pattern 'setupCode":"([A-Z0-9-]+)' | Select-Object -Last 1 | ForEach-Object { $_.Matches[0].Groups[1].Value }
```

Open `http://localhost:8787/` and follow [Setting up](setting-up.md#first-sign-in), then
[configure it](setting-up.md#configure).

## Day to day

Run the admin command as the same user the service runs as; only that user and
administrators can read the master key.

| To | Run in PowerShell |
|---|---|
| See whether it is running | `Get-ScheduledTask "Sigil Factory" \| Select-Object State` |
| Follow the log | `Get-Content "C:\ProgramData\Sigil Factory\logs\service.log" -Wait -Tail 20` |
| Stop | `Stop-ScheduledTask "Sigil Factory"`, then end the `node.exe` it started if it is still listed in Task Manager |
| Start | `Start-ScheduledTask "Sigil Factory"` |
| Restart | Run `deploy\install-windows.ps1` again as administrator; it stops everything cleanly first |
| See what is configured | `& "C:\Program Files\Sigil Factory\sigil-factory.cmd" status` |
| Check health without signing in | `Invoke-RestMethod http://127.0.0.1:8787/healthz` |
| Every admin command | `& "C:\Program Files\Sigil Factory\sigil-factory.cmd" help` |

To change the port or address, edit `C:\ProgramData\Sigil Factory\factory.env` and restart.

One earlier log is kept: when `service.log` passes 20 MB it becomes
`service.previous.log` the next time the service starts.

## Toolchains for your repos

A compiler or runtime a repo's build needs besides Node.js and Git for Windows is yours to
install. Native Windows differs from [Linux](linux.md#toolchains-for-your-repos) here:

- There is no sandbox, so a job is not given a home folder of its own: the agent and the
  commands run with the service user's own `HOME`, `USERPROFILE` and `PATH`, and can write
  wherever that user can. A toolchain installed for that user, such as rustup's default
  `%USERPROFILE%\.cargo` and `%USERPROFILE%\.rustup`, is what a job uses, and cargo's
  downloads are shared by every job.
- The service takes its environment when the scheduled task starts. After installing a
  toolchain, restart the service (run the installer again) so that a new `PATH` reaches it.
  Whether the task, which runs whether or not the user is signed in, is given the user's own
  `PATH` as well as the machine's has **not been tried**: if a job does not find the
  program, add its folder to the machine's `PATH` (System Properties, Environment Variables),
  or to [the repo's environment](../using-the-factory.md#the-other-stages) as
  `PATH=$PATH;C:\tools\bin` (more folders after it separated by `;`): the factory joins it to
  the service's own `Path` with `;`, Windows' separator.
- A line in `factory.env` sets a variable to the text after `=` as written, with nothing
  expanded, so a `PATH` line there replaces the whole `PATH`.

Implement, fix, address and test run here only with "Agents on a machine with no sandbox" on
(below). **None of this has been tried on Windows.**

## Upgrade

In PowerShell opened as administrator, from the checkout:

```powershell
git pull
powershell -ExecutionPolicy Bypass -File deploy\install-windows.ps1
```

The script makes the package again, then drains the running server, stops it, copies the
package into place and starts it again. The drain is the installed admin command's
[`drain`](../admin-command.md#draining-before-a-stop): no queued job starts, and the script
waits for the running jobs to finish, saying which, for up to 30 minutes
(`-DrainMinutes <1 to 240>`). Jobs still running at that deadline are cancelled cleanly,
each saying so on its work item (re-add the tag to run it again), and the upgrade goes on.
On Windows the stop itself ends the server at once, so a job still running then, as with
`-NoDrain`, which skips the wait, is interrupted, not cancelled: when the service starts it
runs that job again from the beginning, once; a job interrupted a second time fails, and
says so on its work item. An upgrade from a version whose admin command has no `drain`
cannot drain: it says so and stops at once. Queued jobs stay queued, and start once the new
version is running. Settings, the master key, the data folder and the work folder are
left as they are. An upgrade from a version before the work folder creates
`C:\ProgramData\Sigil Factory\work`, adds `SIGIL_FACTORY_WORK_DIR` to `factory.env`, and the
service, when it starts, removes the `repos` and `workspaces` folders it kept in the data
folder and says so in its log: every repo is fetched again on its next job.

## Back up and restore

```powershell
New-Item -ItemType Directory -Force "C:\Backups\Sigil Factory" | Out-Null
& "C:\Program Files\Sigil Factory\sigil-factory.cmd" backup "C:\Backups\Sigil Factory\factory-$(Get-Date -Format yyyy-MM-dd).db"
```

The copy is complete and consistent, is taken while the service runs, and never overwrites
a file. Keep it apart from the master key: together they are enough to read the stored
credentials. For one every night, create a scheduled task that runs that command as the
same user.

To restore, stop the service (see Day to day), then:

```powershell
Copy-Item "C:\Backups\Sigil Factory\factory-2026-11-24.db" "C:\ProgramData\Sigil Factory\data\factory.db" -Force
Remove-Item "C:\ProgramData\Sigil Factory\data\factory.db-wal", "C:\ProgramData\Sigil Factory\data\factory.db-shm" -ErrorAction SilentlyContinue
Start-ScheduledTask "Sigil Factory"
```

## Export the audit log

The audit log is chained with hashes, and the service can write the new entries to a folder
once a day; a check then compares the database with what was exported. What that protects
against is in [Tamper evidence](../dashboard.md#tamper-evidence). It is off until a folder
is set, and it only helps if the folder is not on the same storage as the database, or is
copied off the machine.

```powershell
New-Item -ItemType Directory -Force "E:\Audit\Sigil Factory" | Out-Null
& "C:\Program Files\Sigil Factory\sigil-factory.cmd" set-audit-export "E:\Audit\Sigil Factory"
& "C:\Program Files\Sigil Factory\sigil-factory.cmd" export-audit
& "C:\Program Files\Sigil Factory\sigil-factory.cmd" verify-audit
```

Good places on Windows:

- Another disk (`E:\...`), or a network share by its UNC path (`\\server\share\sigil-factory`).
  Use the UNC path, not a mapped drive letter: drive letters belong to a signed-in user's
  session and the service does not see them. The account the service runs as needs to be
  able to write there; for a share that means an account the file server knows.
- A local folder that something ships elsewhere: `robocopy <folder> <target> /E /XO` from
  a scheduled task (without `/MIR` or `/PURGE`, which delete at the far end), or the
  folder your backup agent already covers. A OneDrive folder only works if the service
  runs as the user whose OneDrive it is.

Not under `C:\ProgramData\Sigil Factory`: a folder beside the database protects nothing.

Files are only ever added. To check a copy held elsewhere against the database, run
`sigil-factory.cmd verify-audit --against <folder>`. It ends with exit code 1 when anything
is wrong (`$LASTEXITCODE`), so a scheduled task can alert on it.

## Rotate the master key

Replace the master key when it may have been seen by someone who should not have it, or
when your policy says to. Everything stored is sealed again with a new key; nothing has to
be entered again. What the command does and guarantees is in
[The admin command](../admin-command.md#rotating-the-master-key).

**Partly verified.** On Windows 11, against a data folder and key files in a temporary
folder: the check, the rotation, moving the key files, the `icacls` line and `status` have
been run. Stopping and starting the scheduled task around them has not, because the task
itself has not been run yet (see the top of this page).

In PowerShell opened as administrator, signed in as the user the service runs as:

1. Stop the service and take a backup. The backup opens only with the old key.

   ```powershell
   Stop-ScheduledTask "Sigil Factory"
   Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like '*Sigil Factory*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
   & "C:\Program Files\Sigil Factory\sigil-factory.cmd" backup "C:\Backups\Sigil Factory\factory-before-rotation-$(Get-Date -Format yyyy-MM-dd).db"
   ```

2. See what a rotation would do. If it lists something the current key cannot read, enter
   that again first, or add `--skip-unreadable` in the next step to leave it as it is.

   ```powershell
   & "C:\Program Files\Sigil Factory\sigil-factory.cmd" rotate-master-key --check
   ```

3. Rotate.

   ```powershell
   & "C:\Program Files\Sigil Factory\sigil-factory.cmd" rotate-master-key "C:\ProgramData\Sigil Factory\master.key.new"
   ```

   It refuses if the service still answers. If it fails, nothing has changed and the new
   file is gone; start the service again and look into the message.

4. Put the new key where the service reads it, and keep the old one beside it for now. The
   last line lets only you, administrators and the system read the new key, as the
   installer did for the first one.

   ```powershell
   Move-Item "C:\ProgramData\Sigil Factory\master.key" "C:\ProgramData\Sigil Factory\master.key.old"
   Move-Item "C:\ProgramData\Sigil Factory\master.key.new" "C:\ProgramData\Sigil Factory\master.key"
   icacls "C:\ProgramData\Sigil Factory\master.key" /inheritance:r /grant:r "${env:USERNAME}:F" "*S-1-5-32-544:F" "*S-1-5-18:F"
   ```

5. Start the service and check. The "Master key" line must show the new fingerprint the
   command printed, and no credential may be listed as unreadable. Then sign in to the
   dashboard; people who were signed in still are.

   ```powershell
   Start-ScheduledTask "Sigil Factory"
   & "C:\Program Files\Sigil Factory\sigil-factory.cmd" status
   ```

6. Back up the new `master.key` somewhere safe, apart from the database backups, and take
   a new database backup.

7. Only then destroy the old key.

   ```powershell
   Remove-Item "C:\ProgramData\Sigil Factory\master.key.old"
   ```

Database backups made before the rotation, the one from step 1 included, open only with
the old key. Destroy them along with it, or keep a copy of the old key locked away with
the ones you still need and nowhere else.

To go back before step 7: stop the service, put `master.key.old` back as `master.key`,
restore the backup from step 1 as shown under "Back up and restore", and start the service.

## Troubleshoot

Start with [Setting up and troubleshooting](setting-up.md#troubleshoot). Specific to Windows:

**The installer says the service did not answer.** Look at the end of
`C:\ProgramData\Sigil Factory\logs\service.log`. If there is no log, open Task Scheduler,
find "Sigil Factory" and read its Last Run Result and History.

**"running scripts is disabled on this system".** Start the installer with
`powershell -ExecutionPolicy Bypass -File ...` as shown, rather than running the `.ps1`
directly.

**A job fails with a message about bash.** The agent could not find Git for Windows' bash.
Check the `CLAUDE_CODE_GIT_BASH_PATH` line in `factory.env` points at an existing
`bash.exe`, then restart.

**The admin command says it cannot read the master key.** Run it as the user who installed
the factory, or from an administrator PowerShell.

**A job's build cannot reach a network share or mapped drive.** The task runs without
network credentials for file shares. Use paths and credentials that do not depend on a
signed-in session.

## What is different on Windows

- There is no HTTPS set-up. The service listens on `127.0.0.1` only.
- The service and its agents run as a real user account, with everything that account can
  reach. There is no confinement like the Linux unit's.
- **The agent's sandbox does not run on native Windows,** so implement, fix, address and
  test, whose agents run shell commands of their own choosing, are refused: the job fails
  before anything is checked out, and the comment on the work item says why. The installer
  says so too. To run them, either run the factory under WSL2 on this machine
  ([Linux playbook](linux.md)), where the sandbox runs, or have an administrator switch on
  "Agents on a machine with no sandbox" (Settings, under Agent sandbox, or
  `sigil-factory allow-unsandboxed-agents on`). With it on, their commands run unconfined, as
  this account, with its network access, and so do the repo's setup and verification
  commands: a command that runs a program can read the data folder and the master key. Each
  such job says on its page that it ran without a sandbox.
  Triage, refine and plan, which have no shell, and review and release notes, whose shell is
  limited to read-only git commands, run either way.
- The agents' file tools are denied the data folder and the master key, written as
  `//c/ProgramData/Sigil Factory/data` and so on, and they work in the work folder
  ([What the factory can reach](setting-up.md#what-the-factory-can-reach)). Windows compares
  names without regard to case, and whether Claude Code's rules do is not recorded.

## Remove

In PowerShell opened as administrator:

```powershell
Stop-ScheduledTask "Sigil Factory" -ErrorAction SilentlyContinue
Unregister-ScheduledTask "Sigil Factory" -Confirm:$false
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like '*Sigil Factory*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Remove-Item -Recurse -Force "C:\Program Files\Sigil Factory", "C:\ProgramData\Sigil Factory"
```

The last line deletes the database and the master key.
