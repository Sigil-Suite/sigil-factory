// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * The variables of the service's environment that git is run with. Everything else is left
 * out, so nothing the service holds (the master key's path, a credential, a `GIT_DIR` or
 * `GIT_CONFIG_*` of its own, anything a future feature adds) reaches git or the hooks and
 * filters a repo can make it run. Names are matched without regard to case, as Windows does.
 *
 * No SSH or askpass variable is passed: the factory reaches Azure Repos over HTTPS only,
 * with the credential in a header given for one command (`WorkspaceManager`), and git is
 * told never to prompt.
 */
const PASSED = new Set(
  [
    // Finding git and what it runs; on Windows, networking and TLS need the system folder.
    'PATH',
    'PATHEXT',
    'SYSTEMROOT',
    'SYSTEMDRIVE',
    'WINDIR',
    'COMSPEC',
    // The home folder and the global and system configuration git reads from there.
    'HOME',
    'USERPROFILE',
    'HOMEDRIVE',
    'HOMEPATH',
    'XDG_CONFIG_HOME',
    'PROGRAMDATA',
    // Who runs it, which git falls back on where it writes its own records.
    'USER',
    'USERNAME',
    'LOGNAME',
    // Temporary files, locale, and the time zone a commit's time is written in.
    'TMPDIR',
    'TEMP',
    'TMP',
    'LANG',
    'LANGUAGE',
    'LC_ALL',
    'LC_CTYPE',
    'LC_MESSAGES',
    'TZ',
    // Reaching Azure Repos from behind a proxy or a private certificate authority.
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'NO_PROXY',
    'GIT_SSL_CAINFO',
    'GIT_SSL_CAPATH',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'CURL_CA_BUNDLE',
  ].map((name) => name.toUpperCase()),
);

/**
 * The complete environment of a git command: the allowlisted part of the service's
 * environment, and git told never to ask for a username or password on a terminal.
 */
export function gitEnvironment(inherited: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(inherited)) {
    if (value !== undefined && PASSED.has(name.toUpperCase())) {
      env[name] = value;
    }
  }
  return { ...env, GIT_TERMINAL_PROMPT: '0' };
}
