// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { RetentionApplied, RetentionView } from '@sigil-factory/shared';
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
import { auditLog, webhookDeliveries } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';

const PASSWORD = 'correct horse battery';
const DAY = 86_400_000;
const FOREVER = { transcripts: null, jobs: null, webhooks: null, audit: null };
const NOTHING = { transcripts: 0, jobs: 0, webhooks: 0, audit: 0, workspaces: 0 };

describe('retention API', () => {
  let handle: DbHandle;
  let accounts: Accounts;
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
  const get = (url: string, as = 'ana') => app.inject({ method: 'GET', url, headers: { cookie: cookies[as]! } });
  const post = (url: string, payload: object = {}, as = 'ana') => app.inject({ method: 'POST', url, payload, headers: { cookie: cookies[as]!, [CSRF_HEADER]: '1' } });
  const confirm = (as = 'ana') => post('/api/auth/confirm', { password: PASSWORD }, as);
  const audited = async (action: string) => (await handle.db.select().from(auditLog)).filter((row) => row.action === action);

  /** A job that finished `daysAgo` days ago with a two-message transcript. */
  const finishedJob = async (daysAgo: number) => {
    const then = new JobRepository(handle.db, () => Date.now() - daysAgo * DAY);
    const job = await then.create({ project: 'Contoso Labs', workItemId: 42, repo: 'Contoso Web', stage: 'plan', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: 1 });
    await then.claimNext();
    await then.appendEvent(job.id, 'assistant', { text: 'one' });
    await then.appendEvent(job.id, 'result', { subtype: 'success' });
    return then.finish(job.id, { status: 'succeeded', costUsd: 2 });
  };

  beforeEach(async () => {
    handle = await openTestDatabase();
    const masterKey = generateKey();
    accounts = new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST);
    settings = new SettingsRepository(handle.db);
    cookies = {};
    // No factory is given: the retention policy must work while the factory is not running.
    app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: new CredentialStore(handle.db, masterKey), accounts });
    await signIn('ana', 'admin');
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  it('is closed to anyone who is not signed in', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/retention' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/retention/preview' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/retention/apply', headers: { [CSRF_HEADER]: '1' } })).statusCode).toBe(401);
  });

  it('keeps everything forever until someone sets a period', async () => {
    const response = await get('/api/retention');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ periods: FOREVER, minimumDays: { transcripts: 7, jobs: 30, webhooks: 7, audit: 90 }, notes: [], lastRun: null });
    expect((await get('/api/retention/preview')).json()).toEqual({ wouldRemove: NOTHING, auditHeldBack: 0, heldByHolds: 0 });
  });

  describe('setting a period', () => {
    it('asks for the password again, and changes nothing until it is given', async () => {
      const refused = await post('/api/retention', { kind: 'transcripts', days: 30 });
      expect(refused.statusCode).toBe(403);
      expect(refused.json()).toEqual({ error: 'Give your password again to make this change.', code: 'confirm-password' });
      expect(await settings.getRetentionPeriods()).toEqual(FOREVER);
      expect(await audited('settings.retention')).toEqual([]);
    });

    it('stores the period and records the old and the new value under the name of who changed it', async () => {
      await confirm();
      const set = await post('/api/retention', { kind: 'transcripts', days: 30 });
      expect(set.statusCode).toBe(200);
      expect((set.json() as RetentionView).periods).toEqual({ ...FOREVER, transcripts: 30 });

      await post('/api/retention', { kind: 'transcripts', days: 60 });
      const cleared = await post('/api/retention', { kind: 'transcripts', days: null });
      expect((cleared.json() as RetentionView).periods).toEqual(FOREVER);

      expect((await audited('settings.retention')).map((row) => [row.actor, row.target, row.detail])).toEqual([
        ['ana', 'transcripts', { from: 'forever', to: '30 days' }],
        ['ana', 'transcripts', { from: '30 days', to: '60 days' }],
        ['ana', 'transcripts', { from: '60 days', to: 'forever' }],
      ]);
    });

    it('refuses a period below the minimum, and changes nothing', async () => {
      await confirm();
      const refused = await post('/api/retention', { kind: 'audit', days: 7 });
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toEqual({ error: 'The period for the audit log is a whole number of days, at least 90, or forever. Nothing was changed.' });
      expect(await settings.getRetentionPeriods()).toEqual(FOREVER);
      expect(await audited('settings.retention')).toEqual([]);
    });

    it('says what a job period shorter than the transcript period means', async () => {
      await confirm();
      await post('/api/retention', { kind: 'transcripts', days: 365 });
      const view = (await post('/api/retention', { kind: 'jobs', days: 120 })).json() as RetentionView;
      expect(view.notes).toEqual(["A job's transcript is removed with its record, so transcripts are removed after 120 days too, not after 365 days."]);
    });

    it('is for administrators only, though anyone signed in can see the policy', async () => {
      await signIn('olga', 'operator');
      await signIn('vik', 'viewer');
      for (const who of ['olga', 'vik']) {
        await confirm(who);
        expect((await get('/api/retention', who)).statusCode).toBe(200);
        expect((await get('/api/retention/preview', who)).statusCode).toBe(200);
        expect((await post('/api/retention', { kind: 'transcripts', days: 30 }, who)).statusCode).toBe(403);
        expect((await post('/api/retention/apply', {}, who)).statusCode).toBe(403);
      }
      expect(await settings.getRetentionPeriods()).toEqual(FOREVER);
    });
  });

  describe('applying the policy', () => {
    beforeEach(async () => {
      await settings.setRetentionPeriod('transcripts', 7);
      await settings.setRetentionPeriod('webhooks', 7);
      await handle.db.insert(webhookDeliveries).values({ eventType: 'workitem.updated', resource: '42', result: 'accepted', payload: null, receivedAt: Date.now() - 8 * DAY });
    });

    it('reports what would be removed without removing it', async () => {
      const job = await finishedJob(8);
      await finishedJob(1);

      expect((await get('/api/retention/preview')).json()).toEqual({ wouldRemove: { ...NOTHING, transcripts: 1, webhooks: 1 }, auditHeldBack: 0, heldByHolds: 0 });
      expect(await new JobRepository(handle.db).listEvents(job.id)).toHaveLength(2);
      expect(await handle.db.select().from(webhookDeliveries)).toHaveLength(1);
    });

    it('asks for the password again, and removes nothing until it is given', async () => {
      const job = await finishedJob(8);

      const refused = await post('/api/retention/apply');
      expect(refused.statusCode).toBe(403);
      expect(refused.json().code).toBe('confirm-password');
      expect(await new JobRepository(handle.db).listEvents(job.id)).toHaveLength(2);
      expect(await audited('retention.apply')).toEqual([]);
    });

    it('removes what is past its period, answers with the counts, and records the run under the name of who asked', async () => {
      const old = await finishedJob(8);
      const recent = await finishedJob(1);
      await confirm();

      const response = await post('/api/retention/apply');
      expect(response.statusCode).toBe(200);
      const applied = response.json() as RetentionApplied;
      expect(applied.removed).toEqual({ ...NOTHING, transcripts: 1, webhooks: 1 });
      expect(applied.retention.lastRun?.removed).toEqual(applied.removed);
      expect(applied.retention.periods).toEqual({ ...FOREVER, transcripts: 7, webhooks: 7 });

      expect((await audited('retention.apply')).map((row) => [row.actor, row.detail])).toEqual([['ana', { ...NOTHING, transcripts: 1, webhooks: 1 }]]);
      expect((await get('/api/retention')).json().lastRun.removed).toEqual(applied.removed);
      expect((await get('/api/retention/preview')).json()).toEqual({ wouldRemove: NOTHING, auditHeldBack: 0, heldByHolds: 0 });

      // The job is still there with its cost; its page is told when the transcript went.
      const detail = (await get(`/api/jobs/${old.id}`)).json();
      expect(detail).toMatchObject({ status: 'succeeded', costUsd: 2 });
      expect(detail.transcriptRemovedAt).toBeGreaterThan(Date.now() - 60_000);
      expect((await get(`/api/jobs/${old.id}/events`)).json()).toEqual({ events: [] });
      expect(JSON.parse((await get(`/api/jobs/${old.id}/export`)).body)).toMatchObject({ events: [], transcriptRemovedAt: new Date(detail.transcriptRemovedAt).toISOString() });
      expect((await get(`/api/jobs/${recent.id}`)).json().transcriptRemovedAt).toBeNull();
      expect((await get(`/api/jobs/${recent.id}/events`)).json().events).toHaveLength(2);
    });

    it('leaves the work item screens and analytics without a trace of a removed job, and says why an old link to it finds nothing', async () => {
      await settings.setRetentionPeriod('jobs', 30);
      const gone = await finishedJob(31);
      const kept = await finishedJob(1);
      await confirm();

      expect(((await post('/api/retention/apply')).json() as RetentionApplied).removed).toMatchObject({ jobs: 1, transcripts: 0 });

      expect((await get('/api/jobs')).json()).toMatchObject({ total: 1, jobs: [{ id: kept.id }] });
      expect((await get('/api/work-items')).json().items).toMatchObject([{ workItemId: 42, jobs: 1, costUsd: 2, latest: { id: kept.id } }]);
      expect((await get('/api/work-items/Contoso%20Labs/42')).json().jobs.map((job: { id: string }) => job.id)).toEqual([kept.id]);
      expect((await get('/api/analytics?days=90')).json().totals).toMatchObject({ jobs: 1, costUsd: 2 });

      const missing = await get(`/api/jobs/${gone.id}`);
      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toEqual({ error: 'There is no such job. If it finished long ago, its record may have been removed under the retention policy.' });
    });

    it('answers with nothing removed, and records nothing, when no record is old enough', async () => {
      await handle.db.delete(webhookDeliveries);
      await confirm();

      expect(((await post('/api/retention/apply')).json() as RetentionApplied).removed).toEqual(NOTHING);
      expect(await audited('retention.apply')).toEqual([]);
    });
  });
});
