# Playbook: macOS

Install, run, upgrade and remove Sigil Factory on a Mac, as a service that starts at boot.

**Not yet run on a Mac.** The install script has been checked for syntax only. Read each
step's output the first time, and report what does not work.

## Before you start

- A Mac with Homebrew, and Node.js 24 or later and git installed with it:

  ```sh
  brew install node git
  ```

  The install script does not install them, because Homebrew refuses to run as root.
- An administrator account on the Mac, for `sudo`.
- Outbound HTTPS to `dev.azure.com`, `api.anthropic.com` and `registry.npmjs.org`.
- Disk for the repos' warm caches, if you give a repo a warm-up
  ([Warm-ups](../using-the-factory.md#warm-ups)): up to "Most disk all warm caches may use"
  (8 GB unless set) in the work folder, on top of the clones and the jobs' workspaces. A Rust
  repo whose cache holds its registry and toolchain needs a few GB; raise the limits to match.

So that git remembers your Azure DevOps token:

```sh
git config --global credential.helper osxkeychain
git config --global credential.https://dev.azure.com.useHttpPath true
```

## Install

```sh
git clone https://github.com/Sigil-Suite/sigil-factory.git ~/sigil-factory
cd ~/sigil-factory
sudo deploy/install-macos.sh
```

The script creates the `_sigilfactory` account (which cannot sign in), makes the package
from the checkout and copies it into place (see [The package](../installing.md#the-package);
`--package <file or folder>` installs one made on another Mac of the same kind), registers
the launchd service `com.sigilfactory.server`, starts it, and ends by checking that it
answers. It is safe to run again.

| Path | What it is | Replaced on upgrade |
|---|---|---|
| `/usr/local/sigil-factory` | The built application | Yes |
| `/usr/local/etc/sigil-factory/factory.env` | Non-secret settings | No |
| `/usr/local/etc/sigil-factory/master.key` | The master key | No |
| `/usr/local/var/sigil-factory` | The data folder: the database, with the credentials sealed in it | No |
| `/usr/local/var/sigil-factory-work` | The work folder: cloned repos and job workspaces, where the agents work | No |
| `/usr/local/var/log/sigil-factory.log` | The service log | No |
| `/usr/local/bin/sigil-factory` | The admin command | Yes |
| `/Library/LaunchDaemons/com.sigilfactory.server.plist` | The launchd service | Yes |

Back up `/usr/local/etc/sigil-factory/master.key` somewhere safe as soon as it exists.
Without it nothing stored can be read.

## Toolchains for your repos

A compiler or runtime a repo's build needs besides Node.js and git is yours to install. What
the Linux playbook says under
[Toolchains for your repos](linux.md#toolchains-for-your-repos) holds here too, with these
differences:

- The service's `PATH` is set in the launchd service: the folder Node.js was in when you
  installed, then `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`. A
  program Homebrew installs is on it. `factory.env` is read by bash before the service
  starts, so a line `PATH=/opt/rust/bin:$PATH` there adds a folder; restart the service
  afterwards. An upgrade replaces the launchd file and keeps `factory.env`.
- The agents' and the commands' sandbox (Seatbelt) gives each job a fresh, empty `HOME`, as
  on Linux, and lets them write only their workspace, that `HOME` and the temporary folder.
  A tool that looks under `~` (rustup, a version manager) finds nothing there, and a toolchain
  folder is read-only to a job.
- There is no `ProtectHome`, but the service runs as `_sigilfactory`, which can read a
  folder in your home only if its permissions let everyone read it. Install system-wide.

For Rust: `brew install rust` puts `cargo` and `rustc` in `/opt/homebrew/bin` (one toolchain,
no `rust-toolchain.toml`); or rustup with `RUSTUP_HOME` set for the repo, as on Linux. Leave
`CARGO_HOME` to the job or the [warm cache](../using-the-factory.md#warm-ups). **None of this
has been tried on a Mac.**

## First sign-in

Print the setup code:

```sh
sudo grep -o 'setupCode":"[A-Z0-9-]*' /usr/local/var/log/sigil-factory.log | tail -n 1
```

Open `http://localhost:8787/` and follow [Setting up](setting-up.md#first-sign-in), then
[configure it](setting-up.md#configure).

## Day to day

| To | Run |
|---|---|
| See whether it is running | `sudo launchctl print system/com.sigilfactory.server \| grep state` |
| Follow the log | `tail -f /usr/local/var/log/sigil-factory.log` |
| Restart | `sudo launchctl kickstart -k system/com.sigilfactory.server` |
| Stop until the next boot | `sudo launchctl bootout system/com.sigilfactory.server` |
| Start it again | `sudo launchctl bootstrap system /Library/LaunchDaemons/com.sigilfactory.server.plist` |
| See what is configured | `sudo sigil-factory status` |
| Store the service principal's certificate | `cat factory-app.key factory-app.crt \| sudo sigil-factory set-service-principal <tenant-id> <client-id> certificate` |
| Check health without signing in | `curl http://127.0.0.1:8787/healthz` |
| Every admin command | `sudo sigil-factory help` |

The certificate and its key are piped in, not given with `--key-file`: `sudo sigil-factory`
runs as the factory's service user, which cannot read a key only you can read, while `cat`
runs as you.

To change the port or address, edit `/usr/local/etc/sigil-factory/factory.env` and restart.

The log file is not rotated. If it grows large, stop the service, move or delete the file,
and start the service again.

## Upgrade

```sh
cd ~/sigil-factory
git pull
sudo deploy/install-macos.sh
```

The script makes the package again, then drains the running service, stops it, copies the
package into place and starts it again. The drain is the installed admin command's
[`drain`](../admin-command.md#draining-before-a-stop): no queued job starts, and the script
waits for the running jobs to finish, saying which, for up to 30 minutes
(`--drain-minutes <1 to 240>`). Jobs still running at that deadline are cancelled, each
saying so on its work item (re-add the tag to run it again), and the upgrade goes on.
`--no-drain` skips the wait: the stop then cancels every running job at once. An upgrade
from a version whose admin command has no `drain` cannot drain: it says so and stops at
once. Queued jobs stay queued, and start once the new version is running. Settings, the master key, the data folder and the work folder are
left as they are. An upgrade from a version before the work folder creates
`/usr/local/var/sigil-factory-work`, adds `SIGIL_FACTORY_WORK_DIR` to `factory.env`, and the
service, when it starts, removes the `repos` and `workspaces` folders it kept in the data
folder and says so in its log: every repo is fetched again on its next job.

## Back up and restore

```sh
sudo install -d -o _sigilfactory /usr/local/var/backups/sigil-factory
sudo sigil-factory backup /usr/local/var/backups/sigil-factory/factory-$(date +%F).db
```

The copy is complete and consistent, is taken while the service runs, and never overwrites
a file. Keep it apart from the master key: together they are enough to read the stored
credentials.

To restore, stop the service, put the backup in place of the database, and start again:

```sh
sudo launchctl bootout system/com.sigilfactory.server
sudo install -o _sigilfactory -m 0640 /usr/local/var/backups/sigil-factory/factory-2026-11-24.db /usr/local/var/sigil-factory/factory.db
sudo rm -f /usr/local/var/sigil-factory/factory.db-wal /usr/local/var/sigil-factory/factory.db-shm
sudo launchctl bootstrap system /Library/LaunchDaemons/com.sigilfactory.server.plist
```

## Export the audit log

The audit log is chained with hashes, and the service can write the new entries to a folder
once a day; a check then compares the database with what was exported. What that protects
against is in [Tamper evidence](../dashboard.md#tamper-evidence). It is off until a folder
is set, and it only helps if the folder is not on the same storage as the database, or is
copied off the Mac.

```sh
sudo install -d -o _sigilfactory -m 0750 /Volumes/Audit/sigil-factory
sudo sigil-factory set-audit-export /Volumes/Audit/sigil-factory
sudo sigil-factory export-audit
sudo sigil-factory verify-audit
```

Good places on macOS:

- Another volume under `/Volumes`: an external disk or a mounted network share, writable
  by the `_sigilfactory` user. A volume that is not mounted when the daily export runs
  makes that export fail; it is tried again the next day and shown on the dashboard.
- A local folder outside the data folder that something ships elsewhere: `rsync` or
  `rclone copy` from a LaunchDaemon to another machine or to object storage. Use a copy,
  never a sync that deletes or overwrites at the far end.

Time Machine alone is a weak choice: it copies the folder, but to a disk that the same
administrator controls. A folder in iCloud Drive or another user's synced folder is not
readable by the service account. Not `/usr/local/var/sigil-factory`: a folder beside the
database protects nothing.

Files are only ever added. To check a copy held elsewhere against the database, run
`sudo sigil-factory verify-audit --against <folder>`; it ends with exit code 1 when
anything is wrong.

## Rotate the master key

Replace the master key when it may have been seen by someone who should not have it, or
when your policy says to. Everything stored is sealed again with a new key; nothing has to
be entered again. What the command does and guarantees is in
[The admin command](../admin-command.md#rotating-the-master-key).

**Not yet run on macOS.** The command itself is tested on every build, and has been run by
hand on Windows. The steps below, with these paths and `launchctl`, have not been run on a
Mac. Take the backup in step 1, and report what does not work.

1. Stop the service and take a backup. The backup opens only with the old key.

   ```sh
   sudo launchctl bootout system/com.sigilfactory.server
   sudo sigil-factory backup /usr/local/var/backups/sigil-factory/factory-before-rotation-$(date +%F).db
   ```

2. See what a rotation would do. If it lists something the current key cannot read, enter
   that again first, or add `--skip-unreadable` in the next step to leave it as it is.

   ```sh
   sudo sigil-factory rotate-master-key --check
   ```

3. Rotate. The admin command runs as `_sigilfactory`, which cannot write in
   `/usr/local/etc/sigil-factory`, so the new key goes into the data folder first.

   ```sh
   sudo sigil-factory rotate-master-key /usr/local/var/sigil-factory/master.key.new
   ```

   It refuses if the service still answers. If it fails, nothing has changed and the new
   file is gone; start the service again and look into the message.

4. Put the new key where the service reads it, and keep the old one beside it for now.

   ```sh
   sudo mv /usr/local/etc/sigil-factory/master.key /usr/local/etc/sigil-factory/master.key.old
   sudo install -m 0400 -o _sigilfactory -g "$(id -gn _sigilfactory)" /usr/local/var/sigil-factory/master.key.new /usr/local/etc/sigil-factory/master.key
   sudo rm /usr/local/var/sigil-factory/master.key.new
   ```

5. Start the service and check. The "Master key" line must show the new fingerprint the
   command printed, and no credential may be listed as unreadable. Then sign in to the
   dashboard; people who were signed in still are.

   ```sh
   sudo launchctl bootstrap system /Library/LaunchDaemons/com.sigilfactory.server.plist
   sudo sigil-factory status
   ```

6. Back up the new `/usr/local/etc/sigil-factory/master.key` somewhere safe, apart from the
   database backups, and take a new database backup.

7. Only then destroy the old key.

   ```sh
   sudo rm /usr/local/etc/sigil-factory/master.key.old
   ```

Database backups made before the rotation, the one from step 1 included, open only with
the old key. Destroy them along with it, or keep a copy of the old key locked away with
the ones you still need and nowhere else.

To go back before step 7: stop the service, put `master.key.old` back as `master.key`,
restore the backup from step 1 as shown under "Back up and restore", and start the service.

## Troubleshoot

Start with [Setting up and troubleshooting](setting-up.md#troubleshoot). Specific to macOS:

**The service did not answer after installing.** `tail -n 50 /usr/local/var/log/sigil-factory.log`
shows why. If the log is empty, `sudo launchctl print system/com.sigilfactory.server` shows
launchd's own last exit reason.

**"node: command not found" in the log.** The service looks for Node.js where it was when
you installed. After moving or reinstalling Node.js, run the install script again.

**A build asks for the keychain or a sign-in.** The service's account has no keychain and
cannot answer prompts. Use tools and credentials that work without one.

## What is different on macOS

- There is no HTTPS set-up. The service listens on `127.0.0.1` only; put your own reverse
  proxy in front if others need to reach it.
- There is no confinement of the service like the Linux unit's: it can read whatever the
  `_sigilfactory` account can. The agents' shell commands run in the agent's sandbox, which
  on macOS is Seatbelt, part of the system, so the installer has nothing to install for it:
  they cannot read the data folder or the master key, write outside their workspace, the
  temp folder and a home folder of their own, or reach a host not in the settings
  ([What the factory can reach](setting-up.md#what-the-factory-can-reach)). Their file tools
  are denied the data folder and the master key. The repos' setup and verification commands
  run in Seatbelt too, under the same rules, through Anthropic's sandbox runtime, with
  nothing more to install (the runtime's README lists ripgrep for macOS, but its code uses
  ripgrep on Linux only). The deny rules and the sandbox name the paths as written in the
  settings; macOS compares names without regard to case, and whether Claude Code does is not
  recorded, nor has either sandbox been seen to run under the factory's launchd service, nor
  the one around the repo's commands on macOS at all.

## Remove

```sh
sudo launchctl bootout system/com.sigilfactory.server
sudo rm -f /Library/LaunchDaemons/com.sigilfactory.server.plist /usr/local/bin/sigil-factory
sudo rm -rf /usr/local/sigil-factory /usr/local/etc/sigil-factory /usr/local/var/sigil-factory /usr/local/var/sigil-factory-work /usr/local/var/log/sigil-factory.log
sudo sysadminctl -deleteUser _sigilfactory
```
