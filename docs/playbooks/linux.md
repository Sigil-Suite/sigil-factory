# Playbook: Linux and WSL2

Install, run, upgrade and remove Sigil Factory on Debian or Ubuntu, including Ubuntu under
WSL2 on Windows. The install script has been run on a clean Ubuntu 24.04 under WSL2, with
and without `--domain`, and run again as an upgrade. Caddy has been run only with
`--domain localhost`, which uses Caddy's own certificate authority: a certificate issued
for a public host name has not been tried. All of that was before the script installed
[the package](../installing.md#the-package) in place of building in `/opt/sigil-factory`.
Since that change it has run once, as an upgrade on Ubuntu 24.04 under WSL2 on 26 November
2026: the service came back on the new version, and the installed folder held no build or
test tools. On 27 November 2026 it ran as a fresh install with `--domain` on an Azure VM
(Ubuntu 24.04, x64): it installed Node.js, the sandbox's tools and Caddy, built the package
there, and Caddy obtained a Let's Encrypt certificate for the public host name once its DNS
record resolved (it retried until then). The same day showed that the AppArmor profile and
leaving three settings out of the unit, both described under
[The agent's sandbox](#the-agents-sandbox), are needed there.

## Before you start

- Debian 12 or Ubuntu 22.04 or later, with 2 CPUs, 4 GB of memory and 20 GB of disk or
  more. Each running job is a Claude agent plus whatever your repos' builds need; for large
  builds see [Memory for heavy builds](#memory-for-heavy-builds). A compiler or runtime
  other than Node.js is yours to install, where jobs can find it: see
  [Toolchains for your repos](#toolchains-for-your-repos).
- Disk for the repos' warm caches, if you give a repo a warm-up
  ([Warm-ups](../using-the-factory.md#warm-ups)): up to "Most disk all warm caches may use"
  (8 GB unless set) in the work folder, on top of the clones and the jobs' workspaces. A Rust
  repo whose cache holds its registry and toolchain needs a few GB; raise the limits to match.
  For large builds, a disk of its own for the work folder: see
  [The work folder's disk](#the-work-folders-disk).
- Outbound HTTPS to `dev.azure.com`, `api.anthropic.com` and `registry.npmjs.org`, and
  wherever your repos' own builds download from.
- For HTTPS: a host name that resolves to the machine, with ports 80 and 443 open.
- systemd. Under WSL2 it is on by default in current Ubuntu; check with
  `systemctl is-system-running`. If that fails, add these two lines to `/etc/wsl.conf`,
  run `wsl --shutdown` from PowerShell, and open Ubuntu again:

  ```
  [boot]
  systemd=true
  ```

### WSL2 only: install Ubuntu and set up git

In PowerShell opened as administrator, then restart Windows when asked:

```powershell
wsl --install -d Ubuntu-24.04
```

Inside Ubuntu, let git use the credential manager that Git for Windows installed, so it
asks for your Azure DevOps token once and remembers it:

```sh
git config --global credential.helper "/mnt/c/Program\ Files/Git/ucrt64/bin/git-credential-manager.exe"
git config --global credential.https://dev.azure.com.useHttpPath true
```

Clone into the Linux file system (your home folder), not under `/mnt/c`, which is slow and
loses file permissions.

## Install

```sh
git clone https://github.com/Sigil-Suite/sigil-factory.git ~/sigil-factory
cd ~/sigil-factory
sudo deploy/install.sh                                # service only, on 127.0.0.1:8787
sudo deploy/install.sh --domain factory.example.com   # also Caddy with HTTPS
sudo deploy/install.sh --package sigil-factory-linux-x64.tar.gz   # the pipeline's package instead
```

The script installs Node.js 24 and git if they are missing (or Node.js is older than 24),
installs bubblewrap, socat and ripgrep for the sandbox (see below), the [PDF tools](#the-pdf-tools) and the [libraries for a headless browser](#libraries-for-a-headless-browser), creates the `sigil-factory` user, makes the package from the checkout and copies it into
place (see [The package](../installing.md#the-package)), installs the systemd unit and the
admin command, sets the kernel's writeback and swap settings (see
[below](#the-kernels-writeback-and-swap-settings)), starts the service, and ends by checking
that it answers. It is safe to run again.

| Path | What it is | Replaced on upgrade |
|---|---|---|
| `/opt/sigil-factory` | The built application | Yes |
| `/etc/sigil-factory/factory.env` | Non-secret settings: address, port, data folder, work folder, key file path, log level | No |
| `/etc/sigil-factory/master.key` | The master key that encrypts stored credentials and sign-in secrets | No |
| `/var/lib/sigil-factory` | The data folder: the database (`factory.db`), with the credentials sealed in it | No |
| `/var/lib/sigil-factory-work` | The work folder: cloned repos and job workspaces, where the agents work | No |
| `/usr/local/bin/sigil-factory` | The admin command | Yes |
| `/etc/systemd/system/sigil-factory.service` | The systemd unit | Yes |
| `/etc/sysctl.d/60-sigil-factory.conf` | The kernel's writeback and swap settings, applied at once and at every boot | Yes |

Back up `/etc/sigil-factory/master.key` somewhere safe as soon as it exists. Without it
nothing stored can be read, and every credential and account has to be entered again.

### What the service and its agents can reach

The service runs as `sigil-factory`, an account with no password, no shell and no
privileges, and systemd confines it further. The agents, and the build and test commands of
your repos, are its child processes and are confined in the same way. Checked on the
installed service:

| | |
|---|---|
| Write | Only `/var/lib/sigil-factory`, `/var/lib/sigil-factory-work` and a `/tmp` of its own that nothing else sees |
| Cannot write | The application, `/etc/sigil-factory`, anything else on the machine |
| Cannot read | `/root`, `/home`, `/etc/shadow` |
| Cannot do | `sudo` or any setuid program; it holds no capabilities |

**An agent runs as the same account as the service.** Its working directory is in the work
folder, not beside the database; its file tools (Read, Edit, Write, Grep, Glob) are denied
`/var/lib/sigil-factory`, `/etc/sigil-factory/master.key` and the credentials folder
systemd decrypts the key into; and its shell commands run in the agent's sandbox, which
denies them the same folders (below). The repos' own setup and verification commands, which
the factory runs itself as this account, run in the same sandbox under the same rules. What
is still not confined is what a repo's own `.claude/settings.json` can make Claude Code
start besides hooks ([Settings a repo still brings](../internals.md#settings-a-repo-still-brings)).
Run the factory only on repos and work items from people you would trust with the stored
credentials, on a machine that holds nothing else of value.

### The agent's sandbox

The shell commands an agent runs are confined by Claude Code's sandbox, which on Linux is
bubblewrap (a fresh mount, PID and network namespace for each command, the file system
mostly read-only, the denied folders hidden) and socat (the proxy that lets through only the
hosts in the settings). The repo's setup and verification commands are confined the same
way by Anthropic's sandbox runtime, the engine of Claude Code's sandbox, which also needs
ripgrep (to find the files in the workspace it always keeps from being written). The
install script installs all three with apt. `sudo sigil-factory status` says whether they
are on the PATH, and whether this is WSL1, where the sandbox does not run (WSL2 is needed).
A job whose sandbox cannot start fails with the reason and what to install; nothing runs
unconfined. Everything below about user namespaces, AppArmor and the systemd unit holds for
both: they are the same bubblewrap.

bubblewrap needs unprivileged user namespaces. What was found, and what is not verified:

- **Ubuntu 24.04 and later: AppArmor.** With `kernel.apparmor_restrict_unprivileged_userns=1`,
  the default there, a program may make a user namespace only if an AppArmor profile lets it,
  and bubblewrap then fails (Claude Code's docs name this and give two ways out). The
  install script does not change it; it warns when the setting is 1 and no profile for
  `bwrap` is found. Either give `/usr/bin/bwrap` a profile that allows user namespaces, for
  example `/etc/apparmor.d/bwrap`:

  ```
  abi <abi/4.0>,
  include <tunables/global>
  profile bwrap /usr/bin/bwrap flags=(unconfined) {
    userns,
  }
  ```

  then `sudo apparmor_parser -r /etc/apparmor.d/bwrap`; or switch the restriction off for
  the whole machine with `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`
  (until the next boot; a file in `/etc/sysctl.d/` keeps it). The first is narrower. It was
  tried on an Azure VM with Ubuntu 24.04 on 27 November 2026: before it, bubblewrap run as the
  service user failed with `bwrap: setting up uid map: Permission denied`; after it, a
  sandbox and a nested user namespace in it both worked. That image had no
  `bwrap-userns-restrict` profile (below). The second has not been tried.
- **Ubuntu: the profile `bwrap-userns-restrict`.** Newer Ubuntu releases ship an AppArmor
  profile of that name, in `/etc/apparmor.d/`, which lets bubblewrap make a user namespace but
  confines what it starts so that it holds no capabilities. The sandbox around a repo's setup
  and verification commands starts a seccomp helper inside bubblewrap, which makes a second
  user namespace and needs them, so every command fails with "apply-seccomp: write
  /proc/self/setgroups (nested userns is capability-restricted …): Permission denied" (seen on
  the pipeline's Ubuntu agent on 26 November 2026, with the setting above already 0). The job
  fails as "the sandbox could not run", and the install script warns when the profile is
  there. The pipeline unloads it for its build (`sudo apparmor_parser -R
  /etc/apparmor.d/bwrap-userns-restrict`); on a factory's machine, whether to remove it, or to
  replace it with a profile that lets the helper keep its namespace, is the administrator's
  call, and neither has been tried with the factory.
- **The systemd unit.** Read against systemd's documentation (systemd.exec) and the kernel's
  (user_namespaces(7)), nothing in `sigil-factory.service` forbids a user namespace, so the
  unit is unchanged: `RestrictNamespaces=` is not set, and its default is no restriction;
  `NoNewPrivileges=yes` blocks gaining privileges through `execve` (setuid), which bubblewrap
  no longer relies on (it sets no-new-privileges itself); `CapabilityBoundingSet=` is empty,
  but no capability is needed to make a user namespace, and the process gets a full set
  inside the new one (the bounding set is reset there, by the kernel's source rather than by
  the man page); `PrivateDevices=`, `ProtectKernelModules=`, `ProtectKernelLogs=` and
  `ProtectClock=` add system call filters, none of which is documented to block `unshare`,
  `clone` or `mount`; no `SystemCallFilter=` is set;
  `RestrictAddressFamilies=` keeps `AF_NETLINK`, which bubblewrap uses to bring up the
  loopback of its network namespace.
- **Three settings the unit leaves out.** bubblewrap mounts a fresh `/proc` for each
  command, and the kernel refuses that mount from inside a user namespace when the `/proc`
  it sees is partly covered: `bwrap: Can't mount proc on /newroot/proc: Operation not
  permitted`, and no sandboxed command runs. On an Azure VM with Ubuntu 24.04 and systemd 255
  (27 November 2026), bubblewrap was run as the service user under each of the unit's settings
  in turn: `ProtectKernelTunables=yes` alone and `ProtectKernelLogs=yes` alone each caused it,
  and `ProtectHostname=yes` did together with any setting that gives the service a mount
  namespace of its own (`ProtectSystem=`, `PrivateTmp=` and the rest). `ProtectControlGroups=`
  did not. The unit therefore sets none of the three; with the rest, a sandbox, a nested user
  namespace in it (the seccomp helper's) and a fresh `/proc` all worked. A machine installed
  before this change gets the unit at its next upgrade, or a drop-in
  (`sudo systemctl edit sigil-factory`) setting the three to `no`. Under WSL2 the agents'
  commands had run sandboxed under the older unit without the error.
- **`RestrictSUIDSGID=` is turned off.** Its system call filter cannot inspect the flags of
  `openat2`, so it answers every `openat2` with ENOSYS. bubblewrap 0.12 opens the source of
  each bind mount with `openat2` and does not fall back to `openat`, so every sandboxed command
  failed with `bwrap: Can't open source /tmp/claude-http-<id>.sock: Function not implemented`,
  and every implement job failed at the repo's setup commands. Seen on a Debian 13 VM (kernel
  6.12, systemd, bubblewrap 0.12) on 9 December 2026 (bug 755): strace of the service showed
  `openat2` on the socket answered with ENOSYS, and trying the unit's settings one at a time in
  transient `systemd-run` units found that only `RestrictSUIDSGID=yes` caused it. With it off,
  an implement job ran its commands sandboxed. So the unit sets `RestrictSUIDSGID=no`. What is
  given up: a file the service makes could be made setuid or setgid, and would then run with
  the service user's rights for another user who runs it. `NoNewPrivileges=yes` still keeps the
  service's own processes from gaining privileges through a setuid file. A machine installed
  before this change gets the unit at its next upgrade, or a drop-in
  (`sudo systemctl edit sigil-factory`) with these lines, followed by
  `sudo systemctl restart sigil-factory`:

  ```ini
  [Service]
  RestrictSUIDSGID=no
  ```

  The install script copies the unit whole at every upgrade, so neither it nor the Linux checks
  look for the old setting: only a drop-in of the administrator's own could set it again.

**WSL2.** A Linux process under WSL2 can normally list the Windows drives under `/mnt` and
start Windows programs as you. The install script hides both from the service on WSL2 (it
writes `/etc/systemd/system/sigil-factory.service.d/wsl.conf`), so an agent can do neither.
The service sees an empty `/mnt` holding only the file WSL2 keeps its DNS settings in. This
means the data folder, the work folder and the audit export folder cannot be anywhere under
`/mnt` on WSL2; if the data folder or the work folder is, the script says so and leaves the
drives visible.

## First sign-in

Print the setup code:

```sh
sudo journalctl -u sigil-factory --no-pager | grep -o 'setupCode":"[A-Z0-9-]*' | tail -n 1
```

Open the dashboard and follow [Setting up](setting-up.md#first-sign-in). Under WSL2 the
address is `http://localhost:8787/` in your Windows browser. On a remote machine without a
host name, tunnel to it first:

```sh
ssh -L 8787:127.0.0.1:8787 you@the-machine
```

Then [configure it](setting-up.md#configure).

## Day to day

| To | Run |
|---|---|
| See whether it is running | `sudo systemctl status sigil-factory` |
| Follow the log | `sudo journalctl -u sigil-factory -f` |
| Restart | `sudo systemctl restart sigil-factory` |
| Stop, and start again | `sudo systemctl stop sigil-factory`, `sudo systemctl start sigil-factory` |
| See what is configured | `sudo sigil-factory status` |
| Store the service principal's certificate | `cat factory-app.key factory-app.crt \| sudo sigil-factory set-service-principal <tenant-id> <client-id> certificate` |
| Check health without signing in | `curl http://127.0.0.1:8787/healthz` |
| Every admin command | `sudo sigil-factory help` |

The certificate and its key are piped in, not given with `--key-file`: `sudo sigil-factory`
runs as the `sigil-factory` service user, which cannot read a key only you can read, while
`cat` runs as you.

The log is JSON, one line per event. Lines about a job carry its `jobId` and `workItemId`.

To change the port or address, edit `/etc/sigil-factory/factory.env` and restart. With
Caddy in front, change the port in `/etc/caddy/Caddyfile` to match and run
`sudo systemctl reload caddy`.

## Memory for heavy builds

Each running job is a Claude agent (a few hundred MB) plus the repo's own build and tests,
which the agent runs and the factory runs again to verify. A Node.js repo needs little more.
A Rust, C++ or Java build can need several GB for a while, each compiler and linker at once
taking its share of the CPUs.

When the machine runs out of memory, the kernel kills the largest process. The unit sets
`OOMPolicy=continue`, so only that process dies: its job fails (a verification command's
failure says that a process was killed with SIGKILL), and the service and the other jobs
carry on. Without it, systemd's default would stop the whole service, and every running job
with it. A machine installed before this setting gets it at its next upgrade, or now with a
drop-in (`sudo systemctl edit sigil-factory`, then `[Service]` and `OOMPolicy=continue`).

For repos with heavy builds:

- **Run fewer jobs at once.** Jobs at once is 2 by default, across every repo:
  `sudo sigil-factory jobs-at-once 1`, or Settings in the dashboard. It applies from the
  worker's next look at the queue, without a restart.
- **Add swap**, so a peak slows the machine rather than ending a job. For 8 GB:
  `sudo fallocate -l 8G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile`,
  and the line `/swapfile none swap sw 0 0` in `/etc/fstab` to keep it after a reboot. Check
  with `swapon --show`.
- **Give the machine more memory and CPUs.** Resizing a VM restarts it: drain first
  ([`sudo sigil-factory drain`](../admin-command.md#draining-before-a-stop)), so no job is
  cut off.

To see whether a job's process was killed for want of memory:
`sudo journalctl -k --since "1 hour ago" | grep -i "out of memory"` names the process, and
`sudo journalctl -u sigil-factory` shows the job that failed at that time.

## The work folder's disk

Jobs write and delete a great deal in the work folder: each job's workspace, the warm cache
copied into it, and the build's own output (a Rust build's `target` folder can be several
GB). The factory's own database is in the data folder, and it is written to all the time a
job runs, a line of the job's transcript at a time. When both folders are on one slow disk,
the database's writes wait behind the builds', and the service can stop answering for up to
a minute: the dashboard shows "Failed to fetch" and Slack disconnects. CPU and memory can be
spare at the time, and the recommended number of jobs at once does not count the disk.
`sudo sigil-factory status` says when the work folder is on the data folder's disk, and the
install script says so too, and when the work folder's file system is mounted with `discard`.

For repos with large builds:

- **Give the work folder a disk of its own, with a file system that clones files.** Mounted at
  `/var/lib/sigil-factory-work`, it needs no change to `factory.env` or to the unit's
  `ReadWritePaths=`. On XFS or btrfs a job's copy of its repo's warm cache and build output is a
  clone: made at once, sharing the cache's blocks until either changes, and taking no more
  space for what neither changes (bug 735). On ext4 every byte is read and written, which for a
  Rust repo's 15 GB takes the disk for minutes at each job's start; the copy runs at a job's low
  priority and in the jobs' cgroup, so the service should keep answering, but other jobs wait.
  Each job's transcript says "as clones of the cache" or "byte by byte", with how long the
  copies took, and so does the service's log. With the new disk at `/dev/sdX` (check with
  `lsblk`; formatting erases it):
  1. Drain and stop the service:
     [`sudo sigil-factory drain`](../admin-command.md#draining-before-a-stop), then
     `sudo systemctl stop sigil-factory`.
  2. Format the disk and copy the work folder onto it:
     `sudo mkfs.xfs -L sf-work -m reflink=1 /dev/sdX` (`sudo apt-get install xfsprogs` if
     there is no `mkfs.xfs`; `reflink=1` is its default since xfsprogs 5.1, and is said here so
     that an older one does not leave it out), `sudo mkdir /mnt/sf-work`,
     `sudo mount /dev/disk/by-label/sf-work /mnt/sf-work`,
     `sudo rsync -aHAX /var/lib/sigil-factory-work/ /mnt/sf-work/`, `sudo umount /mnt/sf-work`.
  3. Add the line `LABEL=sf-work /var/lib/sigil-factory-work xfs defaults,noatime,nofail 0 2`
     to `/etc/fstab`, then `sudo mount /var/lib/sigil-factory-work` and
     `sudo chown sigil-factory:sigil-factory /var/lib/sigil-factory-work`.
  4. `sudo systemctl start sigil-factory`. `sudo sigil-factory status` no longer says the work
     folder is on the data folder's disk, and `xfs_info /var/lib/sigil-factory-work` shows
     `reflink=1`.

  To keep the work folder on the disk it is on and still have clones, a btrfs or XFS file
  system there is the only way: converting the root file system is outside this playbook. The
  rsync above copies whole files, so the warm caches it brings are not yet clones of anything;
  the jobs' copies of them are.
- **Mount it without `discard`.** With `discard`, each deleted build tree is trimmed as it
  is deleted, in the same queue as everything else. Without it, `fstrim.timer` trims once a
  week (`systemctl status fstrim.timer`). Some cloud images mount `/` with `discard`: take it
  out of that line of `/etc/fstab` and run `sudo mount -o remount /`.
- **Choose a disk with the throughput.** In a cloud VM a small standard SSD is slow: an Azure
  Standard SSD of 64 GB gives about 500 IOPS and 60 MB/s, and a larger size or a premium SSD
  gives more. A VM's local temporary disk (on Azure, the one at `/mnt`) is fast, but emptied
  when the VM is stopped or moved, so it is no place for the work folder.
- **Size it for the caches and the jobs.** The warm caches (up to "Most disk all warm caches
  may use"; one Rust repo's held 15 GB, and a Feature run being built keeps a cache of its own
  beside the repo's, as large), plus, for each job running at once, a copy of its repo's cache
  and build output in its workspace (as large as the cache on ext4; next to nothing as a
  clone), plus the clones.
- **Keep swap off that disk** where you can: the service's own memory, swapped out, is read
  back from it.
- **Run fewer jobs at once** until the disk keeps up.

## The PDF tools

An agent reads a PDF among a job's [reference files](../internals.md#reference-files) as text.
The install script installs, with apt, on every run, so that an upgrade adds them too:

- **poppler-utils**: `pdftotext`, which prints a PDF's text (`-layout` keeps its columns and
  tables in place), and `pdfinfo`, which gives its page count;
- **qpdf**, which mends, splits and decrypts a PDF;
- **python3-pypdf**, the fallback where pdftotext gives no text, from `python3`, which it
  installs too. Where the release has no `python3-pypdf`, the script says so with a warning
  and goes on without it.

It prints the version of each it installed. The prompts of the stages that run any shell
command (implement, fix, address and test) tell the agent to read a PDF with
`pdftotext -layout`, to take its page count from `pdfinfo`, to fall back on pypdf, and to open
a PDF of scanned pages, which has no text, with Claude's Read tool. The other stages have no
such shell and read a PDF with the Read tool. The tools are in `/usr/bin` and
`/usr/lib`, which the sandbox leaves readable, and the job's reference folder is the one
folder of the work folder's `references` it reads; nothing more is configured for them.

poppler-utils is under the GPL-2.0: it is a separate system tool that the agent runs as a
command, not linked into the factory or carried in its package (see
[THIRD-PARTY-NOTICES.md](../../THIRD-PARTY-NOTICES.md#system-tools)). To check them:

```sh
pdftotext -v; pdfinfo -v; qpdf --version
python3 -c "import pypdf; print(pypdf.__version__)"
```

The other install scripts (macOS and Windows) do not install them; there an agent reads a PDF
with the Read tool, or with whatever PDF tools you put on the service's `PATH`.

The factory does not depend on them: with any of them removed
(`sudo apt-get remove poppler-utils qpdf python3-pypdf`), an agent falls back on the next way
to read a PDF and in the end on the Read tool, and nothing else changes. The next run of the
install script, an upgrade included, installs them again.

## Libraries for a headless browser

A repo whose checks drive a browser (Playwright, Lighthouse, ChromeDriver) downloads the
browser in its own setup commands or warm-up, but the browser loads system libraries a job
cannot install, since its commands run without root. From 1.1.1 the install script installs
them with apt on every run, an upgrade included, without their recommended packages: the
libraries Playwright lists for Chromium on Ubuntu (`BROWSER_LIBRARIES` in
`deploy/install.sh`), each by the name the release has, the 64-bit time name
(`libasound2t64`) first where Ubuntu 24.04 and Debian 13 renamed it. A library the release
has under neither name is left out with a warning. It prints how many it installed. Their
licences are in [THIRD-PARTY-NOTICES.md](../../THIRD-PARTY-NOTICES.md#system-tools). How a
repo gets its browser, and the hosts it needs, is in
[Checks that need a headless browser](../using-the-factory.md#checks-that-need-a-headless-browser).

## The kernel's writeback and swap settings

A large build can make the service stop answering even with the CPUs, the memory and the disk
space to spare: on a small server with one disk (4 vCPUs, 16 GB, one standard SSD of about
60 MB/s) a Rust build kept the disk busy all the time, `/healthz` took up to 26 seconds, SSH
timed out and a request to Azure DevOps gave up after 60 seconds (bug 699). The factory's
database writes on the service's main thread, so one write or read that waits for the disk
holds up the dashboard, the API and the polls together. Five things are done about it:

- **The database does not wait for the disk at each commit.** It runs at SQLite's
  `synchronous = NORMAL` under WAL, so a commit no longer waits on the main thread for the
  disk to confirm it ([Database](../internals.md#database) says what that gives up).
- **Jobs run at a low priority** (below).
- **The disk honours that priority:** the install script sets its I/O scheduler
  ([The disk's I/O scheduler](#the-disks-io-scheduler)).
- **Jobs run in a cgroup of their own,** which holds their memory and their writes behind the
  service's ([The jobs' cgroup](#the-jobs-cgroup)).
- **The kernel writes a build's output in small steps** and keeps the service's memory out of
  swap (the settings below).

A copy of a repo's warm cache into a job's workspace runs as a job process too, at the job's
priority and in its cgroup, and on a file system that can clone files it copies no data at all
([The work folder's disk](#the-work-folders-disk)).

Whether this is enough for one or two Rust jobs on one slow disk has yet to be seen on a
server: until it has, lower Jobs at once if the dashboard stops answering while they build.

**Jobs run at a low priority.** On Linux the factory starts every process of a job (its
agent's Claude Code process, and the shell of each setup, verification and warm-up command)
through `nice -n 10` and `ionice -c 3`, so it, and everything it starts (cargo, rustc, the
sandbox), runs at CPU niceness 10 and in the idle I/O class. The service keeps its own
priority, and the disk serves a job first when the service is not waiting for it. The I/O
class counts under the `mq-deadline` and `bfq` schedulers (`cat /sys/block/sda/queue/scheduler`,
the one in brackets), which still serve an idle request that has waited long enough, so a
busy service does not stop a build; under `none`, as on many virtual and NVMe disks, it counts
for nothing, which is why the install script chooses `mq-deadline`. Writes the kernel flushes
later from its cache are not the job's own; in the jobs' cgroup they are put in the idle class
too, and without it they keep their usual priority. The service logs at start-up what job
processes start at, and says so when `nice` or `ionice` is missing (both are in every Debian
and Ubuntu install). To see it for a running job: `ps -o pid,ni,cmd -u sigil-factory` and
`ionice -p <pid>`.

**The install script sets the kernel's writeback and swap settings,** in
`/etc/sysctl.d/60-sigil-factory.conf`, applied at once and at every boot:

| Setting | Default | Set to | Why |
|---|---|---|---|
| `vm.dirty_background_bytes` | `vm.dirty_background_ratio` 10% of memory | 64 MB | Writing starts in the background once this much is waiting, in small steps rather than gigabytes at once |
| `vm.dirty_bytes` | `vm.dirty_ratio` 20% of memory | 256 MB | A process that writes faster than the disk (the build) waits itself, rather than everything else waiting behind a burst |
| `vm.swappiness` | 60 | 10 | The service's memory, idle between requests, stays in memory rather than being swapped out for the build's cache and read back from the busy disk |

Setting a `_bytes` value clears its `_ratio`; `sysctl vm.dirty_ratio` then shows 0. Each
upgrade writes the file again: to change a value, put it in a file that sorts after it
(`/etc/sysctl.d/90-local.conf`, say) and run `sudo sysctl --system`. A machine where the
settings cannot be set (a container) installs without them, and the script says so.

## The disk's I/O scheduler

For each disk under the data folder and the work folder (through a partition, LVM or RAID),
the install script looks at the I/O scheduler (`/sys/block/<disk>/queue/scheduler`). A disk at
`none` is set to `mq-deadline` at once, and by a udev rule at every boot, in
`/etc/udev/rules.d/60-sigil-factory-io.rules`, which names the disk by its serial number (or
by its kernel name, such as `sda`, where it has none a rule can hold). A disk at another
scheduler is left as it is, and so is one that offers no `mq-deadline`, which the script says.
Each upgrade writes the rules again.

`mq-deadline` serves requests of the idle I/O class, in which job processes run, after
everyone else's, and serves one anyway once it has waited about ten seconds, so a build is
slowed, never stopped. On a fast NVMe disk it costs a little throughput that the factory does
not need. To check: `cat /sys/block/sda/queue/scheduler` shows `[mq-deadline]`. To prefer
`bfq`, which honours the same classes, write a rule of your own in a file that sorts after it
(`/etc/udev/rules.d/90-local.rules`); the script leaves a disk at `bfq` alone.

## The jobs' cgroup

The unit delegates the service's cgroup to it (`Delegate=yes`, with
`SIGIL_FACTORY_JOB_CGROUP=delegated` to say so). As it starts, the service makes two cgroups
under its own, `service`, which it moves itself into, and `jobs`, and every job process moves
itself into `jobs` before it becomes the command it runs. Only the memory and I/O controllers
are switched on for them, so niceness still orders CPU time between the service and the jobs.
`jobs` gets:

- `memory.high` at the machine's memory less a reserve for the service and the system (a
  quarter of it, at least 1 GB and at most 4 GB): past it the kernel takes memory back from the
  jobs first, their page cache before anything else, and slows them, rather than evicting the
  service's memory. Without it, a build's page cache, or a copy of a warm cache, fills the
  whole of memory, and the service's memory is read back from the busy disk.
- `io.prio.class` `idle`: every request of the jobs', the writes the kernel flushes later from
  their page cache included, is in the idle class, which `mq-deadline` serves last.

The service logs at start-up where the jobs' cgroup is and its limits, or why there is none:
an install from before this unit (`Delegate=yes`) until its next upgrade, cgroup v1, or a
control file the kernel refused. Without it, job processes share the service's cgroup, as
before. To see it: `systemd-cgls -u sigil-factory` lists the two cgroups and their processes,
and `cat /sys/fs/cgroup/system.slice/sigil-factory.service/jobs/memory.high` shows the limit.

The unit no longer sets `ProtectControlGroups=yes`, which makes `/sys/fs/cgroup` read-only to
the service and would keep it from making the jobs' cgroup. The service's user can write only
the cgroup delegated to it and those under it. A job's commands run as that user too, so one
that the sandbox let write there could move itself out of `jobs` or change its limits, which
would slow the service but reach nothing else; whether the sandbox lets them is not yet checked.

## Toolchains for your repos

The install script installs Node.js, npm and git. Any other compiler or runtime a repo's
build needs (Rust, Go, Python, .NET, Java) is installed on the machine by you, once, where
the service and every job can find it. A job runs the repo's setup commands, the agent's
own commands and the verification commands; a repo's [warm-up](../using-the-factory.md#warm-ups)
runs its commands. All of them find programs through the service's `PATH`, and all run as
the `sigil-factory` user inside the systemd unit and the sandbox.

**What a job can see.** This follows from the unit (`deploy/sigil-factory.service`) and the
factory's code:

- The service's `PATH` is systemd's default for a service, unless `factory.env` sets one.
  The agent and the commands are given the same `PATH`
  ([Environment](../using-the-factory.md#agent-runner)), and a repo can add folders to the
  end of it (`PATH=$PATH:<folders>`, in [A repo's environment](../using-the-factory.md#the-other-stages)).
  `/usr/local/bin` is on systemd's default.
- `ProtectHome=yes` hides `/home`, `/root` and `/run/user` from the service and so from
  every job. A toolchain installed in a person's home folder (`~/.cargo`, `~/.rustup`, nvm,
  pyenv, sdkman) is not there for a job.
- Each job's `HOME` is a fresh, empty folder of its own under the work folder, removed when
  the job ends; a warm-up has one of its own too. Anything a tool looks for under `~` by
  default (rustup's `~/.rustup`, cargo's `~/.cargo`, a version manager's shims) is empty in
  every job, unless a variable points the tool elsewhere.
- `ProtectSystem=strict` makes `/opt`, `/usr` and everything else read-only for the service.
  The sandbox also lets a job's commands write only their workspace, their `HOME` and their
  temporary folder. A
  toolchain folder is read, never written, by a job. A tool that writes into its own install
  folder while it runs fails there.
- The sandbox closes the data folder, the master key and other jobs' folders to a job's
  commands, and nothing in `/opt` or `/usr/local`. The account is not root and in no group
  of yours, so a file there must be readable by everyone: install with `umask 022` (the
  default for most accounts; `sudo` keeps yours). A toolchain installed under a stricter
  umask, such as 027 or 077, is unreadable to `sigil-factory`, and the job fails with
  "Permission denied".
- `PrivateDevices=yes` gives the service a `/dev` without hardware devices: no GPU
  (`/dev/dri`, `/dev/nvidia*`) is there. A test that needs a graphics adapter (wgpu,
  Vulkan, OpenGL) can use only a software one, such as Mesa's lavapipe for Vulkan
  (`sudo apt-get install mesa-vulkan-drivers`). **Not tried with the factory.**
- The commands reach only the hosts in "Hosts the agent's commands may reach". A tool that
  downloads anything at run time (rustup fetching the toolchain a `rust-toolchain.toml`
  names, a Go toolchain switch) needs its host there, and somewhere writable to put it.

**Rust, as the example.** Install the toolchain system-wide with rustup, as root, with a
readable umask:

```sh
sudo bash -c 'umask 022; curl --proto =https --tlsv1.2 -sSf https://sh.rustup.rs \
  | RUSTUP_HOME=/opt/rust/rustup CARGO_HOME=/opt/rust/cargo sh -s -- -y --no-modify-path --default-toolchain stable'
sudo bash -c 'umask 022; RUSTUP_HOME=/opt/rust/rustup CARGO_HOME=/opt/rust/cargo /opt/rust/cargo/bin/rustup component add clippy rustfmt'
```

Add every other toolchain or target the repo's `rust-toolchain.toml` names in the same way:
a job cannot install one, as `/opt/rust/rustup` is read-only to it.

Then give the jobs the programs. Either way, `cargo` and `rustc` in `/opt/rust/cargo/bin`
are rustup's proxies, which look for the toolchain in `$RUSTUP_HOME`, and by default that is
`~/.rustup`, empty in every job. So:

- **The real programs on the `PATH`.** Link the toolchain's own binaries into
  `/usr/local/bin`, where the service finds them with no change to the unit:

  ```sh
  sudo ln -sf /opt/rust/rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin/* /usr/local/bin/
  ```

  rustup's proxies are then not used, and a `rust-toolchain.toml` is not read: every job uses
  that one toolchain. Run it again after `rustup update`, as the folder's name stays the same
  but new programs may appear.
- **Or rustup's proxies, with `RUSTUP_HOME` set for the repo.** Give the repo the variables
  `RUSTUP_HOME=/opt/rust/rustup` and `PATH=$PATH:/opt/rust/cargo/bin`
  (`sudo sigil-factory set-environment <project> <repo> ...`, see
  [A repo's environment](../using-the-factory.md#the-other-stages)). A `rust-toolchain.toml`
  is then followed, as long as the toolchain it names is installed. Whether rustup runs with
  its home read-only for every command a job uses has **not been tried**.

Do not point `CARGO_HOME` at `/opt/rust/cargo`: cargo writes its registry index, its
downloads and its lock there, and the folder is read-only to a job. Leave it unset (cargo then
uses `$HOME/.cargo`, the job's own, and downloads the crates in every job), or use the repo's
warm cache, which [Warm-ups](../using-the-factory.md#warm-ups) describes with Rust as its
example: `CARGO_HOME` copied into the job's home folder, or read from the cache offline
together with the build output. A cargo home holds the crates and the registry, not the
toolchain, so it is the same with either way above.

**Check, then try it.** After changing `/usr/local/bin` or `factory.env`, restart the service
(`sudo systemctl restart sigil-factory`; a change to a repo's environment needs no restart),
and see the `PATH` the service runs with:

```sh
sudo cat /proc/$(systemctl show -p MainPID --value sigil-factory)/environ | tr '\0' '\n' | grep ^PATH
```

To set the whole `PATH` in `/etc/sigil-factory/factory.env` instead, write every folder out:
systemd does not expand `$PATH` in that file. An upgrade keeps the file. Then run a job on the
repo (the test stage, or a small work item) and read its verification output.

The commands above follow the factory's code and the unit; they have **not been tried end to
end on an installed factory**. The demo server built a Rust repo with its warm-up on
5 December 2026 ([live-checks.md](../live-checks.md)), but how its toolchain was installed
there is not recorded here. Report what does not work.

## Upgrade

```sh
cd ~/sigil-factory
git pull
sudo deploy/install.sh        # with the same --domain as before, if you used one
```

The script makes the package again, then drains the running service, stops it, copies the
package into place and starts it again. The drain is the installed admin command's
[`drain`](../admin-command.md#draining-before-a-stop): no queued job starts, and the script
waits for the running jobs to finish, saying which, for up to 30 minutes
(`--drain-minutes <1 to 240>`). Jobs still running at that deadline are cancelled, each
saying so on its work item (re-add the tag to run it again), and the upgrade goes on.
`--no-drain` skips the wait: the stop then cancels every running job at once. An upgrade
from a version whose admin command has no `drain` cannot drain: it says so and stops at
once. Queued jobs stay queued, and start once the new version is running. Database changes are applied at start-up. Settings, the master
key, the data folder and the work folder are left as they are. An upgrade from a version
before the work folder creates `/var/lib/sigil-factory-work`, adds `SIGIL_FACTORY_WORK_DIR`
to `factory.env`, and the service, when it starts, removes the `repos` and `workspaces`
folders it kept in `/var/lib/sigil-factory` and says so in its log: every repo is fetched
again on its next job. To go back to an earlier version, check out
that commit and run the script again; take a backup first, because a newer database may not
work with older code.

### From the pipeline, after each merge

The pipeline can upgrade a server itself after every build of `main` that passes: it sends
that build's install package over SSH, and the server installs it as above, draining first.
It uses a key of its own, which on the server can do nothing but hand over a package: its
forced command is `deploy/receive-package.sh`, which checks what came (a gzip tarball of at
most a gigabyte, holding the `sigil-factory` folder and nothing beside it, with no `..` and
no absolute path, of files, folders and symbolic links that lead inside the folder by a
relative path, as npm makes in `node_modules`, with nothing inside a link, and a
`sigil-factory-package.json`) and runs the installer in it
with `sudo`, without `--domain`, so Caddy is left as it was set up. The server must be Linux
on x64, like the package, and installed with this script once before.

**Whoever holds the deploy key can install any code on the server, and so run it as root.**
Keep it in the pipeline's secret variable `DeployKey` and nowhere else.

1. On your own machine, make the key, with no passphrase, since the pipeline cannot type one:
   `ssh-keygen -t ed25519 -N "" -C sigil-factory-deploy -f sigil-factory-deploy.key`.
2. On the server, as the user you install with (one that may run `sudo` without a password,
   as the default user of a cloud image may), add the public half to `~/.ssh/authorized_keys`
   with the forced command in front of it:

   ```
   command="/opt/sigil-factory/deploy/receive-package.sh",restrict ssh-ed25519 AAAA... sigil-factory-deploy
   ```

   `restrict` takes away the terminal and every kind of forwarding. Whatever the client asks
   for, the receiver runs, and a command given to `ssh` is ignored (it says so).
3. Note the server's host key line for the pipeline to trust: on your own machine, the
   server's line in `~/.ssh/known_hosts`, or `ssh-keyscan -t ed25519 <host>` (check it
   against the server's own, `/etc/ssh/ssh_host_ed25519_key.pub`, rather than take it on
   trust).
4. In the pipeline's **Variables** (Edit, then Variables), add `DeployKey`: the private half
   in base64, with **Keep this value secret** ticked. On Windows this puts it on the
   clipboard without showing it:
   `[Convert]::ToBase64String([IO.File]::ReadAllBytes("sigil-factory-deploy.key")) | Set-Clipboard`;
   on Linux or macOS, `base64 -w0 sigil-factory-deploy.key` (`base64 -i` on macOS). Then
   delete the key from your machine. The `.pub` stays on the server.
5. Add `DeployHost` (the server's name or address), `DeployUser` (the user from step 2) and
   `DeployHostKey` (the line from step 3). `DeployHost` must not be secret, since the step's
   condition reads it.

From then on each build of `main` shows **Deploy to the server**, with the installer's output.
A deploy that fails (the server unreachable, a package refused) is a warning on the build,
which still counts as passed; the server keeps the version it had. To stop deploying, remove
`DeployHost`, or the key's line on the server. Without `DeployHost` the step is skipped, so a
pipeline that is not set up for it runs as before.

The key is a secret variable rather than a secure file. Azure Pipelines checks a secure file
that a step names when a build is queued, whatever the step's condition, so a pipeline without
it could not run at all; and a variable set in the pipeline's settings cannot be read when the
YAML is compiled, so the step could not be left out for such a pipeline instead (builds 321
and 344, 27 November 2026). A secret variable is masked in the log, is given only to the step
that maps it, and is written to the agent's temporary folder for the `ssh` call alone.

## Back up and restore

Two things matter: the master key and the database. Repos and workspaces are fetched again
when needed.

```sh
sudo install -d -o sigil-factory /var/backups/sigil-factory
sudo sigil-factory backup /var/backups/sigil-factory/factory-$(date +%F).db
```

The command takes a complete, consistent copy while the service keeps running, and never
overwrites an existing file. For one every night, add a line with `sudo crontab -e`:

```
15 2 * * * /usr/local/bin/sigil-factory backup /var/backups/sigil-factory/factory-$(date +\%F).db
```

Old backups are not removed for you. Keep the master key and the database backups in
different places: together they are enough to read the stored credentials.

To restore, stop the service, put the backup in place of the database, and start it again.
It only opens with the master key it was made under.

```sh
sudo systemctl stop sigil-factory
sudo install -o sigil-factory -g sigil-factory -m 0640 /var/backups/sigil-factory/factory-2026-11-24.db /var/lib/sigil-factory/factory.db
sudo rm -f /var/lib/sigil-factory/factory.db-wal /var/lib/sigil-factory/factory.db-shm
sudo systemctl start sigil-factory
```

## Export the audit log

The audit log is chained with hashes, and the service can write the new entries to a folder
once a day; a check then compares the database with what was exported. What that protects
against is in [Tamper evidence](../dashboard.md#tamper-evidence). It is off until a folder
is set, and it only helps if the folder is not on the same storage as the database, or is
copied off the machine.

```sh
sudo install -d -o sigil-factory -g sigil-factory -m 0750 /mnt/audit/sigil-factory
sudo sigil-factory set-audit-export /mnt/audit/sigil-factory
sudo sigil-factory export-audit
sudo sigil-factory verify-audit
```

Good places on Linux:

- A mount of other storage: a second disk, or an NFS or SMB share (`/mnt/...`), writable
  by the `sigil-factory` user. Make sure it is mounted before the service starts
  (`RequiresMountsFor=/mnt/audit` in a drop-in for the unit), or the first export after a
  boot fails and is tried again the next day.
- A local folder that something ships elsewhere: `rsync` or `rclone copy` from cron to
  another machine or to object storage, or the folder your backup agent (restic, borg)
  already covers. Use a copy, never a sync that deletes or overwrites at the far end; the
  point is that the far copy cannot be changed from this machine. An append-only or
  object-locked target is best.

Not `/var/lib/sigil-factory`: a folder beside the database protects nothing. On WSL2, a
folder under `/mnt/c` is on the Windows disk, which is the same machine.

Files are only ever added. To check a copy held elsewhere against the database, bring it
back read-only and run `sudo sigil-factory verify-audit --against <folder>`. For a daily
alert, run `verify-audit` from cron: it ends with exit code 1 when anything is wrong.

## Keeping the master key in a systemd credential

By default the key is a file only the service user can read. systemd can keep it encrypted
with the machine's own key (and its TPM, when there is one) instead, and hand it to the
service when it starts.

How the two fit together:

- The service looks for the key in the file named by `SIGIL_FACTORY_MASTER_KEY_FILE`. Only
  when that setting is absent does it use the credential systemd gives it. A setting that
  names a file that is not there stops the service from starting; it does not fall back to
  the credential.
- systemd gives the credential to the service only. The admin command (`sudo sigil-factory`)
  runs outside the service, so it never sees the credential: it knows the key only through
  `SIGIL_FACTORY_MASTER_KEY_FILE` in `factory.env`.

So with the key in a credential, the service runs, and every admin command that does not
need the key works as before: `status` (which reports the credentials as locked), the
settings commands, `backup`, `retention` and the audit commands. The commands that need the
key answer "No master key is configured": `set-credential`, `delete-credential`,
`create-webhooks`, `disable-webhooks`, `add-user`, `reset-password`, `set-role`,
`remove-user` and `rotate-master-key`. Do those from the dashboard, or put the key back for them as
described below.

To move the key into a credential:

1. Encrypt it:

   ```sh
   sudo systemd-creds encrypt --name=sigil-factory-master-key \
     /etc/sigil-factory/master.key /etc/sigil-factory/master.key.cred
   ```

2. Remove the `SIGIL_FACTORY_MASTER_KEY_FILE` line from `/etc/sigil-factory/factory.env`.
3. Uncomment `LoadCredentialEncrypted=` in `/etc/systemd/system/sigil-factory.service`.
4. Run `sudo systemctl daemon-reload && sudo systemctl restart sigil-factory`, and check on
   the dashboard's Health screen that the credential store is unlocked.
5. Only then move the plain `master.key` off the machine to your backup.

An upgrade replaces the unit file, so uncomment the line again afterwards.

To run an admin command that needs the key:

1. Put the plain key back at `/etc/sigil-factory/master.key` from your backup, owned by
   `sigil-factory` with mode `0400`.
2. Put the line `SIGIL_FACTORY_MASTER_KEY_FILE=/etc/sigil-factory/master.key` back in
   `/etc/sigil-factory/factory.env`.
3. Run the command.
4. Take the line out of `factory.env` again, and then move the plain key off the machine
   again. In that order: while the line is there the service reads the file if it is
   restarted, and does not start if the file has gone.

## Rotate the master key

Replace the master key when it may have been seen by someone who should not have it, or
when your policy says to. Everything stored is sealed again with a new key; nothing has to
be entered again. What the command does and guarantees is in
[The admin command](../admin-command.md#rotating-the-master-key).

**Not yet run on Linux.** The command itself is tested on every build, and has been run by
hand on Windows. The steps below, with these paths and `systemctl`, have not been run on a
Linux install. Take the backup in step 1, and report what does not work.

1. Stop the service and take a backup. The backup opens only with the old key.

   ```sh
   sudo systemctl stop sigil-factory
   sudo sigil-factory backup /var/backups/sigil-factory/factory-before-rotation-$(date +%F).db
   ```

2. See what a rotation would do. If it lists something the current key cannot read, enter
   that again first, or add `--skip-unreadable` in the next step to leave it as it is.

   ```sh
   sudo sigil-factory rotate-master-key --check
   ```

3. Rotate. The admin command runs as the `sigil-factory` user, which cannot write in
   `/etc/sigil-factory`, so the new key goes into the data folder first.

   ```sh
   sudo sigil-factory rotate-master-key /var/lib/sigil-factory/master.key.new
   ```

   It refuses if the service still answers. If it fails, nothing has changed and the new
   file is gone; start the service again and look into the message.

4. Put the new key where the service reads it, and keep the old one beside it for now.

   ```sh
   sudo mv /etc/sigil-factory/master.key /etc/sigil-factory/master.key.old
   sudo install -m 0400 -o sigil-factory -g sigil-factory /var/lib/sigil-factory/master.key.new /etc/sigil-factory/master.key
   sudo rm /var/lib/sigil-factory/master.key.new
   ```

5. Start the service and check. The "Master key" line must show the new fingerprint the
   command printed, and no credential may be listed as unreadable. Then sign in to the
   dashboard; people who were signed in still are.

   ```sh
   sudo systemctl start sigil-factory
   sudo sigil-factory status
   ```

6. Back up the new `/etc/sigil-factory/master.key` somewhere safe, apart from the database
   backups, and take a new database backup.

7. Only then destroy the old key.

   ```sh
   sudo shred -u /etc/sigil-factory/master.key.old
   ```

Database backups made before the rotation, the one from step 1 included, open only with
the old key. Destroy them along with it, or keep a copy of the old key locked away with
the ones you still need and nowhere else.

To go back before step 7: stop the service, put `master.key.old` back as `master.key`,
restore the backup from step 1 as shown under "Back up and restore", and start the service.

### With the key in a systemd credential

The admin command reads the key from a file, so the plain key has to be on the machine
while you rotate.

1. Stop the service. Put the current plain key back at `/etc/sigil-factory/master.key` from
   your backup, owned by `sigil-factory` with mode `0400`, and put the line
   `SIGIL_FACTORY_MASTER_KEY_FILE=/etc/sigil-factory/master.key` back in
   `/etc/sigil-factory/factory.env`.
2. Do steps 1 to 4 above.
3. Check the database against the new key before the service starts:
   `sudo sigil-factory status`.
4. Encrypt the new key for systemd, keeping the old credential for now, and take the line
   out of `factory.env` again:

   ```sh
   sudo mv /etc/sigil-factory/master.key.cred /etc/sigil-factory/master.key.cred.old
   sudo systemd-creds encrypt --name=sigil-factory-master-key \
     /etc/sigil-factory/master.key /etc/sigil-factory/master.key.cred
   ```

5. Start the service, and check on the dashboard's Health screen that the credential store
   is unlocked and that you can sign in.
6. Move the new plain `master.key` off the machine to your backup. Only then destroy the
   old key: `sudo shred -u /etc/sigil-factory/master.key.old` and
   `sudo rm /etc/sigil-factory/master.key.cred.old`.

## Troubleshoot

Start with [Setting up and troubleshooting](setting-up.md#troubleshoot). Specific to Linux:

**The service will not start.** `sudo journalctl -u sigil-factory -n 50 --no-pager` shows
why. A message about the master key means the key file is missing or unreadable by the
`sigil-factory` user.

**A job fails saying the agent's sandbox could not run.** The message quotes Claude Code.
`bwrap` or `socat` not found: `sudo apt-get install bubblewrap socat`. "Sandboxing requires
WSL2": convert the distribution with `wsl --set-version <distribution> 2`. `setting up uid
map: Permission denied`, or anything about user namespaces: AppArmor, see "The agent's
sandbox" above. `Can't mount proc`: see the last point there.

**A job fails saying the sandbox for the repo's setup and verification commands could not
run.** The message quotes the sandbox runtime. "Sandbox dependencies not available" with
bubblewrap, socat or ripgrep: `sudo apt-get install bubblewrap socat ripgrep`. A line
beginning `bwrap:` is bubblewrap's own, and the points above about AppArmor, user
namespaces and `/proc` apply. A command that ran and failed because the sandbox refused it
something is a failed verification instead: the end of its output says what (a host in a
`<sandbox_violations>` block; a file as the command's own "No such file or directory" or
"Read-only file system").

**A build cannot download its packages in a job.** The agent's commands reach only the hosts
in "Hosts the agent's commands may reach" (Settings, under Agent sandbox; or
`sudo sigil-factory allowed-hosts <host,host,...>`), by default the common package
registries. Add your own feeds there, for the whole factory or for one project or repo.

**A job fails saying a process was killed with SIGKILL.** Most often the machine ran out of
memory: see [Memory for heavy builds](#memory-for-heavy-builds). The factory itself kills a
command only when it runs past its time limit, which the failure says instead.

**A build tool cannot write somewhere.** The unit lets the service write only under
`/var/lib/sigil-factory` (its home folder), `/var/lib/sigil-factory-work` and a private
`/tmp`. A tool that insists on another location needs that path added to `ReadWritePaths=`
in the unit file. So does a work folder moved elsewhere with `SIGIL_FACTORY_WORK_DIR`.

**The dashboard says "Failed to fetch" now and then while jobs build.** If the service's log
has gaps of tens of seconds at those times, with nothing logged at all, its disk is the
likely cause: see [The work folder's disk](#the-work-folders-disk) and
[The kernel's writeback and swap settings](#the-kernels-writeback-and-swap-settings).
`iostat -x 5` (in `sysstat`) shows the disk's queue and wait times, and
`cat /proc/pressure/io` how much of the time tasks waited for it.

**The service says the work folder is inside the data folder.** `SIGIL_FACTORY_WORK_DIR`
must name a folder outside `SIGIL_FACTORY_DATA_DIR` that does not hold it or the master key
file. Without the line the work folder is the data folder's path with `-work` added.

**The certificate was not issued.** `sudo journalctl -u caddy -n 50`. The host name must
resolve to this machine and ports 80 and 443 must be reachable from the internet.

**git asks for a password on every pull (WSL2).** Set up the credential helper as described
under "Before you start".

## Start again from nothing

This deletes the factory's database, its master key and the built application. The repo
checkout stays.

```sh
sudo systemctl stop sigil-factory
sudo rm -rf /var/lib/sigil-factory /var/lib/sigil-factory-work /etc/sigil-factory /opt/sigil-factory
cd ~/sigil-factory && git pull && sudo deploy/install.sh
```

## Remove

```sh
sudo systemctl disable --now sigil-factory
sudo rm -f /etc/systemd/system/sigil-factory.service /usr/local/bin/sigil-factory
sudo rm -rf /etc/systemd/system/sigil-factory.service.d
sudo systemctl daemon-reload
sudo rm -f /etc/sysctl.d/60-sigil-factory.conf
sudo sysctl -w vm.swappiness=60 vm.dirty_background_ratio=10 vm.dirty_ratio=20
sudo rm -f /etc/udev/rules.d/60-sigil-factory-io.rules
sudo udevadm control --reload
sudo rm -rf /opt/sigil-factory /etc/sigil-factory /var/lib/sigil-factory /var/lib/sigil-factory-work
sudo userdel sigil-factory
```

The `sysctl` line puts the kernel's default writeback and swap settings back at once, as the
next boot would; if you had values of your own before the install, set those instead. A disk
the script set to `mq-deadline` keeps it until the next boot; to put it back at once,
`echo none | sudo tee /sys/block/<disk>/queue/scheduler`.

If you installed with `--domain`, also restore `/etc/caddy/Caddyfile` or remove Caddy.

The system packages the script installed stay: Node.js, git, the sandbox's bubblewrap, socat
and ripgrep, and the PDF tools. Other software may use them, so remove only those nothing
else needs, for the PDF tools with
`sudo apt-get remove poppler-utils qpdf python3-pypdf` (`apt-get autoremove` then takes the
libraries they brought). Leave `python3` itself: Ubuntu's own tools use it.
