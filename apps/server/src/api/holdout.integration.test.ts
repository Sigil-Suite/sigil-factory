// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { JobDetailView, RecordExport, SettingsView } from '@sigil-factory/shared';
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
import { JobRepository } from '../db/jobs.js';
import { auditLog } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';

const PASSWORD = 'correct horse battery';
const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const SECRET = 'assert refund(order_9931) == 41.17';
/** The service's folders on a Linux install, which a holdout folder is checked against. */
const FOLDERS = { platform: 'linux' as const, service: { dataDir: '/var/lib/sigil-factory', workDir: '/var/lib/sigil-factory-work', masterKeyFile: '/etc/sigil-factory/master.key', credentialsDirectory: null } };

describe("a repo's holdout suite, through the dashboard's API", () => {
  let handle: DbHandle;
  let accounts: Accounts;
  let jobs: JobRepository;
  let settings: SettingsRepository;
  let app: FastifyInstance;
  let cookies: Record<string, string>;

  const signIn = async (username: string, role: 'admin' | 'operator' | 'viewer') => {
    const { totpSecret } = await accounts.create(username, PASSWORD, role);
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-in',
      payload: { username, password: PASSWORD, code: totpCode(totpSecret, totpStep(Date.now())) },
      headers: { [CSRF_HEADER]: '1' },
    });
    cookies[username] = String(response.headers['set-cookie']).split(';')[0]!;
  };
  const get = (url: string, as: string) => app.inject({ method: 'GET', url, headers: { cookie: cookies[as]! } });
  const post = (url: string, payload: object, as = 'ada') => app.inject({ method: 'POST', url, payload, headers: { cookie: cookies[as]!, [CSRF_HEADER]: '1' } });
  const confirm = (as = 'ada') => post('/api/auth/confirm', { password: PASSWORD }, as);
  const repoView = (view: SettingsView) => view.projects[0]!.repos[0]!;

  /** A job whose change failed its holdout suite, as the worker records it. */
  const failedHoldout = async () => {
    const job = await jobs.create({ project: PROJECT, workItemId: 42, workItemTitle: 'Add refunds', repo: REPO, stage: 'implement', triggeredBy: 'ana@example.com', triggerTag: 'factory:implement', triggeredAt: Date.now() });
    await jobs.claimNext();
    await jobs.appendEvent(job.id, 'init', { model: 'claude-opus-5-5' });
    return jobs.finish(job.id, { status: 'failed', error: 'The holdout suite failed: a holdout command exited with code 1.', holdoutOutput: `$ pytest\n${SECRET}\n(exited with code 1)` });
  };

  beforeEach(async () => {
    handle = await openTestDatabase();
    const masterKey = generateKey();
    accounts = new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST);
    jobs = new JobRepository(handle.db);
    settings = new SettingsRepository(handle.db);
    await settings.addRepo(PROJECT, REPO);
    cookies = {};
    app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: new CredentialStore(handle.db, masterKey), accounts, folders: FOLDERS });
    await signIn('ada', 'admin');
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  describe('its settings', () => {
    it('asks for the password again before the holdout commands or the folder change', async () => {
      for (const change of [{ holdoutCommands: ['pytest'] }, { holdoutFolder: '/srv/holdout/sandbox' }, { holdoutFolder: null }]) {
        const refused = await post('/api/settings/repos', { project: PROJECT, repo: REPO, ...change });
        expect(refused.statusCode, JSON.stringify(change)).toBe(403);
      }
      expect(await settings.getHoldout(PROJECT, REPO)).toEqual({ commands: [], folder: null });
    });

    it('stores the commands and the folder, tidied, shows them with the repo and records the change', async () => {
      await confirm();

      await post('/api/settings/repos', { project: PROJECT, repo: REPO, holdoutCommands: [' pytest "$SIGIL_HOLDOUT_DIR" ', ''] });
      const saved = await post('/api/settings/repos', { project: PROJECT, repo: REPO, holdoutFolder: ' /srv/holdout//sandbox/ ' });

      expect(saved.statusCode).toBe(200);
      expect(repoView(saved.json())).toMatchObject({ holdoutCommands: ['pytest "$SIGIL_HOLDOUT_DIR"'], holdoutFolder: '/srv/holdout/sandbox' });
      expect(await settings.jobSettings({ project: PROJECT, repo: REPO })).toMatchObject({ holdoutCommands: ['pytest "$SIGIL_HOLDOUT_DIR"'], holdoutFolder: '/srv/holdout/sandbox', holdoutFolders: ['/srv/holdout/sandbox'] });
      const entries = (await handle.db.select().from(auditLog)).filter((row) => row.action === 'settings.repo');
      expect(entries.map((row) => row.detail)).toEqual([expect.objectContaining({ holdoutCommands: [' pytest "$SIGIL_HOLDOUT_DIR" ', ''] }), expect.objectContaining({ holdoutFolder: '/srv/holdout/sandbox' })]);

      const cleared = await post('/api/settings/repos', { project: PROJECT, repo: REPO, holdoutCommands: [], holdoutFolder: '' });
      expect(repoView(cleared.json())).toMatchObject({ holdoutCommands: [], holdoutFolder: null });
    });

    it("refuses a folder the agent could not be kept out of on this host, and changes nothing", async () => {
      await confirm();

      for (const [folder, said] of [
        ['srv/holdout', 'is not an absolute path'],
        ['/var/lib/sigil-factory-work/holdout', "is inside the factory's work folder"],
        ['/var/lib/sigil-factory', "is the factory's data folder"],
        ['/etc/sigil-factory', 'holds the master key'],
      ] as const) {
        const refused = await post('/api/settings/repos', { project: PROJECT, repo: REPO, holdoutFolder: folder });
        expect(refused.statusCode, folder).toBe(400);
        expect(refused.json().error, folder).toContain(said);
      }
      expect(await settings.getHoldout(PROJECT, REPO)).toEqual({ commands: [], folder: null });
    });

    it('keeps every repo’s holdout folder from every job, each once', async () => {
      await settings.addRepo(PROJECT, 'Other');
      await settings.addRepo('Elsewhere', 'Third');
      await settings.setHoldoutFolder(PROJECT, REPO, '/srv/holdout/shared');
      await settings.setHoldoutFolder(PROJECT, 'Other', '/srv/holdout/other');
      await settings.setHoldoutFolder('Elsewhere', 'Third', '/srv/holdout/shared');

      expect(await settings.jobSettings({ project: 'Elsewhere', repo: 'Nowhere' })).toMatchObject({ holdoutCommands: [], holdoutFolder: null, holdoutFolders: ['/srv/holdout/other', '/srv/holdout/shared'] });
      await expect(settings.setHoldoutCommands(PROJECT, 'Nowhere', ['x'])).rejects.toThrow(/Nowhere/);
    });
  });

  describe("a failed holdout's output", () => {
    it('is kept for operators and administrators, and refused to a viewer', async () => {
      const job = await failedHoldout();
      await signIn('olga', 'operator');
      await signIn('vic', 'viewer');

      for (const as of ['olga', 'ada']) {
        const response = await get(`/api/jobs/${job.id}/holdout`, as);
        expect(response.statusCode, as).toBe(200);
        expect(response.json()).toEqual({ output: `$ pytest\n${SECRET}\n(exited with code 1)` });
      }
      const refused = await get(`/api/jobs/${job.id}/holdout`, 'vic');
      expect(refused.statusCode).toBe(403);
      expect(refused.json().error).toContain('Your account can only view.');
      expect(refused.body).not.toContain('41.17');
    });

    it('is not in the job as anyone reads it, its download or the record of the change: only that it is kept', async () => {
      const job = await failedHoldout();
      await signIn('vic', 'viewer');

      const detail = await get(`/api/jobs/${job.id}`, 'vic');
      expect(detail.json<JobDetailView>()).toMatchObject({ holdoutOutputKept: true, error: 'The holdout suite failed: a holdout command exited with code 1.' });
      for (const url of [`/api/jobs/${job.id}`, '/api/jobs', `/api/jobs/${job.id}/export`, `/api/jobs/${job.id}/events`]) {
        expect((await get(url, 'ada')).body, url).not.toContain('41.17');
      }
      const record = await post('/api/records/export', { project: PROJECT, workItemId: 42 });
      expect(record.statusCode).toBe(200);
      expect(record.json<RecordExport>().content).not.toContain('41.17');
    });

    it('is not there for a job that kept none, nor for a job that is not', async () => {
      const job = await jobs.create({ project: PROJECT, workItemId: 43, repo: REPO, stage: 'plan', triggeredBy: 'ana@example.com', triggerTag: 'factory:plan', triggeredAt: Date.now() });

      expect((await get(`/api/jobs/${job.id}`, 'ada')).json<JobDetailView>().holdoutOutputKept).toBe(false);
      const none = await get(`/api/jobs/${job.id}/holdout`, 'ada');
      expect(none.statusCode).toBe(404);
      expect(none.json().error).toMatch(/^This job keeps no holdout output/);
      expect((await get('/api/jobs/unknown/holdout', 'ada')).statusCode).toBe(404);
    });
  });
});
