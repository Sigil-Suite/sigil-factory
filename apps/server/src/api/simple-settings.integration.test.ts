// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { auditRecord, exampleValues, ROLE_REFUSALS, simpleSettings, type SettingsView } from '@sigil-factory/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { Accounts } from '../auth/accounts.js';
import { CSRF_HEADER } from '../auth/http.js';
import { TEST_PASSWORD_COST } from '../auth/testing.js';
import { totpCode, totpStep } from '../auth/totp.js';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import type { DbHandle } from '../db/client.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { asksPassword, factoryOnlyProblem, noRepoProblem, simpleValueProblem } from './scoped-settings.js';

/**
 * `POST /api/settings/overrides` for every simple setting of the registry, one group of
 * cases for each entry: a new entry is covered here without a new test.
 */

const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const PASSWORD = 'correct horse battery';

describe.each(simpleSettings())('the simple setting %s through the dashboard API', (key, entry) => {
  let handle: DbHandle;
  let accounts: Accounts;
  let settings: SettingsRepository;
  let app: FastifyInstance;
  let cookies: Record<string, string>;

  const get = (url: string, as = 'ana') => app.inject({ method: 'GET', url, headers: { cookie: cookies[as]! } });
  const post = (url: string, payload: object, as = 'ana') => app.inject({ method: 'POST', url, payload, headers: { cookie: cookies[as]!, [CSRF_HEADER]: '1' } });
  const change = (overrides: object, level: object = {}, as = 'ana') => post('/api/settings/overrides', { ...level, overrides }, as);
  const view = async () => (await get('/api/settings')).json() as SettingsView;
  const newest = async () => (await get('/api/audit')).json().entries[0] as { action: string; target: string; detail: unknown; actor: string };
  const confirm = async () => expect((await post('/api/auth/confirm', { password: PASSWORD })).json()).toEqual({ confirmed: true });
  const signIn = async (username: string, role: 'admin' | 'operator' | 'viewer') => {
    const { totpSecret } = await accounts.create(username, PASSWORD, role);
    const response = await app.inject({ method: 'POST', url: '/api/auth/sign-in', payload: { username, password: PASSWORD, code: totpCode(totpSecret, totpStep(Date.now())) }, headers: { [CSRF_HEADER]: '1' } });
    cookies[username] = String(response.headers['set-cookie']).split(';')[0]!;
  };

  /** A value other than the default, and one other than that, for showing which level a value came from. */
  const [some, another] = (() => {
    const others = exampleValues(entry).filter((value) => value !== entry.default);
    return [others[0], others[1] ?? entry.default];
  })();
  const project = { project: PROJECT };
  const repo = { project: PROJECT, repo: REPO };

  beforeEach(async () => {
    handle = await openTestDatabase();
    const masterKey = generateKey();
    accounts = new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST);
    settings = new SettingsRepository(handle.db);
    await settings.addRepo(PROJECT, REPO);
    app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: new CredentialStore(handle.db, masterKey), accounts });
    cookies = {};
    await signIn('ana', 'admin');
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  it.each(exampleValues(entry).map((value) => [value]))('sets %j for the whole factory, asking for the password where its entry says, and records it under its own action', async (value) => {
    const first = await change({ [key]: value });
    if (asksPassword(entry, value, true)) {
      expect(first.statusCode).toBe(403);
      expect(first.json().code).toBe('confirm-password');
      expect((await view()).factory[key]).toEqual(entry.default);
      await confirm();
      expect((await change({ [key]: value })).statusCode).toBe(200);
    } else {
      expect(first.statusCode).toBe(200);
      expect((first.json() as SettingsView).factory[key]).toEqual(value);
    }

    expect((await view()).factory[key]).toEqual(value);
    expect((await settings.effective({ project: PROJECT, repo: REPO }))[key]).toEqual(value);
    const { action, target, detail } = auditRecord(entry, value);
    expect(await newest()).toMatchObject({ actor: 'ana', action, target, detail });
  });

  it('is set for a project and for a repo, the repo before its project, and goes back to inheriting; or, when only the whole factory has it, is refused there', async () => {
    await confirm();
    await change({ [key]: some });
    if (entry.factoryOnly) {
      for (const level of [project, repo]) {
        const refused = await change({ [key]: another }, level);
        expect(refused.statusCode).toBe(400);
        expect(refused.json()).toEqual({ error: factoryOnlyProblem(key) });
      }
      expect((await settings.effective(repo))[key]).toEqual(some);
      expect((await view()).projects[0]!.overrides).toEqual({});
      return;
    }
    if (entry.noRepo) {
      // A project decides it for all its repos: a repo is refused, and has its project's.
      expect((await change({ [key]: another }, project)).statusCode).toBe(200);
      const refused = await change({ [key]: some }, repo);
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toEqual({ error: noRepoProblem(key) });
      expect((await settings.effective(repo))[key]).toEqual(another);
      expect((await view()).projects[0]!.repos[0]!.overrides).toEqual({});
      expect((await change({ [key]: 'inherit' }, project)).statusCode).toBe(200);
      expect((await settings.effective(repo))[key]).toEqual(some);
      return;
    }

    expect((await change({ [key]: another }, project)).statusCode).toBe(200);
    expect(await newest()).toMatchObject({ action: 'settings.overrides', target: PROJECT, detail: { [key]: another } });
    expect((await change({ [key]: some }, repo)).statusCode).toBe(200);
    expect(await newest()).toMatchObject({ action: 'settings.overrides', target: `${PROJECT}/${REPO}`, detail: { [key]: some } });

    const shown = await view();
    expect(shown.factory[key]).toEqual(some);
    expect(shown.projects[0]!.overrides).toEqual({ [key]: another });
    expect(shown.projects[0]!.repos[0]!.overrides).toEqual({ [key]: some });
    expect((await settings.effective(project))[key]).toEqual(another);
    expect((await settings.effective(repo))[key]).toEqual(some);

    expect((await change({ [key]: 'inherit' }, repo)).statusCode).toBe(200);
    expect((await settings.effective(repo))[key]).toEqual(another);
    expect((await change({ [key]: 'inherit' }, project)).statusCode).toBe(200);
    expect((await settings.effective(repo))[key]).toEqual(some);
    expect((await view()).projects[0]!.overrides).toEqual({});
  });

  it('asks for the password for a change at a project or a repo exactly when its entry says', async () => {
    for (const [level, value] of [[project, some], [repo, 'inherit']] as const) {
      const response = await change({ [key]: value }, level);
      if (entry.factoryOnly || (entry.noRepo && level === repo)) {
        expect(response.statusCode).toBe(400);
      } else if (asksPassword(entry, value, false)) {
        expect(response.statusCode).toBe(403);
        expect(response.json().code).toBe('confirm-password');
      } else {
        expect(response.statusCode).toBe(200);
      }
    }
  });

  it('refuses a value it does not take, and "inherit" for the whole factory, changing nothing', async () => {
    await confirm();
    // Not a value of any kind of setting: a name may not hold a semicolon.
    const wrong = await change({ [key]: 'not a value;' }, project);
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json()).toEqual({ error: entry.factoryOnly ? factoryOnlyProblem(key) : simpleValueProblem(key, true, 'not a value;') });
    expect((await change({ [key]: 'not a value;' })).json()).toEqual({ error: simpleValueProblem(key, false, 'not a value;') });
    expect((await change({ [key]: 'inherit' })).json()).toEqual({ error: `The whole factory is the top level, so there is nothing to inherit: give ${key} a value.` });

    const shown = await view();
    expect(shown.factory[key]).toEqual(entry.default);
    expect(shown.projects[0]!.overrides).toEqual({});
  });

  it.each(['viewer', 'operator'] as const)('refuses the role %s at every level, changing nothing', async (role) => {
    await signIn(role, role);

    for (const level of [{}, project, repo]) {
      const refused = await change({ [key]: some }, level, role);
      expect(refused.statusCode).toBe(403);
      expect(refused.json().error).toBe(ROLE_REFUSALS.admin);
    }
    const shown = await view();
    expect(shown.factory[key]).toEqual(entry.default);
    expect(shown.projects[0]!.overrides).toEqual({});
  });
});
