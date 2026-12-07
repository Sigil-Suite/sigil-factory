// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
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

const PASSWORD = 'correct horse battery';
const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';

describe("a repo's warm-up, through the dashboard's API", () => {
  let handle: DbHandle;
  let settings: SettingsRepository;
  let app: FastifyInstance;
  let cookie: string;

  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload, headers: { cookie, [CSRF_HEADER]: '1' } });
  const change = (warmUp: unknown) => post('/api/settings/repos', { project: PROJECT, repo: REPO, warmUp });
const repoView = async () => (await settings.listProjects())[0]!.repos[0]!;

  beforeEach(async () => {
    handle = await openTestDatabase();
    const masterKey = generateKey();
    const accounts = new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST);
    settings = new SettingsRepository(handle.db);
    await settings.addRepo(PROJECT, REPO);
    app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: new CredentialStore(handle.db, masterKey), accounts });
    const { totpSecret } = await accounts.create('ada', PASSWORD, 'admin');
    const signedIn = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-in',
      payload: { username: 'ada', password: PASSWORD, code: totpCode(totpSecret, totpStep(Date.now())) },
      headers: { [CSRF_HEADER]: '1' },
    });
    cookie = String(signedIn.headers['set-cookie']).split(';')[0]!;
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  const CARGO = { commands: ['cargo fetch --locked'], keyFiles: ['Cargo.lock', 'rust-toolchain.toml'], probe: 'rustc -V', paths: ['copy cargo to home'] };

  it('asks for the password again, since its commands write a cache every job reads', async () => {
    const refused = await change(CARGO);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('confirm-password');
    expect((await repoView()).warmUp.commands).toEqual([]);
  });

  it('stores it tidied, shows it, records it, and clears it with no commands', async () => {
    await post('/api/auth/confirm', { password: PASSWORD });

    const saved = await change({ ...CARGO, commands: [' cargo fetch --locked ', ''], probe: ' rustc -V ' });
    expect(saved.statusCode).toBe(200);
    const stored = { commands: ['cargo fetch --locked'], keyFiles: ['Cargo.lock', 'rust-toolchain.toml'], probe: 'rustc -V', paths: [{ path: 'cargo', mode: 'copy', to: 'home' }] };
    expect(saved.json().projects[0].repos[0].warmUp).toEqual(stored);
    expect((await repoView()).warmUp).toEqual(stored);
    const audit = await app.inject({ method: 'GET', url: '/api/audit', headers: { cookie } });
    expect(audit.json().entries[0]).toMatchObject({ action: 'settings.repo', target: `${PROJECT}/${REPO}`, detail: { warmUp: stored } });

    expect((await change({ commands: [] })).json().projects[0].repos[0].warmUp).toEqual({ commands: [], keyFiles: [], probe: null, paths: [] });
  });

  it('refuses one with problems, or what is not one, changing nothing', async () => {
    await post('/api/auth/confirm', { password: PASSWORD });
    await change(CARGO);

    const refused = await change({ ...CARGO, keyFiles: ['../Cargo.lock'], paths: ['write cargo'] });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toBe('The key file "../Cargo.lock" may not hold "..", "." or an empty folder name. "write cargo" is not "read <path>", "copy <path> to home" or "copy <path> to workspace".');
    for (const wrong of ['cargo fetch', null, { commands: 'cargo fetch' }, { commands: [], probe: 7 }]) {
      expect((await change(wrong)).statusCode, JSON.stringify(wrong)).toBe(400);
    }
    expect((await repoView()).warmUp.commands).toEqual(['cargo fetch --locked']);
  });
});
