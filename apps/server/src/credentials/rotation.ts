// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { credentialDataKeyContext, credentialValueContext, totpSecretContext } from './contexts.js';
import { keyFingerprint, open, seal } from './crypto.js';

/**
 * The decisions behind `rotate-master-key`, with no I/O of their own: what is sealed with
 * the master key, how each item is sealed again with a new one, how the result is checked,
 * and what the administrator is told to do afterwards. `rotate-master-key.ts` does the
 * reading and writing around these. The one question asked of the network, whether the
 * service is running, takes `fetch` as an argument.
 *
 * Two kinds of thing are sealed with the master key:
 * - each credential's data key (the value itself is sealed with that data key, so it does
 *   not change when the master key does);
 * - each dashboard user's authenticator secret.
 */

/** The columns of a credential that matter to a rotation. */
export interface SealedCredential {
  name: string;
  sealedValue: string;
  sealedDataKey: string;
  masterKeyId: string;
}

/** The columns of a dashboard user that matter to a rotation. */
export interface SealedUser {
  username: string;
  sealedTotpSecret: string;
}

export interface SealedRows {
  credentials: SealedCredential[];
  users: SealedUser[];
}

/** Names only, never values. */
export interface ItemNames {
  credentials: string[];
  users: string[];
}

/** What a rotation would do: what it can re-seal, and what the current key cannot read. */
export interface RotationSurvey {
  keyId: string;
  rotatable: ItemNames;
  unreadable: ItemNames;
}

export type RotationPlan =
  | {
      outcome: 'rotate';
      oldKeyId: string;
      newKeyId: string;
      /** What to write: the data key sealed again, and the fingerprint of the key that now seals it. */
      credentials: { name: string; sealedDataKey: string; masterKeyId: string }[];
      users: { username: string; sealedTotpSecret: string }[];
      /** Left as they are because `skipUnreadable` was given. */
      unreadable: ItemNames;
    }
  /** Something cannot be read with the current key and `skipUnreadable` was not given. */
  | { outcome: 'refused'; unreadable: ItemNames };

const tryOpen = (key: Buffer, sealed: string, context: string): Buffer | null => {
  try {
    return open(key, sealed, context);
  } catch {
    return null;
  }
};

/**
 * A credential's data key, or null when this master key cannot read the credential: it was
 * sealed under another key, or what is stored no longer opens. The value is opened too, so
 * a credential counts as readable only when it really can be read.
 */
function openDataKey(key: Buffer, keyId: string, row: SealedCredential): Buffer | null {
  if (row.masterKeyId !== keyId) {
    return null;
  }
  const dataKey = tryOpen(key, row.sealedDataKey, credentialDataKeyContext(row.name));
  if (!dataKey) {
    return null;
  }
  try {
    const value = open(dataKey, row.sealedValue, credentialValueContext(row.name));
    value.fill(0);
    return dataKey;
  } catch {
    dataKey.fill(0);
    return null;
  }
}

const openTotpSecret = (key: Buffer, row: SealedUser) => tryOpen(key, row.sealedTotpSecret, totpSecretContext(row.username));

/** What `key` can and cannot read, by name. */
export function surveyRotation(key: Buffer, rows: SealedRows): RotationSurvey {
  const keyId = keyFingerprint(key);
  const survey: RotationSurvey = { keyId, rotatable: { credentials: [], users: [] }, unreadable: { credentials: [], users: [] } };
  for (const row of rows.credentials) {
    const dataKey = openDataKey(key, keyId, row);
    dataKey?.fill(0);
    (dataKey ? survey.rotatable : survey.unreadable).credentials.push(row.name);
  }
  for (const row of rows.users) {
    const secret = openTotpSecret(key, row);
    secret?.fill(0);
    (secret ? survey.rotatable : survey.unreadable).users.push(row.username);
  }
  return survey;
}

export const countItems = (names: ItemNames) => names.credentials.length + names.users.length;

/**
 * Seals everything `oldKey` can read with `newKey`. Refuses when something cannot be read,
 * unless `skipUnreadable` says to leave those as they are. Changes nothing itself.
 */
export function planRotation(oldKey: Buffer, newKey: Buffer, rows: SealedRows, options: { skipUnreadable?: boolean } = {}): RotationPlan {
  const oldKeyId = keyFingerprint(oldKey);
  const newKeyId = keyFingerprint(newKey);
  if (oldKeyId === newKeyId) {
    throw new Error('The new master key is the same as the current one');
  }
  const { unreadable } = surveyRotation(oldKey, rows);
  if (countItems(unreadable) > 0 && !options.skipUnreadable) {
    return { outcome: 'refused', unreadable };
  }

  const credentials = [];
  for (const row of rows.credentials) {
    const dataKey = openDataKey(oldKey, oldKeyId, row);
    if (dataKey) {
      credentials.push({ name: row.name, sealedDataKey: seal(newKey, dataKey, credentialDataKeyContext(row.name)), masterKeyId: newKeyId });
      dataKey.fill(0);
    }
  }
  const users = [];
  for (const row of rows.users) {
    const secret = openTotpSecret(oldKey, row);
    if (secret) {
      users.push({ username: row.username, sealedTotpSecret: seal(newKey, secret, totpSecretContext(row.username)) });
      secret.fill(0);
    }
  }
  return { outcome: 'rotate', oldKeyId, newKeyId, credentials, users, unreadable };
}

/**
 * Checks rows read back after a rotation against the rows as they were before it. Returns
 * what is wrong, by name, and an empty list when all is well:
 * - everything the old key could read now opens with the new key and gives back exactly
 *   what the old key gave, and a credential's value still opens with its data key;
 * - everything the old key could not read is exactly as it was;
 * - no row appeared or disappeared.
 */
export function verifyRotation(oldKey: Buffer, newKey: Buffer, before: SealedRows, after: SealedRows): string[] {
  const oldKeyId = keyFingerprint(oldKey);
  const newKeyId = keyFingerprint(newKey);
  const problems: string[] = [];

  const credentialsAfter = new Map(after.credentials.map((row) => [row.name, row]));
  for (const was of before.credentials) {
    const is = credentialsAfter.get(was.name);
    const expected = openDataKey(oldKey, oldKeyId, was);
    if (!is) {
      problems.push(`the credential "${was.name}" is missing`);
    } else if (!expected) {
      if (is.sealedDataKey !== was.sealedDataKey || is.sealedValue !== was.sealedValue || is.masterKeyId !== was.masterKeyId) {
        problems.push(`the credential "${was.name}" could not be read and should have been left alone, but changed`);
      }
    } else {
      const got = openDataKey(newKey, newKeyId, is);
      if (!got || !got.equals(expected) || is.sealedValue !== was.sealedValue) {
        problems.push(`the credential "${was.name}" does not open with the new key`);
      }
      got?.fill(0);
    }
    expected?.fill(0);
  }
  if (after.credentials.length !== before.credentials.length) {
    problems.push('the number of credentials changed');
  }

  const usersAfter = new Map(after.users.map((row) => [row.username, row]));
  for (const was of before.users) {
    const is = usersAfter.get(was.username);
    const expected = openTotpSecret(oldKey, was);
    if (!is) {
      problems.push(`the user "${was.username}" is missing`);
    } else if (!expected) {
      if (is.sealedTotpSecret !== was.sealedTotpSecret) {
        problems.push(`the authenticator secret of "${was.username}" could not be read and should have been left alone, but changed`);
      }
    } else {
      const got = openTotpSecret(newKey, is);
      if (!got || !got.equals(expected)) {
        problems.push(`the authenticator secret of "${was.username}" does not open with the new key`);
      }
      got?.fill(0);
    }
    expected?.fill(0);
  }
  if (after.users.length !== before.users.length) {
    problems.push('the number of users changed');
  }
  return problems;
}

/** "2 credentials and 1 authenticator secret", for messages. */
export function describeItems(names: ItemNames): string {
  const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
  return `${plural(names.credentials.length, 'credential')} and ${plural(names.users.length, 'authenticator secret')}`;
}

/** One line per item, by name, for a list of what cannot be read. */
export function listItems(names: ItemNames): string[] {
  return [...names.credentials.map((name) => `  the credential ${name}`), ...names.users.map((username) => `  the authenticator secret of the user ${username}`)];
}

/**
 * Whether the factory service answers on its health address. It holds the master key in
 * memory, so a rotation must not happen under it. Only a running service can be seen this
 * way; "no answer" does not prove that nothing has the database open.
 */
export async function serviceAnswers(fetchFn: typeof fetch, host: string, port: number): Promise<string | null> {
  // A service bound to every address is reached on the loopback one.
  const reachable = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;
  const url = `http://${reachable.includes(':') ? `[${reachable}]` : reachable}:${port}/healthz`;
  try {
    const response = await fetchFn(url, { signal: AbortSignal.timeout(2_000) });
    const body = (await response.json()) as { credentialStore?: unknown } | null;
    return response.ok && body !== null && typeof body === 'object' && 'credentialStore' in body ? url : null;
  } catch {
    return null;
  }
}

export interface NextStepsInput {
  platform: NodeJS.Platform;
  /** The file the admin command read the current key from; null when it came from a systemd credential. */
  currentKeyFile: string | null;
  /** The file the new key was written to. */
  newKeyFile: string;
  newKeyId: string;
}

interface PlatformCommands {
  admin: string;
  /** Puts the new key where the service reads it and keeps the old one as `<file>.old`. */
  swap(current: string, fresh: string): string[];
  swapNote: string | null;
  start: string;
  destroy(old: string): string;
}

/** Where the Linux playbook keeps the key when systemd holds it encrypted. */
const SYSTEMD_CREDENTIAL_FILE = '/etc/sigil-factory/master.key.cred';
const encryptForSystemd = (keyFile: string) => `sudo systemd-creds encrypt --name=sigil-factory-master-key "${keyFile}" ${SYSTEMD_CREDENTIAL_FILE}`;

const WINDOWS: PlatformCommands = {
  admin: '& "C:\\Program Files\\Sigil Factory\\sigil-factory.cmd"',
  swap: (current, fresh) => [
    `Move-Item "${current}" "${current}.old"`,
    `Move-Item "${fresh}" "${current}"`,
    `icacls "${current}" /inheritance:r /grant:r "\${env:USERNAME}:F" "*S-1-5-32-544:F" "*S-1-5-18:F"`,
  ],
  swapNote: 'Run these in PowerShell as the user the service runs as. The last one lets only that user, administrators and the system read the key.',
  start: 'Start-ScheduledTask "Sigil Factory"',
  destroy: (old) => `Remove-Item "${old}"`,
};

const MACOS: PlatformCommands = {
  admin: 'sudo sigil-factory',
  swap: (current, fresh) => [
    `sudo mv "${current}" "${current}.old"`,
    `sudo install -m 0400 -o _sigilfactory -g "$(id -gn _sigilfactory)" "${fresh}" "${current}"`,
    `sudo rm "${fresh}"`,
  ],
  swapNote: null,
  start: 'sudo launchctl bootstrap system /Library/LaunchDaemons/com.sigilfactory.server.plist',
  destroy: (old) => `sudo rm "${old}"`,
};

const LINUX: PlatformCommands = {
  admin: 'sudo sigil-factory',
  swap: (current, fresh) => [`sudo mv "${current}" "${current}.old"`, `sudo install -m 0400 -o sigil-factory -g sigil-factory "${fresh}" "${current}"`, `sudo rm "${fresh}"`],
  swapNote: `If the service takes its key from a systemd credential (LoadCredentialEncrypted=), also replace that credential before starting: sudo mv ${SYSTEMD_CREDENTIAL_FILE} ${SYSTEMD_CREDENTIAL_FILE}.old && ${encryptForSystemd('<the key file>')}`,
  start: 'sudo systemctl start sigil-factory',
  destroy: (old) => `sudo shred -u "${old}"`,
};

/**
 * What the administrator does after a rotation, with the commands for an install made by
 * the scripts in `deploy/`. The database is already sealed with the new key when this is
 * shown, so the order matters: the old key is destroyed last.
 */
export function rotationNextSteps(input: NextStepsInput): string[] {
  const { currentKeyFile: current, newKeyFile: fresh, newKeyId } = input;
  const commands = input.platform === 'win32' ? WINDOWS : input.platform === 'darwin' ? MACOS : LINUX;
  const indent = (lines: string[]) => lines.map((line) => `     ${line}`);

  const swap = current
    ? [
        '  1. Put the new key where the service reads it, and keep the old key beside it for now:',
        ...indent(commands.swap(current, fresh)),
        ...indent(commands.swapNote ? [commands.swapNote.replace('<the key file>', current)] : []),
        `     Or leave both files where they are and set SIGIL_FACTORY_MASTER_KEY_FILE=${fresh} in the settings file (factory.env).`,
      ]
    : [
        '  1. The current key came from a systemd credential, not a file. Keep the old credential for now and encrypt the new key in its place:',
        ...indent([`sudo mv ${SYSTEMD_CREDENTIAL_FILE} ${SYSTEMD_CREDENTIAL_FILE}.old`, encryptForSystemd(fresh)]),
      ];
  const destroy = current
    ? indent([commands.destroy(`${current}.old`)])
    : indent([`sudo rm ${SYSTEMD_CREDENTIAL_FILE}.old`, `sudo shred -u "${fresh}"   # once it is in your backup`]);

  return [
    'What to do next, in this order. Leave the service stopped until step 2.',
    ...swap,
    '  2. Start the service:',
    ...indent([commands.start]),
    `  3. Check that it took. The "Master key" line must show ${newKeyId} and no credential may be listed as unreadable. Then sign in to the dashboard.`,
    ...indent([`${commands.admin} status`]),
    '  4. Back up the new key file somewhere safe, apart from the database backups.',
    '  5. Only then destroy the old key:',
    ...destroy,
    'Backups of the database made before this rotation open only with the old key. Take a new backup now, and either destroy the old backups along with the old key or keep the old key locked away with them and nowhere else.',
    'These commands are for an install made with the scripts in deploy/. Anywhere else, point SIGIL_FACTORY_MASTER_KEY_FILE at the new file, start the service and check status in the same order.',
  ];
}

export const ROTATE_USAGE = 'Usage: factory rotate-master-key <new-key-file> [--skip-unreadable]\n       factory rotate-master-key --check';

export type RotateArguments = { check: true } | { check: false; newKeyFile: string; skipUnreadable: boolean };

/** What the command line asks for, or null when it is not a valid way to call the command. */
export function parseRotateArguments(args: string[]): RotateArguments | null {
  const flags = args.filter((arg) => arg.startsWith('--'));
  const files = args.filter((arg) => !arg.startsWith('--'));
  const check = flags.includes('--check');
  const known = check ? ['--check'] : ['--skip-unreadable'];
  if (flags.some((flag) => !known.includes(flag)) || new Set(flags).size !== flags.length || files.length !== (check ? 0 : 1) || files.some((file) => file.trim() === '')) {
    return null;
  }
  return check ? { check: true } : { check: false, newKeyFile: files[0]!, skipUnreadable: flags.length === 1 };
}

/** What `--check` prints. `answering` is the address the service answered on, if it did. */
export function checkReport(survey: RotationSurvey, answering: string | null): string[] {
  return [
    `Current master key: fingerprint ${survey.keyId}`,
    `A rotation would seal ${describeItems(survey.rotatable)} with a new key.`,
    ...(countItems(survey.unreadable) > 0
      ? [
          'These cannot be read with the current master key, so they cannot be rotated:',
          ...listItems(survey.unreadable),
          'A rotation refuses while they are there. Enter them again first, or pass --skip-unreadable to leave them as they are.',
        ]
      : []),
    answering ? `The service is running (it answered on ${answering}). Stop it before rotating.` : 'The service did not answer on its health address. Make sure it is stopped before rotating.',
    'Nothing was changed.',
  ];
}

/** Why a rotation will not start while the service runs. */
export const serviceRunningMessage = (answering: string) =>
  `The service is running (it answered on ${answering}) and holds the current master key in memory. Stop it, then run this again. Nothing was changed.`;

/** What is printed when something cannot be read and `--skip-unreadable` was not given. */
export function refusalReport(unreadable: ItemNames): string[] {
  return [
    'These cannot be read with the current master key, so they cannot be rotated:',
    ...listItems(unreadable),
    'Nothing was changed and no key file was written. Enter them again first, or run again with --skip-unreadable to rotate the rest and leave these as they are.',
  ];
}

/** What is printed after a rotation: what was done, then what to do next. Fingerprints only, never a key. */
export function rotatedReport(
  result: { oldKeyId: string; newKeyId: string; newKeyFile: string; rotated: ItemNames; unreadable: ItemNames },
  where: { platform: NodeJS.Platform; currentKeyFile: string | null },
): string[] {
  return [
    `Rotated the master key: ${describeItems(result.rotated)} are now sealed with the new key.`,
    `Old key fingerprint: ${result.oldKeyId}`,
    `New key fingerprint: ${result.newKeyId}`,
    `New key file:        ${result.newKeyFile}`,
    ...(countItems(result.unreadable) > 0 ? ['Left as they were, because the old key could not read them (the new key cannot either):', ...listItems(result.unreadable)] : []),
    'Dashboard sessions are not affected: people who were signed in stay signed in.',
    '',
    ...rotationNextSteps({ ...where, newKeyFile: result.newKeyFile, newKeyId: result.newKeyId }),
  ];
}
