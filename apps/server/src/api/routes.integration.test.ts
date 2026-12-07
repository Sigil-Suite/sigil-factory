// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { builtInDefaults, KNOWN_MODELS, localTimeZone } from '@sigil-factory/shared';
import type { FeatureRunView } from '@sigil-factory/shared';
import { eq } from 'drizzle-orm';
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
import { jobs as jobsTable, repos } from '../db/schema.js';
import { OperationalState } from '../db/operational-state.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { DEFAULT_TIMINGS, type Factory, type FactoryStart } from '../factory.js';
import { createLogger } from '../logger.js';
import { FeatureRunRepository } from '../db/feature-runs.js';
import { JobActions } from '../orchestrator/actions.js';
import { StartError } from '../orchestrator/intake.js';
import { FakeWorkItemGateway } from '../orchestrator/fakes.js';
import { PlanTypes } from '../orchestrator/plan-types.js';
import { ReferenceRuns } from '../reference/store.js';

const PROJECT = 'Contoso Labs';
const PASSWORD = 'correct horse battery';
const logger = createLogger('silent');

describe('dashboard API', () => {
  /** A host of 8 CPUs and 16 GB in a cgroup of 4 CPUs and 6 GB. */
  const MACHINE = { hostCpus: 8, hostMemoryBytes: 16 * 2 ** 30, cpuMax: '400000 100000', memoryMax: String(6 * 2 ** 30) };
  /** By the starting assumptions, 4 CPUs less 1 holds 6 jobs of half a CPU, and 6 GB less 1 holds 5 jobs of 1 GB. */
  const CAPACITY = {
    cpus: 4,
    memoryMb: 6144,
    hostCpus: 8,
    hostMemoryMb: 16_384,
    cgroupCpus: 4,
    cgroupMemoryMb: 6144,
    perJob: { cpus: 0.5, memoryMb: 1024 },
    basis: { kind: 'assumed' },
    reserved: { cpus: 1, memoryMb: 1024 },
    recommended: 5,
    tooSmall: false,
  };
  let handle: DbHandle;
  let jobs: JobRepository;
  let settings: SettingsRepository;
  let gateway: FakeWorkItemGateway;
  let app: FastifyInstance;
  let cookie: string;
  let cancelled: string[];
  let refreshes: number;
  let removedCaches: { project: string; repo: string }[];
  /** How many times the worker was asked to look at the queue. */
  let pumps: number;

  const newJob = (overrides: Partial<NewJob> = {}): NewJob => ({
    project: PROJECT,
    workItemId: 42,
    workItemTitle: 'Add DVH export',
    repo: 'Contoso Web',
    stage: 'plan',
    triggeredBy: 'owner@example.com',
    triggerTag: 'factory:plan',
    triggeredAt: Date.now(),
    ...overrides,
  });

  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } });
  const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, payload, headers: { cookie, [CSRF_HEADER]: '1' } });

  async function start(factoryStarted = true): Promise<void> {
    const masterKey = generateKey();
    const accounts = new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST);
    const secret = (await accounts.create('ana', PASSWORD)).totpSecret;
    const credentials = new CredentialStore(handle.db, masterKey);
    await credentials.set('azure-devops-pat', 'ado-pat-0123456789abcdef-WXYZ');

    const worker = {
      busyCount: 1,
      pump: async () => {
        pumps += 1;
        return 0;
      },
      cancel: (id: string) => {
        cancelled.push(id);
        return true;
      },
    };
    const factory = {
      poller: { lastResult: { projects: 1, seen: 0, queued: 0, refused: 0, errors: 0, finishedAt: 5_000 } },
      worker,
      discovery: {
        lastResult: { projects: 1, repos: 2, errors: 0, renamed: 0, notes: ['The repo "A" in "B" is called "C" in Azure DevOps now. It is renamed at the first refresh after its running job finishes.'], finishedAt: 4_000 },
        refresh: async () => {
          refreshes += 1;
          await settings.addRepo(PROJECT, 'Added Later');
          return { projects: 1, repos: 3, errors: 0, renamed: 0, notes: [], finishedAt: 6_000 };
        },
      },
      actions: new JobActions(jobs, gateway, worker, logger),
      intake: {
        startStage: async (project: string, workItemId: number, stage: string, actor: string) => {
          if (workItemId === 99) {
            throw new StartError('The factory is already working on this work item. Wait for that job to finish, or cancel it.', 'conflict');
          }
          return jobs.create(newJob({ project, workItemId, stage: stage as NewJob['stage'], triggeredBy: `${actor} (dashboard)` }));
        },
      },
      organizationUrl: 'https://dev.azure.com/example',
      timings: DEFAULT_TIMINGS,
      // As the running factory reads it: the Jobs at once setting.
      jobsAtOnce: () => settings.jobsAtOnce(),
      warmCaches: {
        remove: async (target: { project: string; repo: string }) => {
          removedCaches.push(target);
          return { keys: ['a'.repeat(64)], requeued: true };
        },
      },
      // Where each project's plans go, read from the fake's process types by the project's own settings.
      // Scrum's Bug, as Azure DevOps gives its States; any other type's cannot be read.
      workItemStates: {
        typeStates: async (_project: string, type: string) => {
          if (type !== 'Bug') {
            throw new Error(`The States of ${type} could not be read`);
          }
          return [
            { name: 'New', category: 'Proposed' },
            { name: 'Approved', category: 'Proposed' },
            { name: 'Committed', category: 'InProgress' },
            { name: 'Done', category: 'Completed' },
            { name: 'Removed', category: 'Removed' },
          ];
        },
      },
      planTypes: new PlanTypes(gateway, { enabledProjects: () => [PROJECT], settingsFor: (project) => settings.effective({ project }), now: () => 7_000 }, logger),
      stop: async () => undefined,
    } as unknown as Factory;
    const state: FactoryStart = factoryStarted ? { started: true, factory } : { started: false, reason: 'no Azure DevOps credential is stored' };

    app = buildApp({ db: handle.db, logger, credentials, accounts, factory: state, machine: async () => MACHINE });
    const signIn = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-in',
      payload: { username: 'ana', password: PASSWORD, code: totpCode(secret, totpStep(Date.now())) },
      headers: { [CSRF_HEADER]: '1' },
    });
    cookie = String(signIn.headers['set-cookie']).split(';')[0]!;
    // Sensitive settings need the password again; these tests are about the settings themselves.
    await app.inject({ method: 'POST', url: '/api/auth/confirm', payload: { password: PASSWORD }, headers: { cookie, [CSRF_HEADER]: '1' } });
  }

  beforeEach(async () => {
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
    settings = new SettingsRepository(handle.db);
    gateway = new FakeWorkItemGateway();
    cancelled = [];
    refreshes = 0;
    removedCaches = [];
    pumps = 0;
    await start();
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  it('is closed to anyone who is not signed in', async () => {
    for (const url of ['/api/overview', '/api/jobs', '/api/health', '/api/settings', '/api/analytics']) {
      expect((await app.inject({ method: 'GET', url })).statusCode, url).toBe(401);
    }
    expect((await app.inject({ method: 'POST', url: '/api/settings/refresh', headers: { [CSRF_HEADER]: '1' } })).statusCode).toBe(401);
  });

  describe('jobs', () => {
    it('summarises today', async () => {
      const done = await jobs.create(newJob());
      await jobs.claimNext();
      await jobs.finish(done.id, { status: 'succeeded', costUsd: 1.5 });
      const failed = await jobs.create(newJob({ workItemId: 43 }));
      await jobs.claimNext();
      await jobs.finish(failed.id, { status: 'failed', error: 'x', costUsd: 0.25 });
      await jobs.create(newJob({ workItemId: 44 }));
      await jobs.create(newJob({ workItemId: 45, stage: 'review' }));
      await jobs.create(newJob({ workItemId: 46 }));
      await jobs.claimNext();
      // A review whose agent has answered, waiting for its pull request's pipeline run: running, and counted as waiting.
      const review = (await jobs.claimNext())!;
      const waitingFor = { kind: 'pipeline' as const, run: '20261206.3', until: Date.now() + 45 * 60_000 };
      await jobs.startWaiting(review.id, waitingFor);

      expect((await get('/api/overview')).json()).toEqual({
        running: 2,
        waiting: 1,
        queued: 1,
        succeededToday: 1,
        failedToday: 1,
        spendTodayUsd: 1.75,
        referenceSuiteSpendTodayUsd: 0,
        concurrency: 2,
        paused: false,
        drain: null,
        factory: { running: true, reason: null },
        lastPollAt: 5_000,
        timeZone: 'UTC',
        timeZoneSet: false,
      });

      // The job's page and the list say what it waits for, from the record, and stop once the wait is over.
      const waiting = { for: 'pipeline', since: expect.any(Number), until: waitingFor.until, run: '20261206.3' };
      expect((await get(`/api/jobs/${review.id}`)).json()).toMatchObject({ status: 'running', waiting });
      const listed = (await get('/api/jobs')).json() as { jobs: { id: string; waiting: unknown }[] };
      expect(listed.jobs.filter((job) => job.waiting !== null)).toEqual([expect.objectContaining({ id: review.id, waiting })]);
      await jobs.stopWaiting(review.id);
      expect((await get(`/api/jobs/${review.id}`)).json()).toMatchObject({ status: 'running', waiting: null });
      expect((await get('/api/overview')).json()).toMatchObject({ running: 2, waiting: 0 });
    });

    it("names the Feature run a job is part of in the list and on its page, and gives the run's page by its Feature", async () => {
      const runs = new FeatureRunRepository(handle.db);
      const run = await runs.start({
        project: PROJECT,
        featureId: 70,
        featureTitle: 'Export',
        repo: 'Contoso Web',
        phase: 'refine',
        state: 'running',
        startedBy: 'owner@example.com',
        children: [
          { id: 71, type: 'User Story', kind: 'story', title: 'CSV', state: 'New', open: true, repo: 'Contoso Web', assignedTo: null },
          { id: 80, type: 'Bug', kind: 'bug', title: 'Crash', state: 'Approved', open: true, repo: null, assignedTo: null },
          { id: 81, type: 'Bug', kind: 'bug', title: 'Slow', state: 'Committed', open: true, repo: null, assignedTo: null },
          { id: 82, type: 'Issue', kind: 'bug', title: 'Odd', state: 'New', open: true, repo: null, assignedTo: null },
        ],
      });
      const own = await jobs.create(newJob({ workItemId: 70, workItemType: 'Feature', stage: 'refine', featureRunId: run.id }));
      await jobs.claimNext();
      await jobs.finish(own.id, { status: 'succeeded', costUsd: 1.25 });
      const story = await jobs.create(newJob({ workItemId: 71, stage: 'refine', featureRunId: run.id }));
      const alone = await jobs.create(newJob({ workItemId: 42 }));

      const listed = (await get('/api/jobs')).json() as { jobs: { id: string; featureRun: unknown }[] };
      const named = { id: run.id, featureId: 70, featureTitle: 'Export' };
      expect(Object.fromEntries(listed.jobs.map((job) => [job.id, job.featureRun]))).toEqual({ [own.id]: named, [story.id]: named, [alone.id]: null });
      expect((await get(`/api/jobs/${story.id}`)).json()).toMatchObject({ featureRun: named });

      const page = await get('/api/feature-runs/Contoso%20Labs/70');
      expect(page.statusCode).toBe(200);
      expect(page.json()).toMatchObject({
        id: run.id,
        phase: 'refine',
        state: 'running',
        featureUrl: 'https://dev.azure.com/example/Contoso%20Labs/_workitems/edit/70',
        totals: { jobs: 1, costUsd: 1.25 },
        stories: [{ id: 71, title: 'CSV', progress: 'not-started', jobs: [{ id: story.id }] }],
        featureJobs: [{ id: own.id }],
      });
      // The bugs go by their States' categories, read through the factory: Scrum's Approved is undecided and Committed is fixed; a type whose States could not be read is judged by Agile's.
      expect((page.json() as FeatureRunView).undecidedBugs.map((bug) => bug.id)).toEqual([80, 82]);
      expect((page.json() as FeatureRunView).bugs.map((bug) => [bug.id, bug.progress])).toEqual([[81, 'not-started']]);
      expect((await get('/api/feature-runs/Contoso%20Labs/71')).statusCode).toBe(404);
      expect((await get('/api/feature-runs/Contoso%20Labs/x')).statusCode).toBe(404);
    });

    it("keeps the reference suite's jobs apart: out of the list unless asked for, and their spend apart, today and in Analytics", async () => {
      const work = await jobs.create(newJob());
      await jobs.claimNext();
      await jobs.finish(work.id, { status: 'succeeded', costUsd: 1.5 });
      await new ReferenceRuns(handle.db).addItem({ runId: 'gywjx', project: PROJECT, repo: 'Reference', workItemId: 43, at: Date.now() });
      const suite = await jobs.create(newJob({ workItemId: 43 }));
      await jobs.claimNext();
      await jobs.finish(suite.id, { status: 'succeeded', costUsd: 0.75 });

      expect((await get('/api/overview')).json()).toMatchObject({ succeededToday: 1, spendTodayUsd: 1.5, referenceSuiteSpendTodayUsd: 0.75 });
      expect((await get('/api/jobs')).json()).toMatchObject({ jobs: [{ id: work.id, referenceRunId: null }], total: 1 });
      const shown = (await get('/api/jobs?suite=shown')).json() as { jobs: { id: string; referenceRunId: string | null }[]; total: number };
      expect(shown.total).toBe(2);
      expect(shown.jobs.find((job) => job.id === suite.id)?.referenceRunId).toBe('gywjx');
      const analytics = (await get('/api/analytics?days=1')).json() as { totals: { jobs: number; costUsd: number }; referenceSuite: unknown; byDay: { jobs: number; costUsd: number; referenceSuiteCostUsd: number }[]; quality: { workItems: number } };
      expect(analytics.totals).toMatchObject({ jobs: 1, costUsd: 1.5 });
      expect(analytics.referenceSuite).toEqual({ jobs: 1, costUsd: 0.75 });
      expect(analytics.byDay).toEqual([expect.objectContaining({ jobs: 1, costUsd: 1.5, referenceSuiteCostUsd: 0.75 })]);
      expect(analytics.quality.workItems).toBe(1);
    });

    it('exports job records for a range of days, and one job with its transcript', async () => {
      const job = await jobs.create(newJob({ workItemTitle: '=HYPERLINK("http://evil.example","Add, export")', workItemType: 'Bug' }));
      await jobs.claimNext();
      await jobs.appendEvent(job.id, 'assistant', { content: [{ type: 'text', text: 'Reading the service.' }] });
      await jobs.finish(job.id, { status: 'succeeded', costUsd: 1.5, numTurns: 3, peakMemoryMb: 812, cpuSeconds: 41.25 });
      const today = new Date().toISOString().slice(0, 10);

      const csv = await get(`/api/jobs/export?from=${today}&to=${today}`);
      expect(csv.headers['content-disposition']).toBe('attachment; filename="sigil-factory-jobs.csv"');
      const lines = csv.body.trimEnd().split('\r\n');
      expect(lines[0]!.startsWith('id,project,workItemId,workItemTitle,workItemType,repo,stage,status,')).toBe(true);
      expect(lines).toHaveLength(2);
      // The usage figures follow the duration, as in the JSON export.
      expect(lines[0]).toContain(',numTurns,durationMs,peakMemoryMb,cpuSeconds,attempts,');
      expect(lines[1]).toContain(',812,41.25,');
      // A title that a spreadsheet would run as a formula is made inert, and its comma and quotes are kept as text.
      expect(lines[1]).toContain(`${job.id},Contoso Labs,42,"'=HYPERLINK(""http://evil.example"",""Add, export"")",Bug,Contoso Web,plan,succeeded,`);
      expect((await get('/api/jobs/export?to=2020-01-01')).body.trimEnd().split('\r\n')).toHaveLength(1);
      expect(JSON.parse((await get('/api/jobs/export?format=json')).body)[0]).toMatchObject({ id: job.id, costUsd: 1.5, numTurns: 3 });

      const record = await get(`/api/jobs/${job.id}/export`);
      expect(record.headers['content-disposition']).toBe(`attachment; filename="sigil-factory-job-${job.id.slice(0, 8)}.json"`);
      expect(JSON.parse(record.body)).toMatchObject({ job: { id: job.id, status: 'succeeded' }, events: [{ seq: 1, type: 'assistant', payload: { content: [{ text: 'Reading the service.' }] } }] });
      expect((await get('/api/jobs/nope/export')).statusCode).toBe(404);
      expect((await get('/api/audit?q=export')).json().entries.map((entry: { action: string }) => entry.action)).toEqual(['export.job', 'export.jobs', 'export.jobs', 'export.jobs']);
    });

    it('starts a stage for several work items, reporting the ones that cannot start', async () => {
      const response = await post('/api/work-items/start-many', { project: PROJECT, workItemIds: [101, '102', 99, 101], stage: 'refine' });

      expect(response.statusCode).toBe(200);
      const { results } = response.json();
      expect(results.map((result: { workItemId: number; started: boolean }) => [result.workItemId, result.started])).toEqual([[101, true], [102, true], [99, false]]);
      expect(results[2].reason).toContain('already working on this work item');
      expect((await get('/api/jobs?stage=refine')).json().total).toBe(2);
      expect((await get('/api/audit')).json().entries[0]).toMatchObject({ action: 'job.start-many', target: PROJECT, detail: { stage: 'refine', started: 2, asked: 3 } });

      for (const body of [
        { project: PROJECT, workItemIds: [1], stage: 'implement' },
        { project: PROJECT, workItemIds: [], stage: 'plan' },
        { project: PROJECT, workItemIds: ['x'], stage: 'plan' },
        { project: PROJECT, workItemIds: Array.from({ length: 51 }, (_, index) => index + 1), stage: 'plan' },
        { workItemIds: [1], stage: 'plan' },
      ]) {
        expect((await post('/api/work-items/start-many', body)).statusCode, JSON.stringify(body).slice(0, 60)).toBe(400);
      }
    });

    it('lists work items with their latest job, and one item with its whole history', async () => {
      const first = await jobs.create(newJob({ workItemId: 42, stage: 'plan' }));
      await jobs.claimNext();
      await jobs.finish(first.id, { status: 'succeeded', costUsd: 1 });
      const second = await jobs.create(newJob({ workItemId: 42, stage: 'implement' }));
      await jobs.claimNext();
      await jobs.finish(second.id, { status: 'failed', error: 'x', costUsd: 0.5 });
      await jobs.create(newJob({ workItemId: 7, workItemTitle: 'Other item' }));

      const list = (await get('/api/work-items')).json();
      expect(list.items).toHaveLength(2);
      expect(list.total).toBe(2);
      expect(list.items.find((item: { workItemId: number }) => item.workItemId === 42)).toMatchObject({
        project: PROJECT,
        title: 'Add DVH export',
        repo: 'Contoso Web',
        jobs: 2,
        costUsd: 1.5,
        latest: { id: second.id, stage: 'implement', status: 'failed', automatic: false, notBefore: null },
      });

      const detail = (await get(`/api/work-items/${encodeURIComponent(PROJECT)}/42`)).json();
      expect(detail).toMatchObject({ workItemId: 42, title: 'Add DVH export', costUsd: 1.5, workItemUrl: 'https://dev.azure.com/example/Contoso%20Labs/_workitems/edit/42' });
      expect(detail.jobs.map((job: { stage: string }) => job.stage)).toEqual(['plan', 'implement']);
      expect((await get(`/api/work-items/${encodeURIComponent(PROJECT)}/999`)).statusCode).toBe(404);
    });

    it('lists many work items from one read of their jobs, and does not count one whose latest stage it does not know', async () => {
      for (let workItemId = 1; workItemId <= 5; workItemId += 1) {
        await jobs.create(newJob({ workItemId, stage: 'plan', workItemTitle: `Item ${workItemId}` }));
        await jobs.create(newJob({ workItemId, stage: 'implement', workItemTitle: `Item ${workItemId}` }));
      }
      // The same number in another project is another work item.
      await jobs.create(newJob({ project: 'Sigil Docs', workItemId: 3, stage: 'refine', workItemTitle: 'A page' }));
      // A job left by a newer version, for a stage this one does not have.
      const unknown = await jobs.create(newJob({ workItemId: 99 }));
      await handle.db.update(jobsTable).set({ stage: 'deploy' }).where(eq(jobsTable.id, unknown.id));

      const list = (await get('/api/work-items')).json();

      expect(list.total).toBe(6);
      expect(list.items.map((item: { project: string; workItemId: number }) => `${item.project} ${item.workItemId}`).sort()).toEqual(['Contoso Labs 1', 'Contoso Labs 2', 'Contoso Labs 3', 'Contoso Labs 4', 'Contoso Labs 5', 'Sigil Docs 3']);
      for (const item of list.items as { project: string; workItemId: number; title: string; jobs: number; latest: { stage: string } }[]) {
        expect(item, `${item.project} ${item.workItemId}`).toMatchObject(item.project === PROJECT ? { title: `Item ${item.workItemId}`, jobs: 2, latest: { stage: 'implement' } } : { title: 'A page', jobs: 1, latest: { stage: 'refine' } });
      }
    });

    it('starts a stage for a work item and records who asked', async () => {
      const response = await post('/api/work-items/start', { project: PROJECT, workItemId: 42, stage: 'address' });

      expect(response.statusCode).toBe(200);
      expect(response.json().job).toMatchObject({ workItemId: 42, stage: 'address', status: 'queued', triggeredBy: 'ana (dashboard)' });
      expect((await get('/api/audit')).json().entries[0]).toMatchObject({ actor: 'ana', action: 'job.start', target: response.json().job.id, detail: { workItemId: 42, stage: 'address' } });

      expect((await post('/api/work-items/start', { project: PROJECT, workItemId: 99, stage: 'plan' })).statusCode).toBe(409);
      for (const body of [{ project: PROJECT, workItemId: 42, stage: 'deploy' }, { project: PROJECT, workItemId: 'x', stage: 'plan' }, { workItemId: 42, stage: 'plan' }]) {
        expect((await post('/api/work-items/start', body)).statusCode, JSON.stringify(body)).toBe(400);
      }
    });

    it('pauses and resumes the queue, and records who did it', async () => {
      expect((await post('/api/queue/pause', { paused: 'yes' })).statusCode).toBe(400);

      const state = new OperationalState(handle.db);
      expect((await post('/api/queue/pause', { paused: true })).json()).toEqual({ paused: true });
      expect(await state.isQueuePaused()).toBe(true);
      expect((await get('/api/overview')).json().paused).toBe(true);
      expect((await get('/api/health')).json().paused).toBe(true);

      expect((await post('/api/queue/pause', { paused: false })).json()).toEqual({ paused: false });
      expect(await state.isQueuePaused()).toBe(false);
      const actions = (await get('/api/audit')).json().entries.map((entry: { action: string }) => entry.action);
      expect(actions.slice(0, 2)).toEqual(['queue.resume', 'queue.pause']);
    });

    it('starts a drain and calls it off, records who did it and why, and shows it in the overview and the health', async () => {
      expect((await post('/api/drain', { deadlineMinutes: 0 })).json()).toEqual({ error: 'The deadline is a whole number of minutes from 1 to 240.' });
      expect((await post('/api/drain', { reason: 5 })).statusCode).toBe(400);
      expect((await post('/api/drain/cancel', {})).statusCode).toBe(409);

      const started = await post('/api/drain', { deadlineMinutes: 45, reason: '  Upgrading to 1.4 ' });
      expect(started.statusCode).toBe(200);
      const { drain } = started.json();
      expect(drain).toMatchObject({ by: 'ana', reason: 'Upgrading to 1.4' });
      expect(drain.deadline - drain.startedAt).toBe(45 * 60_000);
      const state = new OperationalState(handle.db);
      expect(await state.getDrain()).toEqual(drain);
      expect((await get('/api/overview')).json().drain).toEqual(drain);
      expect((await get('/api/health')).json()).toMatchObject({ drain, paused: false });
      // A second one replaces it; the default deadline is 30 minutes.
      const again = (await post('/api/drain', {})).json().drain;
      expect(again.deadline - again.startedAt).toBe(30 * 60_000);

      expect((await post('/api/drain/cancel', {})).json()).toEqual({ drain: null });
      expect(await state.getDrain()).toBeNull();
      expect((await get('/api/overview')).json().drain).toBeNull();
      const entries = (await get('/api/audit')).json().entries.slice(0, 3);
      expect(entries.map((entry: { actor: string; action: string }) => [entry.actor, entry.action])).toEqual([
        ['ana', 'drain.cancel'],
        ['ana', 'drain.start'],
        ['ana', 'drain.start'],
      ]);
      expect(entries[2].detail).toEqual({ deadline: drain.deadline, reason: 'Upgrading to 1.4' });
      expect(entries[1].detail).toMatchObject({ reason: null, replaced: { by: 'ana', startedAt: drain.startedAt } });
    });

    it('lists jobs newest first, with filters, search and paging', async () => {
      await jobs.create(newJob({ workItemId: 1, workItemTitle: 'Contour interpolation', stage: 'refine' }));
      await jobs.create(newJob({ workItemId: 2, workItemTitle: 'Add DVH export', stage: 'plan' }));
      const third = await jobs.create(newJob({ workItemId: 3, workItemTitle: 'Dose 100% scale', stage: 'plan', project: 'Other', repo: 'Elsewhere' }));
      await jobs.claimNext();

      const all = (await get('/api/jobs')).json();
      expect(all.total).toBe(3);
      expect(all.jobs.map((job: { workItemId: number }) => job.workItemId)).toEqual([3, 2, 1]);
      expect(all.jobs[0]).toMatchObject({ id: third.id, workItemTitle: 'Dose 100% scale', stage: 'plan', status: 'queued', costUsd: 0 });

      const ids = async (query: string) => (await get(`/api/jobs?${query}`)).json().jobs.map((job: { workItemId: number }) => job.workItemId);
      expect(await ids('status=running')).toEqual([1]);
      expect(await ids('status=queued,running&stage=plan')).toEqual([3, 2]);
      expect(await ids('project=Other')).toEqual([3]);
      expect(await ids('repo=Elsewhere')).toEqual([3]);
      expect(await ids('project=Other&repo=Nothing')).toEqual([]);
      expect(await ids('q=dvh')).toEqual([2]);
      expect(await ids('q=%232')).toEqual([2]);
      expect(await ids('q=100%25')).toEqual([3]);
      expect(await ids('limit=1&offset=1')).toEqual([2]);
      expect((await get('/api/jobs?status=nonsense')).statusCode).toBe(400);
      expect((await get('/api/jobs?stage=nonsense')).statusCode).toBe(400);
    });

    it('shows one job with its limits and links', async () => {
      await settings.setOverrides(null, { maxCostPerJobUsd: 5 });
      const job = await jobs.create(newJob({ stage: 'implement' }));
      await jobs.claimNext();
      await jobs.finish(job.id, { status: 'succeeded', pullRequestId: 16, branch: 'factory/wi-42' });

      const detail = (await get(`/api/jobs/${job.id}`)).json();

      expect(detail).toMatchObject({
        id: job.id,
        status: 'succeeded',
        maxTurns: 200,
        maxCostUsd: 5,
        workItemUrl: 'https://dev.azure.com/example/Contoso%20Labs/_workitems/edit/42',
        pullRequestUrl: 'https://dev.azure.com/example/Contoso%20Labs/_git/Contoso%20Web/pullrequest/16',
      });
      expect(detail.rerun).toBeNull();
      expect((await get('/api/jobs/unknown')).statusCode).toBe(404);
    });

    it('shows that a job was a rerun with feedback, and its previous job only while that job is kept', async () => {
      const earlier = await jobs.create(newJob({ stage: 'plan' }));
      const rerun = await jobs.create(newJob({ stage: 'plan' }));
      await jobs.markRerun(rerun.id, { feedbackComments: 2, previousJobId: earlier.id });

      expect((await get(`/api/jobs/${rerun.id}`)).json().rerun).toEqual({ feedbackComments: 2, previousJobId: earlier.id });

      // As the retention policy would remove it.
      await handle.db.run(`delete from jobs where id = '${earlier.id}'`);

      expect((await get(`/api/jobs/${rerun.id}`)).json().rerun).toEqual({ feedbackComments: 2, previousJobId: null });
    });

    it('returns the transcript, and only what is new when asked', async () => {
      const job = await jobs.create(newJob());
      await jobs.appendEvent(job.id, 'init', { model: 'claude-opus-5-5' });
      await jobs.appendEvent(job.id, 'assistant', { content: [{ type: 'text', text: 'Reading.' }] });

      const all = (await get(`/api/jobs/${job.id}/events`)).json().events;
      expect(all.map((event: { seq: number; type: string }) => [event.seq, event.type])).toEqual([
        [1, 'init'],
        [2, 'assistant'],
      ]);
      expect((await get(`/api/jobs/${job.id}/events?after=1`)).json().events).toHaveLength(1);
      expect((await get('/api/jobs/unknown/events')).statusCode).toBe(404);
    });

    it('streams a job live until it finishes', async () => {
      await app.close();
      app = buildApp({ db: handle.db, logger, credentials: null, accounts: null });
      // The stream is tested without the sign-in guard in the way, straight on the route.
      const { registerApi } = await import('./routes.js');
      const { default: Fastify } = await import('fastify');
      const open = Fastify();
      registerApi(open, { db: handle.db, credentials: null, streamIntervalMs: 20 });
      const job = await jobs.create(newJob());
      await jobs.claimNext();
      await jobs.appendEvent(job.id, 'init', {});

      // Read as a browser does, over a connection, so that the test sees each message as it is sent.
      const address = await open.listen({ port: 0, host: '127.0.0.1' });
      const response = await fetch(`${address}/api/jobs/${job.id}/stream`);
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      let body = '';
      const readUntil = async (done: (text: string) => boolean) => {
        while (!done(body)) {
          const chunk = await reader.read();
          if (chunk.done) {
            return;
          }
          body += chunk.value;
        }
      };
      // The job and the event it had when the stream opened, before anything changes.
      await readUntil((text) => /event: event\ndata: [^\n]*\n\n/.test(text));
      await jobs.appendEvent(job.id, 'assistant', { content: [] });
      await jobs.finish(job.id, { status: 'succeeded', numTurns: 3 });
      await readUntil(() => false);

      expect(response.headers.get('content-type')).toBe('text/event-stream');
      const messages = body
        .split('\n\n')
        .filter((chunk) => chunk.startsWith('event:'))
        .map((chunk) => {
          const [event, data] = chunk.split('\n');
          return [event!.slice(7), JSON.parse(data!.slice(6))] as const;
        });
      expect(messages.map(([event]) => event)).toEqual(['job', 'event', 'job', 'event', 'end']);
      expect(messages[0]![1]).toMatchObject({ status: 'running' });
      expect(messages[2]![1]).toMatchObject({ status: 'succeeded', numTurns: 3 });
      expect(messages[3]![1]).toMatchObject({ seq: 2, type: 'assistant' });
      expect(messages[4]![1]).toEqual({ status: 'succeeded' });
      await open.close();
    });

    it('sends the stream so that a proxy which compresses responses leaves it alone', async () => {
      const { registerApi } = await import('./routes.js');
      const { default: Fastify } = await import('fastify');
      const http = await import('node:http');
      const zlib = await import('node:zlib');
      const open = Fastify();
      registerApi(open, { db: handle.db, credentials: null, streamIntervalMs: 20 });
      const job = await jobs.create(newJob());
      await jobs.claimNext();
      await jobs.appendEvent(job.id, 'init', {});
      const address = new URL(await open.listen({ port: 0, host: '127.0.0.1' }));

      // A proxy that does what Caddy 2.6.2's `encode` was seen to do on 5 Dec 2026 (bug 689): it compresses a
      // response that names no content encoding, whatever its cache-control says, and when it flushes the
      // connection it does not flush the compressor. A stream it compresses reaches the reader when it closes.
      const proxy = http.createServer((request, response) => {
        const upstream = http.request({ host: address.hostname, port: address.port, path: request.url, headers: request.headers }, (answer) => {
          if (answer.headers['content-encoding']) {
            response.writeHead(answer.statusCode!, answer.headers);
            answer.on('data', (chunk) => response.write(chunk));
            answer.on('end', () => response.end());
            return;
          }
          response.writeHead(answer.statusCode!, { ...answer.headers, 'content-encoding': 'gzip' });
          response.flushHeaders();
          answer.pipe(zlib.createGzip()).pipe(response);
        });
        response.on('close', () => upstream.destroy());
        upstream.end();
      });
      await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
      const { port } = proxy.address() as { port: number };

      const response = await fetch(`http://127.0.0.1:${port}/api/jobs/${job.id}/stream`, { headers: { 'accept-encoding': 'gzip' } });
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      // The event the job had when the stream opened has to arrive while the job is still running.
      let body = '';
      const arrived = (async () => {
        while (!/event: event\ndata: [^\n]*\n\n/.test(body)) {
          const chunk = await reader.read();
          if (chunk.done) {
            return false;
          }
          body += chunk.value;
        }
        return true;
      })();
      const inTime = await Promise.race([arrived, new Promise<false>((resolve) => setTimeout(() => resolve(false), 1_000))]);
      const stillRunning = (await jobs.get(job.id))!.status === 'running';

      await jobs.finish(job.id, { status: 'succeeded', numTurns: 1 });
      await arrived;
      await reader.cancel();
      await new Promise((resolve) => proxy.close(resolve));
      await open.close();

      expect({ inTime, stillRunning }).toEqual({ inTime: true, stillRunning: true });
      expect(response.headers.get('content-encoding')).toBe('identity');
    });
  });

  describe('cancel and retry', () => {
    it('asks the worker to stop a running job', async () => {
      const job = await jobs.create(newJob());
      await jobs.claimNext();

      const response = await post(`/api/jobs/${job.id}/cancel`);

      expect(response.json()).toEqual({ result: 'cancelling' });
      expect(cancelled).toEqual([job.id]);
    });

    it.each(['factory:planning', 'factory:running'])('cancels a queued job at once and releases the work item, which carried %s', async (running) => {
      gateway.add({ project: PROJECT, id: 42, title: 'Add DVH export', tags: ['mvp', running] });
      const job = await jobs.create(newJob());

      const response = await post(`/api/jobs/${job.id}/cancel`);

      expect(response.json()).toEqual({ result: 'cancelled' });
      expect(await jobs.get(job.id)).toMatchObject({ status: 'cancelled' });
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp']);
      expect(gateway.comments[0]!.markdown).toContain('at the request of ana');
    });

    it('retries a failed job as a new job and claims the work item', async () => {
      gateway.add({ project: PROJECT, id: 42, title: 'Add DVH export', tags: ['mvp', 'factory:failed'] });
      const job = await jobs.create(newJob());
      await jobs.claimNext();
      await jobs.finish(job.id, { status: 'failed', error: 'Tests did not pass.' });

      const response = await post(`/api/jobs/${job.id}/retry`);

      expect(response.statusCode).toBe(200);
      const retried = response.json().job;
      expect(retried).toMatchObject({ status: 'queued', stage: 'plan', workItemId: 42, triggeredBy: 'dashboard:ana', workItemTitle: 'Add DVH export' });
      expect(retried.id).not.toBe(job.id);
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:planning']);
    });

    it('cancels a queued automatic review and leaves the work item awaiting review', async () => {
      gateway.add({ project: PROJECT, id: 42, title: 'Add DVH export', tags: ['mvp', 'factory:reviewing'] });
      const review = await jobs.create(newJob({ stage: 'review', triggeredBy: 'factory', triggerTag: 'factory:review', automatic: true }));

      const response = await post(`/api/jobs/${review.id}/cancel`);

      expect(response.json()).toEqual({ result: 'cancelled' });
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(gateway.comments[0]!.markdown).toBe(
        'Sigil Factory cancelled the automatic review of the pull request, at the request of ana. The implementation is not affected: its pull request is still open and waiting for review.',
      );
    });

    it('retries a failed automatic review as an automatic review, and shows that in the job', async () => {
      gateway.add({ project: PROJECT, id: 42, title: 'Add DVH export', tags: ['mvp', 'factory:awaiting-review'] });
      const review = await jobs.create(newJob({ stage: 'review', triggeredBy: 'factory', triggerTag: 'factory:review', automatic: true }));
      await jobs.claimNext();
      await jobs.finish(review.id, { status: 'failed', error: 'The agent ran out of turns.' });

      const retried = (await post(`/api/jobs/${review.id}/retry`)).json().job;

      expect(retried).toMatchObject({ status: 'queued', stage: 'review', automatic: true, triggeredBy: 'dashboard:ana', triggerTag: 'factory:review' });
      expect((await get(`/api/jobs/${review.id}`)).json()).toMatchObject({ automatic: true, triggeredBy: 'factory' });
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:reviewing']);
    });

    it('refuses actions that do not fit the job', async () => {
      gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:planning'] });
      const job = await jobs.create(newJob());

      expect((await post(`/api/jobs/${job.id}/retry`)).statusCode).toBe(409);
      expect((await post('/api/jobs/unknown/cancel')).statusCode).toBe(404);
      await jobs.claimNext();
      await jobs.finish(job.id, { status: 'succeeded' });
      expect((await post(`/api/jobs/${job.id}/cancel`)).statusCode).toBe(409);
      expect((await post(`/api/jobs/${job.id}/retry`)).statusCode).toBe(409);
    });

    it('refuses to retry while the work item has another job', async () => {
      gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:failed'] });
      const failed = await jobs.create(newJob());
      await jobs.claimNext();
      await jobs.finish(failed.id, { status: 'failed', error: 'x' });
      await jobs.create(newJob());

      const response = await post(`/api/jobs/${failed.id}/retry`);

      expect(response.statusCode).toBe(409);
      expect(response.json().error).toContain('already has a job');
    });

    it('says so when the factory is not running', async () => {
      await app.close();
      const fresh = await openTestDatabase();
      handle.close();
      handle = fresh;
      jobs = new JobRepository(handle.db);
      settings = new SettingsRepository(handle.db);
      await start(false);
      const job = await jobs.create(newJob());

      const response = await post(`/api/jobs/${job.id}/cancel`);

      expect(response.statusCode).toBe(409);
      expect(response.json().error).toContain('no Azure DevOps credential is stored');
      expect((await post('/api/settings/refresh')).statusCode).toBe(409);
      expect((await post('/api/warm-caches/remove', { project: PROJECT, repo: 'Contoso Web' })).statusCode).toBe(409);
      expect((await get('/api/overview')).json().factory).toEqual({ running: false, reason: 'no Azure DevOps credential is stored' });
    });
  });

  it('reports health without revealing credential values', async () => {
    const failed = await jobs.create(newJob({ workItemId: 7 }));
    await jobs.claimNext();
    await jobs.finish(failed.id, { status: 'failed', error: 'Reached its turn limit' });
    await jobs.create(newJob({ workItemId: 8 }));
    const running = await jobs.create(newJob({ workItemId: 9 }));
    await jobs.claimNext();

    const response = await get('/api/health');
    const health = response.json();

    expect(health).toMatchObject({
      factory: { running: true, reason: null },
      workers: { busy: 1, concurrency: 2 },
      poller: { lastPollAt: 5_000, intervalMs: 30_000, lastErrors: 0 },
      discovery: { lastRefreshAt: 4_000, projects: 1, repos: 2, errors: 0 },
      credentialStore: 'unlocked',
    });
    expect(health.credentials).toEqual([
      expect.objectContaining({ name: 'azure-devops-pat', stored: true, hint: 'WXYZ', readable: true }),
      expect.objectContaining({ name: 'azure-devops-service-principal', stored: false, hint: '' }),
      expect.objectContaining({ name: 'claude-subscription-token', stored: false, hint: '' }),
      expect.objectContaining({ name: 'claude-api-key', stored: false }),
      expect.objectContaining({ name: 'slack-bot-token', stored: false }),
      expect.objectContaining({ name: 'slack-app-token', stored: false }),
    ]);
    expect(response.body).not.toContain('ado-pat-0123456789');
    expect(health.queue.map((job: { workItemId: number; status: string }) => [job.workItemId, job.status])).toEqual([
      [8, 'running'],
      [9, 'queued'],
    ]);
    expect(running.id).toBeTruthy();
    expect(health.problems.map((job: { workItemId: number }) => job.workItemId)).toEqual([7]);
    // Where the project's plans go, checked when the screen asks, by the type its settings name.
    expect(health.planTypes).toEqual({ checkedAt: 7_000, projects: [{ project: PROJECT, type: 'Plan', found: 'type', error: null }] });
  });

  it('reports what the machine offers, capped by its cgroup, and recommends from the starting assumptions until 10 recent jobs were measured', async () => {
    expect((await get('/api/health')).json().capacity).toEqual(CAPACITY);

    // Ten finished jobs that each held 512 MB at most and used a fifth of a CPU: 0.2 CPU and 512 MB a job.
    for (let at = 0; at < 10; at += 1) {
      const job = await jobs.create(newJob({ workItemId: 100 + at }));
      await jobs.claimNext();
      await handle.db.update(jobsTable).set({ startedAt: Date.now() - 100_000 }).where(eq(jobsTable.id, job.id));
      await jobs.finish(job.id, { status: 'succeeded', peakMemoryMb: 512, cpuSeconds: 20 });
    }
    const measured = (await get('/api/health')).json().capacity;
    expect(measured.basis).toEqual({ kind: 'measured', jobs: 10 });
    expect(measured.perJob.memoryMb).toBe(512);
    expect(measured.perJob.cpus).toBeCloseTo(0.2, 2);
    // 4 CPUs less 1 is 15 jobs of 0.2 CPU; 6 GB less 1 is 10 jobs of 512 MB.
    expect(measured.recommended).toBe(10);
    expect((await get('/api/settings')).json().capacity).toEqual(measured);
  });

  it("reports a project whose process has no plan type as falling back to a Task, by its own setting", async () => {
    gateway.types = ['Bug', 'Task', 'User Story'];
    await settings.addRepo(PROJECT, 'Contoso Web');
    await settings.setOverrides({ project: PROJECT }, { planWorkItemType: 'Implementation Plan' });

    expect((await get('/api/health')).json().planTypes.projects).toEqual([{ project: PROJECT, type: 'Implementation Plan', found: 'task', error: null }]);
  });

  describe('settings', () => {
    beforeEach(async () => {
      await settings.addRepo(PROJECT, 'Contoso Web');
      await settings.setOrganizationUrl('https://dev.azure.com/example');
    });

    it('shows the settings', async () => {
      expect((await get('/api/settings')).json()).toEqual({
        organizationUrl: 'https://dev.azure.com/example',
        dashboardUrl: null,
        projects: [{ name: PROJECT, formerNames: [], enabled: false, overrides: {}, guidance: {}, repos: [{ name: 'Contoso Web', formerNames: [], missingSince: null, enabled: false, verifyCommands: [], setupCommands: [], holdoutCommands: [], holdoutFolder: null, jobEnvironment: [], warmUp: { commands: [], keyFiles: [], probe: null, paths: [] }, lastWarmUp: null, warmCaches: [], guidance: {}, overrides: {} }] }],
        guidance: {},
        // A new installation's factory has every scoped setting at its built-in default.
        factory: builtInDefaults(),
        defaultModel: 'claude-opus-5-5',
        // Claude has not been asked for its models, so the model boxes suggest the built-in list.
        modelSuggestions: KNOWN_MODELS.map((id) => ({ id, name: null })),
        lastRefreshAt: 4_000,
        // What the last refresh could not follow of the renames in Azure DevOps.
        refreshNotes: ['The repo "A" in "B" is called "C" in Azure DevOps now. It is renamed at the first refresh after its running job finishes.'],
        branding: { name: null, accent: null, logo: null, darkLogo: null, signature: null },
        timeZone: null,
        serverTimeZone: localTimeZone(),
        capacity: CAPACITY,
      });
    });

    it('sets how many jobs run at once for the whole factory only, records it, and has the worker look at the queue at once', async () => {
      const changed = await post('/api/settings/overrides', { overrides: { jobsAtOnce: 4 } });
      expect(changed.statusCode).toBe(200);
      expect(changed.json().factory.jobsAtOnce).toBe(4);
      expect(pumps).toBe(1);
      expect((await get('/api/audit')).json().entries[0]).toMatchObject({ action: 'settings.jobs-at-once', target: 'jobs at once 4', detail: { jobs: 4 } });
      // The limit the screens show follows it.
      expect((await get('/api/overview')).json().concurrency).toBe(4);
      expect((await get('/api/health')).json().workers).toEqual({ busy: 1, concurrency: 4 });

      for (const jobsAtOnce of [0, 33, 2.5, '3']) {
        const refused = await post('/api/settings/overrides', { overrides: { jobsAtOnce } });
        expect(refused.statusCode, String(jobsAtOnce)).toBe(400);
        expect(refused.json().error).toBe('jobsAtOnce must be a whole number from 1 to 32.');
      }
      expect((await post('/api/settings/overrides', { project: PROJECT, overrides: { jobsAtOnce: 3 } })).json().error).toMatch(/^jobsAtOnce is a setting of the machine the factory runs on/);
      expect(pumps).toBe(1);
      expect((await settings.factoryValues()).jobsAtOnce).toBe(4);
    });

    it('sets and removes overrides for a project and a repo, and records it', async () => {
      const project = await post('/api/settings/overrides', { project: PROJECT, overrides: { prReviewer: 'required', dailyCostCapUsd: 10 } });
      expect(project.statusCode).toBe(200);
      expect(project.json().projects[0].overrides).toEqual({ prReviewer: 'required', dailyCostCapUsd: 10 });

      const repo = await post('/api/settings/overrides', { project: PROJECT, repo: 'Contoso Web', overrides: { prReviewer: 'off', allowAnyone: false, allowedUsers: ['Guest@Example.com'] } });
      expect(repo.json().projects[0].repos[0].overrides).toEqual({ prReviewer: 'off', allowAnyone: false, allowedUsers: ['guest@example.com'] });
      expect(await settings.effective({ project: PROJECT, repo: 'Contoso Web' })).toMatchObject({ prReviewer: 'off', dailyCostCapUsd: 10, allowedUsers: ['guest@example.com'] });
      expect((await get('/api/audit')).json().entries[0]).toMatchObject({ action: 'settings.overrides', target: `${PROJECT}/Contoso Web` });

      const cleared = await post('/api/settings/overrides', { project: PROJECT, overrides: { prReviewer: 'inherit', dailyCostCapUsd: 'inherit' } });
      expect(cleared.json().projects[0].overrides).toEqual({});

      // A repo with no project, or a project named but empty, is a mistake, not the whole factory.
      expect((await post('/api/settings/overrides', { repo: 'Contoso Web', overrides: { planTasks: true } })).statusCode).toBe(400);
      expect((await post('/api/settings/overrides', { project: ' ', overrides: { planTasks: true } })).statusCode).toBe(400);
      expect((await post('/api/settings/overrides', { project: PROJECT, overrides: { prReviewer: 'always' } })).statusCode).toBe(400);
      expect((await post('/api/settings/overrides', { project: 'Nowhere', overrides: { prReviewer: 'off' } })).statusCode).toBe(404);
      expect((await settings.factoryValues()).planTasks).toBe(false);
    });

    it('changes the whole factory by the same path when no project is named, in the rows it has always been stored in', async () => {
      const changed = await post('/api/settings/overrides', { overrides: { planTasks: true, prOpenAs: 'ready', maxCostPerJobUsd: 4, models: { review: 'claude-sonnet-5-5' }, notifyEvents: { 'job-cancelled': true } } });

      expect(changed.statusCode).toBe(200);
      expect(changed.json()).toMatchObject({ factory: { planTasks: true, prOpenAs: 'ready', maxCostPerJobUsd: 4, dailyCostCapUsd: null, models: { review: 'claude-sonnet-5-5' }, notifyEvents: { 'job-cancelled': true } }, projects: [{ overrides: {} }] });
      expect((await settings.effective({ project: PROJECT, repo: 'Contoso Web' })).prOpenAs).toBe('ready');
      expect((await settings.factoryValues()).notifyEvents['job-cancelled']).toBe(true);
      // No limit and the default model are no row at all for the factory, as before.
      const cleared = await post('/api/settings/overrides', { overrides: { maxCostPerJobUsd: null, models: { review: null } } });
      expect(cleared.json()).toMatchObject({ factory: { maxCostPerJobUsd: null, models: { review: null } } });

      for (const overrides of [{ prOpenAs: 'inherit' }, { models: { plan: 'inherit' } }, { planTasks: 'yes' }, {}, null]) {
        expect((await post('/api/settings/overrides', { overrides })).statusCode, JSON.stringify(overrides)).toBe(400);
      }
      expect((await post('/api/settings/overrides', { overrides: { planTasks: 'yes' } })).json()).toEqual({ error: 'planTasks must be true or false.' });
    });

    it('switches projects and repos, sets verification commands, users and limits', async () => {
      expect((await post('/api/settings/projects', { project: PROJECT, enabled: true })).statusCode).toBe(200);
      await post('/api/settings/repos', { project: PROJECT, repo: 'Contoso Web', enabled: true, verifyCommands: ['npm test'], setupCommands: ['npm ci'] });
      await post('/api/settings/overrides', { overrides: { allowedUsers: ['Owner@Example.com'] } });
      const response = await post('/api/settings/overrides', { overrides: { maxCostPerJobUsd: 5, dailyCostCapUsd: null } });

      expect(response.json()).toMatchObject({
        projects: [{ name: PROJECT, enabled: true, overrides: {}, repos: [{ name: 'Contoso Web', enabled: true, verifyCommands: ['npm test'], setupCommands: ['npm ci'] }] }],
        factory: { allowedUsers: ['owner@example.com'], maxCostPerJobUsd: 5, dailyCostCapUsd: null },
      });
      expect((await post('/api/settings/overrides', { overrides: { allowedUsers: [] } })).json().factory.allowedUsers).toEqual([]);
    });

    it('removes a repo Azure DevOps no longer lists, records it, and refuses one it still lists', async () => {
      await settings.addRepo(PROJECT, 'Contoso Labs');

      const listed = await post('/api/settings/repos/remove', { project: PROJECT, repo: 'Contoso Labs' });
      expect(listed.statusCode).toBe(409);
      expect(listed.json()).toEqual({ error: 'The repo "Contoso Labs" in "Contoso Labs" is still in Azure DevOps, so it cannot be removed. Switch it off instead.' });

      await handle.db.update(repos).set({ missingSince: 3_000 }).where(eq(repos.name, 'Contoso Labs'));
      expect((await get('/api/settings')).json().projects[0].repos.map((each: { name: string; missingSince: number | null }) => [each.name, each.missingSince])).toEqual([
        ['Contoso Labs', 3_000],
        ['Contoso Web', null],
      ]);

      const removed = await post('/api/settings/repos/remove', { project: PROJECT, repo: 'Contoso Labs' });
      expect(removed.statusCode).toBe(200);
      expect(removed.json().projects[0].repos.map((each: { name: string }) => each.name)).toEqual(['Contoso Web']);
      expect((await get('/api/audit')).json().entries[0]).toMatchObject({ actor: 'ana', action: 'settings.remove-repo', target: `${PROJECT}/Contoso Labs` });

      expect((await post('/api/settings/repos/remove', { project: PROJECT, repo: 'Contoso Labs' })).statusCode).toBe(404);
      expect((await post('/api/settings/repos/remove', { project: PROJECT })).statusCode).toBe(400);
    });

    it("removes a repo's warm caches, records it, and refuses a request that names no repo", async () => {
      const removed = await post('/api/warm-caches/remove', { project: PROJECT, repo: 'Contoso Web' });

      expect(removed.statusCode).toBe(200);
      expect(removed.json().projects[0].repos[0]).toMatchObject({ name: 'Contoso Web', warmCaches: [] });
      expect(removedCaches).toEqual([{ project: PROJECT, repo: 'Contoso Web' }]);
      expect((await get('/api/audit')).json().entries[0]).toMatchObject({ actor: 'ana', action: 'cache.remove', target: `${PROJECT}/Contoso Web`, detail: { keys: ['a'.repeat(12)], requeued: true } });
      expect((await post('/api/warm-caches/remove', { project: PROJECT })).statusCode).toBe(400);
    });

    it('stores guidance for a repo and refuses what is not guidance', async () => {
      const saved = await post('/api/settings/repos', { project: PROJECT, repo: 'Contoso Web', guidance: { all: 'Use pnpm.', review: 'Be strict.' } });
      expect(saved.json().projects[0].repos[0].guidance).toEqual({ all: 'Use pnpm.', review: 'Be strict.' });
      expect((await get('/api/audit')).json().entries[0]).toMatchObject({ action: 'settings.repo', detail: { guidance: 'all, review' } });

      for (const guidance of [null, 'text', { all: 5 }, { all: 'x'.repeat(8_001) }]) {
        expect((await post('/api/settings/repos', { project: PROJECT, repo: 'Contoso Web', guidance })).statusCode, JSON.stringify(guidance)?.slice(0, 30)).toBe(400);
      }
      expect((await post('/api/settings/repos', { project: PROJECT, repo: 'Contoso Web', guidance: {}, overrides: {} })).json().projects[0].repos[0].guidance).toEqual({});
    });

    it('stores guidance for every repository and for a project, and records which pieces were written', async () => {
      const factory = await post('/api/settings/guidance', { guidance: { all: ' A story needs acceptance criteria. ', plan: 'A plan names its risks.', refine: '' } });
      expect(factory.json().guidance).toEqual({ all: 'A story needs acceptance criteria.', plan: 'A plan names its risks.' });
      expect((await get('/api/audit')).json().entries[0]).toMatchObject({ action: 'settings.guidance', target: 'every repository', detail: { level: 'factory', guidance: 'all, plan, refine' } });

      const project = await post('/api/settings/guidance', { project: PROJECT, guidance: { review: 'Be strict.' } });
      expect(project.json().projects[0].guidance).toEqual({ review: 'Be strict.' });
      expect(project.json().guidance).toEqual({ all: 'A story needs acceptance criteria.', plan: 'A plan names its risks.' });
      expect(project.json().projects[0].repos[0].guidance).toEqual({});
      const entry = (await get('/api/audit')).json().entries[0];
      expect(entry).toMatchObject({ action: 'settings.guidance', target: PROJECT, detail: { level: 'project', guidance: 'review' } });
      expect(JSON.stringify(entry)).not.toContain('Be strict.');
      expect((await get('/api/settings')).json()).toMatchObject({ guidance: { all: 'A story needs acceptance criteria.' }, projects: [{ guidance: { review: 'Be strict.' } }] });

      expect((await post('/api/settings/guidance', { guidance: {} })).json().guidance).toEqual({});
      expect((await get('/api/audit')).json().entries[0]).toMatchObject({ detail: { level: 'factory', guidance: 'cleared' } });
      expect((await post('/api/settings/guidance', { project: PROJECT, guidance: {} })).json().projects[0].guidance).toEqual({});
    });

    it('refuses guidance for a project it does not know, and what is not guidance', async () => {
      const unknown = await post('/api/settings/guidance', { project: 'Nowhere', guidance: { all: 'Use pnpm.' } });
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json()).toEqual({ error: 'The project "Nowhere" is not known to the factory' });

      for (const guidance of [undefined, null, 'text', ['Use pnpm.'], { all: 5 }, { all: 'x'.repeat(8_001) }]) {
        expect((await post('/api/settings/guidance', { guidance })).statusCode, JSON.stringify(guidance)?.slice(0, 30)).toBe(400);
        expect((await post('/api/settings/guidance', { project: PROJECT, guidance })).statusCode, JSON.stringify(guidance)?.slice(0, 30)).toBe(400);
      }
      expect((await post('/api/settings/guidance', { project: '', guidance: { all: 'Use pnpm.' } })).statusCode).toBe(400);
      expect((await get('/api/settings')).json()).toMatchObject({ guidance: {}, projects: [{ guidance: {} }] });
    });

    it('sets how the work item owner is added as a reviewer', async () => {
      expect((await post('/api/settings/overrides', { overrides: { prReviewer: 'required' } })).json().factory.prReviewer).toBe('required');
      expect((await settings.factoryValues()).prReviewer).toBe('required');
      expect((await post('/api/settings/overrides', { overrides: { prReviewer: 'off' } })).json().factory.prReviewer).toBe('off');
      expect((await post('/api/settings/overrides', { overrides: { prReviewer: 'sometimes' } })).statusCode).toBe(400);
      expect((await get('/api/audit')).json().entries[0]).toMatchObject({ action: 'settings.pr-reviewer', detail: { mode: 'off' } });
    });

    it('sets whether the factory opens a pull request as a draft or ready for review, and records it', async () => {
      expect((await get('/api/settings')).json().factory.prOpenAs).toBe('draft');

      const ready = await post('/api/settings/overrides', { overrides: { prOpenAs: 'ready' } });
      expect(ready.statusCode).toBe(200);
      expect(ready.json().factory.prOpenAs).toBe('ready');
      expect((await settings.factoryValues()).prOpenAs).toBe('ready');
      expect((await settings.effective({ project: PROJECT, repo: 'Contoso Web' })).prOpenAs).toBe('ready');
      expect((await get('/api/audit')).json().entries[0]).toMatchObject({ actor: 'ana', action: 'settings.pr-open-as', target: 'pull requests opened ready for review', detail: { mode: 'ready' } });

      expect((await post('/api/settings/overrides', { overrides: { prOpenAs: 'draft' } })).json().factory.prOpenAs).toBe('draft');
      expect((await get('/api/audit')).json().entries[0]).toMatchObject({ action: 'settings.pr-open-as', target: 'pull requests opened as drafts', detail: { mode: 'draft' } });

      for (const mode of ['published', 'Draft', true, null]) {
        const refused = await post('/api/settings/overrides', { overrides: { prOpenAs: mode } });
        expect(refused.statusCode, String(mode)).toBe(400);
        expect(refused.json()).toEqual({ error: 'prOpenAs must be draft or ready.' });
      }
      expect((await settings.factoryValues()).prOpenAs).toBe('draft');
      // The reviewer setting is another setting, and stays as it was.
      expect((await settings.factoryValues()).prReviewer).toBe('optional');
    });

    it('sets a draft or a ready pull request for a project and for a repo, the repo before its project', async () => {
      const project = await post('/api/settings/overrides', { project: PROJECT, overrides: { prOpenAs: 'ready' } });
      expect(project.json().projects[0].overrides).toEqual({ prOpenAs: 'ready' });
      expect(project.json().factory.prOpenAs).toBe('draft');
      expect((await settings.effective({ project: PROJECT, repo: 'Contoso Web' })).prOpenAs).toBe('ready');
      expect((await get('/api/audit')).json().entries[0]).toMatchObject({ action: 'settings.overrides', target: PROJECT });

      const repo = await post('/api/settings/overrides', { project: PROJECT, repo: 'Contoso Web', overrides: { prOpenAs: 'draft' } });
      expect(repo.json().projects[0].repos[0].overrides).toEqual({ prOpenAs: 'draft' });
      expect((await settings.effective({ project: PROJECT, repo: 'Contoso Web' })).prOpenAs).toBe('draft');
      expect((await settings.effective({ project: PROJECT })).prOpenAs).toBe('ready');

      const inherited = await post('/api/settings/overrides', { project: PROJECT, repo: 'Contoso Web', overrides: { prOpenAs: 'inherit' } });
      expect(inherited.json().projects[0].repos[0].overrides).toEqual({});
      expect((await settings.effective({ project: PROJECT, repo: 'Contoso Web' })).prOpenAs).toBe('ready');

      const refused = await post('/api/settings/overrides', { project: PROJECT, overrides: { prOpenAs: 'published' } });
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toEqual({ error: 'prOpenAs must be draft, ready or "inherit".' });
    });

    it('chooses the model for a stage and goes back to the default', async () => {
      expect((await post('/api/settings/overrides', { overrides: { models: { review: 'claude-sonnet-5-5' } } })).json().factory.models).toMatchObject({ review: 'claude-sonnet-5-5', implement: null });
      expect((await settings.factoryValues()).models.review).toBe('claude-sonnet-5-5');
      expect((await post('/api/settings/overrides', { overrides: { models: { review: null } } })).json().factory.models.review).toBeNull();

      for (const models of [{ deploy: 'claude-sonnet-5-5' }, { review: 'not a model' }, { review: 5 }, 'claude-sonnet-5-5']) {
        expect((await post('/api/settings/overrides', { overrides: { models } })).statusCode, JSON.stringify(models)).toBe(400);
      }
      expect((await get('/api/audit')).json().entries[0]).toMatchObject({ action: 'settings.model', target: 'review', detail: { model: 'default' } });
    });

    it('rejects changes it cannot make sense of', async () => {
      expect((await post('/api/settings/projects', { project: 'Nope', enabled: true })).statusCode).toBe(404);
      expect((await post('/api/settings/projects', { project: PROJECT })).statusCode).toBe(400);
      expect((await post('/api/settings/repos', { project: PROJECT, repo: 'Contoso Web' })).statusCode).toBe(400);
      expect((await post('/api/settings/repos', { project: PROJECT, repo: 'Contoso Web', verifyCommands: 'npm test' })).statusCode).toBe(400);
      expect((await post('/api/settings/overrides', { overrides: { maxCostPerJobUsd: -1 } })).statusCode).toBe(400);
      expect((await post('/api/settings/overrides', { overrides: {} })).statusCode).toBe(400);
    });

    it('no longer answers the old per-setting routes of the whole factory', async () => {
      // They were aliases of POST /api/settings/overrides with no project, kept for a while and now removed.
      for (const path of ['/api/settings/allow-anyone', '/api/settings/allowed-users', '/api/settings/limits', '/api/settings/plan-approval', '/api/settings/pr-reviewer', '/api/settings/pr-open-as', '/api/settings/plan-tasks', '/api/settings/auto-review', '/api/settings/auto-address', '/api/settings/models', '/api/notifications/events']) {
        expect((await post(path, { enabled: true })).statusCode, path).toBe(404);
      }
      expect(await settings.factoryValues()).toEqual(builtInDefaults());
    });

    it('refreshes the list of projects and repos from Azure DevOps', async () => {
      const response = await post('/api/settings/refresh');

      expect(refreshes).toBe(1);
      expect(response.json().projects[0].repos.map((repo: { name: string }) => repo.name)).toEqual(['Added Later', 'Contoso Web']);
    });
  });

  it('breaks the period down by day, stage, project and model', async () => {
    const plan = await jobs.create(newJob({ stage: 'plan', model: 'claude-opus-5-5' }));
    await jobs.claimNext();
    await jobs.finish(plan.id, { status: 'succeeded', costUsd: 0.5, numTurns: 10, inputTokens: 100, outputTokens: 20 });
    const implement = await jobs.create(newJob({ stage: 'implement', model: 'claude-opus-5-5' }));
    await jobs.claimNext();
    await jobs.finish(implement.id, { status: 'failed', error: 'x', costUsd: 1.5, numTurns: 30 });

    const analytics = (await get('/api/analytics?days=3')).json();

    expect(analytics.days).toBe(3);
    expect(analytics.totals).toMatchObject({ jobs: 2, succeeded: 1, failed: 1, cancelled: 0, costUsd: 2, inputTokens: 100, outputTokens: 20 });
    expect(analytics.byDay).toHaveLength(3);
    expect(analytics.byDay.at(-1)).toMatchObject({ day: new Date().toISOString().slice(0, 10), jobs: 2, costUsd: 2 });
    expect(analytics.byDay[0]).toMatchObject({ jobs: 0, costUsd: 0 });
    expect(analytics.byStage).toEqual(
      expect.arrayContaining([
        { stage: 'plan', jobs: 1, succeeded: 1, failed: 0, costUsd: 0.5, averageTurns: 10 },
        { stage: 'implement', jobs: 1, succeeded: 0, failed: 1, costUsd: 1.5, averageTurns: 30 },
      ]),
    );
    expect(analytics.byProject).toEqual([{ project: PROJECT, jobs: 2, costUsd: 2 }]);
    expect(analytics.byModel).toEqual([{ model: 'claude-opus-5-5', jobs: 2, costUsd: 2 }]);
      expect(analytics.quality).toMatchObject({ workItems: expect.any(Number), reworkRate: null, costPerPullRequestUsd: null });
  });
});
