// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { generateKey } from '../credentials/crypto.js';
import type { DbHandle } from '../db/client.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { FactoryHost, type Factory, type FactoryStart } from '../factory.js';
import { createLogger } from '../logger.js';
import { Accounts } from './accounts.js';
import { TEST_PASSWORD_COST } from './testing.js';
import { CSRF_HEADER } from './http.js';
import { FirstRunSetup, generateSetupCode, MAX_SETUP_ATTEMPTS, SetupError } from './setup.js';
import { totpCode, totpStep } from './totp.js';

const PASSWORD = 'correct horse battery';

describe('first-run setup', () => {
  let handle: DbHandle;
  let accounts: Accounts;
  let announced: string[];
  let setup: FirstRunSetup;

  beforeEach(async () => {
    handle = await openTestDatabase();
    accounts = new Accounts(handle.db, generateKey(), Date.now, TEST_PASSWORD_COST);
    announced = [];
    setup = new FirstRunSetup(accounts, (code) => announced.push(code));
  });

  afterEach(() => handle.close());

  it('makes codes that are easy to read aloud', () => {
    const code = generateSetupCode();

    expect(code).toMatch(/^([A-HJ-NP-Z2-9]{5}-){3}[A-HJ-NP-Z2-9]{5}$/);
    expect(generateSetupCode()).not.toBe(code);
  });

  it('announces a code only while there is no account', async () => {
    await setup.begin();
    expect(announced).toHaveLength(1);
    expect(await setup.needed()).toBe(true);

    await accounts.create('ana', PASSWORD);
    const later = new FirstRunSetup(accounts, (code) => announced.push(code));
    await later.begin();
    expect(announced).toHaveLength(1);
    expect(await later.needed()).toBe(false);
  });

  it('creates the first account with the code, however it is typed, and only once', async () => {
    await setup.begin();
    const typed = ` ${announced[0]!.toLowerCase().replace(/-/g, ' ')} `;

    const account = await setup.createAccount(typed, 'Ana', PASSWORD);

    expect(account).toMatchObject({ username: 'ana', totpSecret: expect.any(String) });
    expect(await accounts.list()).toEqual(['ana']);
    await expect(setup.createAccount(announced[0]!, 'bob', PASSWORD)).rejects.toMatchObject({ kind: 'not-needed' });
    expect(await accounts.list()).toEqual(['ana']);
  });

  it('refuses a wrong code and replaces the code after repeated wrong ones', async () => {
    await setup.begin();
    const first = announced[0]!;

    for (let attempt = 1; attempt < MAX_SETUP_ATTEMPTS; attempt += 1) {
      await expect(setup.createAccount('AAAAA-AAAAA-AAAAA-AAAAA', 'ana', PASSWORD)).rejects.toBeInstanceOf(SetupError);
    }
    expect(announced).toHaveLength(1);
    await expect(setup.createAccount('', 'ana', PASSWORD)).rejects.toThrow('a new one was written to the server log');
    expect(announced).toHaveLength(2);

    await expect(setup.createAccount(first, 'ana', PASSWORD)).rejects.toMatchObject({ kind: 'wrong-code' });
    expect(await accounts.list()).toEqual([]);
    await setup.createAccount(announced[1]!, 'ana', PASSWORD);
    expect(await accounts.list()).toEqual(['ana']);
  });

  it('keeps the code usable when the username or password is refused', async () => {
    await setup.begin();

    await expect(setup.createAccount(announced[0]!, 'ana', 'short')).rejects.toThrow('at least');
    await expect(setup.createAccount(announced[0]!, '!', PASSWORD)).rejects.toThrow('username');

    expect((await setup.createAccount(announced[0]!, 'ana', PASSWORD)).username).toBe('ana');
  });

  it('lets only one of two simultaneous requests create the account', async () => {
    await setup.begin();

    const results = await Promise.allSettled([setup.createAccount(announced[0]!, 'ana', PASSWORD), setup.createAccount(announced[0]!, 'bob', PASSWORD)]);

    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await accounts.list()).toHaveLength(1);
  });

  describe('over HTTP', () => {
    let app: FastifyInstance;
    let settings: SettingsRepository;
    let starts: number;

    const post = (url: string, payload: object, cookie?: string) =>
      app.inject({ method: 'POST', url, payload, headers: { [CSRF_HEADER]: '1', ...(cookie ? { cookie } : {}) } });

    beforeEach(async () => {
      settings = new SettingsRepository(handle.db);
      starts = 0;
      const start = async (): Promise<FactoryStart> => {
        starts += 1;
        const organizationUrl = await settings.getOrganizationUrl();
        return organizationUrl
          ? { started: true, factory: { organizationUrl, poller: { lastResult: null }, discovery: { lastResult: null }, stop: async () => undefined } as unknown as Factory }
          : { started: false, reason: 'no Azure DevOps organization URL is set' };
      };
      await setup.begin();
      app = buildApp({ db: handle.db, logger: createLogger('silent'), accounts, setup, factory: new FactoryHost(await start(), start) });
    });

    afterEach(() => app.close());

    it('walks from an empty server to a signed-in user with a checklist', async () => {
      expect((await app.inject({ method: 'GET', url: '/api/auth/session' })).json()).toEqual({ username: null, role: null, available: true, setupNeeded: true });
      expect((await app.inject({ method: 'POST', url: '/api/setup/account', payload: { code: announced[0], username: 'ana', password: PASSWORD } })).statusCode).toBe(403);

      expect((await post('/api/setup/account', { code: 'WRONG', username: 'ana', password: PASSWORD })).statusCode).toBe(403);
      expect((await post('/api/setup/account', { code: announced[0], username: 'ana', password: 'short' })).statusCode).toBe(400);
      const created = await post('/api/setup/account', { code: announced[0], username: 'ana', password: PASSWORD });
      expect(created.statusCode).toBe(200);
      expect(created.json()).toMatchObject({ username: 'ana', otpauthUrl: expect.stringContaining('otpauth://totp/') });
      expect((await app.inject({ method: 'GET', url: '/api/auth/session' })).json().setupNeeded).toBe(false);
      expect((await post('/api/setup/account', { code: announced[0], username: 'eve', password: PASSWORD })).statusCode).toBe(409);

      const signIn = await post('/api/auth/sign-in', { username: 'ana', password: PASSWORD, code: totpCode(created.json().totpSecret, totpStep(Date.now())) });
      const cookie = String(signIn.headers['set-cookie']).split(';')[0]!;
      expect((await app.inject({ method: 'GET', url: '/api/setup/status' })).statusCode).toBe(401);
      expect((await app.inject({ method: 'GET', url: '/api/setup/status', headers: { cookie } })).json()).toEqual({
        organization: false,
        azureDevOpsToken: false,
        claudeCredential: false,
        allowedUser: false,
        repoEnabled: false,
        complete: false,
        factory: { running: false, reason: 'no Azure DevOps organization URL is set' },
      });

      await post('/api/auth/confirm', { password: PASSWORD }, cookie);
      expect((await post('/api/settings/organization', { url: 'dev.azure.com/example' }, cookie)).statusCode).toBe(400);
      const organization = await post('/api/settings/organization', { url: 'https://dev.azure.com/example/' }, cookie);
      expect(organization.json().organizationUrl).toBe('https://dev.azure.com/example');
      expect(starts).toBe(2);
      expect((await app.inject({ method: 'GET', url: '/api/setup/status', headers: { cookie } })).json()).toMatchObject({ organization: true, factory: { running: true } });

      // A running factory is bound to its organization.
      expect((await post('/api/settings/organization', { url: 'https://dev.azure.com/other' }, cookie)).statusCode).toBe(409);
      expect(await settings.getOrganizationUrl()).toBe('https://dev.azure.com/example');
    });
  });
});
