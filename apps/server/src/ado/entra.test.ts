// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { verify, X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { CertificatePrincipal, ServicePrincipal } from '../credentials/service-principal.js';
import { selfSignedCertificate } from '../credentials/testing.js';
import {
  AZURE_DEVOPS_RESOURCE_ID,
  AZURE_DEVOPS_SCOPE,
  clientAssertion,
  ENTRA_AUTHORITY,
  EntraTokenError,
  EntraTokens,
  entraRefusal,
  renewalTime,
  tokenClaims,
  tokenEndpoint,
  tokenRequestBody,
  x5t,
} from './entra.js';

const NOW = Date.parse('2026-11-25T12:00:00Z');
const TENANT = '11111111-2222-4333-8444-555555555555';
const CLIENT = '66666666-7777-4888-9999-000000000000';
const made = selfSignedCertificate({ notBefore: new Date(NOW - 86_400_000), notAfter: new Date(NOW + 365 * 86_400_000) });
const SECRET: ServicePrincipal = { tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: 'test-secret-value' };
const CERTIFICATE: CertificatePrincipal = { tenantId: TENANT, clientId: CLIENT, method: 'certificate', privateKey: made.keyPem, certificate: made.certificatePem };

const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;

describe("Microsoft's fixed values", () => {
  it('are the Azure DevOps resource and the public-cloud authority, and nothing about a tenant or an app', () => {
    expect(AZURE_DEVOPS_RESOURCE_ID).toBe('499b84ac-1321-427f-aa17-267ca6975798');
    expect(AZURE_DEVOPS_SCOPE).toBe('499b84ac-1321-427f-aa17-267ca6975798/.default');
    expect(ENTRA_AUTHORITY).toBe('https://login.microsoftonline.com');
    expect(tokenEndpoint(TENANT)).toBe(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`);
    expect(tokenEndpoint('contoso.onmicrosoft.com/../x')).toBe('https://login.microsoftonline.com/contoso.onmicrosoft.com%2F..%2Fx/oauth2/v2.0/token');
  });
});

describe('the token request', () => {
  it('with a secret: the client ID and secret, the client credentials grant and the Azure DevOps scope', () => {
    expect(Object.fromEntries(tokenRequestBody(SECRET, NOW, 'id-1'))).toEqual({
      client_id: CLIENT,
      client_secret: 'test-secret-value',
      grant_type: 'client_credentials',
      scope: '499b84ac-1321-427f-aa17-267ca6975798/.default',
    });
  });

  it('with a certificate: a signed assertion in place of a secret', () => {
    const body = Object.fromEntries(tokenRequestBody(CERTIFICATE, NOW, 'id-1'));
    expect(body).toEqual({
      client_id: CLIENT,
      grant_type: 'client_credentials',
      scope: '499b84ac-1321-427f-aa17-267ca6975798/.default',
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: clientAssertion(CERTIFICATE, NOW, 'id-1'),
    });
  });
});

describe('the client assertion', () => {
  const [header, claims, signature] = clientAssertion(CERTIFICATE, NOW, 'unique-id').split('.') as [string, string, string];

  it("names the certificate by the base64url of its DER's SHA-1 thumbprint", () => {
    // The thumbprint as Node gives it, in hexadecimal with colons, read back as bytes.
    const thumbprint = Buffer.from(new X509Certificate(made.certificatePem).fingerprint.replaceAll(':', ''), 'hex');
    expect(thumbprint).toHaveLength(20);
    expect(decode(header)).toEqual({ alg: 'RS256', typ: 'JWT', x5t: thumbprint.toString('base64url') });
    expect(x5t(made.certificatePem)).toBe(thumbprint.toString('base64url'));
  });

  it('is for the tenant\'s token endpoint, from the app about itself, unique, and good for a few minutes around now', () => {
    const seconds = NOW / 1000;
    expect(decode(claims)).toEqual({ aud: tokenEndpoint(TENANT), iss: CLIENT, sub: CLIENT, jti: 'unique-id', iat: seconds, nbf: seconds - 60, exp: seconds + 600 });
  });

  it("is signed RS256 with the private key, so the certificate's public key verifies it", () => {
    const publicKey = new X509Certificate(made.certificatePem).publicKey;
    expect(verify('sha256', Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, 'base64url'))).toBe(true);
    expect(verify('sha256', Buffer.from(`${header}.${claims}x`), publicKey, Buffer.from(signature, 'base64url'))).toBe(false);
  });
});

describe("Entra's refusals", () => {
  it.each([
    [700016, 'Microsoft Entra does not know an app with this client ID in this tenant.'],
    [90002, 'Microsoft Entra does not know this tenant.'],
    [900023, 'Microsoft Entra cannot read the tenant ID.'],
    [7000215, 'Microsoft Entra refused the client secret'],
    [7000222, 'The client secret has expired.'],
    [700027, 'Microsoft Entra does not accept the certificate.'],
    [700024, "Check this machine's clock."],
    [7000112, 'The app is disabled in Microsoft Entra.'],
  ])('says in plain words what AADSTS%i means', (code, said) => {
    const error = entraRefusal(400, { error: 'invalid_client', error_description: `AADSTS${code}: words. Trace ID: x`, error_codes: [code] });
    expect(error).toBeInstanceOf(EntraTokenError);
    expect(error.message).toContain(said);
    expect(error.message).toContain(`(AADSTS${code})`);
    expect(error.code).toBe(code);
  });

  it('finds the code in the description when Entra lists none', () => {
    expect(entraRefusal(401, { error_description: 'AADSTS7000215: Invalid client secret provided.' }).code).toBe(7000215);
  });

  it("gives Entra's own first sentence for a code it does not know, without the trace and correlation IDs", () => {
    const error = entraRefusal(400, { error: 'invalid_request', error_description: 'AADSTS1234: Something else went wrong. Trace ID: abc Correlation ID: def', error_codes: [1234] });
    expect(error.message).toBe('Microsoft Entra would not issue a token for Azure DevOps (invalid_request): AADSTS1234: Something else went wrong.');
    expect(error.code).toBe(1234);
  });

  it('says what it can when the answer is not Entra\'s', () => {
    expect(entraRefusal(502, null).message).toBe('Microsoft Entra would not issue a token for Azure DevOps (it answered 502).');
    expect(entraRefusal(400, { error_codes: ['x'] }).code).toBeNull();
  });
});

describe('the renewal time', () => {
  it('is five minutes before the token expires', () => {
    expect(renewalTime(NOW, 3599)).toBe(NOW + 3599_000 - 300_000);
  });

  it('is halfway through for a token that lasts under ten minutes', () => {
    expect(renewalTime(NOW, 300)).toBe(NOW + 150_000);
  });
});

describe('the claims of a token', () => {
  it('are read from its middle part, and are nothing for what is not a JWT', () => {
    const token = `x.${Buffer.from(JSON.stringify({ appid: CLIENT, idtyp: 'app' })).toString('base64url')}.y`;
    expect(tokenClaims(token)).toEqual({ appid: CLIENT, idtyp: 'app' });
    expect(tokenClaims('opaque')).toEqual({});
    expect(tokenClaims(`x.${Buffer.from('[1]').toString('base64url')}.y`)).toEqual({});
  });
});

describe('the token cache', () => {
  /** A fake Entra: answers each request with the next answer, and records what it was asked. */
  const fakeEntra = (answers: (() => Response | Promise<Response>)[]) => {
    const requests: { url: string; body: string }[] = [];
    const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), body: String(init?.body) });
      const answer = answers.shift();
      if (!answer) {
        throw new Error('no answer left');
      }
      return answer();
    }) as typeof globalThis.fetch;
    return { fetch, requests };
  };
  const token = (value: string, expiresIn: number | string = 3600) => () => new Response(JSON.stringify({ token_type: 'Bearer', expires_in: expiresIn, access_token: value }), { status: 200 });
  const refusal = () => new Response(JSON.stringify({ error: 'invalid_client', error_codes: [7000215], error_description: 'AADSTS7000215: Invalid client secret provided.' }), { status: 401 });

  it('asks Entra once, posts the form to the tenant, and reuses the token until shortly before it expires', async () => {
    let now = NOW;
    const entra = fakeEntra([token('token-1'), token('token-2')]);
    const tokens = new EntraTokens({ fetch: entra.fetch, now: () => now });

    expect(await tokens.token(SECRET)).toBe('token-1');
    now += 54 * 60_000;
    expect(await tokens.token(SECRET)).toBe('token-1');
    expect(entra.requests).toHaveLength(1);
    expect(entra.requests[0]!.url).toBe(tokenEndpoint(TENANT));
    expect(Object.fromEntries(new URLSearchParams(entra.requests[0]!.body))).toMatchObject({ client_id: CLIENT, grant_type: 'client_credentials' });

    now += 2 * 60_000;
    expect(await tokens.token(SECRET)).toBe('token-2');
    expect(entra.requests).toHaveLength(2);
  });

  it('makes one request for several callers who need a token at once', async () => {
    let release: () => void = () => undefined;
    const entra = fakeEntra([() => new Promise<Response>((resolve) => (release = () => resolve(token('shared')())))]);
    const tokens = new EntraTokens({ fetch: entra.fetch, now: () => NOW });

    const waiting = [tokens.token(SECRET), tokens.token(SECRET), tokens.token(SECRET)];
    release();
    expect(await Promise.all(waiting)).toEqual(['shared', 'shared', 'shared']);
    expect(entra.requests).toHaveLength(1);
  });

  it('gets a fresh token at once for a replaced secret, another app, or after being cleared', async () => {
    const entra = fakeEntra([token('first'), token('replaced'), token('certificate'), token('cleared')]);
    const tokens = new EntraTokens({ fetch: entra.fetch, now: () => NOW, newId: () => 'id' });

    expect(await tokens.token(SECRET)).toBe('first');
    expect(await tokens.token({ ...SECRET, secret: 'another-secret' })).toBe('replaced');
    expect(await tokens.token(CERTIFICATE)).toBe('certificate');
    expect(new URLSearchParams(entra.requests[2]!.body).get('client_assertion')).toBe(clientAssertion(CERTIFICATE, NOW, 'id'));
    tokens.clear();
    expect(await tokens.token(CERTIFICATE)).toBe('cleared');
  });

  it('does not keep a token whose request was under way when the cache was cleared', async () => {
    let release: () => void = () => undefined;
    const entra = fakeEntra([() => new Promise<Response>((resolve) => (release = () => resolve(token('stale')()))), token('fresh')]);
    const tokens = new EntraTokens({ fetch: entra.fetch, now: () => NOW });

    const under = tokens.token(SECRET);
    tokens.clear();
    release();
    expect(await under).toBe('stale');
    expect(await tokens.token(SECRET)).toBe('fresh');
  });

  it("throws Entra's refusal in plain words, keeps nothing, and asks again next time", async () => {
    const entra = fakeEntra([refusal, token('after')]);
    const tokens = new EntraTokens({ fetch: entra.fetch, now: () => NOW });

    await expect(tokens.token(SECRET)).rejects.toThrow("Microsoft Entra refused the client secret: it is not one of this app's.");
    expect(await tokens.token(SECRET)).toBe('after');
  });

  it('keeps using a token that is still good when renewing it fails, and renews it next time', async () => {
    let now = NOW;
    const entra = fakeEntra([token('first'), refusal, token('renewed')]);
    const tokens = new EntraTokens({ fetch: entra.fetch, now: () => now });

    await tokens.token(SECRET);
    now += 56 * 60_000;
    expect(await tokens.token(SECRET)).toBe('first');
    expect(await tokens.token(SECRET)).toBe('renewed');
  });

  it('gives up on a token that has run out when renewing fails', async () => {
    let now = NOW;
    const entra = fakeEntra([token('first'), refusal]);
    const tokens = new EntraTokens({ fetch: entra.fetch, now: () => now });

    await tokens.token(SECRET);
    now += 60 * 60_000;
    await expect(tokens.token(SECRET)).rejects.toBeInstanceOf(EntraTokenError);
  });

  it('says when Entra cannot be reached, or answers without a usable token', async () => {
    const unreachable = new EntraTokens({
      fetch: (async () => {
        throw new TypeError('fetch failed');
      }) as typeof fetch,
    });
    await expect(unreachable.token(SECRET)).rejects.toThrow('Microsoft Entra could not be reached at https://login.microsoftonline.com to get a token for Azure DevOps.');

    for (const answer of [() => new Response('not json', { status: 200 }), token('', 3600), token('t', 'soon'), token('t', 0)]) {
      const tokens = new EntraTokens({ fetch: fakeEntra([answer]).fetch, now: () => NOW });
      await expect(tokens.token(SECRET)).rejects.toThrow('Microsoft Entra answered without a token that can be used.');
    }
    const asText = new EntraTokens({ fetch: fakeEntra([token('t', '3600')]).fetch, now: () => NOW });
    expect(await asText.token(SECRET)).toBe('t');
  });
});
