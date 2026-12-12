// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AccessIdentity, WritePermission, WriteScopes } from '../orchestrator/ports.js';
import type { ReaderKind } from './reader.js';

/**
 * What the check of the reader credential found it can do, decided from what Azure DevOps
 * answered. A personal access token is judged by its scopes: one that may change work items,
 * code, pull request comments, wikis or builds can write, whatever its owner may. A service
 * principal has no scopes, so it is judged by its permissions: one with any write permission
 * of Git repositories, area nodes or the project itself, on any project it can see, can write.
 * What is not asked about is not claimed: a reader with none of these has "no write access
 * found", never "read-only". A reader that can write is warned about and still used; the
 * check never refuses it.
 */

export interface ReaderAccess {
  /** `read-only` is kept as the name of "no write access found" on the API: what was checked found none. */
  state: 'read-only' | 'can-write' | 'unknown';
  /** Whom Azure DevOps says the credential belongs to; null when it did not say. */
  owner: string | null;
  message: string;
  checkedAt: number;
}

/** How many write permissions a message names before it counts the rest. */
const NAMED = 3;

/** An identity as the Credentials screen and the log name it: its name, and its sign-in name where that differs. */
export function ownerName(identity: AccessIdentity | null): string | null {
  if (!identity) {
    return null;
  }
  return identity.signIn && identity.signIn !== identity.name ? `${identity.name} (${identity.signIn})` : identity.name;
}

/** What each scope probe asks about, in the order they are said. */
const SCOPE_NAMES: [keyof WriteScopes, string][] = [
  ['workItems', 'work items'],
  ['code', 'code'],
  ['pullRequestThreads', 'pull request comments'],
  ['wiki', 'wikis'],
  ['builds', 'builds'],
];

/** Things in a list, as a sentence says them: "a, b and c". */
const listed = (things: string[]) => (things.length < 2 ? things.join('') : `${things.slice(0, -1).join(', ')} and ${things.at(-1)}`);

/**
 * A personal access token, by whether its scopes let it change what the probes ask about. One
 * that may change none of them has no write access found, which is all that is claimed: the
 * scopes that are not probed are said to be unchecked.
 */
export function judgeToken(owner: string | null, scopes: WriteScopes, checkedAt: number): ReaderAccess {
  const writes = SCOPE_NAMES.filter(([scope]) => scopes[scope] === 'granted').map(([, name]) => name);
  if (writes.length === 0) {
    return {
      state: 'read-only',
      owner,
      checkedAt,
      message: `No write access found: Azure DevOps refused a change of ${listed(SCOPE_NAMES.map(([, name]) => name))} for want of a scope. Other scopes, such as Packaging, Release and Service Connections, are not checked.`,
    };
  }
  return {
    state: 'can-write',
    owner,
    checkedAt,
    message: `The token can write: its scopes let it change ${listed(writes)}. It is used all the same; make one with only Code (Read), Work Items (Read), Wiki (Read) and Build (Read) and store that instead.`,
  };
}

/** Where a write permission applies, as a message says it: a project, a repo of it, or an area node of it. */
const placeOf = (found: WritePermission) => (found.repo ? `${found.project}/${found.repo}` : found.area ? `${found.project}\\${found.area}` : found.project);

/**
 * A service principal, by the write permissions it has. One with none of those asked about has
 * no write access found, and the permissions not asked about are said to be unchecked.
 */
export function judgeServicePrincipal(owner: string | null, permissions: WritePermission[], checkedAt: number, unchecked: string[] = []): ReaderAccess {
  if (permissions.length === 0) {
    const short = unchecked.length > 0 ? ` Not fully checked: ${unchecked.join('; ')}.` : '';
    return {
      state: 'read-only',
      owner,
      checkedAt,
      message: `No write access found: it has none of the write permissions of Git repositories, area nodes or the project itself, on any project it can see. Permissions on single branches, iteration nodes, pipelines' and releases' own permissions, service connections and the organization's settings are not checked.${short}`,
    };
  }
  const named = permissions.slice(0, NAMED).map((found) => `${found.permission} on ${placeOf(found)}`);
  const more = permissions.length - named.length;
  return {
    state: 'can-write',
    owner,
    checkedAt,
    message: `The app can write: ${named.join(', ')}${more > 0 ? `, and ${more} more` : ''}. It is used all the same; give it only the Readers group of the projects it may read.`,
  };
}

/** A check that could not tell, with why. The reason never holds a secret: Azure DevOps' and Entra's refusals quote none. */
export function checkFailed(owner: string | null, reason: string, checkedAt: number): ReaderAccess {
  return { state: 'unknown', owner, checkedAt, message: `Whether it can write could not be told: ${reason.replace(/\.$/, '')}.` };
}

/** What the log says of a check: a warning when the reader can write or could not be checked. */
export function readerAccessLog(access: ReaderAccess, kind: ReaderKind): { level: 'info' | 'warn'; message: string } {
  const what = kind === 'pat' ? 'the reader token' : 'the reader service principal';
  if (access.state === 'can-write') {
    return { level: 'warn', message: `${what} can write, though discovery only reads: ${access.message}` };
  }
  if (access.state === 'unknown') {
    return { level: 'warn', message: `${what} was not checked: ${access.message}` };
  }
  return { level: 'info', message: `${what}: ${access.message}` };
}
