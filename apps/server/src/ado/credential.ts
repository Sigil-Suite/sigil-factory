// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AdoCredentialChoice } from '@sigil-factory/shared';
import { readServicePrincipal } from '../credentials/service-principal.js';
import { CREDENTIAL_NAMES, type CredentialStore } from '../credentials/store.js';
import { authorizationHeader, type AdoCredential } from './client.js';
import { EntraTokens } from './entra.js';

export class MissingCredentialError extends Error {
  constructor(message = 'No Azure DevOps credential has been stored yet') {
    super(message);
    this.name = 'MissingCredentialError';
  }
}

export interface AdoCredentialOptions {
  /** Which credential is in use. Read on every request, so a switch applies at once. The personal access token when left out. */
  choice?: () => AdoCredentialChoice | Promise<AdoCredentialChoice>;
  /** Where the service principal's tokens come from. Share one per process, so its cache is shared. */
  tokens?: Pick<EntraTokens, 'token' | 'clear'>;
}

/** What the factory says when the credential chosen for Azure DevOps is not stored; also why it does not start. */
export const MISSING_CHOSEN: Record<AdoCredentialChoice, string> = {
  pat: 'no Azure DevOps credential is stored',
  'service-principal': 'Azure DevOps is set to use the service principal, but none is stored',
};

/**
 * The credential source for AdoClient and for git: reads the chosen credential from the
 * credential store on every request, so a replaced token, secret or certificate, or a switch
 * between the two, is used straight away. With the service principal it hands back an Entra
 * token from the cache, which a switch drops.
 */
export function adoCredentialFrom(store: Pick<CredentialStore, 'get'>, options: AdoCredentialOptions = {}): () => Promise<AdoCredential> {
  const tokens = options.tokens ?? new EntraTokens();
  let last: AdoCredentialChoice | null = null;
  return async () => {
    const choice = (await options.choice?.()) ?? 'pat';
    if (last !== null && last !== choice) {
      tokens.clear();
    }
    last = choice;
    if (choice === 'pat') {
      const token = await store.get(CREDENTIAL_NAMES.azureDevOpsPat);
      if (!token) {
        throw new MissingCredentialError();
      }
      return { kind: 'pat', token };
    }
    const value = await store.get(CREDENTIAL_NAMES.azureDevOpsServicePrincipal);
    if (!value) {
      throw new MissingCredentialError('Azure DevOps is set to use the service principal, but none is stored');
    }
    return { kind: 'bearer', token: await tokens.token(readServicePrincipal(value)) };
  };
}

/** The header git sends to Azure Repos over HTTPS, built for one command from the credential in use then. */
export const gitAuthHeader = (credential: AdoCredential) => `Authorization: ${authorizationHeader(credential)}`;
