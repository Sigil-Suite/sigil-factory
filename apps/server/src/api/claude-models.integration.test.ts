// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ClaudeModelEntry, ClaudeModelsView, SettingsView, UserRole } from '@sigil-factory/shared';
import { asc } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ClaudeModels } from '../agent/claude-models.js';
import type { ClaudeCredential } from '../agent/environment.js';
import { REFRESH_INTERVAL_MS } from '../agent/model-list.js';
import { DEFAULT_MODEL } from '../agent/models.js';
import { LIVE_LIST, scriptedProbe } from '../agent/testing.js';
import { buildApp } from '../app.js';
import { Accounts } from '../auth/accounts.js';
import { CSRF_HEADER } from '../auth/http.js';
import { TEST_PASSWORD_COST } from '../auth/testing.js';
import { totpCode, totpStep } from '../auth/totp.js';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import type { DbHandle } from '../db/client.js';
import { auditLog } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';

const PASSWORD = 'correct horse battery';
const API_KEY = 'sk-ant-test-0123456789abcdef-KEY1';
const TOKEN = 'sk-ant-oat-0123456789abcdef-SUB1';
const START = Date.UTC(2026, 10, 27, 12, 0);

describe('the Claude models routes', () => {
  let handle: DbHandle;
  let accounts: Accounts;
  let store: CredentialStore;
  let settings: SettingsRepository;
  let models: ClaudeModels;
  let app: FastifyInstance;
  let now: number;
  let asked: ClaudeCredential[];
  let listed: ClaudeModelEntry[];
  let probe: ReturnType<typeof scriptedProbe>;
  const cookies: Partial<Record<UserRole, string>> = {};

  const get = (url: string, role: UserRole = 'viewer') => app.inject({ method: 'GET', url, headers: { cookie: cookies[role]! } });
  const post = (url: string, role: UserRole, payload: object = {}) => app.inject({ method: 'POST', url, payload, headers: { cookie: cookies[role]!, [CSRF_HEADER]: '1' } });
  const view = async () => (await get('/api/claude-models')).json() as ClaudeModelsView;

  beforeEach(async () => {
    handle = await openTestDatabase();
    const masterKey = generateKey();
    accounts = new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST);
    store = new CredentialStore(handle.db, masterKey);
    settings = new SettingsRepository(handle.db);
    now = START;
    asked = [];
    listed = LIVE_LIST;
    probe = scriptedProbe();
    models = new ClaudeModels({ db: handle.db, credentials: store, source: async (credential) => (asked.push(credential), listed), query: probe.query, env: {}, now: () => now });
    // The credential test of the Credentials screen runs through the app's own query, which must never reach Claude here.
    app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: store, accounts, models, query: probe.query, now: () => now });
    for (const role of ['viewer', 'operator', 'admin'] as const) {
      const { totpSecret } = await accounts.create(`${role}-1`, PASSWORD, role);
      const response = await app.inject({ method: 'POST', url: '/api/auth/sign-in', payload: { username: `${role}-1`, password: PASSWORD, code: totpCode(totpSecret, totpStep(Date.now())) }, headers: { [CSRF_HEADER]: '1' } });
      cookies[role] = String(response.headers['set-cookie']).split(';')[0]!;
    }
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  it('are closed to anyone who is not signed in', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/claude-models' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/claude-models/refresh', headers: { [CSRF_HEADER]: '1' } })).statusCode).toBe(401);
  });

  it('say the list was never fetched, and suggest the built-in list in the settings', async () => {
    expect(await view()).toMatchObject({ fetchedAt: null, credentialKind: null, lastRefresh: null, nextRefreshAt: null, defaultModel: DEFAULT_MODEL, notOffered: [], newer: [] });
    expect(((await get('/api/settings')).json() as SettingsView).modelSuggestions).toEqual([
      { id: 'claude-fable-5-2', name: null },
      { id: 'claude-opus-5-5', name: null },
      { id: 'claude-sonnet-5-5', name: null },
      { id: 'claude-haiku-5-5', name: null },
    ]);
  });

  it('refresh the list for an operator, record it in the audit log, and show it with what it says of each level', async () => {
    await store.set('claude-api-key', API_KEY);
    await settings.setOverrides(null, { models: { review: 'claude-opus-4-8' } });
    await settings.addRepo('Contoso Labs', 'Sigil Docs');
    await settings.setProjectEnabled('Contoso Labs', true);
    await settings.setOverrides({ project: 'Contoso Labs', repo: null }, { models: { fix: 'claude-sonnet-4-5' } });

    const refreshed = await post('/api/claude-models/refresh', 'operator');

    expect(refreshed.statusCode).toBe(200);
    const shown = refreshed.json() as ClaudeModelsView;
    expect(shown).toMatchObject({ fetchedAt: START, credentialKind: 'api-key', lastRefresh: { outcome: 'fetched', at: START }, nextRefreshAt: START + REFRESH_INTERVAL_MS });
    expect(shown.models[0]).toEqual({ id: 'claude-opus-5-5', name: 'Opus 5.5' });
    expect(shown.notOffered).toEqual(['Fix build runs on claude-sonnet-4-5 in Contoso Labs, which is not among the models Claude offers. Choose claude-sonnet-5-5 instead.']);
    expect(shown.newer).toEqual(['Review runs on claude-opus-4-8 for the whole factory; claude-opus-5-5 is a newer Opus model on offer.']);
    expect(await view()).toEqual(shown);
    expect(probe.calls).toHaveLength(1);
    expect(asked).toEqual([{ kind: 'api-key', value: API_KEY }]);
    const entries = await handle.db.select().from(auditLog).orderBy(asc(auditLog.id));
    expect(entries.filter((entry) => entry.action === 'claude-models.refresh').map((entry) => [entry.actor, entry.detail])).toEqual([['operator-1', { outcome: 'fetched', models: 13 }]]);

    // The model boxes suggest what Claude listed.
    expect(((await get('/api/settings')).json() as SettingsView).modelSuggestions.slice(0, 2)).toEqual([
      { id: 'claude-opus-5-5', name: 'Opus 5.5' },
      { id: 'claude-opus-5', name: 'Opus 5' },
    ]);
  });

  it('refuse a viewer the refresh, and anyone a second one within 10 minutes', async () => {
    await store.set('claude-api-key', API_KEY);

    expect((await post('/api/claude-models/refresh', 'viewer')).statusCode).toBe(403);
    expect(asked).toEqual([]);

    expect((await post('/api/claude-models/refresh', 'admin')).statusCode).toBe(200);
    now += 4 * 60_000;
    const tooSoon = await post('/api/claude-models/refresh', 'operator');
    expect(tooSoon.statusCode).toBe(409);
    expect(tooSoon.json().error).toContain('Try again in 6 minutes.');
    expect(asked).toHaveLength(1);
  });

  it('record a refusal of the credential as the outcome, keeping the list, and say it on the card', async () => {
    await store.set('claude-subscription-token', TOKEN);
    probe = scriptedProbe(() => 'authentication_failed');
    models = new ClaudeModels({ db: handle.db, credentials: store, source: async (credential) => (asked.push(credential), listed), query: probe.query, env: {}, now: () => now });
    await app.close();
    app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: store, accounts, models, query: probe.query, now: () => now });

    const refused = (await post('/api/claude-models/refresh', 'operator')).json() as ClaudeModelsView;

    expect(refused).toMatchObject({ fetchedAt: null, lastRefresh: { outcome: 'refused', credentialKind: 'subscription-token', message: expect.stringContaining('did not pass its test') } });
    expect(asked).toEqual([]);
    const entries = await handle.db.select().from(auditLog);
    expect(entries.find((entry) => entry.action === 'claude-models.refresh')?.detail).toEqual({ outcome: 'refused', models: null });
  });

  it('are refreshed at once when a Claude credential is stored, replaced, switched or deleted, though less than 10 minutes have passed', async () => {
    await store.set('claude-api-key', API_KEY);
    await post('/api/claude-models/refresh', 'admin');
    expect(asked).toHaveLength(1);

    // Storing a subscription token: auto now uses it.
    expect((await post('/api/credentials/claude-subscription-token', 'admin', { value: TOKEN, password: PASSWORD })).statusCode).toBe(200);
    await models.idle();
    expect(asked.at(-1)).toEqual({ kind: 'subscription-token', value: TOKEN });
    expect((await view()).credentialKind).toBe('subscription-token');

    // Choosing the API key, which asks for the password again first.
    expect((await post('/api/auth/confirm', 'admin', { password: PASSWORD })).statusCode).toBe(200);
    expect((await post('/api/credentials/claude-choice', 'admin', { use: 'api-key' })).statusCode).toBe(200);
    await models.idle();
    expect(asked.at(-1)).toEqual({ kind: 'api-key', value: API_KEY });

    // Deleting the API key while jobs must use it: nothing can be asked, and the list fetched last is kept.
    expect((await post('/api/credentials/claude-api-key/delete', 'admin', { password: PASSWORD })).statusCode).toBe(200);
    await models.idle();
    expect(asked).toHaveLength(3);
    expect(await view()).toMatchObject({ credentialKind: 'api-key', lastRefresh: { outcome: 'no-credential' } });

    // An Azure DevOps token is not a Claude credential.
    await post('/api/credentials/azure-devops-pat', 'admin', { value: 'ado-pat-0123456789abcdef-WXYZ', password: PASSWORD });
    await models.idle();
    expect(asked).toHaveLength(3);
  });

  it("test a subscription token on the cheapest model Claude last listed", async () => {
    await store.set('claude-subscription-token', TOKEN);
    listed = [{ value: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5' }, { value: 'claude-opus-5-5', displayName: 'Opus 5.5' }];
    await post('/api/claude-models/refresh', 'admin');
    probe.calls.length = 0;

    expect((await post('/api/credentials/claude-subscription-token/test', 'operator')).json()).toMatchObject({ outcome: 'passed' });
    expect(probe.calls.map((call) => call.model)).toEqual(['claude-sonnet-5-5']);
  });

  it('say the list cannot be refreshed where the service has no way to ask Claude', async () => {
    const without = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: store, accounts });
    const response = await without.inject({ method: 'POST', url: '/api/claude-models/refresh', headers: { cookie: cookies.admin!, [CSRF_HEADER]: '1' } });

    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('This service was started without a way to ask Claude for its models, so the list cannot be refreshed here.');
    await without.close();
  });
});
