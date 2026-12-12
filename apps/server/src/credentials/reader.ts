// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ServicePrincipalView } from '@sigil-factory/shared';
import type { CredentialDetails } from '../db/schema.js';
import { readServicePrincipal, servicePrincipalView, storableServicePrincipal, type ServicePrincipal, type ServicePrincipalParts } from './service-principal.js';
import { secretHint } from './store.js';
import { credentialProblem } from './validate.js';

/**
 * The reader credential: a second Azure DevOps identity that discovery reads other repos and
 * work items with, and nothing else. It is a personal access token or a service principal,
 * like the factory's own, but only one of the two at a time: its kind and its parts are sealed
 * together as one value, so storing the one replaces the other. What may be shown of it (its
 * kind, the service principal's IDs) is kept beside it as the credential's details.
 */

export type ReaderCredential = { kind: 'pat'; token: string } | { kind: 'service-principal'; principal: ServicePrincipal };

export type ReaderKind = ReaderCredential['kind'];

/** What a request or the admin command gives to store the reader. */
export type ReaderParts = { kind: 'pat'; token: string; expiresAt: number | null } | ({ kind: 'service-principal' } & ServicePrincipalParts);

/** The reader ready for the credential store: the sealed value and what may be shown of it. */
export interface StorableReader {
  /** The JSON that is sealed. */
  value: string;
  hint: string;
  details: CredentialDetails;
  expiresAt: number | null;
}

const VERSION = 1;

/** Checks the parts and makes them ready for the credential store, or says what is wrong. No explanation contains a secret. */
export function storableReader(parts: ReaderParts, now: number): StorableReader | { problem: string } {
  if (parts.kind === 'pat') {
    const token = parts.token.trim();
    const problem = credentialProblem(token);
    if (problem) {
      return { problem };
    }
    return { value: JSON.stringify({ version: VERSION, kind: 'pat', token }), hint: secretHint(token), details: { kind: 'pat' }, expiresAt: parts.expiresAt };
  }
  // The service principal's parts are read field by field, so its kind is not among them.
  const storable = storableServicePrincipal(parts, now);
  if ('problem' in storable) {
    return storable;
  }
  return {
    value: JSON.stringify({ version: VERSION, kind: 'service-principal', principal: JSON.parse(storable.value) as unknown }),
    hint: storable.hint,
    details: { kind: 'service-principal', ...storable.details },
    expiresAt: storable.expiresAt,
  };
}

const UNREADABLE = 'The stored reader credential cannot be read. Store it again on the Credentials screen.';

/** The reader from its sealed value. Throws, without quoting it, when the value is not one. */
export function readReaderCredential(value: string): ReaderCredential {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(value) as Record<string, unknown>;
  } catch {
    throw new Error(UNREADABLE);
  }
  if (parsed?.version === VERSION && parsed.kind === 'pat' && typeof parsed.token === 'string' && parsed.token.length > 0) {
    return { kind: 'pat', token: parsed.token };
  }
  if (parsed?.version === VERSION && parsed.kind === 'service-principal' && typeof parsed.principal === 'object' && parsed.principal !== null) {
    try {
      return { kind: 'service-principal', principal: readServicePrincipal(JSON.stringify(parsed.principal)) };
    } catch {
      throw new Error(UNREADABLE);
    }
  }
  throw new Error(UNREADABLE);
}

/** Which kind of reader the details say is stored, and the service principal's IDs; null when they are not a reader's. */
export function readerShown(details: CredentialDetails | null): { kind: ReaderKind; servicePrincipal: ServicePrincipalView | null } | null {
  if (details?.kind === 'pat') {
    return { kind: 'pat', servicePrincipal: null };
  }
  const principal = details?.kind === 'service-principal' ? servicePrincipalView(details) : null;
  return principal ? { kind: 'service-principal', servicePrincipal: principal } : null;
}

/** What the reader is called where it is said to expire: the part that does. */
export function readerExpiringLabel(details: CredentialDetails | null): string {
  const shown = readerShown(details);
  if (shown?.kind === 'service-principal') {
    return shown.servicePrincipal?.method === 'certificate' ? "Azure DevOps reader's certificate" : "Azure DevOps reader's client secret";
  }
  return 'Azure DevOps reader token';
}
