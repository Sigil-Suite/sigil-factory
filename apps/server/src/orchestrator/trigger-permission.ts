// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AdoCredentialChoice } from '@sigil-factory/shared';
import { NO_NAME } from '../ado/identity.js';
import type { TagAdder } from './ports.js';

/**
 * Whether a trigger tag may start a job, by who added it. Pure: intake asks the list of
 * people allowed to start jobs, and who the factory is, and this decides.
 *
 * A tag added by someone on the list starts a job, as it always has. The one exception to
 * the list is a tag the factory added itself (`factory:auto` chaining the next stage) while
 * it signs in as a service principal: Azure DevOps records that tag as added by the app,
 * and the factory trusts its own app without a list entry. It knows the app by its
 * Azure DevOps identity ID, never by a name, which anyone's display name can match.
 *
 * With a personal access token nothing is trusted that way: the factory's identity is then
 * the token's owner, a person who also adds tags by hand, and trusting it would let them
 * past the list.
 */

/** Who the factory is in Azure DevOps, as `connectionData` named it for the service principal's token. */
export interface FactoryIdentity {
  id: string;
  name: string;
  kind: 'app' | 'person' | 'unknown';
}

export interface TriggerPermissionInput {
  /** Who added the tag, or null when the history names nobody. */
  adder: TagAdder | null;
  /** Whether the list of people allowed to start jobs holds the adder's name; false when there is no adder. */
  onList: boolean;
  /** The credential the factory signs in with; null when it was not needed, because the list decided. */
  credential: AdoCredentialChoice | null;
  /** Who the factory is, when signed in as the service principal and Azure DevOps said; null otherwise. */
  factory: FactoryIdentity | null;
}

export type TriggerPermission =
  /** `startedBy` is what the job records as having started it. */
  | { allowed: true; why: 'on-the-list' | 'the-factory-itself'; startedBy: string }
  | { allowed: false; why: 'nobody-found' | 'not-on-the-list' };

export function triggerPermission(input: TriggerPermissionInput): TriggerPermission {
  const { adder, factory } = input;
  if (!adder) {
    return { allowed: false, why: 'nobody-found' };
  }
  const ownApp = input.credential === 'service-principal' && factory !== null && isFactoryApp(adder, factory);
  if (input.onList) {
    // The list lets it through; a tag the factory's own app added still says so under the app's name.
    return { allowed: true, why: 'on-the-list', startedBy: ownApp ? appName(adder, factory) : adder.name };
  }
  if (ownApp) {
    return { allowed: true, why: 'the-factory-itself', startedBy: appName(adder, factory) };
  }
  return { allowed: false, why: 'not-on-the-list' };
}

/**
 * The factory's app under the name people know it by: the one `connectionData` gives. A work
 * item's history names a service principal by its tenant and app IDs, which it falls back to
 * only when Azure DevOps gave no name.
 */
const appName = (adder: TagAdder, factory: FactoryIdentity) => (factory.name && factory.name !== NO_NAME ? factory.name : adder.displayName || adder.name);

/**
 * Whether the tag was added by the factory's own app: the same identity ID as the one the
 * factory signs in as, which Azure DevOps says is an app. An adder the history marks as a
 * person is not the app, whatever their ID; one it marks as neither is told by the ID.
 */
export function isFactoryApp(adder: TagAdder, factory: FactoryIdentity): boolean {
  return factory.kind === 'app' && adder.kind !== 'person' && adder.id !== '' && adder.id.toLowerCase() === factory.id.toLowerCase();
}

/**
 * Whether intake must learn who the factory is: to decide, for a tag whose adder the list does
 * not allow; and, for one it does, to name the factory's own app when that is who added it, so
 * for any adder the history does not mark as a person. The answer is kept, so this costs one
 * request per stored principal.
 */
export const needsFactoryIdentity = (adder: TagAdder | null, onList: boolean): boolean => adder !== null && (!onList || adder.kind !== 'person');
