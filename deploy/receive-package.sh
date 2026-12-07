#!/usr/bin/env bash
# Copyright 2026 Michael Liang
# SPDX-License-Identifier: Apache-2.0
#
# Receives an install package on standard input and installs it: what a pipeline that
# deploys the factory runs on the server, as the forced command of a key of its own. In the
# installing user's ~/.ssh/authorized_keys:
#
#   command="/opt/sigil-factory/deploy/receive-package.sh",restrict ssh-ed25519 AAAA... sigil-factory-deploy
#
# `restrict` takes away the terminal, port and agent forwarding; `command=` runs this script
# whatever the client asks for, so the key can do nothing else. The pipeline sends the
# package with `ssh … < sigil-factory-linux-x64.tar.gz`.
#
# The package is checked before anything is installed: a gzip tarball of at most
# MAX_PACKAGE_MB megabytes, holding the sigil-factory folder and nothing beside it, with no
# absolute path and no `..`, of files, folders and symbolic links only. A link must lead
# somewhere inside the folder by a relative path (npm makes them, for the workspace packages and
# in node_modules/.bin), and nothing in the tarball may go through one. Then the installer in the package runs on it, with sudo
# and without --domain, so Caddy is left as it was set up. As any upgrade, it drains first:
# running jobs finish, for up to 30 minutes.
#
# Whoever holds the key can install any code on this machine, and so run it as root: keep the
# key where only the pipeline that deploys can read it. See docs/playbooks/linux.md.
#
# The user it runs as must be allowed to run the installer with sudo without a password.
set -euo pipefail
umask 077

MAX_PACKAGE_MB="${MAX_PACKAGE_MB:-1024}"
max_bytes=$((MAX_PACKAGE_MB * 1024 * 1024))

refuse() {
  echo "Refused: $1 Nothing was installed." >&2
  exit 2
}

# A command given to ssh is ignored: there is nothing to choose.
if [ -n "${SSH_ORIGINAL_COMMAND:-}" ]; then
  echo "This key only installs a package sent on standard input; the command \"$SSH_ORIGINAL_COMMAND\" was ignored." >&2
fi

work="$(mktemp -d "${TMPDIR:-/var/tmp}/sigil-factory-deploy.XXXXXX")"
trap 'rm -rf "$work"' EXIT
package="$work/sigil-factory-linux-x64.tar.gz"

# One byte more than allowed, so that a package too large is told from one just large enough.
head -c "$((max_bytes + 1))" > "$package"
size="$(wc -c < "$package")"
[ "$size" -gt 0 ] || refuse "no package came on standard input."
[ "$size" -le "$max_bytes" ] || refuse "the package is larger than $MAX_PACKAGE_MB MB."
gzip -t < "$package" 2>/dev/null || refuse "what came is not a gzip file."

# tar reads the package on standard input, so no name of a file is taken for a remote host.
# Every entry: a file, a folder or a symbolic link (no hard link, device or pipe), inside sigil-factory/.
listing="$(tar -tvzf - < "$package" 2>/dev/null)" || refuse "what came is not a tarball."
names="$(tar -tzf - < "$package")"
if printf '%s\n' "$names" | grep -Ev '^sigil-factory(/|$)' | grep -q .; then
  refuse "the tarball holds something beside the sigil-factory folder."
fi
if printf '%s\n' "$names" | grep -Eq '(^|/)\.\.(/|$)'; then
  refuse "the tarball holds a path with \"..\"."
fi
if printf '%s\n' "$listing" | cut -c1 | grep -v '^[-dl]$' | grep -q .; then
  refuse "the tarball holds a hard link, a device or something else that is not a file, a folder or a symbolic link."
fi

# Each symbolic link, from its line of the listing: the mode, owner, size, date and time, then
# "name -> target". It must lead inside sigil-factory/ by a relative path, worked out on a root
# that does not exist, so that nothing on this machine is looked at; and no entry may lie under
# it, which extracting would write through the link.
root="/nonexistent-sigil-factory-root-$$"
while IFS= read -r line; do
  [ -n "$line" ] || continue
  case "$line" in
    *' -> '*' -> '*) refuse "the tarball holds a link whose name or target holds \" -> \"." ;;
  esac
  name="${line%% -> *}"
  target="${line#* -> }"
  case "$target" in
    /*) refuse "the tarball holds a link to an absolute path ($name)." ;;
  esac
  case "$(realpath -m "$root/$(dirname "$name")/$target")" in
    "$root/sigil-factory" | "$root/sigil-factory/"*) ;;
    *) refuse "the tarball holds a link that leads out of the sigil-factory folder ($name)." ;;
  esac
  if printf '%s\n' "$names" | awk -v under="${name%/}/" 'index($0, under) == 1 { found = 1 } END { exit !found }'; then
    refuse "the tarball holds something inside a link ($name)."
  fi
done <<< "$(printf '%s\n' "$listing" | awk '/^l/ { sub(/^([^ ]+ +){5}/, ""); print }')"

tar -xzf - -C "$work" --no-same-owner --no-same-permissions < "$package"
installer="$work/sigil-factory/deploy/install.sh"
[ -f "$work/sigil-factory/sigil-factory-package.json" ] || refuse "it is not a Sigil Factory package: it has no sigil-factory-package.json."
[ -f "$installer" ] || refuse "the package has no deploy/install.sh."
# What sudo runs must be readable by root and the package's scripts executable, whatever the umask above.
chmod -R u+rwX,go+rX "$work"
chmod +x "$installer"

echo "Received $(grep -m1 '"commit"' "$work/sigil-factory/sigil-factory-package.json" | tr -d ' ,') ($size bytes); installing it."
# Not exec: the folder is removed when the installer ends.
sudo -n "$installer" --package "$work/sigil-factory"
