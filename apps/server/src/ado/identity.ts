// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * Who Azure DevOps says the caller is, from `_apis/connectionData`. With a personal access
 * token that is the token's owner, a person; with a service principal it is the app. The
 * factory asks only as the service principal, to know a trigger tag it added itself (see
 * `ado/own-identity.ts`); the live checks ask with either, to prove who is acting.
 */
import type { AdoClient } from './client.js';

/** `authenticatedUser` as connectionData answers it, with only the fields read here. */
export interface RawConnectionIdentity {
  id?: string;
  descriptor?: string;
  subjectDescriptor?: string;
  providerDisplayName?: string;
  properties?: { Account?: { $value?: string } };
}

export interface ConnectionIdentity {
  id: string;
  name: string;
  /** The sign-in name, empty when Azure DevOps gives none. */
  signIn: string;
  /** `app` for a service principal, `person` for a user, `unknown` when the descriptors say neither. */
  kind: 'app' | 'person' | 'unknown';
}

/** The name of an identity that `connectionData` gave no name. */
export const NO_NAME = '(no name)';

/**
 * Reads the identity, or null when Azure DevOps named nobody. Its kind is told by its
 * descriptors: a service principal's identity descriptor is of the type `AadServicePrincipal`
 * and its subject descriptor starts `aadsp.`; a person's are `ClaimsIdentity` and `aad.` or
 * `msa.`. That reading is one of the assumptions the live checks settle.
 */
export function connectionIdentity(user: RawConnectionIdentity | undefined): ConnectionIdentity | null {
  if (!user?.id) {
    return null;
  }
  return { id: user.id, name: user.providerDisplayName ?? NO_NAME, signIn: user.properties?.Account?.$value ?? '', kind: identityKind(user.descriptor, user.subjectDescriptor) };
}

/**
 * An identity's kind by its descriptors, either of which may be missing: the identity
 * descriptor (`…AadServicePrincipal;…` or `…ClaimsIdentity;…`) and the subject descriptor
 * (`aadsp.…`, or `aad.…` and `msa.…`). The `descriptor` of an identity in a work item's
 * history is a subject descriptor.
 */
export function identityKind(descriptor: string | undefined, subjectDescriptor: string | undefined): ConnectionIdentity['kind'] {
  const identity = descriptor ?? '';
  const subject = (subjectDescriptor ?? '').toLowerCase();
  if (/ServicePrincipal/i.test(identity) || subject.startsWith('aadsp.')) {
    return 'app';
  }
  return /ClaimsIdentity/i.test(identity) || subject.startsWith('aad.') || subject.startsWith('msa.') ? 'person' : 'unknown';
}

/** Asks Azure DevOps who the caller is, with whatever credential `client` sends. */
export async function whoIsCalling(client: Pick<AdoClient, 'get'>): Promise<ConnectionIdentity | null> {
  const answer = await client.get<{ authenticatedUser?: RawConnectionIdentity } | undefined>('connectionData', { query: { 'api-version': '7.1-preview' } });
  return connectionIdentity(answer?.authenticatedUser);
}
