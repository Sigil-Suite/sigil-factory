// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID, sign, X509Certificate } from 'node:crypto';
import type { CertificatePrincipal, ServicePrincipal } from '../credentials/service-principal.js';

/**
 * Getting an access token for Azure DevOps from Microsoft Entra, as a service principal:
 * the OAuth 2.0 client credentials flow, with a client secret or with an assertion signed
 * by the app's certificate. `fetch` and the clock are passed in, so no test calls Entra.
 */

/** Microsoft's own, fixed values: the only ones built in. Every tenant and app is entered per install. */
export const AZURE_DEVOPS_RESOURCE_ID = '499b84ac-1321-427f-aa17-267ca6975798';
/** The public-cloud Entra authority. */
export const ENTRA_AUTHORITY = 'https://login.microsoftonline.com';
export const AZURE_DEVOPS_SCOPE = `${AZURE_DEVOPS_RESOURCE_ID}/.default`;
export const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

/** Where a tenant's tokens are asked for. The assertion's audience is this address too. */
export const tokenEndpoint = (tenantId: string) => `${ENTRA_AUTHORITY}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;

/** A token is renewed this long before Entra says it expires. */
export const RENEW_EARLY_MS = 5 * 60_000;
/** How long a signed assertion is good for, and how far its start is put back for a clock that runs a little fast. */
const ASSERTION_LIFETIME_S = 10 * 60;
const ASSERTION_LEEWAY_S = 60;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_DETAIL_LENGTH = 300;

const base64url = (data: Buffer | string) => Buffer.from(data).toString('base64url');

/** The `x5t` header: the base64url of the SHA-1 thumbprint of the certificate's DER. */
export const x5t = (certificatePem: string) => base64url(createHash('sha1').update(new X509Certificate(certificatePem).raw).digest());

/**
 * The client assertion: a JWT signed RS256 with the app's private key, whose header names
 * the certificate by its thumbprint. `now` is Unix milliseconds; `id` makes it unique.
 */
export function clientAssertion(principal: CertificatePrincipal, now: number, id: string): string {
  const seconds = Math.floor(now / 1000);
  const header = { alg: 'RS256', typ: 'JWT', x5t: x5t(principal.certificate) };
  const claims = {
    aud: tokenEndpoint(principal.tenantId),
    iss: principal.clientId,
    sub: principal.clientId,
    jti: id,
    iat: seconds,
    nbf: seconds - ASSERTION_LEEWAY_S,
    exp: seconds + ASSERTION_LIFETIME_S,
  };
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  const signature = sign('sha256', Buffer.from(signingInput), principal.privateKey);
  return `${signingInput}.${base64url(signature)}`;
}

/** The form body of the token request, with a secret or with a signed assertion. */
export function tokenRequestBody(principal: ServicePrincipal, now: number, id: string): URLSearchParams {
  const body = new URLSearchParams({ client_id: principal.clientId, scope: AZURE_DEVOPS_SCOPE, grant_type: 'client_credentials' });
  if (principal.method === 'secret') {
    body.set('client_secret', principal.secret);
  } else {
    body.set('client_assertion_type', CLIENT_ASSERTION_TYPE);
    body.set('client_assertion', clientAssertion(principal, now, id));
  }
  return body;
}

/** Entra would not give a token, in plain words. `code` is its AADSTS number when it gave one. */
export class EntraTokenError extends Error {
  constructor(
    message: string,
    readonly code: number | null = null,
  ) {
    super(message);
    this.name = 'EntraTokenError';
  }
}

/** What each distinctive Entra error means for the person who entered the service principal. */
const KNOWN_ERRORS: Record<number, string> = {
  700016: 'Microsoft Entra does not know an app with this client ID in this tenant. Check the application (client) ID, and that the app is registered in the tenant given.',
  90002: 'Microsoft Entra does not know this tenant. Check the directory (tenant) ID.',
  900023: 'Microsoft Entra cannot read the tenant ID. Give the directory (tenant) ID, a GUID.',
  7000215: "Microsoft Entra refused the client secret: it is not one of this app's. Store the secret's value, not its ID, or make a new secret.",
  7000222: 'The client secret has expired. Make a new one under Certificates & secrets in the Entra admin center and store it here.',
  700027: "Microsoft Entra does not accept the certificate. Upload it to the app's Certificates & secrets in the Entra admin center, or store the certificate that is there.",
  700024: "Microsoft Entra refused the signed request as outside its valid time. Check this machine's clock.",
  7000112: 'The app is disabled in Microsoft Entra.',
};

/** The error for a refused token request, from Entra's status and answer. Never quotes a secret, which Entra does not send back. */
export function entraRefusal(status: number, answer: unknown): EntraTokenError {
  const body = (answer ?? {}) as { error?: unknown; error_description?: unknown; error_codes?: unknown };
  const description = typeof body.error_description === 'string' ? body.error_description : '';
  const listed = Array.isArray(body.error_codes) && typeof body.error_codes[0] === 'number' ? body.error_codes[0] : null;
  const written = /AADSTS(\d+)/.exec(description)?.[1];
  const code = listed ?? (written ? Number(written) : null);
  const known = code === null ? undefined : KNOWN_ERRORS[code];
  if (known) {
    return new EntraTokenError(`${known} (AADSTS${code})`, code);
  }
  // Entra's own words, up to the trace and correlation IDs it appends.
  const said = description.split(/\r?\n|\s+Trace ID:/)[0]!.slice(0, MAX_DETAIL_LENGTH);
  const error = typeof body.error === 'string' ? body.error : `it answered ${status}`;
  return new EntraTokenError(`Microsoft Entra would not issue a token for Azure DevOps (${error})${said ? `: ${said}` : '.'}`, code);
}

/**
 * The claims of an access token, read without checking its signature (Azure DevOps does
 * that): what the live checks report about a token, such as the app and tenant it names.
 * Empty when the token is not a JWT.
 */
export function tokenClaims(token: string): Record<string, unknown> {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as unknown;
    return claims !== null && typeof claims === 'object' && !Array.isArray(claims) ? (claims as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** When a token Entra says lasts `expiresInSeconds` is renewed: five minutes early, or halfway for a short-lived one. */
export function renewalTime(now: number, expiresInSeconds: number): number {
  const lifetime = expiresInSeconds * 1000;
  return now + Math.max(lifetime - RENEW_EARLY_MS, lifetime / 2);
}

/** Which principal a cached token was issued for, without keeping its secret in a second place. */
const keyOf = (principal: ServicePrincipal) => createHash('sha256').update(JSON.stringify(principal)).digest('hex');

interface CachedToken {
  key: string;
  token: string;
  renewAt: number;
  expiresAt: number;
}

export interface EntraTokensOptions {
  fetch?: typeof fetch;
  now?: () => number;
  /** Makes each assertion's `jti`. */
  newId?: () => string;
}

/**
 * Tokens for Azure DevOps, kept in memory and renewed shortly before they expire. Several
 * callers who need one at once share a single request. A token is kept for the principal
 * it was issued for, so a replaced secret or certificate, or another tenant or app, gets a
 * fresh one at once, whichever process stored it; `clear` drops the token outright. If
 * renewing fails while the old token is still good, the old one is used and the next call
 * tries again.
 */
export class EntraTokens {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly newId: () => string;
  private cached: CachedToken | null = null;
  private pending: { key: string; promise: Promise<string> } | null = null;
  /** Counts `clear` calls, so a request that was under way when the cache was dropped does not fill it again. */
  private generation = 0;

  constructor(options: EntraTokensOptions = {}) {
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? randomUUID;
  }

  async token(principal: ServicePrincipal): Promise<string> {
    const key = keyOf(principal);
    const cached = this.cached?.key === key ? this.cached : null;
    if (cached && this.now() < cached.renewAt) {
      return cached.token;
    }
    if (this.pending?.key === key) {
      return this.pending.promise;
    }
    const generation = this.generation;
    const promise = this.request(principal)
      .then(({ token, expiresIn }) => {
        if (generation === this.generation) {
          const now = this.now();
          this.cached = { key, token, renewAt: renewalTime(now, expiresIn), expiresAt: now + expiresIn * 1000 };
        }
        return token;
      })
      .catch((error: unknown) => {
        if (cached && generation === this.generation && this.now() < cached.expiresAt - 60_000) {
          return cached.token;
        }
        throw error;
      })
      .finally(() => {
        if (this.pending?.promise === promise) {
          this.pending = null;
        }
      });
    this.pending = { key, promise };
    return promise;
  }

  /** Forgets the token, so the next call asks Entra again. */
  clear(): void {
    this.generation += 1;
    this.cached = null;
    this.pending = null;
  }

  private async request(principal: ServicePrincipal): Promise<{ token: string; expiresIn: number }> {
    let response: Response;
    try {
      response = await this.fetchImpl(tokenEndpoint(principal.tenantId), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: tokenRequestBody(principal, this.now(), this.newId()).toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new EntraTokenError(`Microsoft Entra could not be reached at ${ENTRA_AUTHORITY} to get a token for Azure DevOps.`);
    }
    const answer = (await response.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
    if (!response.ok) {
      throw entraRefusal(response.status, answer);
    }
    const expiresIn = Number(answer?.expires_in);
    if (typeof answer?.access_token !== 'string' || answer.access_token.length === 0 || !Number.isFinite(expiresIn) || expiresIn <= 0) {
      throw new EntraTokenError('Microsoft Entra answered without a token that can be used.');
    }
    return { token: answer.access_token, expiresIn };
  }
}
