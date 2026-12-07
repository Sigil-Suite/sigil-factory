// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { Accounts, CONFIRMATION_MS } from '../auth/accounts.js';
import { CSRF_HEADER } from '../auth/http.js';
import { TEST_PASSWORD_COST } from '../auth/testing.js';
import { totpCode, totpStep } from '../auth/totp.js';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import type { DbHandle } from '../db/client.js';
import { AuditLog } from '../db/audit.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';

const PROJECT = 'Contoso Labs';
const PASSWORD = 'correct horse battery';

describe('sensitive changes and the audit log', () => {
  let handle: DbHandle;
  let accounts: Accounts;
  let settings: SettingsRepository;
  let app: FastifyInstance;
  let cookie: string;
  let clock: number;

  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } });
  const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, payload, headers: { cookie, [CSRF_HEADER]: '1' } });
  const actions = async () => (await get('/api/audit')).json().entries.map((entry: { action: string }) => entry.action);

  beforeEach(async () => {
    handle = await openTestDatabase();
    clock = Date.now();
    const masterKey = generateKey();
    accounts = new Accounts(handle.db, masterKey, () => clock, TEST_PASSWORD_COST);
    const secret = (await accounts.create('ana', PASSWORD)).totpSecret;
    settings = new SettingsRepository(handle.db);
    await settings.addRepo(PROJECT, 'Contoso Web');
    app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: new CredentialStore(handle.db, masterKey), accounts });
    const signIn = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-in',
      payload: { username: 'ana', password: PASSWORD, code: totpCode(secret, totpStep(clock)) },
      headers: { [CSRF_HEADER]: '1' },
    });
    cookie = String(signIn.headers['set-cookie']).split(';')[0]!;
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  it('asks for the password again before widening what the factory may do', async () => {
    const sensitive: [string, object][] = [
      ['/api/settings/projects', { project: PROJECT, enabled: true }],
      ['/api/settings/repos', { project: PROJECT, repo: 'Contoso Web', enabled: true }],
      ['/api/settings/overrides', { overrides: { allowedUsers: ['owner@example.com'] } }],
      ['/api/settings/organization', { url: 'https://dev.azure.com/example' }],
      ['/api/settings/overrides', { overrides: { planApproval: false } }],
      ['/api/settings/overrides', { overrides: { planTasks: true } }],
      ['/api/settings/overrides', { overrides: { autoReview: true } }],
      ['/api/settings/overrides', { overrides: { autoAddress: true } }],
      ['/api/settings/overrides', { project: PROJECT, overrides: { autoAddress: true } }],
      ['/api/settings/overrides', { overrides: { allowAnyone: true } }],
      // Guidance changes what agents are told, at every level.
      ['/api/settings/repos', { project: PROJECT, repo: 'Contoso Web', guidance: { all: 'Use pnpm.' } }],
      ['/api/settings/guidance', { project: PROJECT, guidance: { all: 'Ships on Thursdays.' } }],
      ['/api/settings/guidance', { guidance: { all: 'A story needs acceptance criteria.' } }],
    ];
    // Starting a stage from the dashboard sidesteps the tag allowlist, so it asks too; it
    // needs a running factory, which the routes test covers.
    for (const [url, payload] of sensitive) {
      const response = await post(url, payload);
      expect(response.statusCode, url).toBe(403);
      expect(response.json().code, url).toBe('confirm-password');
    }
    expect(await settings.enabledProjects()).toEqual([]);
    expect(await settings.listAllowedUsers()).toEqual([]);

    expect((await post('/api/auth/confirm', { password: 'wrong' })).statusCode).toBe(403);
    expect((await post('/api/settings/projects', { project: PROJECT, enabled: true })).statusCode).toBe(403);

    expect((await post('/api/auth/confirm', { password: PASSWORD })).json()).toEqual({ confirmed: true });
    for (const [url, payload] of sensitive) {
      expect((await post(url, payload)).statusCode, url).toBe(200);
    }
    expect(await settings.enabledProjects()).toEqual([PROJECT]);
    expect(await settings.listAllowedUsers()).toEqual(['owner@example.com']);
    expect(await settings.factoryValues()).toMatchObject({ planApproval: false, planTasks: true, autoReview: true, autoAddress: true, allowAnyone: true });
    expect((await get('/api/settings')).json()).toMatchObject({ factory: { autoAddress: true, autoReview: true } });
    expect(await settings.isAllowedUser('stranger@example.com')).toBe(true);
    // Closing it again needs no password, and the list applies once more.
    clock += CONFIRMATION_MS + 1;
    expect((await post('/api/settings/overrides', { overrides: { allowAnyone: false } })).json().factory.allowAnyone).toBe(false);
    expect(await settings.isAllowedUser('stranger@example.com')).toBe(false);
    expect(await settings.isAllowedUser('owner@example.com')).toBe(true);
    clock -= CONFIRMATION_MS + 1;
    // Switching approval back on narrows what the factory does, so it needs no password.
    clock += CONFIRMATION_MS + 1;
    expect((await post('/api/settings/overrides', { overrides: { planApproval: true } })).statusCode).toBe(200);
    // Switching automatic review off makes the factory spend less, so it needs no password either.
    const off = await post('/api/settings/overrides', { overrides: { autoReview: false } });
    expect(off.statusCode).toBe(200);
    expect(off.json().factory.autoReview).toBe(false);
    expect((await get('/api/audit')).json().entries[0]).toMatchObject({ actor: 'ana', action: 'settings.auto-review', detail: { enabled: false } });
    expect((await post('/api/settings/overrides', { overrides: { autoReview: 'yes' } })).json()).toEqual({ error: 'autoReview must be true or false.' });
    // The same goes for automatic address: off without the password, and the change is recorded.
    const addressOff = await post('/api/settings/overrides', { overrides: { autoAddress: false } });
    expect(addressOff.statusCode).toBe(200);
    expect(addressOff.json().factory.autoAddress).toBe(false);
    expect((await settings.factoryValues()).autoAddress).toBe(false);
    expect((await get('/api/audit')).json().entries[0]).toMatchObject({ actor: 'ana', action: 'settings.auto-address', target: 'automatic address off', detail: { enabled: false } });
    expect((await post('/api/settings/overrides', { overrides: { autoAddress: 1 } })).json()).toEqual({ error: 'autoAddress must be true or false.' });
  });

  describe('a change to the whole factory through the one path every level takes', () => {
    /** The change as the dashboard sends it now, for the whole factory: no project. */
    const factory = (overrides: object) => post('/api/settings/overrides', { overrides });
    /** The newest audit entry, as the dashboard reads it. */
    const newest = async () => (await get('/api/audit')).json().entries[0] as { action: string; target: string; detail?: unknown };

    // Each change, whether it asks for the password, and the entry it leaves: the action name, target and detail the per-setting route always recorded.
    const cases: [overrides: object, asks: boolean, entry: { action: string; target: string; detail?: unknown }][] = [
      [{ allowAnyone: true }, true, { action: 'settings.allow-anyone', target: 'anyone may start jobs on', detail: { allowed: true } }],
      [{ allowAnyone: false }, false, { action: 'settings.allow-anyone', target: 'anyone may start jobs off', detail: { allowed: false } }],
      [{ allowedUsers: ['Owner@Example.com'] }, true, { action: 'settings.allow-user', target: 'owner@example.com' }],
      [{ maxCostPerJobUsd: 5, dailyCostCapUsd: null }, false, { action: 'settings.limits', target: 'limits', detail: { maxCostPerJobUsd: 5, dailyCostCapUsd: null } }],
      [{ planApproval: false }, true, { action: 'settings.plan-approval', target: 'plan approval off', detail: { required: false } }],
      [{ planApproval: true }, false, { action: 'settings.plan-approval', target: 'plan approval on', detail: { required: true } }],
      [{ planTasks: true }, true, { action: 'settings.plan-tasks', target: 'plan tasks on', detail: { enabled: true } }],
      [{ planTasks: false }, false, { action: 'settings.plan-tasks', target: 'plan tasks off', detail: { enabled: false } }],
      [{ autoReview: true }, true, { action: 'settings.auto-review', target: 'automatic review on', detail: { enabled: true } }],
      [{ autoReview: false }, false, { action: 'settings.auto-review', target: 'automatic review off', detail: { enabled: false } }],
      [{ autoAddress: true }, true, { action: 'settings.auto-address', target: 'automatic address on', detail: { enabled: true } }],
      [{ autoAddress: false }, false, { action: 'settings.auto-address', target: 'automatic address off', detail: { enabled: false } }],
      [{ prReviewer: 'required' }, false, { action: 'settings.pr-reviewer', target: 'pull request reviewer required', detail: { mode: 'required' } }],
      [{ prOpenAs: 'ready' }, false, { action: 'settings.pr-open-as', target: 'pull requests opened ready for review', detail: { mode: 'ready' } }],
      [{ prOpenAs: 'draft' }, false, { action: 'settings.pr-open-as', target: 'pull requests opened as drafts', detail: { mode: 'draft' } }],
      [{ models: { review: 'claude-sonnet-5-5' } }, false, { action: 'settings.model', target: 'review', detail: { model: 'claude-sonnet-5-5' } }],
      [{ models: { review: null } }, false, { action: 'settings.model', target: 'review', detail: { model: 'default' } }],
      [{ notifyEvents: { 'job-cancelled': true } }, false, { action: 'notifications.event', target: 'job-cancelled', detail: { enabled: true } }],
    ];
    it.each(cases)('changes %j, asking for the password: %s, and records it as it always was', async (overrides, asks, entry) => {
      const before = await actions();
      const first = await factory(overrides);
      if (asks) {
        expect(first.statusCode).toBe(403);
        expect(first.json().code).toBe('confirm-password');
        expect(await actions()).toEqual(before);
        expect((await post('/api/auth/confirm', { password: PASSWORD })).json()).toEqual({ confirmed: true });
        expect((await factory(overrides)).statusCode).toBe(200);
      } else {
        expect(first.statusCode).toBe(200);
      }
      expect(await newest()).toEqual({ ...entry, detail: entry.detail ?? null, actor: 'ana', at: expect.any(Number), id: expect.any(Number) });
    });

    it('records one entry for each setting a change to several settings makes', async () => {
      await post('/api/auth/confirm', { password: PASSWORD });
      const before = (await actions()).length;

      expect((await factory({ planTasks: true, prReviewer: 'off', models: { plan: 'claude-haiku-5-5', review: null } })).statusCode).toBe(200);

      expect((await actions()).slice(0, (await actions()).length - before)).toEqual(['settings.model', 'settings.model', 'settings.pr-reviewer', 'settings.plan-tasks']);
    });

    it('asks for the password for a list of people whatever it does to it, and records whom it adds and removes', async () => {
      await settings.allowUser('ana@example.com');
      await settings.allowUser('bo@example.com');
      expect((await factory({ allowedUsers: ['ana@example.com'] })).statusCode).toBe(403);
      await post('/api/auth/confirm', { password: PASSWORD });

      expect((await factory({ allowedUsers: ['ana@example.com', 'cy@example.com'] })).json().factory.allowedUsers).toEqual(['ana@example.com', 'cy@example.com']);

      const entries = (await get('/api/audit')).json().entries.slice(0, 2).map((entry: { action: string; target: string }) => [entry.action, entry.target]);
      expect(entries).toEqual([
        ['settings.disallow-user', 'bo@example.com'],
        ['settings.allow-user', 'cy@example.com'],
      ]);
    });

    it('refuses "inherit" for the whole factory, which has nothing above it, and changes nothing', async () => {
      const before = await settings.factoryValues();
      const refused = await factory({ prOpenAs: 'inherit' });

      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toEqual({ error: 'The whole factory is the top level, so there is nothing to inherit: give prOpenAs a value.' });
      expect(await settings.factoryValues()).toEqual(before);
    });
  });

  it('lets narrowing and routine changes through without the password', async () => {
    expect((await post('/api/settings/projects', { project: PROJECT, enabled: false })).statusCode).toBe(200);
    expect((await post('/api/settings/repos', { project: PROJECT, repo: 'Contoso Web', enabled: false, verifyCommands: ['npm test'] })).statusCode).toBe(200);
    expect((await post('/api/settings/overrides', { overrides: { maxCostPerJobUsd: 5 } })).statusCode).toBe(200);
    expect((await post('/api/settings/overrides', { overrides: { maxCostPerJobUsd: 6, prOpenAs: 'ready', models: { plan: null } } })).statusCode).toBe(200);
  });

  it('forgets the confirmation after a few minutes, and keeps it to the one session', async () => {
    await post('/api/auth/confirm', { password: PASSWORD });
    expect((await post('/api/settings/projects', { project: PROJECT, enabled: true })).statusCode).toBe(200);

    clock += CONFIRMATION_MS + 1;
    expect((await post('/api/settings/repos', { project: PROJECT, repo: 'Contoso Web', enabled: true })).statusCode).toBe(403);
    expect(await accounts.recentlyConfirmed('some-other-token')).toBe(false);
    expect(await accounts.recentlyConfirmed(undefined)).toBe(false);
  });

  it('lets a recent confirmation stand in for the password when storing a credential', async () => {
    const value = 'ado-pat-0123456789abcdef-WXYZ';
    expect((await post('/api/credentials/azure-devops-pat', { value })).statusCode).toBe(403);

    await post('/api/auth/confirm', { password: PASSWORD });
    expect((await post('/api/credentials/azure-devops-pat', { value })).statusCode).toBe(200);
    // A wrong password given with the request is still refused.
    expect((await post('/api/credentials/azure-devops-pat', { value, password: 'wrong' })).statusCode).toBe(403);
  });

  it('records who did what, newest first, and never a secret', async () => {
    const value = 'ado-pat-0123456789abcdef-WXYZ';
    await post('/api/auth/confirm', { password: 'wrong' });
    await post('/api/auth/confirm', { password: PASSWORD });
    await post('/api/settings/repos', { project: PROJECT, repo: 'Contoso Web', enabled: true, setupCommands: ['npm ci'] });
    await post('/api/settings/overrides', { overrides: { allowedUsers: ['Owner@Example.com'] } });
    await post('/api/settings/overrides', { overrides: { dailyCostCapUsd: 40 } });
    await post('/api/credentials/azure-devops-pat', { value, password: PASSWORD });
    await post('/api/credentials/azure-devops-pat/delete', { password: PASSWORD });

    const audit = await get('/api/audit');
    expect(await actions()).toEqual([
      'credential.delete',
      'credential.store',
      'settings.limits',
      'settings.allow-user',
      'settings.repo',
      'password.confirm',
      'password.refused',
      'sign-in',
    ]);
    expect(audit.json().total).toBe(8);
    expect(audit.json().entries[4]).toMatchObject({ actor: 'ana', target: 'Contoso Labs/Contoso Web', detail: { enabled: true, setupCommands: ['npm ci'] } });
    expect(audit.json().entries[3]).toMatchObject({ target: 'owner@example.com' });
    expect(audit.body).not.toContain(value);
    expect(audit.body).not.toContain(PASSWORD);

    expect((await get('/api/audit?limit=2&offset=1')).json().entries.map((entry: { action: string }) => entry.action)).toEqual(['credential.store', 'settings.limits']);
    expect((await app.inject({ method: 'GET', url: '/api/audit' })).statusCode).toBe(401);
  });

  it('filters by who, text and day, and exports what the filter shows', async () => {
    const log = new AuditLog(handle.db, () => clock);
    await log.record({ actor: 'factory', action: 'factory.comment', target: 'Contoso Labs#42', detail: { characters: 120 } });
    await log.record({ actor: 'factory', action: 'factory.push', target: 'Contoso Labs/Contoso Web', detail: { branch: 'factory/wi-42' } });
    await post('/api/settings/overrides', { overrides: { dailyCostCapUsd: 40 } });
    const actionsOf = async (query: string) => (await get(`/api/audit?${query}`)).json().entries.map((entry: { action: string }) => entry.action);

    expect(await actionsOf('who=factory')).toEqual(['factory.push', 'factory.comment']);
    expect(await actionsOf('who=people')).toEqual(['settings.limits', 'sign-in']);
    expect(await actionsOf('q=wi-42')).toEqual(['factory.push']);
    expect(await actionsOf('q=%25')).toEqual([]);
    const today = new Date(clock).toISOString().slice(0, 10);
    expect(await actionsOf(`from=${today}&to=${today}`)).toHaveLength(4);
    expect(await actionsOf('to=2020-01-01')).toEqual([]);

    const csv = await get('/api/audit/export?who=factory');
    expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(csv.headers['content-disposition']).toBe('attachment; filename="sigil-factory-audit.csv"');
    const lines = csv.body.trimEnd().split('\r\n');
    expect(lines[0]).toBe('at,actor,action,target,detail');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain(',factory,factory.push,Contoso Labs/Contoso Web,"{""branch"":""factory/wi-42""}"');

    const json = JSON.parse((await get('/api/audit/export?format=json&who=people')).body);
    // Exporting is itself recorded, so the people's entries now include the first export.
    expect(json.map((entry: { action: string }) => entry.action)).toEqual(['export.audit', 'settings.limits', 'sign-in']);
    expect((await app.inject({ method: 'GET', url: '/api/audit/export' })).statusCode).toBe(401);
  });

  it('records refused sign-ins without keeping what was typed as a password', async () => {
    await app.inject({ method: 'POST', url: '/api/auth/sign-in', payload: { username: 'Mallory', password: 'guess-guess-guess', code: '000000' }, headers: { [CSRF_HEADER]: '1' } });

    const audit = await get('/api/audit');
    expect(audit.json().entries[0]).toMatchObject({ actor: 'mallory', action: 'sign-in.refused' });
    expect(audit.body).not.toContain('guess-guess-guess');
  });
});
