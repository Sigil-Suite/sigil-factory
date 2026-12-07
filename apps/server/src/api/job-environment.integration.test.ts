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

describe("a repo's environment for its jobs, through the dashboard's API", () => {
  let handle: DbHandle;
  let settings: SettingsRepository;
  let app: FastifyInstance;
  let cookie: string;

  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload, headers: { cookie, [CSRF_HEADER]: '1' } });
  const change = (jobEnvironment: unknown) => post('/api/settings/repos', { project: PROJECT, repo: REPO, jobEnvironment });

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

  it('asks for the password again, since Claude Code itself reads the variables', async () => {
    const refused = await change(['CARGO_HOME=/opt/rust/cargo']);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('confirm-password');
    expect((await settings.jobSettings({ project: PROJECT, repo: REPO })).jobEnvironment).toEqual([]);
  });

  it('stores the lines tidied, shows them, records them, and clears them with an empty list', async () => {
    await post('/api/auth/confirm', { password: PASSWORD });

    const saved = await change([' CARGO_HOME = /opt/rust/cargo', '', 'WGPU_BACKEND=vulkan']);
    expect(saved.statusCode).toBe(200);
    expect(saved.json().projects[0].repos[0].jobEnvironment).toEqual(['CARGO_HOME= /opt/rust/cargo', 'WGPU_BACKEND=vulkan']);
    expect((await settings.jobSettings({ project: PROJECT, repo: REPO })).jobEnvironment).toEqual(['CARGO_HOME= /opt/rust/cargo', 'WGPU_BACKEND=vulkan']);
    const audit = await app.inject({ method: 'GET', url: '/api/audit', headers: { cookie } });
    expect(audit.json().entries[0]).toMatchObject({ action: 'settings.repo', target: `${PROJECT}/${REPO}`, detail: { jobEnvironment: ['CARGO_HOME= /opt/rust/cargo', 'WGPU_BACKEND=vulkan'] } });

    expect((await change([])).json().projects[0].repos[0].jobEnvironment).toEqual([]);
  });

  it('refuses a name the factory sets, or what is not a list of lines, changing nothing', async () => {
    await post('/api/auth/confirm', { password: PASSWORD });
    await change(['WGPU_BACKEND=vulkan']);

    const refused = await change(['PATH=/opt/rust/bin', 'nonsense']);
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toMatch(/^PATH cannot be set for a job: .* "nonsense" is not NAME=value\.$/);
    expect((await change('CARGO_HOME=/x')).json()).toEqual({ error: 'The environment must be a list of NAME=value lines.' });
    expect((await settings.jobSettings({ project: PROJECT, repo: REPO })).jobEnvironment).toEqual(['WGPU_BACKEND=vulkan']);
  });
});
