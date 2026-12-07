// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type { AdoCredentialChoice } from '@sigil-factory/shared';
import { readServicePrincipal } from '../credentials/service-principal.js';
import type { Logger } from '../logger.js';
import { AdoClient } from './client.js';
import type { EntraTokens } from './entra.js';
import { whoIsCalling, type ConnectionIdentity } from './identity.js';

/**
 * Who the factory is in Azure DevOps, for intake to know a trigger tag the factory added
 * itself. Only the service principal is asked about: with a personal access token the
 * factory is the token's owner, a person, and is never trusted as itself.
 *
 * The answer is kept for the principal it was learned with, by a hash of the stored value,
 * so a replaced secret, certificate, tenant or app is asked about again, and a switch to the
 * token forgets it. When it cannot be learned the answer is "not known", which leaves the
 * decision to the list of people allowed to start jobs; that is logged once for each
 * principal, and the next call asks again.
 */

export type OwnIdentity = { credential: 'pat' } | { credential: 'service-principal'; identity: ConnectionIdentity | null };

export interface OwnIdentityOptions {
  /** Which credential is in use. Read on every call, so a switch applies at once. */
  choice: () => AdoCredentialChoice | Promise<AdoCredentialChoice>;
  /** The service principal as it is stored, or null when none is. */
  storedPrincipal: () => Promise<string | null>;
  /** Asks Azure DevOps who the caller is, signed in as the principal stored as `principal`. */
  ask: (principal: string) => Promise<ConnectionIdentity | null>;
  logger: Pick<Logger, 'warn'>;
}

export class OwnIdentitySource {
  private learned: { key: string; identity: ConnectionIdentity } | null = null;
  private warnedFor: string | null = null;

  constructor(private readonly options: OwnIdentityOptions) {}

  async current(): Promise<OwnIdentity> {
    let key: string | null = null;
    try {
      if ((await this.options.choice()) === 'pat') {
        this.learned = null;
        this.warnedFor = null;
        return { credential: 'pat' };
      }
      const stored = await this.options.storedPrincipal();
      if (!stored) {
        return { credential: 'service-principal', identity: null };
      }
      key = createHash('sha256').update(stored).digest('hex');
      if (this.learned?.key === key) {
        return { credential: 'service-principal', identity: this.learned.identity };
      }
      const identity = await this.options.ask(stored);
      if (!identity) {
        this.warnOnce(key, {}, 'Azure DevOps did not say who the service principal is; a trigger tag the factory adds itself is let through only if the app is on the list of people allowed to start jobs');
        return { credential: 'service-principal', identity: null };
      }
      this.learned = { key, identity };
      return { credential: 'service-principal', identity };
    } catch (error) {
      this.warnOnce(key ?? 'unread', { err: error }, "could not learn who the service principal is in Azure DevOps; a trigger tag the factory adds itself is let through only if the app is on the list of people allowed to start jobs");
      return { credential: 'service-principal', identity: null };
    }
  }

  private warnOnce(key: string, detail: { err?: unknown }, message: string): void {
    if (this.warnedFor !== key) {
      this.warnedFor = key;
      this.options.logger.warn(detail, message);
    }
  }
}

/**
 * The `ask` the factory uses: `connectionData`, with an Entra token for that principal from
 * the cache the factory shares, so asking costs no extra token request.
 */
export function askAsPrincipal(options: { organizationUrl: string; tokens: Pick<EntraTokens, 'token'>; fetch?: typeof fetch }): (principal: string) => Promise<ConnectionIdentity | null> {
  return (principal) =>
    whoIsCalling(
      new AdoClient({
        organizationUrl: options.organizationUrl,
        credential: async () => ({ kind: 'bearer', token: await options.tokens.token(readServicePrincipal(principal)) }),
        fetch: options.fetch,
      }),
    );
}
