#!/bin/bash
# Copyright 2026 Michael Liang
# SPDX-License-Identifier: Apache-2.0
#
# Installs or upgrades Sigil Factory on macOS as a launchd service.
#
#   sudo deploy/install-macos.sh
#   sudo deploy/install-macos.sh --package <.tar.gz or folder>   # a package made elsewhere
#   sudo deploy/install-macos.sh --drain-minutes 60    # let running jobs finish for up to an hour first
#   sudo deploy/install-macos.sh --no-drain            # stop at once, cancelling running jobs
#
# Run it from a checkout of the repository: it makes the package from the checkout
# (scripts/package.mjs) and installs that. Or give it a package made on a Mac of the same
# kind, or run it from inside an unpacked package. It is safe to run again: it never
# overwrites the settings file, the master key, the data folder or the work folder; it only
# adds a setting the settings file lacks.
#
# An upgrade of a running service drains it before the stop: the installed admin command
# (sigil-factory drain) holds the queue and waits for the running jobs to finish, for up to
# --drain-minutes (30 by default, 1 to 240). At that deadline the service cancels what is
# still running, and the upgrade goes on. --no-drain skips the wait.
#
# Node.js 24 or later and git must already be installed (for example with
# Homebrew: brew install node git). The script does not install them, because
# Homebrew refuses to run as root.
#
# What it sets up
#   /usr/local/sigil-factory                 the package: the built application (replaced on every run)
#   /usr/local/etc/sigil-factory/factory.env non-secret settings (kept)
#   /usr/local/etc/sigil-factory/master.key  the master key (created once, kept)
#   /usr/local/var/sigil-factory             the data folder and the service user's home (kept)
#   /usr/local/var/sigil-factory-work        the work folder: repo clones and job workspaces (kept)
#   /usr/local/var/log/sigil-factory.log     the service log
#   com.sigilfactory.server                  the launchd service, started at boot
#   /usr/local/bin/sigil-factory             the admin command
#
# No credential is ever written by this script. The service listens on
# 127.0.0.1 only; this script does not set up HTTPS.

set -euo pipefail

APP_DIR=/usr/local/sigil-factory
ETC_DIR=/usr/local/etc/sigil-factory
DATA_DIR=/usr/local/var/sigil-factory
# The repo clones and job workspaces, where the agents work: apart from the data folder,
# which holds the database and the sealed credentials.
WORK_DIR=/usr/local/var/sigil-factory-work
LOG_FILE=/usr/local/var/log/sigil-factory.log
SERVICE_USER=_sigilfactory
LABEL=com.sigilfactory.server
PLIST=/Library/LaunchDaemons/$LABEL.plist
MIN_NODE_MAJOR=24
PACKAGE=""
DRAIN=yes
DRAIN_MINUTES=30
ADMIN_COMMAND=/usr/local/bin/sigil-factory

while [ $# -gt 0 ]; do
  case "$1" in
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

if [ "$(uname -s)" != Darwin ]; then
  echo "This script is for macOS. On Debian or Ubuntu use deploy/install.sh." >&2
  exit 1
fi
if [ "$(id -u)" -ne 0 ]; then
  echo "Run this script as root (sudo deploy/install-macos.sh)." >&2
  exit 1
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

# Stops the service before its code is replaced, and sets WAS_LOADED. A loaded service is
# drained first, unless --no-drain was given: the installed admin command holds the queue and
# waits for the running jobs, up to --drain-minutes, and the service cancels what is still
# running at that deadline. A drain that does not end with every job finished (the deadline,
# or an admin command too old to drain) is no reason to stop the upgrade: the stop follows,
# and cancels what is left. A fresh install has nothing to stop.
stop_service() {
  WAS_LOADED=no
  if ! launchctl print "system/$LABEL" >/dev/null 2>&1; then
    return 0
  fi
  WAS_LOADED=yes
  if [ "$DRAIN" = yes ] && [ -x "$ADMIN_COMMAND" ]; then
    say "Draining: letting running jobs finish, for up to $DRAIN_MINUTES minutes"
    if ! "$ADMIN_COMMAND" drain --deadline "$DRAIN_MINUTES" --reason "Upgrade by deploy/install-macos.sh"; then
      echo "The drain did not end with every job finished (see above). The upgrade goes on; the stop cancels whatever is still running."
    fi
  fi
  launchctl bootout "system/$LABEL" || true
}

# sudo drops Homebrew's folders from PATH, so look in the usual places.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
NODE="$(command -v node || true)"
if [ -z "$NODE" ] || [ "$("$NODE" --version | sed -E 's/^v([0-9]+).*/\1/')" -lt "$MIN_NODE_MAJOR" ]; then
  echo "Node.js $MIN_NODE_MAJOR or later was not found. Install it first, for example: brew install node" >&2
  exit 1
fi
if ! command -v git >/dev/null 2>&1; then
  echo "git was not found. Install it first, for example: brew install git" >&2
  exit 1
fi
NODE_DIR="$(dirname "$NODE")"
echo "Node.js $("$NODE" --version) at $NODE, git $(git --version | awk '{print $3}')"
# The agent's sandbox is Seatbelt, part of macOS: there is nothing to install for it.
echo "The agent's sandbox uses macOS's own Seatbelt: nothing to install."

say "Creating the service user and folders"
if ! id "$SERVICE_USER" >/dev/null 2>&1; then
  # A role account: no password, not shown at the login window, cannot sign in.
  sysadminctl -addUser "$SERVICE_USER" -roleAccount -fullName "Sigil Factory" -home "$DATA_DIR" -shell /usr/bin/false
fi
SERVICE_GROUP="$(id -gn "$SERVICE_USER")"
install -d -m 0750 -o "$SERVICE_USER" -g "$SERVICE_GROUP" "$DATA_DIR"
install -d -m 0750 -o root -g "$SERVICE_GROUP" "$ETC_DIR"
install -d -m 0755 -o root -g wheel "$APP_DIR" /usr/local/bin "$(dirname "$LOG_FILE")"
touch "$LOG_FILE"
chown "$SERVICE_USER:$SERVICE_GROUP" "$LOG_FILE"
chmod 0640 "$LOG_FILE"

# What is installed is the package and nothing else: scripts/package.mjs decides what is in
# it, for all three installers. It is made, or unpacked, before the service is stopped.
TEMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TEMP_DIR"' EXIT
if [ -z "$PACKAGE" ]; then
  say "Making the package from $SOURCE_DIR"
  "$NODE" "$SOURCE_DIR/scripts/package.mjs" --build --out "$TEMP_DIR/sigil-factory"
  PACKAGE_DIR="$TEMP_DIR/sigil-factory"
elif [ -d "$PACKAGE" ]; then
  PACKAGE_DIR="$(cd "$PACKAGE" && pwd)"
else
  say "Unpacking $PACKAGE"
  tar -xzf "$PACKAGE" -C "$TEMP_DIR"
  # A tarball the pipeline's way holds one folder, sigil-factory.
  PACKAGE_DIR="$TEMP_DIR/sigil-factory"
fi
if [ ! -f "$PACKAGE_DIR/$PACKAGE_INFO" ]; then
  echo "$PACKAGE is not a Sigil Factory package: it has no $PACKAGE_INFO." >&2
  exit 1
fi
# Some of the packages it holds are built for one operating system and processor.
case "$(uname -m)" in
  x86_64) HOST_ARCH=x64 ;;
  *) HOST_ARCH="$(uname -m)" ;;
esac
if ! grep -q '"platform": "darwin"' "$PACKAGE_DIR/$PACKAGE_INFO" || ! grep -q "\"arch\": \"$HOST_ARCH\"" "$PACKAGE_DIR/$PACKAGE_INFO"; then
  echo "The package was made for another machine (see $PACKAGE_INFO); this one is darwin $HOST_ARCH." >&2
  exit 1
fi

stop_service
say "Copying the application"
rsync -a --delete "$PACKAGE_DIR"/ "$APP_DIR"/
chown -R root:wheel "$APP_DIR"
chmod -R go-w "$APP_DIR"

say "Writing settings"
if [ ! -f "$ETC_DIR/factory.env" ]; then
  sed -e "s|/var/lib/sigil-factory|$DATA_DIR|" -e "s|/etc/sigil-factory/master.key|$ETC_DIR/master.key|" \
    -e "s|sudo systemctl restart sigil-factory|sudo launchctl kickstart -k system/$LABEL|" \
    "$APP_DIR/deploy/factory.env.example" > "$ETC_DIR/factory.env"
  chown "root:$SERVICE_GROUP" "$ETC_DIR/factory.env"
  chmod 0640 "$ETC_DIR/factory.env"
  echo "Created $ETC_DIR/factory.env"
else
  echo "Kept $ETC_DIR/factory.env"
  # Settings files written before the work folder existed lack it; the service would put it beside the data folder anyway.
  if ! grep -q '^SIGIL_FACTORY_WORK_DIR=' "$ETC_DIR/factory.env"; then
    printf '\n# The repo clones and job workspaces, apart from the data folder. Added by deploy/install-macos.sh.\nSIGIL_FACTORY_WORK_DIR=%s\n' "$WORK_DIR" >> "$ETC_DIR/factory.env"
    echo "Added SIGIL_FACTORY_WORK_DIR=$WORK_DIR to $ETC_DIR/factory.env"
  fi
fi
# The work folder the settings name.
WORK_IN_ENV="$(sed -n 's/^SIGIL_FACTORY_WORK_DIR=//p' "$ETC_DIR/factory.env" | tail -n 1)"
install -d -m 0750 -o "$SERVICE_USER" -g "$SERVICE_GROUP" "${WORK_IN_ENV:-$WORK_DIR}"
if [ ! -f "$ETC_DIR/master.key" ]; then
  # 32 random bytes, base64. Readable by the service user only; never printed.
  (umask 077 && head -c 32 /dev/urandom | base64 > "$ETC_DIR/master.key")
  chown "$SERVICE_USER:$SERVICE_GROUP" "$ETC_DIR/master.key"
  chmod 0400 "$ETC_DIR/master.key"
  echo "Created $ETC_DIR/master.key. Back it up somewhere safe: without it the stored credentials and sign-ins cannot be read."
else
  echo "Kept $ETC_DIR/master.key"
fi

say "Installing the admin command and the service"
install -m 0755 -o root -g wheel "$APP_DIR/deploy/sigil-factory-macos" /usr/local/bin/sigil-factory
sed -e "s|__NODE_DIR__|$NODE_DIR|" "$APP_DIR/deploy/$LABEL.plist" > "$PLIST"
chown root:wheel "$PLIST"
chmod 0644 "$PLIST"
launchctl bootstrap system "$PLIST"
launchctl enable "system/$LABEL"

say "Checking the service"
PORT="$(sed -n 's/^SIGIL_FACTORY_PORT=//p' "$ETC_DIR/factory.env" | tail -n 1)"
PORT="${PORT:-8787}"
HEALTHY=no
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  if curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then
    HEALTHY=yes
    break
  fi
  sleep 1
done
if [ "$HEALTHY" = yes ]; then
  echo "The service answers on http://127.0.0.1:$PORT/healthz"
else
  echo "The service did not answer. See: tail -n 50 $LOG_FILE" >&2
  exit 1
fi

if [ "$WAS_LOADED" = yes ]; then
  echo
  echo "Upgrade finished."
else
  cat <<EOF

Installed. Open http://127.0.0.1:$PORT/ and enter the one-time setup code to create
the first account and finish configuring there:

  sudo grep -o 'setupCode":"[A-Z0-9-]*' $LOG_FILE | tail -n 1

Or configure it from this terminal with: sudo sigil-factory help
EOF
fi
