// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { localTimeZone, ROLE_REFUSALS, type AnalyticsView, type HealthView, type Overview, type SettingsView } from '@sigil-factory/shared';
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
import { JobRepository, type NewJob } from '../db/jobs.js';
import { auditLog } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';

const PASSWORD = 'correct horse battery';
/** 10:00 in New York on 24 November 2026: 15:00 UTC. */
const NOW = Date.parse('2026-11-24T15:00:00Z');
/** 23:30 in New York on the 23rd, which is already the 24th in UTC. */
const LATE_ON_THE_23RD = Date.parse('2026-11-24T04:30:00Z');
/** 01:00 in New York on the 24th. */
const EARLY_ON_THE_24TH = Date.parse('2026-11-24T06:00:00Z');

describe("the factory's time zone", () => {
  let handle: DbHandle;
  let accounts: Accounts;
  let settings: SettingsRepository;
  let app: FastifyInstance;
  let cookies: Record<string, string>;
  /** The time the jobs repository stamps a job with. */
  let clock: number;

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
  const get = async <T>(url: string, as = 'ana') => (await app.inject({ method: 'GET', url, headers: { cookie: cookies[as]! } })).json() as T;
  const post = (url: string, payload: object, as = 'ana') => app.inject({ method: 'POST', url, payload, headers: { cookie: cookies[as]!, [CSRF_HEADER]: '1' } });
  const setZone = (timeZone: unknown, as = 'ana') => post('/api/settings/time-zone', { timeZone }, as);
  const audited = async () => (await handle.db.select().from(auditLog)).filter((row) => row.action === 'settings.time-zone').map((row) => [row.actor, row.target, row.detail]);

  /** A job that was created and finished at `at`, at a cost. */
  const finished = async (at: number, status: 'succeeded' | 'failed', costUsd: number, workItemId: number) => {
    clock = at;
    const jobs = new JobRepository(handle.db, () => clock);
    const job: NewJob = { project: 'Contoso Labs', workItemId, workItemTitle: 'Export', repo: 'Contoso Web', stage: 'plan', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: at };
    const created = await jobs.create(job);
    await jobs.finish(created.id, { status, costUsd, ...(status === 'failed' ? { error: 'x' } : {}) });
  };

  beforeEach(async () => {
    handle = await openTestDatabase();
    const masterKey = generateKey();
    accounts = new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST);
    settings = new SettingsRepository(handle.db);
    cookies = {};
    clock = NOW;
    app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: new CredentialStore(handle.db, masterKey), accounts, now: () => NOW });
    await signIn('ana', 'admin');
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  describe('the setting', () => {
    it("is unset until an administrator sets it, with the server's own zone as a hint", async () => {
      const view = await get<SettingsView>('/api/settings');

      expect(view.timeZone).toBeNull();
      expect(view.serverTimeZone).toBe(localTimeZone());
      expect(await get<Overview>('/api/overview')).toMatchObject({ timeZone: 'UTC', timeZoneSet: false });
    });

    it('is stored with the case of its IANA name, read back, and recorded in the audit log once for each change', async () => {
      const response = await setZone('america/new_york');

      expect(response.statusCode).toBe(200);
      expect((response.json() as SettingsView).timeZone).toBe('America/New_York');
      expect((await get<SettingsView>('/api/settings')).timeZone).toBe('America/New_York');
      expect(await settings.getTimeZone()).toBe('America/New_York');
      expect(await get<Overview>('/api/overview')).toMatchObject({ timeZone: 'America/New_York', timeZoneSet: true });

      // The same zone again changes nothing, so nothing is recorded.
      expect((await setZone('America/New_York')).statusCode).toBe(200);
      await setZone('Europe/Paris');
      expect(await audited()).toEqual([
        ['ana', 'America/New_York', { from: null, to: 'America/New_York' }],
        ['ana', 'Europe/Paris', { from: 'America/New_York', to: 'Europe/Paris' }],
      ]);
    });

    it('refuses a name that is not a zone with a clear message, and keeps the one there was', async () => {
      await setZone('Asia/Tokyo');

      const refused = await setZone('Mars/Olympus_Mons');
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toEqual({ error: '"Mars/Olympus_Mons" is not a time zone this server knows. Give an IANA time zone name such as America/New_York or Europe/Paris, or UTC. Nothing was changed.' });
      expect((await setZone(null)).statusCode).toBe(400);
      expect(await settings.getTimeZone()).toBe('Asia/Tokyo');
      expect(await audited()).toHaveLength(1);
    });

    it('is refused to a viewer and an operator, who may read it', async () => {
      await signIn('vera', 'viewer');
      await signIn('otto', 'operator');
      await setZone('Asia/Tokyo');

      for (const who of ['vera', 'otto']) {
        const refused = await setZone('Europe/Paris', who);
        expect(refused.statusCode, who).toBe(403);
        expect(refused.json()).toEqual({ error: ROLE_REFUSALS.admin });
        expect((await get<SettingsView>('/api/settings', who)).timeZone).toBe('Asia/Tokyo');
      }
      expect(await settings.getTimeZone()).toBe('Asia/Tokyo');
      expect(await audited()).toEqual([['ana', 'Asia/Tokyo', { from: null, to: 'Asia/Tokyo' }]]);
    });

    it('reads a stored name this server no longer knows as none, so days are counted in UTC', async () => {
      await settings.setTimeZone('Atlantis/Capital');

      expect((await get<SettingsView>('/api/settings')).timeZone).toBeNull();
      expect(await settings.dayZone()).toBe('UTC');
      expect(await get<Overview>('/api/overview')).toMatchObject({ timeZone: 'UTC', timeZoneSet: false });
    });
  });

  describe('the days it counts', () => {
    beforeEach(async () => {
      await finished(LATE_ON_THE_23RD, 'succeeded', 2, 1);
      await finished(EARLY_ON_THE_24TH, 'failed', 3, 2);
    });

    it("counts today in UTC until a zone is set, and in the zone's own day once it is", async () => {
      expect(await get<Overview>('/api/overview')).toMatchObject({ succeededToday: 1, failedToday: 1, spendTodayUsd: 5, timeZone: 'UTC' });
      expect(await get<HealthView>('/api/health')).toMatchObject({ spendTodayUsd: 5, timeZone: 'UTC' });

      await setZone('America/New_York');

      // The job that finished at 23:30 in New York was yesterday's there.
      expect(await get<Overview>('/api/overview')).toMatchObject({ succeededToday: 0, failedToday: 1, spendTodayUsd: 3, timeZone: 'America/New_York' });
      expect(await get<HealthView>('/api/health')).toMatchObject({ spendTodayUsd: 3, timeZone: 'America/New_York' });
    });

    it("puts each job in Analytics in the day of the factory's time zone it finished in", async () => {
      await setZone('America/New_York');

      const analytics = await get<AnalyticsView>('/api/analytics?days=2');
      expect(analytics.timeZone).toBe('America/New_York');
      expect(analytics.byDay).toEqual([
        { day: '2026-11-23', jobs: 1, costUsd: 2, referenceSuiteCostUsd: 0 },
        { day: '2026-11-24', jobs: 1, costUsd: 3, referenceSuiteCostUsd: 0 },
      ]);
      expect(analytics.totals).toMatchObject({ jobs: 2, succeeded: 1, failed: 1, costUsd: 5 });
      // One day is today alone, which began at midnight in New York.
      expect((await get<AnalyticsView>('/api/analytics?days=1')).totals).toMatchObject({ jobs: 1, costUsd: 3 });
    });

    it("exports the jobs created on a day of the factory's time zone", async () => {
      await setZone('America/New_York');

      const exported = await app.inject({ method: 'GET', url: '/api/jobs/export?format=json&from=2026-11-24&to=2026-11-24', headers: { cookie: cookies.ana! } });
      expect((exported.json() as { workItemId: number }[]).map((job) => job.workItemId)).toEqual([2]);
    });
  });
});
