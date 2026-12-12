// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AdoCredentialChoice } from '@sigil-factory/shared';
import { endOfDay } from './api/validation.js';
import { UsageError } from './cli-settings.js';
import { isAdoCredentialChoice } from './credentials/choices.js';
import { readerShown } from './credentials/reader.js';
import type { ReaderAccess } from './credentials/reader-access.js';
import { servicePrincipalView } from './credentials/service-principal.js';
import { CREDENTIAL_NAMES, type CredentialInfo } from './credentials/store.js';

/**
 * What the admin command's commands for the Azure DevOps credential take and say, as
 * functions with no I/O: storing the service principal, choosing which credential is in
 * use, and how `status` shows them. `cli.ts` reads the files and the hidden prompt, stores,
 * and prints around them. A client secret is only ever read through the hidden prompt.
 */

export const SET_SERVICE_PRINCIPAL_USAGE =
  'Usage: factory set-service-principal <tenant-id> <client-id> secret [--expires YYYY-MM-DD]\n' +
  '       factory set-service-principal <tenant-id> <client-id> certificate [--key-file <path> --cert-file <path>]';
export const USE_AZURE_DEVOPS_USAGE = 'Usage: factory use-azure-devops <pat|service-principal>';

/** What `set-service-principal` was asked to do. A secret, a key or a certificate is never among its arguments. */
export type ServicePrincipalCommand = { tenantId: string; clientId: string } & (
  | { method: 'secret'; secretExpiresAt: number | null }
  /** Without the two files, the certificate and its key are read through the hidden prompt. */
  | { method: 'certificate'; keyFile: string | null; certFile: string | null }
);

/** Reads the arguments of `set-service-principal`, or throws a `UsageError` that shows its usage. */
export function parseServicePrincipalCommand(args: string[]): ServicePrincipalCommand {
  const usage = (problem?: string) => new UsageError(problem ? `${problem}\n${SET_SERVICE_PRINCIPAL_USAGE}` : SET_SERVICE_PRINCIPAL_USAGE);
  const [tenantId, clientId, method, ...options] = args;
  if (!tenantId?.trim() || !clientId?.trim() || (method !== 'secret' && method !== 'certificate')) {
    throw usage();
  }
  const values: Record<string, string> = {};
  const allowed = method === 'secret' ? ['--expires'] : ['--key-file', '--cert-file'];
  for (let index = 0; index < options.length; index += 2) {
    const [option, value] = [options[index]!, options[index + 1]];
    if (!allowed.includes(option)) {
      throw usage(`"${option}" is not an option of set-service-principal ${method}.${method === 'secret' ? ' The secret itself is never an argument: it is asked for.' : ''}`);
    }
    if (!value?.trim()) {
      throw usage(`${option} needs a value.`);
    }
    values[option] = value;
  }
  if (method === 'secret') {
    const expires = values['--expires'];
    const secretExpiresAt = expires === undefined ? null : endOfDay(expires);
    if (secretExpiresAt === undefined) {
      throw usage('Give the day the client secret expires as YYYY-MM-DD.');
    }
    return { tenantId, clientId, method, secretExpiresAt };
  }
  const [keyFile, certFile] = [values['--key-file'] ?? null, values['--cert-file'] ?? null];
  if ((keyFile === null) !== (certFile === null)) {
    throw usage('Give both --key-file and --cert-file, or neither to paste them.');
  }
  return { tenantId, clientId, method, keyFile, certFile };
}

/**
 * Why a private key file may not be read, from its permission bits, or null. On Linux and
 * macOS a key that other users of the machine can read, or change, is refused; Windows keeps
 * access in ACLs, which these bits do not show.
 */
export function keyFileModeProblem(file: string, mode: number, platform: NodeJS.Platform): string | null {
  if (platform === 'win32' || (mode & 0o077) === 0) {
    return null;
  }
  return `The private key file ${file} can be read or changed by other users of this machine. Make it yours alone first (chmod 600 "${file}"), then run the command again. Nothing was stored.`;
}

/**
 * What `set-service-principal` says when the private key file or the certificate file could
 * not be read, by the error's code. A file the command has no permission to read (EACCES or
 * EPERM) is most often one only its owner can read, while an installed factory's admin
 * command runs as the factory's service account (on Linux and macOS, `sudo sigil-factory`
 * re-runs itself as that user). Piping the two files works there, because `cat` runs as the
 * person who owns them; so outside Windows that form is shown, with the IDs given.
 */
export function pemFileUnreadableSaid(
  what: 'private key' | 'certificate',
  file: string,
  code: string | undefined,
  command: { tenantId: string; clientId: string; keyFile: string; certFile: string },
  platform: NodeJS.Platform,
): string {
  const unreadable = `The ${what} file ${file} could not be read${code === 'ENOENT' ? ': there is no such file' : code ? ` (${code})` : ''}.`;
  if ((code !== 'EACCES' && code !== 'EPERM') || platform === 'win32') {
    return `${unreadable} Nothing was stored.`;
  }
  return [
    unreadable,
    "The admin command of an installed factory runs as the factory's service account, which cannot read a file only you can read.",
    'Pipe the key and the certificate to it instead, which needs no change to their permissions:',
    `  cat "${command.keyFile}" "${command.certFile}" | sudo sigil-factory set-service-principal ${command.tenantId} ${command.clientId} certificate`,
    'Nothing was stored.',
  ].join('\n');
}

/** True once pasted PEM text holds a whole certificate and a whole private key, so the hidden prompt can stop reading. */
export const pemPasteComplete = (text: string) => /-----END CERTIFICATE-----/.test(text) && /-----END [A-Z ]*PRIVATE KEY-----/.test(text);

/** Reads the argument of `use-azure-devops`, or throws a `UsageError` that shows its usage. */
export function parseAdoChoice(args: string[]): AdoCredentialChoice {
  const [choice] = args;
  if (args.length !== 1 || !isAdoCredentialChoice(choice)) {
    throw new UsageError(USE_AZURE_DEVOPS_USAGE);
  }
  return choice;
}

const CHOICE_NAMES: Record<AdoCredentialChoice, string> = { pat: 'the personal access token', 'service-principal': 'the service principal' };

/** What `use-azure-devops` says once the choice is stored, given whether the chosen credential is stored. */
export function adoChoiceSaid(choice: AdoCredentialChoice, stored: boolean): string {
  const said = `The factory signs in to Azure DevOps with ${CHOICE_NAMES[choice]} from its next request; no restart is needed.`;
  if (stored) {
    return said;
  }
  return `${said} It is not stored yet, so the factory cannot reach Azure DevOps until it is: ${choice === 'pat' ? `factory set-credential ${CREDENTIAL_NAMES.azureDevOpsPat}` : 'factory set-service-principal'}.`;
}

/**
 * Said once the credential Azure DevOps is set to use is stored: a running factory reads it at
 * its next request, and one that was waiting for it looks again every 30 seconds
 * (`WAITING_RETRY_MS`), so it starts without a restart.
 */
export const ADO_CREDENTIAL_TAKEN_UP = 'The factory uses it from its next request, and a factory that was waiting for it starts within half a minute; no restart is needed.';

/** What `set-service-principal` says once it is stored. */
export function servicePrincipalStoredSaid(info: Pick<CredentialInfo, 'details' | 'hint' | 'expiresAt'>, choice: AdoCredentialChoice): string {
  const stored = `Stored the service principal: ${describeServicePrincipal(info)}.`;
  return choice === 'service-principal' ? `${stored} ${ADO_CREDENTIAL_TAKEN_UP}` : `${stored} The factory still uses the personal access token; switch with: factory use-azure-devops service-principal`;
}

const day = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);

/** The safe description of a stored service principal: its IDs, and the hint of its secret or its certificate's thumbprint. */
export function describeServicePrincipal(info: Pick<CredentialInfo, 'details' | 'hint' | 'expiresAt'>): string {
  const view = servicePrincipalView(info.details);
  if (!view) {
    return 'its details cannot be read; store it again';
  }
  const proof =
    view.method === 'secret'
      ? `client secret ${info.hint ? `ending in ${info.hint}` : '(too short to hint at)'}, ${info.expiresAt === null ? 'no expiry day recorded' : `expires ${day(info.expiresAt)}`}`
      : `certificate ${view.thumbprint}${view.subject ? ` (${view.subject})` : ''}, expires ${info.expiresAt === null ? 'on an unknown day' : day(info.expiresAt)}`;
  return `tenant ${view.tenantId}, client ${view.clientId}, ${proof}`;
}

export const SET_READER_USAGE =
  'Usage: factory set-reader pat [--expires YYYY-MM-DD]\n' +
  '       factory set-reader service-principal <tenant-id> <client-id> secret [--expires YYYY-MM-DD]\n' +
  '       factory set-reader service-principal <tenant-id> <client-id> certificate [--key-file <path> --cert-file <path>]';

/** What `set-reader` was asked to do. The token, a secret, a key or a certificate is never among its arguments. */
export type ReaderCommand = { kind: 'pat'; expiresAt: number | null } | ({ kind: 'service-principal' } & ServicePrincipalCommand);

/** Reads the arguments of `set-reader`, or throws a `UsageError` that shows its usage. */
export function parseReaderCommand(args: string[]): ReaderCommand {
  const [kind, ...rest] = args;
  if (kind === 'pat') {
    const [option, value, ...more] = rest;
    if (option === undefined) {
      return { kind, expiresAt: null };
    }
    if (option !== '--expires' || more.length > 0) {
      throw new UsageError(`set-reader pat takes only --expires. The token itself is never an argument: it is asked for.\n${SET_READER_USAGE}`);
    }
    const expiresAt = endOfDay(value ?? '');
    if (expiresAt === undefined) {
      throw new UsageError(`Give the day the token expires as YYYY-MM-DD.\n${SET_READER_USAGE}`);
    }
    return { kind, expiresAt };
  }
  if (kind === 'service-principal') {
    try {
      return { kind, ...parseServicePrincipalCommand(rest) };
    } catch (error) {
      // The same arguments as set-service-principal's, said as this command's.
      throw error instanceof UsageError ? new UsageError(error.message.replace(SET_SERVICE_PRINCIPAL_USAGE, SET_READER_USAGE).replace(/of set-service-principal /g, 'of set-reader service-principal ')) : error;
    }
  }
  throw new UsageError(SET_READER_USAGE);
}

/** The safe description of the stored reader: its kind, and the hint of its token or the service principal's description. */
export function describeReader(info: Pick<CredentialInfo, 'details' | 'hint' | 'expiresAt'>): string {
  const shown = readerShown(info.details);
  if (!shown) {
    return 'its details cannot be read; store it again';
  }
  if (shown.kind === 'service-principal') {
    return `a service principal: ${describeServicePrincipal(info)}`;
  }
  return `a personal access token ${info.hint ? `ending in ${info.hint}` : '(too short to hint at)'}, ${info.expiresAt === null ? 'no expiry day recorded' : `expires ${day(info.expiresAt)}`}`;
}

/** What `set-reader` says once it is stored. */
export const readerStoredSaid = (info: Pick<CredentialInfo, 'details' | 'hint' | 'expiresAt'>) =>
  `Stored the reader credential discovery reads with: ${describeReader(info)}. It is never given to an agent, and is used from the next request.`;

/** What `set-reader` says of the check of its access: a warning when it can write, which does not undo storing it. */
export function readerAccessSaid(access: ReaderAccess | null): string {
  if (!access) {
    return 'Its access was not checked: no reader is stored.';
  }
  const owner = access.owner ? ` Azure DevOps says it belongs to ${access.owner}.` : '';
  if (access.state === 'can-write') {
    return `Warning: it can write. ${access.message}${owner}`;
  }
  return `${access.message}${owner}`;
}

/** The line `status` prints for one stored credential. Never a value: a hint, or the service principal's safe description. */
export function credentialStatusLine(info: CredentialInfo): string {
  if (!info.readable) {
    return `  ${info.name}: unreadable with this master key`;
  }
  if (info.name === CREDENTIAL_NAMES.azureDevOpsServicePrincipal) {
    return `  ${info.name}: ${describeServicePrincipal(info)}`;
  }
  if (info.name === CREDENTIAL_NAMES.azureDevOpsReader) {
    return `  ${info.name}: ${describeReader(info)}`;
  }
  return `  ${info.name}: ends in ${info.hint || '(hidden)'}`;
}

/** The line `status` prints for the Azure DevOps credential in use. */
export function adoChoiceStatusLine(choice: AdoCredentialChoice, stored: boolean): string {
  return `Azure DevOps uses: ${CHOICE_NAMES[choice]}${stored ? '' : ' (not stored: the factory cannot reach Azure DevOps)'}`;
}
