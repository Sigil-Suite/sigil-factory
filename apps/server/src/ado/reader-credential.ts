// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { readReaderCredential } from '../credentials/reader.js';
import { CREDENTIAL_NAMES, type CredentialStore } from '../credentials/store.js';
import type { AdoCredential } from './client.js';
import { EntraTokens } from './entra.js';

/**
 * The reader credential as discovery signs in with it: the one port the discovery tools take
 * it through (see docs/internals.md, "The reader credential"). It is read from the credential
 * store on every call, so a reader replaced or deleted on the Credentials screen or with the
 * admin command is used, or missed, at once. A service principal's Entra token comes from a
 * cache of the reader's own, never the factory's.
 */
export type ReaderCredentialSource = () => Promise<AdoCredential | null>;

export interface ReaderCredentialOptions {
  /** Where a reader service principal's tokens come from. One per process for the reader, apart from the factory's own. */
  tokens?: Pick<EntraTokens, 'token'>;
}

/**
 * What to authenticate a request with as the reader: `{ kind: 'pat', token }`, sent as Basic,
 * or `{ kind: 'bearer', token }`, an Entra token, both as `AdoClient` takes a credential; null
 * when no reader is stored, which means discovery is off. Throws `CredentialUnreadableError`
 * for a reader sealed with another master key, and an error that quotes nothing for one that
 * cannot be read or for which Entra issued no token. The value is never logged here.
 */
export function readerCredentialFrom(store: Pick<CredentialStore, 'get'>, options: ReaderCredentialOptions = {}): ReaderCredentialSource {
  const tokens = options.tokens ?? new EntraTokens();
  return async () => {
    const value = await store.get(CREDENTIAL_NAMES.azureDevOpsReader);
    if (!value) {
      return null;
    }
    const reader = readReaderCredential(value);
    return reader.kind === 'pat' ? { kind: 'pat', token: reader.token } : { kind: 'bearer', token: await tokens.token(reader.principal) };
  };
}
