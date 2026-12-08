// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { SettingsView } from '@sigil-factory/shared';
import { and, eq } from 'drizzle-orm';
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
import { settingOverrides, settings as settingsTable } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';

/**
 * Reviews post findings from (`reviewPostSeverity`, story 731) through the dashboard API: the
 * rows it is stored in at each level, what a job of a repo is handed, and the audit log. The
 * cases every simple setting shares are in `simple-settings.integration.test.ts`.
 */

const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const PASSWORD = 'correct horse battery';

describe('the lowest severity a review posts, through the dashboard API', () => {
  let handle: DbHandle;
  let settings: SettingsRepository;
  let app: FastifyInstance;
  let cookie: string;

  const change = (overrides: object, level: object = {}) => app.inject({ method: 'POST', url: '/api/settings/overrides', payload: { ...level, overrides }, headers: { cookie, [CSRF_HEADER]: '1' } });
  const stored = async (repo: string | null) =>
    repo === null
      ? (await handle.db.select().from(settingsTable).where(eq(settingsTable.key, 'review-post-severity'))).map((row) => row.value)
      : (await handle.db.select().from(settingOverrides).where(and(eq(settingOverrides.project, PROJECT), eq(settingOverrides.repo, repo), eq(settingOverrides.key, 'review-post-severity')))).map((row) => row.value);

  beforeEach(async () => {
    handle = await openTestDatabase();
    const masterKey = generateKey();
    const accounts = new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST);
    settings = new SettingsRepository(handle.db);
    await settings.addRepo(PROJECT, REPO);
    app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: new CredentialStore(handle.db, masterKey), accounts });
    const { totpSecret } = await accounts.create('ana', PASSWORD, 'admin');
    const signedIn = await app.inject({ method: 'POST', url: '/api/auth/sign-in', payload: { username: 'ana', password: PASSWORD, code: totpCode(totpSecret, totpStep(Date.now())) }, headers: { [CSRF_HEADER]: '1' } });
    cookie = String(signedIn.headers['set-cookie']).split(';')[0]!;
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  it('is High with nothing stored, and a job of the repo is handed High', async () => {
    expect(await stored(null)).toEqual([]);
    expect((await settings.jobSettings({ project: PROJECT, repo: REPO })).values.reviewPostSeverity).toBe('high');
    const shown = (await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie } })).json() as SettingsView;
    expect(shown.factory.reviewPostSeverity).toBe('high');
  });

  it('is stored under review-post-severity at each level, handed to a job of the repo, and recorded in the audit log', async () => {
    expect((await change({ reviewPostSeverity: 'medium' })).statusCode).toBe(200);
    expect(await stored(null)).toEqual(['medium']);
    expect((await settings.jobSettings({ project: PROJECT, repo: REPO })).values.reviewPostSeverity).toBe('medium');

    expect((await change({ reviewPostSeverity: 'low' }, { project: PROJECT, repo: REPO })).statusCode).toBe(200);
    expect(await stored(REPO)).toEqual(['low']);
    expect((await settings.jobSettings({ project: PROJECT, repo: REPO })).values.reviewPostSeverity).toBe('low');

    const entries = (await app.inject({ method: 'GET', url: '/api/audit', headers: { cookie } })).json().entries as { action: string; target: string; detail: unknown }[];
    expect(entries[0]).toMatchObject({ action: 'settings.overrides', target: `${PROJECT}/${REPO}`, detail: { reviewPostSeverity: 'low' } });
    expect(entries[1]).toMatchObject({ action: 'settings.review-post-severity', target: 'reviews post findings from medium', detail: { from: 'medium' } });

    expect((await change({ reviewPostSeverity: 'inherit' }, { project: PROJECT, repo: REPO })).statusCode).toBe(200);
    expect(await stored(REPO)).toEqual([]);
    expect((await settings.jobSettings({ project: PROJECT, repo: REPO })).values.reviewPostSeverity).toBe('medium');
  });

  it('refuses a severity it does not know, storing nothing', async () => {
    const refused = await change({ reviewPostSeverity: 'critical' });
    expect(refused.statusCode).toBe(400);
    expect(await stored(null)).toEqual([]);
  });
});
