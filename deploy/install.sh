#!/usr/bin/env bash
# Copyright 2026 Michael Liang
# SPDX-License-Identifier: Apache-2.0
#
# Installs or upgrades Sigil Factory on a Debian or Ubuntu machine.
#
#   sudo deploy/install.sh                       # the service only, on 127.0.0.1:8787
#   sudo deploy/install.sh --domain factory.example.com   # also Caddy with HTTPS
#   sudo deploy/install.sh --package sigil-factory-linux-x64.tar.gz   # a package made elsewhere
#   sudo deploy/install.sh --drain-minutes 60    # let running jobs finish for up to an hour first
#   sudo deploy/install.sh --no-drain            # stop at once, cancelling running jobs
#
# Run it from a checkout of the repository: it makes the package from the checkout
# (scripts/package.mjs) and installs that. Or give it a package the pipeline published,
# as the .tar.gz or its unpacked folder, or run it from inside an unpacked package. It is
# safe to run again: it never overwrites the settings file, the master key, the data
# folder or the work folder; it only adds a setting the settings file lacks.
#
# An upgrade of a running service drains it before the stop: the installed admin command
# (sigil-factory drain) holds the queue and waits for the running jobs to finish, for up to
# --drain-minutes (30 by default, 1 to 240). At that deadline the service cancels what is
# still running, and the upgrade goes on. --no-drain skips the wait.
#
# What it sets up
#   /opt/sigil-factory            the package: the built application (replaced on every run)
#   /etc/sigil-factory/factory.env   non-secret settings (kept)
#   /etc/sigil-factory/master.key    the master key (created once, kept)
#   /var/lib/sigil-factory        the data folder and the service user's home (kept)
#   /var/lib/sigil-factory-work   the work folder: repo clones and job workspaces (kept)
#   sigil-factory.service         the systemd unit
#   sigil-factory.service.d/wsl.conf   on WSL2 only: hides Windows from the service
#   /etc/sysctl.d/60-sigil-factory.conf   the kernel's writeback and swap settings (replaced on every run)
#   /etc/udev/rules.d/60-sigil-factory-io.rules   the I/O scheduler of the folders' disks (replaced on every run)
#   /usr/local/bin/sigil-factory  the admin command
#
# No credential is ever written by this script. Store them afterwards with
# `sudo sigil-factory set-credential <name>`.

set -euo pipefail

APP_DIR=/opt/sigil-factory
ETC_DIR=/etc/sigil-factory
DATA_DIR=/var/lib/sigil-factory
# The repo clones and job workspaces, where the agents work: apart from the data folder,
# which holds the database and the sealed credentials.
WORK_DIR=/var/lib/sigil-factory-work
SERVICE_USER=sigil-factory
NODE_MAJOR=24
MIN_NODE_MAJOR=24
DOMAIN=""
PACKAGE=""
DRAIN=yes
DRAIN_MINUTES=30
ADMIN_COMMAND=/usr/local/bin/sigil-factory

while [ $# -gt 0 ]; do
  case "$1" in
    --domain)
      [ $# -ge 2 ] || { echo "--domain needs a host name" >&2; exit 2; }
      DOMAIN="$2"
      shift 2
      ;;
    --package)
      [ $# -ge 2 ] || { echo "--package needs a .tar.gz file or a folder" >&2; exit 2; }
      PACKAGE="$2"
      shift 2
      ;;
    --drain-minutes)
      [ $# -ge 2 ] || { echo "--drain-minutes needs a number of minutes" >&2; exit 2; }
      DRAIN_MINUTES="$2"
      shift 2
      ;;
    --no-drain)
      DRAIN=no
      shift
      ;;
    -h|--help)
      sed -n '/^# Installs or upgrades/,/^$/p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done
if ! printf '%s' "$DRAIN_MINUTES" | grep -Eq '^[0-9]{1,3}$' || [ "$DRAIN_MINUTES" -lt 1 ] || [ "$DRAIN_MINUTES" -gt 240 ]; then
  echo "--drain-minutes is a whole number of minutes from 1 to 240." >&2
  exit 2
fi

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this script as root (sudo deploy/install.sh)." >&2
  exit 1
fi
if ! command -v apt-get >/dev/null 2>&1; then
  echo "This script supports Debian and Ubuntu (apt-get was not found)." >&2
  exit 1
fi
if [ -n "$DOMAIN" ] && ! printf '%s' "$DOMAIN" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$'; then
  echo "\"$DOMAIN\" is not a host name." >&2
  exit 2
fi

SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PACKAGE_INFO=sigil-factory-package.json
# Run from inside an unpacked package, the package is the folder it is in.
if [ -z "$PACKAGE" ] && [ -f "$SOURCE_DIR/$PACKAGE_INFO" ]; then
  PACKAGE="$SOURCE_DIR"
fi
if [ -z "$PACKAGE" ] && { [ ! -f "$SOURCE_DIR/scripts/package.mjs" ] || [ ! -d "$SOURCE_DIR/apps/server" ]; }; then
  echo "Run this script from a checkout of the Sigil Factory repository, or give it a package with --package." >&2
  exit 1
fi
if [ -n "$PACKAGE" ] && [ ! -e "$PACKAGE" ]; then
  echo "$PACKAGE does not exist." >&2
  exit 2
fi

say() { printf '\n== %s\n' "$1"; }

# Stops the service before its code is replaced, and sets WAS_ACTIVE. A running service is
# drained first, unless --no-drain was given: the installed admin command holds the queue and
# waits for the running jobs, up to --drain-minutes, and the service cancels what is still
# running at that deadline. A drain that does not end with every job finished (the deadline,
# or an admin command too old to drain) is no reason to stop the upgrade: the stop follows,
# and cancels what is left. A fresh install has nothing to stop.
stop_service() {
  WAS_ACTIVE=no
  if ! systemctl is-active --quiet sigil-factory.service; then
    return 0
  fi
  WAS_ACTIVE=yes
  if [ "$DRAIN" = yes ] && [ -x "$ADMIN_COMMAND" ]; then
    say "Draining: letting running jobs finish, for up to $DRAIN_MINUTES minutes"
    if ! "$ADMIN_COMMAND" drain --deadline "$DRAIN_MINUTES" --reason "Upgrade by deploy/install.sh"; then
      echo "The drain did not end with every job finished (see above). The upgrade goes on; the stop cancels whatever is still running."
    fi
  fi
  systemctl stop sigil-factory.service
}

say "Installing system packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
# bubblewrap and socat are the agent's sandbox: Claude Code confines the shell commands an
# agent runs with them, and the factory refuses to run those commands without it. The factory
# runs a repo's setup and verification commands in the same sandbox, through Anthropic's sandbox
# runtime, which needs ripgrep too.
apt-get install -y -qq ca-certificates curl git gnupg rsync bubblewrap socat ripgrep >/dev/null
echo "Installed bubblewrap $(bwrap --version 2>/dev/null | awk '{print $2}'), socat and ripgrep for the sandbox"
# Ubuntu 24.04 and later keep capabilities from the user namespaces the sandbox needs in two
# ways: the setting kernel.apparmor_restrict_unprivileged_userns, and the AppArmor profile
# bwrap-userns-restrict, which confines what bubblewrap starts (the sandbox runtime's seccomp
# helper among it). Either makes every sandboxed command fail. The script changes neither: see
# "The agent's sandbox" in docs/playbooks/linux.md.
if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 1 ] && [ ! -e /etc/apparmor.d/bwrap ]; then
  echo "WARNING: this kernel restricts unprivileged user namespaces (kernel.apparmor_restrict_unprivileged_userns=1)" >&2
  echo "and there is no /etc/apparmor.d/bwrap profile allowing them, so the sandbox may not start and" >&2
  echo "the jobs of every stage with a shell would fail. See \"The agent's sandbox\" in docs/playbooks/linux.md." >&2
fi
if [ -e /etc/apparmor.d/bwrap-userns-restrict ] && [ -d /sys/kernel/security/apparmor ]; then
  echo "WARNING: the AppArmor profile bwrap-userns-restrict is installed. It keeps capabilities from what" >&2
  echo "bubblewrap starts, so the sandbox for a repo's setup and verification commands may not start." >&2
  echo "See \"The agent's sandbox\" in docs/playbooks/linux.md." >&2
fi
# The PDF tools: an agent reads a PDF among a job's reference files with them, as the prompts of
# the stages with a shell say. pdftotext and pdfinfo come with poppler-utils; qpdf mends and
# splits a PDF; pypdf is the fallback, from python3. Each is a system tool the agent runs as a
# command, not linked into the factory (see THIRD-PARTY-NOTICES.md). They are installed on
# every run, so an upgrade adds them to an install from before them.
pdf_packages=(python3 poppler-utils qpdf)
# python3-pypdf is not in every release this script supports: without it, pdftotext is all.
if apt-cache show python3-pypdf >/dev/null 2>&1; then
  pdf_packages+=(python3-pypdf)
fi
apt-get install -y -qq "${pdf_packages[@]}" >/dev/null
# A package's version, or nothing when it is not installed (removed with its settings kept included).
package_version() { dpkg-query -W -f="\${db:Status-Status} \${Version}" "$1" 2>/dev/null | sed -n 's/^installed //p'; }
echo "Installed poppler-utils $(package_version poppler-utils) (pdftotext, pdfinfo) and qpdf $(package_version qpdf) for reading PDF reference files"
if [ -n "$(package_version python3-pypdf)" ]; then
  echo "Installed python3-pypdf $(package_version python3-pypdf), the fallback when pdftotext gives no text"
else
  echo "WARNING: python3-pypdf is not in this release's packages, so agents have no pypdf to fall back on" >&2
  echo "when pdftotext gives no text for a PDF reference file; they read it with Claude's Read tool instead." >&2
fi

# The system libraries headless Chromium needs, for a repo whose checks drive a browser (bug 642):
# Playwright's Chromium, Chrome for Testing and ChromeDriver all load them, and a job cannot
# install them, since its commands run without root. The browser itself comes from the repo's
# own setup commands or warm-up. Ubuntu 24.04 and Debian 13 renamed some of the libraries for
# 64-bit time (libasound2t64); older releases have the old names, which on the newer ones are
# only virtual packages, so the new name is taken where the release has it.
BROWSER_LIBRARIES=(libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libcairo2 libcups2 libdbus-1-3 libdrm2 libgbm1 libglib2.0-0 libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2)
browser_packages() {
  local library
  for library in "${BROWSER_LIBRARIES[@]}"; do
    if apt-cache show "${library}t64" >/dev/null 2>&1; then
      echo "${library}t64"
    elif apt-cache show "$library" >/dev/null 2>&1; then
      echo "$library"
    else
      echo "WARNING: neither ${library}t64 nor $library is in this release's packages, so a headless browser may not start in a job" >&2
    fi
  done
}
mapfile -t browser_libraries < <(browser_packages)
if [ "${#browser_libraries[@]}" -gt 0 ]; then
  apt-get install -y -qq --no-install-recommends "${browser_libraries[@]}" >/dev/null
fi
echo "Installed ${#browser_libraries[@]} of ${#BROWSER_LIBRARIES[@]} system libraries for a headless browser"

node_major() { node --version 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/'; }
if ! command -v node >/dev/null 2>&1 || [ "$(node_major)" -lt "$MIN_NODE_MAJOR" ]; then
  say "Installing Node.js $NODE_MAJOR from NodeSource"
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
  apt-get update -qq
  apt-get install -y -qq nodejs >/dev/null
fi
echo "Node.js $(node --version), git $(git --version | awk '{print $3}')"

say "Creating the service user and folders"
if ! id "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
fi
install -d -m 0750 -o "$SERVICE_USER" -g "$SERVICE_USER" "$DATA_DIR"
install -d -m 0750 -o root -g "$SERVICE_USER" "$ETC_DIR"
install -d -m 0755 -o root -g root "$APP_DIR"

# What is installed is the package and nothing else: scripts/package.mjs decides what is in
# it, for all three installers. It is made, or unpacked, before the service is stopped.
TEMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TEMP_DIR"' EXIT
if [ -z "$PACKAGE" ]; then
  say "Making the package from $SOURCE_DIR"
  node "$SOURCE_DIR/scripts/package.mjs" --build --out "$TEMP_DIR/sigil-factory"
  PACKAGE_DIR="$TEMP_DIR/sigil-factory"
elif [ -d "$PACKAGE" ]; then
  PACKAGE_DIR="$(cd "$PACKAGE" && pwd)"
else
  say "Unpacking $PACKAGE"
  tar -xzf "$PACKAGE" -C "$TEMP_DIR"
  # The pipeline's tarball holds one folder, sigil-factory.
  PACKAGE_DIR="$TEMP_DIR/sigil-factory"
fi
if [ ! -f "$PACKAGE_DIR/$PACKAGE_INFO" ]; then
  echo "$PACKAGE is not a Sigil Factory package: it has no $PACKAGE_INFO." >&2
  exit 1
fi
# Some of the packages it holds are built for one operating system and processor.
case "$(uname -m)" in
  x86_64) HOST_ARCH=x64 ;;
  aarch64|arm64) HOST_ARCH=arm64 ;;
  *) HOST_ARCH="$(uname -m)" ;;
esac
if ! grep -q '"platform": "linux"' "$PACKAGE_DIR/$PACKAGE_INFO" || ! grep -q "\"arch\": \"$HOST_ARCH\"" "$PACKAGE_DIR/$PACKAGE_INFO"; then
  echo "The package was made for another machine (see $PACKAGE_INFO); this one is linux $HOST_ARCH." >&2
  exit 1
fi

stop_service
say "Copying the application"
rsync -a --delete "$PACKAGE_DIR"/ "$APP_DIR"/
chown -R root:root "$APP_DIR"
chmod -R go-w "$APP_DIR"

say "Writing settings"
if [ ! -f "$ETC_DIR/factory.env" ]; then
  install -m 0640 -o root -g "$SERVICE_USER" "$APP_DIR/deploy/factory.env.example" "$ETC_DIR/factory.env"
  echo "Created $ETC_DIR/factory.env"
else
  echo "Kept $ETC_DIR/factory.env"
  # Settings files written before the work folder existed lack it; the service would put it beside the data folder anyway.
  if ! grep -q '^SIGIL_FACTORY_WORK_DIR=' "$ETC_DIR/factory.env"; then
    printf '\n# The repo clones and job workspaces, apart from the data folder. Added by deploy/install.sh.\nSIGIL_FACTORY_WORK_DIR=%s\n' "$WORK_DIR" >> "$ETC_DIR/factory.env"
    echo "Added SIGIL_FACTORY_WORK_DIR=$WORK_DIR to $ETC_DIR/factory.env"
  fi
fi
# The folders the settings name; the unit's ReadWritePaths names the default ones.
DATA_IN_ENV="$(sed -n 's/^SIGIL_FACTORY_DATA_DIR=//p' "$ETC_DIR/factory.env" | tail -n 1)"
WORK_IN_ENV="$(sed -n 's/^SIGIL_FACTORY_WORK_DIR=//p' "$ETC_DIR/factory.env" | tail -n 1)"
install -d -m 0750 -o "$SERVICE_USER" -g "$SERVICE_USER" "${WORK_IN_ENV:-$WORK_DIR}"
# Builds write and delete a great deal in the work folder. On the data folder's disk, a slow
# one, that can hold up the factory's own database writes; a file system mounted with
# `discard` trims every deleted build tree at once, in the same queue. Neither stops the
# install: a fast disk copes, and the playbook says what to do.
if [ -d "${DATA_IN_ENV:-$DATA_DIR}" ] && [ "$(stat -c %d "${DATA_IN_ENV:-$DATA_DIR}")" = "$(stat -c %d "${WORK_IN_ENV:-$WORK_DIR}")" ]; then
  echo "Note: the work folder is on the same disk as the data folder. Jobs with large builds (Rust, say)"
  echo "can then slow the service on a slow disk: see \"The work folder's disk\" in docs/playbooks/linux.md."
fi
if findmnt -no OPTIONS --target "${WORK_IN_ENV:-$WORK_DIR}" 2>/dev/null | tr ',' '\n' | grep -qx discard; then
  echo "Note: the work folder's file system is mounted with discard, which trims each deleted build"
  echo "tree as it goes. Mount it without discard and let fstrim.timer trim it: see \"The work folder's"
  echo "disk\" in docs/playbooks/linux.md."
fi
if [ ! -f "$ETC_DIR/master.key" ]; then
  # 32 random bytes, base64. Readable by the service user only; never printed.
  (umask 077 && head -c 32 /dev/urandom | base64 > "$ETC_DIR/master.key")
  chown "$SERVICE_USER:$SERVICE_USER" "$ETC_DIR/master.key"
  chmod 0400 "$ETC_DIR/master.key"
  echo "Created $ETC_DIR/master.key. Back it up somewhere safe: without it the stored credentials and sign-ins cannot be read."
else
  echo "Kept $ETC_DIR/master.key"
fi

say "Installing the admin command and the service"
install -m 0755 -o root -g root "$APP_DIR/deploy/sigil-factory" /usr/local/bin/sigil-factory
install -m 0644 -o root -g root "$APP_DIR/deploy/sigil-factory.service" /etc/systemd/system/sigil-factory.service

# Under WSL2 a Linux process can list the Windows drives under /mnt and, through the
# interop sockets in /run/WSL, start Windows programs as the Windows user. The unit's
# other protections do not cover either, so both are hidden from the service and from
# the agents it starts. /mnt is replaced with an empty folder holding only
# /mnt/wsl/resolv.conf, which /etc/resolv.conf points at under WSL2: without it the
# service cannot resolve any host name.
WSL_DROPIN=/etc/systemd/system/sigil-factory.service.d/wsl.conf
if grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null; then
  # Hiding /mnt would hide a folder kept on a Windows drive from the service too.
  ON_WINDOWS_DRIVE=""
  case "${DATA_IN_ENV:-$DATA_DIR}" in
    /mnt|/mnt/*) ON_WINDOWS_DRIVE="data folder (SIGIL_FACTORY_DATA_DIR)" ;;
  esac
  case "${WORK_IN_ENV:-$WORK_DIR}" in
    /mnt|/mnt/*) ON_WINDOWS_DRIVE="work folder (SIGIL_FACTORY_WORK_DIR)" ;;
  esac
  if [ -n "$ON_WINDOWS_DRIVE" ]; then
    rm -f "$WSL_DROPIN"
    echo "WARNING: the $ON_WINDOWS_DRIVE is on a Windows drive, so the Windows drives are NOT hidden" >&2
    echo "from the service: an agent can read them and start Windows programs. Move it into the" >&2
    echo "Linux file system (in $ETC_DIR/factory.env) and run this again." >&2
  else
    install -d -m 0755 -o root -g root "$(dirname "$WSL_DROPIN")"
    printf '%s\n' \
      '# Written by deploy/install.sh because this machine is WSL2. See docs/playbooks/linux.md.' \
      '[Service]' \
      'TemporaryFileSystem=/mnt:ro' \
      'BindReadOnlyPaths=-/mnt/wsl/resolv.conf' \
      'InaccessiblePaths=-/run/WSL' > "$WSL_DROPIN"
    chmod 0644 "$WSL_DROPIN"
    echo "WSL2: the Windows drives and Windows programs are hidden from the service."
  fi
else
  rm -f "$WSL_DROPIN"
fi

# A job's build (cargo, say) writes gigabytes into the page cache. With the kernel's defaults a
# tenth to a fifth of memory may wait to be written, and it is flushed in bursts that hold a
# slow disk for half a minute; the service's own database writes and reads wait behind them, and
# so does its memory, which a swappiness of 60 lets the kernel swap out for the build's cache.
# The service then stops answering while the build runs (bug 699). These settings keep what may
# wait small, so it is written as it comes, and keep the service's memory in memory. Applied now
# and at every boot; a machine where they cannot be set (a container) installs without them.
SYSCTL_FILE=/etc/sysctl.d/60-sigil-factory.conf
cat > "$SYSCTL_FILE" <<'EOF'
# Written by deploy/install.sh for Sigil Factory, and replaced at each upgrade. See "The
# kernel's writeback and swap settings" in docs/playbooks/linux.md (bug 699).
#
# A job's build writes gigabytes. With the defaults (vm.dirty_ratio 20 and
# vm.dirty_background_ratio 10) it is flushed in bursts that hold a slow disk for half a
# minute, and the service's database writes wait behind them; with vm.swappiness 60 the
# kernel swaps the service's memory out for the build's page cache, and reading it back
# waits on the same disk. The service stops answering while the build runs. Here 64 MB may
# wait before writing starts in the background, and 256 MB before the writer itself has to
# wait; and swap is used only under real pressure.
vm.swappiness = 10
vm.dirty_background_bytes = 67108864
vm.dirty_bytes = 268435456
EOF
chmod 0644 "$SYSCTL_FILE"
if sysctl -q -p "$SYSCTL_FILE" >/dev/null; then
  echo "Set the kernel's writeback and swap settings ($SYSCTL_FILE)"
else
  echo "WARNING: the kernel's writeback and swap settings in $SYSCTL_FILE could not be applied (see above)." >&2
  echo "A job's large build can then stop the service answering on a slow disk: see \"The kernel's" >&2
  echo "writeback and swap settings\" in docs/playbooks/linux.md." >&2
fi

# A job's processes, and the cgroup the service keeps them in, are in the idle I/O class, so that
# the disk serves the service first. Only an I/O scheduler that honours I/O priorities makes that
# count: mq-deadline (or bfq). Many virtual and NVMe disks start at none, under which the class
# counts for nothing (bug 699). For each disk under the folders given that is at none,
# set_io_scheduler chooses mq-deadline now, and writes a udev rule that does so at every boot; a
# disk already at another scheduler is left as it is. The rules are written again on every run.
IO_RULES_FILE=/etc/udev/rules.d/60-sigil-factory-io.rules
SYS_BLOCK=/sys/block
set_io_scheduler() {
  local folder source_device disk scheduler_file schedulers serial match
  local io_rules="" io_disks=" "
  for folder in "$@"; do
    source_device="$(findmnt -n -o SOURCE --target "$folder" 2>/dev/null | head -n 1 || true)"
    # A btrfs subvolume is named after its device: /dev/sda2[/@].
    source_device="${source_device%%\[*}"
    case "$source_device" in
      /dev/*) ;;
      *) continue ;;
    esac
    for disk in $(lsblk -n -r -s -o NAME,TYPE "$source_device" 2>/dev/null | awk '$2 == "disk" { print $1 }'); do
      case "$io_disks" in
        *" $disk "*) continue ;;
      esac
      io_disks="$io_disks$disk "
      scheduler_file="$SYS_BLOCK/$disk/queue/scheduler"
      schedulers="$(cat "$scheduler_file" 2>/dev/null || true)"
      case " $schedulers " in
        *" mq-deadline "*|*" [mq-deadline] "*) ;;
        *)
          echo "Note: the disk $disk offers no mq-deadline I/O scheduler (${schedulers:-none listed}), so a job's"
          echo "low I/O priority may count for nothing there: see \"The disk's I/O scheduler\" in docs/playbooks/linux.md."
          continue
          ;;
      esac
      # A rule names the disk by its serial number where it has one, since a name such as sda can change at a boot.
      serial="$(udevadm info --query=property --name="/dev/$disk" 2>/dev/null | sed -n 's/^ID_SERIAL=//p' | head -n 1 || true)"
      case "$serial" in
        ''|*[!A-Za-z0-9_.:-]*) match="KERNEL==\"$disk\"" ;;
        *) match="ENV{ID_SERIAL}==\"$serial\"" ;;
      esac
      io_rules="${io_rules}ACTION==\"add|change\", SUBSYSTEM==\"block\", ENV{DEVTYPE}==\"disk\", $match, ATTR{queue/scheduler}==\"*none]*\", ATTR{queue/scheduler}=\"mq-deadline\""$'\n'
      case "$schedulers" in
        *"[none]"*)
          if echo mq-deadline > "$scheduler_file"; then
            echo "Set the I/O scheduler of the disk $disk to mq-deadline, so that a job's low I/O priority counts"
          else
            echo "WARNING: the I/O scheduler of the disk $disk could not be set to mq-deadline now; the udev rule sets it at the next boot." >&2
          fi
          ;;
        *) echo "The disk $disk keeps its I/O scheduler: $schedulers" ;;
      esac
    done
  done
  if [ -n "$io_rules" ]; then
    mkdir -p "$(dirname "$IO_RULES_FILE")"
    {
      echo "# Written by deploy/install.sh for Sigil Factory, and replaced at each upgrade. See \"The disk's"
      echo "# I/O scheduler\" in docs/playbooks/linux.md (bug 699). Each disk under the data folder or the"
      echo "# work folder that comes up at the none scheduler is put at mq-deadline, which honours the idle"
      echo "# I/O class of a job's processes."
      printf '%s' "$io_rules"
    } > "$IO_RULES_FILE"
    chmod 0644 "$IO_RULES_FILE"
  else
    rm -f "$IO_RULES_FILE"
  fi
}
set_io_scheduler "${DATA_IN_ENV:-$DATA_DIR}" "${WORK_IN_ENV:-$WORK_DIR}"

systemctl daemon-reload
systemctl enable --quiet sigil-factory.service
systemctl restart sigil-factory.service

if [ -n "$DOMAIN" ]; then
  say "Setting up Caddy for https://$DOMAIN"
  if ! command -v caddy >/dev/null 2>&1; then
    apt-get install -y -qq caddy >/dev/null
  fi
  sed "s/factory.example.com/$DOMAIN/" "$APP_DIR/deploy/Caddyfile" > /etc/caddy/Caddyfile
  systemctl enable --quiet caddy
  systemctl reload caddy 2>/dev/null || systemctl restart caddy
  /usr/local/bin/sigil-factory set-dashboard-url "https://$DOMAIN"
fi

say "Checking the service"
PORT="$(sed -n 's/^SIGIL_FACTORY_PORT=//p' "$ETC_DIR/factory.env" | tail -n 1)"
PORT="${PORT:-8787}"
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then
    HEALTHY=yes
    break
  fi
  sleep 1
done
if [ "${HEALTHY:-no}" = yes ]; then
  echo "The service answers on http://127.0.0.1:$PORT/healthz"
else
  echo "The service did not answer. See: journalctl -u sigil-factory -n 50" >&2
  exit 1
fi

if [ "$WAS_ACTIVE" = yes ]; then
  echo
  echo "Upgrade finished."
else
  cat <<EOF

Installed. Open the dashboard and enter the one-time setup code to create the first
account and finish configuring there:

  sudo journalctl -u sigil-factory | grep setupCode

Or configure it from this terminal (see docs/admin-command.md):

  sudo sigil-factory set-organization https://dev.azure.com/<your-org>
  sudo sigil-factory set-credential azure-devops-pat
  sudo sigil-factory set-credential claude-subscription-token   # or claude-api-key
  sudo sigil-factory allow-user <your Azure DevOps sign-in>
  sudo sigil-factory add-user <dashboard username>
  sudo systemctl restart sigil-factory
EOF
fi
