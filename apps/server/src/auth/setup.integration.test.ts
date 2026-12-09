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
import { FirstRunSetup } from './setup.js';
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
