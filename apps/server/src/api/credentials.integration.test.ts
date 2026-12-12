// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeAzureDevOps } from '../../../../e2e/harness/fake-azure-devops.js';
import { authorizationHeader, BEARER_REFUSED } from '../ado/client.js';
import { claudeCredentialFrom } from '../agent/environment.js';
import { buildApp } from '../app.js';
import { Accounts, MAX_FAILED_ATTEMPTS } from '../auth/accounts.js';
import { CSRF_HEADER } from '../auth/http.js';
import { TEST_PASSWORD_COST } from '../auth/testing.js';
import { totpCode, totpStep } from '../auth/totp.js';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import { selfSignedCertificate } from '../credentials/testing.js';
import { auditLog, credentials as credentialsTable } from '../db/schema.js';
import { credentialProblem } from '../credentials/validate.js';
import type { DbHandle } from '../db/client.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { FactoryHost, type Factory, type FactoryStart } from '../factory.js';
import { createLogger } from '../logger.js';

const PASSWORD = 'correct horse battery';
const PAT = 'ado-pat-0123456789abcdef-WXYZ';
const API_KEY = 'sk-ant-test-0123456789abcdef-KEY1';

describe('credentials API', () => {
  let handle: DbHandle;
  let store: CredentialStore;
  let settings: SettingsRepository;
  let app: FastifyInstance;
  let cookie: string;
  let totpSecret: string;
  let host: FactoryHost;
  let starts: number;
  let requests: { url: string; headers: Record<string, string> }[];
  let respond: (url: string, init?: RequestInit) => Response | Promise<Response>;
  /** Every line the service logged, as pino wrote it. */
  let logged: string[];
  let probes: { prompt: string; options: { env: Record<string, string | undefined>; cwd: string } & Record<string, unknown> }[];
  let probeMessages: unknown[];
  let probeError: Error | null;

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } });
  const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, payload, headers: { cookie, [CSRF_HEADER]: '1' } });

  beforeEach(async () => {
    handle = await openTestDatabase();
    const masterKey = generateKey();
    const accounts = new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST);
    const secret = (await accounts.create('ana', PASSWORD)).totpSecret;
    totpSecret = secret;
    store = new CredentialStore(handle.db, masterKey);
    settings = new SettingsRepository(handle.db);
    await settings.setOrganizationUrl('https://dev.azure.com/example');
    starts = 0;
    requests = [];
    probes = [];
    probeMessages = [];
    probeError = null;
    respond = () => json({ value: [{ id: 'p1', name: 'Contoso Labs' }] });

    // Starts once the chosen Azure DevOps credential is stored, as the real factory does.
    const start = async (): Promise<FactoryStart> => {
      starts += 1;
      return (await store.info((await settings.getAdoCredentialChoice()) === 'pat' ? 'azure-devops-pat' : 'azure-devops-service-principal'))
        ? { started: true, factory: { organizationUrl: 'https://dev.azure.com/example', poller: { lastResult: null }, stop: async () => undefined } as unknown as Factory }
        : { started: false, reason: 'no Azure DevOps credential is stored' };
    };
    host = new FactoryHost(await start(), start);
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
      return respond(String(input), init);
    }) as typeof fetch;

    logged = [];
    app = buildApp({ db: handle.db, logger: createLogger('info', { write: (line: string) => void logged.push(line) }), credentials: store, accounts, factory: host,
      fetch: fetchImpl,
      query: ((params: (typeof probes)[number]) => {
        probes.push(params);
        return (async function* () {
          if (probeError) throw probeError;
          yield* probeMessages;
        })();
      }) as never,
    });
    const signIn = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-in',
      payload: { username: 'ana', password: PASSWORD, code: totpCode(secret, totpStep(Date.now())) },
      headers: { [CSRF_HEADER]: '1' },
    });
    cookie = String(signIn.headers['set-cookie']).split(';')[0]!;
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  it('is closed to anyone who is not signed in, and to requests from other sites', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/credentials' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/credentials/azure-devops-pat', payload: { value: PAT, password: PASSWORD }, headers: { [CSRF_HEADER]: '1' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/credentials/azure-devops-pat', payload: { value: PAT, password: PASSWORD }, headers: { cookie } })).statusCode).toBe(403);
    expect(await store.info('azure-devops-pat')).toBeNull();
  });

  it('lists every credential the factory uses, stored or not', async () => {
    const view = (await get('/api/credentials')).json();

    expect(view).toMatchObject({
      available: true,
      organizationUrl: 'https://dev.azure.com/example',
      claudeInUse: null,
      azureDevOpsChoice: 'pat',
      azureDevOpsInUse: null,
      servicePrincipal: null,
      factory: { running: false, reason: 'no Azure DevOps credential is stored' },
    });
    expect(view.credentials.map((entry: { name: string; stored: boolean }) => [entry.name, entry.stored])).toEqual([
      ['azure-devops-pat', false],
      ['azure-devops-service-principal', false],
      ['azure-devops-reader', false],
      ['claude-subscription-token', false],
      ['claude-api-key', false],
      ['slack-bot-token', false],
      ['slack-app-token', false],
    ]);
  });

  it('stores a credential, never sends it back, and starts the factory that was waiting for it', async () => {
    const response = await post('/api/credentials/azure-devops-pat', { value: `  ${PAT}\n`, password: PASSWORD, expiresOn: '2027-03-01' });

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain(PAT);
    expect(response.json().credentials[0]).toMatchObject({ name: 'azure-devops-pat', stored: true, readable: true, hint: 'WXYZ', expiresAt: Date.parse('2027-03-01T23:59:59Z') });
    expect(response.json().factory).toEqual({ running: true, reason: null });
    expect(await store.get('azure-devops-pat')).toBe(PAT);
    expect(starts).toBe(2);
    expect((await get('/healthz')).json().factory.running).toBe(true);

    // Replacing it does not start a second factory, and clears the expiry that was not given again.
    const replaced = await post('/api/credentials/azure-devops-pat', { value: 'ado-pat-replacement-0123456789-QRST', password: PASSWORD });
    expect(replaced.json().credentials[0]).toMatchObject({ hint: 'QRST', expiresAt: null });
    expect(starts).toBe(2);
  });

  it('says which Claude credential jobs use', async () => {
    await post('/api/credentials/claude-api-key', { value: API_KEY, password: PASSWORD });
    expect((await get('/api/credentials')).json().claudeInUse).toBe('claude-api-key');

    await post('/api/credentials/claude-subscription-token', { value: 'sk-ant-oat-0123456789abcdef-SUB1', password: PASSWORD });
    expect((await get('/api/credentials')).json().claudeInUse).toBe('claude-subscription-token');
  });

  it('lets jobs be pinned to the subscription or the API key, with the password', async () => {
    await store.set('claude-api-key', API_KEY);
    await store.set('claude-subscription-token', 'sk-ant-oat-0123456789abcdef-SUB1');
    expect((await get('/api/credentials')).json()).toMatchObject({ claudeChoice: 'auto', claudeInUse: 'claude-subscription-token' });

    expect((await post('/api/credentials/claude-choice', { use: 'api-key' })).json().code).toBe('confirm-password');
    expect((await post('/api/credentials/claude-choice', { use: 'both' })).statusCode).toBe(400);
    await post('/api/auth/confirm', { password: PASSWORD });

    expect((await post('/api/credentials/claude-choice', { use: 'api-key' })).json()).toMatchObject({ claudeChoice: 'api-key', claudeInUse: 'claude-api-key' });
    expect(await claudeCredentialFrom(store, await settings.getClaudeChoice())).toEqual({ kind: 'api-key', value: API_KEY });

    // The chosen credential is the only one used: without it jobs fail instead of changing who pays.
    await store.delete('claude-api-key');
    expect((await get('/api/credentials')).json()).toMatchObject({ claudeChoice: 'api-key', claudeInUse: null });
    await expect(claudeCredentialFrom(store, 'api-key')).rejects.toThrow('set to use the Claude API key, but no API key is stored');
    await expect(claudeCredentialFrom(store, 'subscription')).resolves.toMatchObject({ kind: 'subscription-token' });
    await store.delete('claude-subscription-token');
    await expect(claudeCredentialFrom(store, 'subscription')).rejects.toThrow('no subscription token is stored');
    await expect(claudeCredentialFrom(store, 'auto')).rejects.toThrow('No Claude credential has been stored yet');
  });

  it('asks for the password again, and locks the account after repeated wrong ones', async () => {
    for (const password of [undefined, '', 'wrong']) {
      const response = await post('/api/credentials/azure-devops-pat', { value: PAT, password });
      expect(response.statusCode).toBe(403);
      expect(response.body).not.toContain(PAT);
    }
    expect(await store.info('azure-devops-pat')).toBeNull();

    for (let attempt = 0; attempt < MAX_FAILED_ATTEMPTS; attempt += 1) {
      await post('/api/credentials/azure-devops-pat', { value: PAT, password: 'wrong' });
    }
    expect((await post('/api/credentials/azure-devops-pat', { value: PAT, password: PASSWORD })).statusCode).toBe(403);
    expect(await store.info('azure-devops-pat')).toBeNull();
  });

  it('refuses unknown names and values that cannot be a token, without repeating them', async () => {
    expect((await post('/api/credentials/master-key', { value: PAT, password: PASSWORD })).statusCode).toBe(404);

    for (const value of ['', 'two words in a token value', PAT.repeat(3), 'x'.repeat(9_000), 'line\nbreak-0123456789abcdef']) {
      const response = await post('/api/credentials/azure-devops-pat', { value, password: PASSWORD });
      expect(response.statusCode, JSON.stringify(value.slice(0, 20))).toBe(400);
      expect(response.json().error).toContain('Nothing was stored.');
      if (value.length > 0) {
        expect(response.body).not.toContain(value.slice(0, 12));
      }
    }
    expect((await post('/api/credentials/azure-devops-pat', { value: PAT, password: PASSWORD, expiresOn: '2027-02-31' })).statusCode).toBe(400);
    expect((await post('/api/credentials/azure-devops-pat', { value: PAT, password: PASSWORD, expiresOn: 'soon' })).statusCode).toBe(400);
    expect(await store.info('azure-devops-pat')).toBeNull();
  });

  it('deletes a credential only with the password', async () => {
    await store.set('claude-api-key', API_KEY);

    expect((await post('/api/credentials/claude-api-key/delete', { password: 'wrong' })).statusCode).toBe(403);
    expect(await store.info('claude-api-key')).not.toBeNull();

    const response = await post('/api/credentials/claude-api-key/delete', { password: PASSWORD });
    expect(response.json().credentials.find((entry: { name: string }) => entry.name === 'claude-api-key')).toMatchObject({ stored: false });
    expect(await store.info('claude-api-key')).toBeNull();
  });

  describe('the reader', () => {
    const READER_TOKEN = 'reader-pat-0123456789abcdef-QRST';
    const TENANT = '11111111-2222-4333-8444-555555555555';
    const CLIENT = '66666666-7777-4888-9999-000000000000';
    const SECRET = 'Abc8Q~reader-secret-value_0123456789.WXYZ';
    let ado: ReturnType<typeof fakeAzureDevOps>;
    const readerOf = (view: { reader: unknown }) => view.reader as { kind: string; servicePrincipal: unknown; access: { state: string; owner: string | null; message: string } } | null;

    beforeEach(() => {
      ado = fakeAzureDevOps();
      // Azure DevOps is the HTTP fake; Entra issues the reader app one token.
      respond = (url, init) => (url.startsWith('https://login.microsoftonline.com/') ? json({ token_type: 'Bearer', expires_in: 3599, access_token: 'entra-reader-token' }) : ado.fetch(url, init));
    });

    it('stores a token with the password, checks it before answering, and flags one that can write on the screen and in the log, never sending or logging it', async () => {
      expect(readerOf((await get('/api/credentials')).json())).toBeNull();

      const response = await post('/api/credentials/azure-devops-reader', { kind: 'pat', value: ` ${READER_TOKEN}\n`, expiresOn: '2027-03-01', password: PASSWORD });

      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain(READER_TOKEN);
      expect(response.json().credentials.find((entry: { name: string }) => entry.name === 'azure-devops-reader')).toMatchObject({ stored: true, hint: 'QRST', expiresAt: Date.parse('2027-03-01T23:59:59Z') });
      // The fake lets a token it was not told is a reader write, as a full-scope token may.
      expect(readerOf(response.json())).toEqual({
        kind: 'pat',
        servicePrincipal: null,
        access: { state: 'can-write', owner: expect.any(String), message: expect.stringContaining('The token can write'), checkedAt: expect.any(Number) },
      });
      expect(JSON.parse((await store.get('azure-devops-reader'))!)).toEqual({ version: 1, kind: 'pat', token: READER_TOKEN });
      // The factory's own token is untouched, and the factory does not start on a reader.
      expect(await store.info('azure-devops-pat')).toBeNull();
      expect(response.json().factory.running).toBe(false);

      const warned = logged.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.credential === 'azure-devops-reader' && line.access === 'can-write');
      expect(warned).toEqual([expect.objectContaining({ level: 40, kind: 'pat', why: 'stored', msg: expect.stringContaining('the reader token can write') })]);
      expect(logged.join('\n')).not.toContain(READER_TOKEN);
      const audited = await handle.db.select().from(auditLog).orderBy(asc(auditLog.id));
      expect(audited.at(-1)).toMatchObject({ action: 'credential.store', target: 'azure-devops-reader' });
      expect(JSON.stringify(audited)).not.toContain(READER_TOKEN);
    });

    it('says no write access was found for a token with read scopes only, and logs that without a warning', async () => {
      ado.addReader(authorizationHeader({ kind: 'pat', token: READER_TOKEN }));

      const response = await post('/api/credentials/azure-devops-reader', { kind: 'pat', value: READER_TOKEN, password: PASSWORD });

      expect(readerOf(response.json())?.access).toMatchObject({ state: 'read-only', owner: 'reader@example.com' });
      expect(logged.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.credential === 'azure-devops-reader' && line.access)).toEqual([expect.objectContaining({ level: 30, access: 'read-only' })]);
    });

    it("stores a service principal in the token's place, judged by its permissions with the reader app's own Entra token", async () => {
      await post('/api/credentials/azure-devops-reader', { kind: 'pat', value: READER_TOKEN, password: PASSWORD });
      ado.addReader('Bearer entra-reader-token');

      const response = await post('/api/credentials/azure-devops-reader', { kind: 'service-principal', tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET, password: PASSWORD });

      expect(response.body).not.toContain(SECRET);
      expect(readerOf(response.json())).toEqual({
        kind: 'service-principal',
        servicePrincipal: { tenantId: TENANT, clientId: CLIENT, method: 'secret', thumbprint: null, subject: null },
        access: expect.objectContaining({ state: 'read-only', message: expect.stringContaining('No write access found: it has none of the write permissions') }),
      });
      expect(JSON.parse((await store.get('azure-devops-reader'))!)).toMatchObject({ kind: 'service-principal', principal: { secret: SECRET } });
      expect(requests.filter((request) => request.url.startsWith('https://login.microsoftonline.com/')).map((request) => request.url)).toEqual([`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`]);
      expect(logged.join('\n')).not.toContain(SECRET);
    });

    it('flags a service principal that may write, naming what it may do', async () => {
      const response = await post('/api/credentials/azure-devops-reader', { kind: 'service-principal', tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET, password: PASSWORD });

      expect(readerOf(response.json())?.access).toMatchObject({ state: 'can-write', message: expect.stringContaining(`Contribute on ${ado.project}`) });
    });

    it('needs the password, and refuses a reader of no kind without storing it or quoting it', async () => {
      expect((await post('/api/credentials/azure-devops-reader', { kind: 'pat', value: READER_TOKEN, password: 'wrong' })).statusCode).toBe(403);
      const refused = await post('/api/credentials/azure-devops-reader', { value: READER_TOKEN, password: PASSWORD });
      expect(refused.statusCode).toBe(400);
      expect(refused.json().error).toContain('Say which kind of reader it is');
      expect(refused.body).not.toContain(READER_TOKEN);
      expect(await store.info('azure-devops-reader')).toBeNull();
    });

    it('is tested by checking it again, shown as being checked once it changed elsewhere, and deleted only with the password', async () => {
      expect((await post('/api/credentials/azure-devops-reader/test')).json()).toEqual({ outcome: 'failed', message: 'It is not stored.' });
      await post('/api/credentials/azure-devops-reader', { kind: 'pat', value: READER_TOKEN, password: PASSWORD });
      expect((await post('/api/credentials/azure-devops-reader/test')).json()).toEqual({ outcome: 'passed', message: expect.stringMatching(/^Azure DevOps accepted it as .*\. Warning: The token can write/) });

      // Stored again by the admin command, which runs in a process of its own.
      await new Promise((resolve) => setTimeout(resolve, 5));
      await store.set('azure-devops-reader', JSON.stringify({ version: 1, kind: 'pat', token: `${READER_TOKEN}-2` }), { hint: '-2', details: { kind: 'pat' } });
      expect(readerOf((await get('/api/credentials')).json())?.access).toEqual({ state: 'checking', owner: null, message: 'Checking whether it can write.', checkedAt: null });

      expect((await post('/api/credentials/azure-devops-reader/delete', { password: 'wrong' })).statusCode).toBe(403);
      const deleted = await post('/api/credentials/azure-devops-reader/delete', { password: PASSWORD });
      expect(readerOf(deleted.json())).toBeNull();
      expect(await store.info('azure-devops-reader')).toBeNull();
    });
  });

  describe('the service principal', () => {
    const TENANT = '11111111-2222-4333-8444-555555555555';
    const CLIENT = '66666666-7777-4888-9999-000000000000';
    const SECRET = 'Abc8Q~test-secret-value_0123456789.WXYZ';
    const made = selfSignedCertificate({ commonName: 'sigil-factory-test', notBefore: new Date(Date.now() - 86_400_000), notAfter: new Date(Date.now() + 200 * 86_400_000) });
    const actions = async () => (await handle.db.select().from(auditLog).orderBy(asc(auditLog.id))).map((row) => [row.action, row.target, row.detail]);

    it('stores one with a client secret, shows its IDs and the end of the secret, and never sends the secret back', async () => {
      const response = await post('/api/credentials/azure-devops-service-principal', { tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET, secretExpiresOn: '2027-06-30', password: PASSWORD });

      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain(SECRET);
      expect(response.json().servicePrincipal).toEqual({ tenantId: TENANT, clientId: CLIENT, method: 'secret', thumbprint: null, subject: null });
      expect(response.json().credentials.find((entry: { name: string }) => entry.name === 'azure-devops-service-principal')).toMatchObject({ stored: true, hint: 'WXYZ', expiresAt: Date.parse('2027-06-30T23:59:59Z') });
      // Stored, but not in use: the factory still signs in with the token, which is not stored, so it waits on.
      expect(response.json()).toMatchObject({ azureDevOpsChoice: 'pat', azureDevOpsInUse: null, factory: { running: false } });
      expect(JSON.parse((await store.get('azure-devops-service-principal'))!)).toEqual({ version: 1, tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET });
      const audited = await actions();
      expect(audited.at(-1)).toEqual(['credential.store', 'azure-devops-service-principal', { tenantId: TENANT, clientId: CLIENT, method: 'secret', thumbprint: null, subject: null, expiresAt: Date.parse('2027-06-30T23:59:59Z') }]);
      expect(JSON.stringify(audited)).not.toContain(SECRET);
    });

    it('stores one with a certificate as a whole, replacing a secret, and shows its thumbprint and end but never the key', async () => {
      await post('/api/credentials/azure-devops-service-principal', { tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET, password: PASSWORD });
      const response = await post('/api/credentials/azure-devops-service-principal', { tenantId: TENANT, clientId: CLIENT, method: 'certificate', certificate: `${made.certificatePem}${made.keyPem}`, password: PASSWORD });

      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain('PRIVATE KEY');
      const certificate = new X509Certificate(made.certificatePem);
      expect(response.json().servicePrincipal).toEqual({ tenantId: TENANT, clientId: CLIENT, method: 'certificate', thumbprint: certificate.fingerprint.replace(/:/g, ''), subject: 'CN=sigil-factory-test' });
      expect(response.json().credentials.find((entry: { name: string }) => entry.name === 'azure-devops-service-principal')).toMatchObject({ hint: '', expiresAt: Date.parse(certificate.validTo) });
      expect(JSON.stringify(await actions())).not.toContain('PRIVATE KEY');
      expect(await store.get('azure-devops-service-principal')).not.toContain(SECRET);
    });

    it('asks for the password, refuses what cannot be one without quoting it, and stores nothing then', async () => {
      const body = { tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET };
      expect((await post('/api/credentials/azure-devops-service-principal', { ...body, password: 'wrong' })).statusCode).toBe(403);
      for (const wrong of [{ ...body, tenantId: 'common' }, { ...body, method: 'password' }, { ...body, secret: CLIENT }, { ...body, method: 'certificate', certificate: made.keyPem }]) {
        const refused = await post('/api/credentials/azure-devops-service-principal', { ...wrong, password: PASSWORD });
        expect(refused.statusCode).toBe(400);
        expect(refused.json().error).toContain('Nothing was stored.');
        expect(refused.body).not.toContain(SECRET);
        expect(refused.body).not.toContain('PRIVATE KEY');
      }
      expect(await store.info('azure-devops-service-principal')).toBeNull();
    });

    it('is chosen with the password, audited, starts the factory that was waiting for it, and is never fallen back from', async () => {
      await post('/api/credentials/azure-devops-service-principal', { tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET, password: PASSWORD });
      // The password was given a moment ago for storing it; a fresh session would be asked again.
      await app.inject({ method: 'POST', url: '/api/auth/sign-out', headers: { cookie, [CSRF_HEADER]: '1' } });
      const again = await app.inject({ method: 'POST', url: '/api/auth/sign-in', payload: { username: 'ana', password: PASSWORD, code: totpCode(totpSecret, totpStep(Date.now()) + 1) }, headers: { [CSRF_HEADER]: '1' } });
      cookie = String(again.headers['set-cookie']).split(';')[0]!;

      expect((await post('/api/credentials/azure-devops-choice', { use: 'service-principal' })).json().code).toBe('confirm-password');
      expect((await post('/api/credentials/azure-devops-choice', { use: 'auto' })).statusCode).toBe(400);
      await post('/api/auth/confirm', { password: PASSWORD });
      const chosen = (await post('/api/credentials/azure-devops-choice', { use: 'service-principal' })).json();

      expect(chosen).toMatchObject({ azureDevOpsChoice: 'service-principal', azureDevOpsInUse: 'azure-devops-service-principal', factory: { running: true, reason: null } });
      expect(await settings.getAdoCredentialChoice()).toBe('service-principal');
      expect((await actions()).at(-1)).toEqual(['credential.azure-devops-choice', 'service-principal', null]);

      await store.set('azure-devops-pat', PAT);
      await store.delete('azure-devops-service-principal');
      expect((await get('/api/credentials')).json()).toMatchObject({ azureDevOpsChoice: 'service-principal', azureDevOpsInUse: null, servicePrincipal: null });
    });

    it('is tested by getting a token from Entra and listing projects with it, separately from the token', async () => {
      expect((await post('/api/credentials/azure-devops-service-principal/test')).json()).toEqual({ outcome: 'failed', message: 'It is not stored.' });
      await post('/api/credentials/azure-devops-service-principal', { tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET, password: PASSWORD });
      respond = (url) => (url.startsWith('https://login.microsoftonline.com/') ? json({ token_type: 'Bearer', expires_in: 3599, access_token: 'entra-access-token' }) : json({ value: [{ id: 'p1', name: 'Contoso Labs' }, { id: 'p2', name: 'Other' }] }));

      const passed = (await post('/api/credentials/azure-devops-service-principal/test')).json();

      expect(passed).toEqual({ outcome: 'passed', message: 'Microsoft Entra issued a token for the app, and Azure DevOps accepted it. It can see 2 projects in https://dev.azure.com/example.' });
      expect(requests.map((request) => request.url)).toEqual([`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`, expect.stringContaining('https://dev.azure.com/example/_apis/projects')]);
      expect(requests[1]!.headers.authorization).toBe('Bearer entra-access-token');
    });

    it("says why a test failed: Entra's refusal in plain words, or Azure DevOps not knowing the app", async () => {
      await post('/api/credentials/azure-devops-service-principal', { tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET, password: PASSWORD });

      respond = () => json({ error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.', error_codes: [7000215] }, 401);
      const refused = await post('/api/credentials/azure-devops-service-principal/test');
      expect(refused.json()).toEqual({ outcome: 'failed', message: expect.stringContaining('Microsoft Entra refused the client secret') });
      expect(refused.body).not.toContain(SECRET);

      respond = (url) => (url.startsWith('https://login.microsoftonline.com/') ? json({ expires_in: 3599, access_token: 'entra-access-token' }) : json({ message: 'TF400813: not authorized' }, 401));
      expect((await post('/api/credentials/azure-devops-service-principal/test')).json()).toEqual({ outcome: 'failed', message: `${BEARER_REFUSED}.` });

      respond = (url) => (url.startsWith('https://login.microsoftonline.com/') ? json({ expires_in: 3599, access_token: 'entra-access-token' }) : json({ message: 'no' }, 403));
      expect((await post('/api/credentials/azure-devops-service-principal/test')).json().message).toContain('Add it to the projects the factory works in');

      await handle.db.update(credentialsTable).set({ masterKeyId: 'another key' }).where(eq(credentialsTable.name, 'azure-devops-service-principal'));
      expect((await post('/api/credentials/azure-devops-service-principal/test')).json().message).toContain('different master key');
    });

    it('says a damaged one cannot be read', async () => {
      await store.set('azure-devops-service-principal', '{"version":1}');
      expect((await post('/api/credentials/azure-devops-service-principal/test')).json()).toEqual({ outcome: 'failed', message: 'The stored service principal cannot be read. Store it again on the Credentials screen.' });
    });
  });

  describe('testing a credential', () => {
    it('asks Azure DevOps with the stored token', async () => {
      expect((await post('/api/credentials/azure-devops-pat/test')).json()).toEqual({ outcome: 'failed', message: 'It is not stored.' });

      await store.set('azure-devops-pat', PAT);
      const passed = (await post('/api/credentials/azure-devops-pat/test')).json();
      expect(passed).toEqual({ outcome: 'passed', message: 'Azure DevOps accepted the token. It can see 1 project in https://dev.azure.com/example.' });
      expect(requests[0]!.url).toContain('https://dev.azure.com/example/_apis/projects');
      expect(requests[0]!.headers.authorization ?? requests[0]!.headers.Authorization).toBe(`Basic ${Buffer.from(`:${PAT}`).toString('base64')}`);

      respond = () => json({ message: 'Access denied' }, 401);
      const refused = await post('/api/credentials/azure-devops-pat/test');
      expect(refused.json()).toMatchObject({ outcome: 'failed', message: expect.stringContaining('refused the token') });
      expect(refused.body).not.toContain(PAT);
    });

    it('asks Anthropic with the stored API key', async () => {
      await store.set('claude-api-key', API_KEY);

      expect((await post('/api/credentials/claude-api-key/test')).json()).toEqual({ outcome: 'passed', message: 'Anthropic accepted the API key.' });
      expect(requests[0]).toMatchObject({ url: 'https://api.anthropic.com/v1/models?limit=1', headers: { 'x-api-key': API_KEY } });

      respond = () => json({ error: { message: 'invalid x-api-key' } }, 401);
      expect((await post('/api/credentials/claude-api-key/test')).json()).toEqual({ outcome: 'failed', message: 'Anthropic refused the API key.' });
    });

    it('tests a subscription token by running the agent for one short turn with it', async () => {
      const token = 'sk-ant-oat-0123456789abcdef-SUB1';
      await store.set('claude-subscription-token', token);
      probeMessages = [{ type: 'assistant', message: { content: [{ type: 'text', text: 'OK' }] } }, { type: 'result', subtype: 'success', is_error: false }];

      const passed = await post('/api/credentials/claude-subscription-token/test');

      expect(passed.json()).toEqual({ outcome: 'passed', message: 'Claude accepted the subscription token and answered. The test used one short request from your subscription.' });
      expect(probes).toHaveLength(1);
      expect(probes[0]!.options).toMatchObject({ maxTurns: 1, tools: [], model: 'claude-haiku-5-5', settingSources: [], permissionMode: 'dontAsk' });
      expect(probes[0]!.options.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(token);
      expect(probes[0]!.options.env.ANTHROPIC_API_KEY).toBeUndefined();
      // It runs in an empty folder of its own, which is removed afterwards.
      expect(probes[0]!.options.cwd).toContain('sigil-factory-probe-');
      expect(fs.existsSync(probes[0]!.options.cwd)).toBe(false);
      expect(requests).toEqual([]);
    });

    it('says why a subscription token did not pass, without repeating it', async () => {
      const token = 'sk-ant-oat-0123456789abcdef-SUB1';
      await store.set('claude-subscription-token', token);

      probeMessages = [{ type: 'assistant', error: 'authentication_failed', message: { content: [] } }, { type: 'result', subtype: 'success', is_error: true }];
      const refused = await post('/api/credentials/claude-subscription-token/test');
      expect(refused.json()).toMatchObject({ outcome: 'failed', message: expect.stringContaining('Claude refused the subscription token') });

      probeMessages = [{ type: 'assistant', error: 'rate_limit', message: { content: [] } }, { type: 'result', subtype: 'error_during_execution', is_error: true }];
      expect((await post('/api/credentials/claude-subscription-token/test')).json().message).toContain('at its usage limit');

      probeError = new Error(`spawn failed with env CLAUDE_CODE_OAUTH_TOKEN=${token}`);
      const crashed = await post('/api/credentials/claude-subscription-token/test');
      expect(crashed.json()).toMatchObject({ outcome: 'failed' });
      expect(crashed.body).not.toContain(token);
      expect(refused.body).not.toContain(token);
    });
  });

  it('says the store is locked when the server has no master key', async () => {
    const { registerCredentialRoutes } = await import('./credentials.js');
    const open = (await import('fastify')).default();
    open.addHook('onRequest', async (request) => {
      request.user = 'ana';
    });
    registerCredentialRoutes(open, { credentials: null, accounts: null, settings, host: new FactoryHost() });

    expect((await open.inject({ method: 'GET', url: '/api/credentials' })).json()).toMatchObject({ available: false });
    expect((await open.inject({ method: 'POST', url: '/api/credentials/azure-devops-pat', payload: { value: PAT, password: PASSWORD } })).statusCode).toBe(409);
    await open.close();
  });
});

describe('FactoryHost', () => {
  it('starts once when two callers ask at the same time, and not again once started', async () => {
    let starts = 0;
    const factory = { stop: async () => undefined } as unknown as Factory;
    // The start is held until both callers have asked.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const host = new FactoryHost({ started: false, reason: 'waiting' }, async () => {
      starts += 1;
      await held;
      return { started: true, factory };
    });

    const both = Promise.all([host.ensureStarted(), host.ensureStarted()]);
    release();
    const [first, second] = await both;
    await host.ensureStarted();

    expect(first).toBe(second);
    expect(starts).toBe(1);
    expect(host.factory).toBe(factory);
  });

  it('stays stopped, with the reason, when it still cannot start', async () => {
    const host = new FactoryHost({ started: false, reason: 'waiting' }, async () => ({ started: false, reason: 'still waiting' }));

    await host.ensureStarted();

    expect(host.factory).toBeNull();
    expect(host.current).toEqual({ started: false, reason: 'still waiting' });
  });
});

describe('credentialProblem', () => {
  it('accepts tokens and explains what is wrong with anything else', () => {
    expect(credentialProblem(PAT)).toBeNull();
    expect(credentialProblem('')).toContain('No value');
    expect(credentialProblem('has a space-0123456789')).toContain('space');
    expect(credentialProblem(PAT.repeat(2))).toContain('repeated 2 times');
  });
});
