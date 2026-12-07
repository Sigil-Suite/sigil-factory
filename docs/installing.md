# Installing

The ways to run the factory, in brief. Each platform has a full playbook: [Linux and WSL2](playbooks/linux.md), [macOS](playbooks/macos.md), [Windows](playbooks/windows.md).

## Options

There are four ways to run the factory. All of them need Node.js 24 or later, install the
same package (see [The package](#the-package)), keep the same kind of settings file, and
are upgraded by pulling the repo and running the same script again; settings, the master
key, the data folder and the work folder are never overwritten. Each installer creates the
work folder, which holds the repo clones and job workspaces apart from the data folder, and
adds `SIGIL_FACTORY_WORK_DIR` to a settings file written before it existed.

An upgrade of a running service is [drained](admin-command.md#draining-before-a-stop) before
the stop: no queued job starts, and the installer waits for the running jobs to finish, for
up to 30 minutes, before it replaces the code. Jobs still running then are cancelled, and the
upgrade goes on. `--drain-minutes <1 to 240>` (`-DrainMinutes` on Windows) sets the wait, and
`--no-drain` (`-NoDrain`) skips it. A fresh install has nothing to drain.

| Where | Command | Runs as | Status |
|---|---|---|---|
| [Debian or Ubuntu, including WSL2](playbooks/linux.md) | `sudo deploy/install.sh` | systemd service, dedicated `sigil-factory` user | Run on Ubuntu 24.04 under WSL2 (installs and upgrades), and as a fresh install with `--domain` on an Azure VM with Ubuntu 24.04 on 27 November 2026 |
| [macOS](playbooks/macos.md) | `sudo deploy/install-macos.sh` | launchd service, dedicated `_sigilfactory` user | Syntax-checked only; not yet run on a Mac |
| [Windows](playbooks/windows.md) | `deploy\install-windows.ps1` (as administrator) | Scheduled task at boot, as the user who installed it | Build, settings and service script run, before it installed the package; registering the task not yet run |
| Any of them, from source | `npm run build`, then `node apps/server/dist/index.js` | You, in a terminal | How the service was developed |

Version 1 supports Linux only: Debian or Ubuntu, WSL2 included. The macOS and Windows
installers are for Version 2, and are in the repo as they stand, untried or part-tried as the
table says.

Follow the playbook for your platform: it covers installing, the first sign-in, upgrading,
backing up and removing. [Setting up and troubleshooting](playbooks/setting-up.md) is the
same for all of them.

### From source

See the [README](../README.md#get-started). Set `SIGIL_FACTORY_DATA_DIR` and `SIGIL_FACTORY_MASTER_KEY_FILE`
(and `SIGIL_FACTORY_WORK_DIR` to put the clones and workspaces somewhere other than beside the data folder),
create a key with `npm run factory -- generate-master-key <file>`, and run
`node apps/server/dist/index.js`. Nothing starts it again after a restart of the machine.

### The package

What an installer copies into place is the package, and nothing else: a folder made by
`scripts/package.mjs` (`npm run package -- --out <folder>`) from a built checkout. It holds:

- the built server, the shared package and the dashboard (`dist`);
- what the server reads at run time: the stage prompts (`apps/server/prompts`), the
  database migrations (`apps/server/drizzle`) and the reference suite's fixture
  (`apps/server/reference`);
- `deploy/`, whose service definitions, admin command and settings example the installers
  copy from the installed folder, and whose scripts the macOS and Windows services run;
- `docs/`, the README, `SECURITY.md`, `LICENSE`, `NOTICE` and `THIRD-PARTY-NOTICES.md`;
- the server's packages, installed with `npm ci --omit=dev`;
- `sigil-factory-package.json`: the version, the commit, and the platform and processor it
  was made for.

It leaves out the sources, the tests, the live checks, the browser tests, the migrations
tool, the [work item skill](work-item-skill.md) and the code that writes it, the build and
test tools (Vitest, Playwright, ESLint, TypeScript, Vite, drizzle-kit),
coverage reports and anything the checkout does not track, such as `.claude/` and `data/`.
The script fails if a build or test tool ends up among the installed packages. What goes in
is listed once, in `INCLUDED` and `LEFT_OUT` at the top of the script.

Each installer, run from a checkout, makes the package first (`--build`: in a temporary
copy of the checkout less what git ignores, so the checkout itself is not touched) and
installs that. Each also takes a package made elsewhere: `--package <file or folder>` on Linux and
macOS, `-Package` on Windows, given the `.tar.gz` or the folder unpacked from it; or run
the installer from inside an unpacked package. The pipeline publishes one for Linux on x64
with every build of `main`, as the artifact `sigil-factory-linux-x64`. A package works only
on the operating system and processor it was made on, because the Claude Agent SDK and the
database driver include programs built for one platform; the installers check
`sigil-factory-package.json` and refuse one made for another machine.

### Disk for large builds

A factory whose repos build large output, such as Rust, needs more of its disk than of its
CPUs or memory. On the demo server (bug 699) two Rust jobs at once saturated a 64 GB Azure
Standard SSD, which also held the data folder and the swap file, and the service stopped
answering for up to a minute. For such repos:

- Put the work folder (`SIGIL_FACTORY_WORK_DIR`) on a disk of its own, apart from the data
  folder, whose database is written all the time a job runs.
- Prefer a premium or NVMe SSD to a small standard one: a cloud disk's throughput grows with
  its size and tier.
- Size it for the warm caches (up to "Most disk all warm caches may use"; the demo's held
  15 GB), plus a copy of the repo's cache and its build output in each running job's
  workspace, plus the clones.
- Keep swap off that disk, and trim it with `fstrim` on a schedule rather than the `discard`
  mount option, which trims each deleted build tree in the same queue as everything else.
- The recommended number of jobs at once counts CPUs and memory only, not the disk: lower
  Jobs at once until the disk keeps up.

The [Linux playbook](playbooks/linux.md#the-work-folders-disk) says how to move the work
folder to a disk of its own.

### After installing

Open the dashboard. With no account yet it asks for the one-time setup code the service
wrote to its log; each install script prints the command that shows it. Then follow
[Setting up](playbooks/setting-up.md).

### Ports

The service listens on `127.0.0.1:8787`. Change `SIGIL_FACTORY_PORT` (and
`SIGIL_FACTORY_HOST`, to listen on another address) in the settings file and restart the
service. With Caddy in front, change the port in `/etc/caddy/Caddyfile` to match. The
service does not speak HTTPS itself, so keep it on `127.0.0.1` unless a reverse proxy is in
front of it.

### A reverse proxy of your own

A running job's page is fed by a long-lived event stream, `GET /api/jobs/:id/stream`. A proxy
has to pass each message on as it is written: it must not buffer that response, and must not
compress it. Caddy before 2.7, which is what Ubuntu's package installs, compresses a stream
and holds it until it closes, so the page stays empty until the job ends. The service marks
the stream `content-encoding: identity` so that Caddy leaves it alone, and the Caddyfile in
`deploy/` keeps that path out of compression as well.

`install.sh` writes `/etc/caddy/Caddyfile` only when it is run with `--domain`; an upgrade
leaves the file as it is. To take a change to `deploy/Caddyfile` on a machine that is already
set up, edit `/etc/caddy/Caddyfile` by hand and run `sudo systemctl reload caddy`.

To check an installed factory, open a running job's page with the browser's developer tools
on the Network tab and pick the request named `stream`. Its response headers should show
`content-encoding: identity`, and its EventStream tab should gain a line each time the agent
does something. `zstd`, `gzip` or `br` there, or an EventStream tab that stays empty while
the job's **Live** mark shows, means something in front of the service is holding the stream.

### Files in `deploy/`

| File | What it is |
|---|---|
| `install.sh`, `sigil-factory.service`, `sigil-factory`, `Caddyfile` | Linux: installer, systemd unit, admin command, HTTPS reverse proxy |
| `install-macos.sh`, `com.sigilfactory.server.plist`, `run-service-macos`, `sigil-factory-macos` | macOS: installer, launchd service, the script it runs, admin command |
| `install-windows.ps1`, `run-service-windows.ps1`, `sigil-factory.ps1`, `settings-windows.ps1` | Windows: installer, the script the task runs, admin command, settings loader |
| `factory.env.example` | The bootstrap settings file: address, port, data folder, work folder, key file path, log level. No secrets |
