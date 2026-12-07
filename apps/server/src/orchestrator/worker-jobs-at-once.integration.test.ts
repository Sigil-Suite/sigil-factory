// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { jobsAtOnceLimit } from '../factory.js';
import type { JobMeter } from '../host/job-meter.js';
import { createLogger } from '../logger.js';
import { FakeWorkItemGateway } from './fakes.js';
import type { Hold } from '../drain/decide.js';
import type { StageOutcome, StageProgress, StageRunner } from './ports.js';
import { Worker } from './worker.js';

const PROJECT = 'Contoso Labs';

/**
 * Jobs at once as the running factory has it: the worker reads the setting from the store each
 * time it looks at the queue (`jobsAtOnceLimit`), so a change applies without a restart, and a
 * lower number stops no job that is running.
 */
describe('Jobs at once, read by the worker from the settings', () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let settings: SettingsRepository;
  let gateway: FakeWorkItemGateway;
  /** Each running job's way to finish, by its id. */
  let finishers: Map<string, (outcome: StageOutcome) => void>;

  /** A stage that runs until the test finishes it. */
  const held: StageRunner = {
    run: (job) => new Promise((resolve) => finishers.set(job.id, resolve)),
  };

  const worker = (options: { meter?: JobMeter } = {}) => new Worker(jobs, gateway, held, createLogger('silent'), { concurrency: 2, pollIntervalMs: 60_000, limit: jobsAtOnceLimit(settings, undefined), ...options });

  const queue = (workItemId: number) => {
    gateway.add({ project: PROJECT, id: workItemId, title: `Item ${workItemId}`, tags: ['factory:planning'] });
    return jobs.create({ project: PROJECT, workItemId, repo: 'Contoso Web', stage: 'plan', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: Date.now() });
  };

  const statuses = async (ids: string[]) => Promise.all(ids.map(async (id) => (await jobs.get(id))!.status));

  /** Finishes a running job and waits until the worker has recorded it. */
  const finish = async (w: Worker, id: string) => {
    finishers.get(id)!({ status: 'succeeded', summary: 'Planned.' });
    finishers.delete(id);
    while ((await jobs.get(id))!.status === 'running' || w.activeCount > finishers.size) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };

  beforeEach(async () => {
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
    settings = new SettingsRepository(handle.db);
    gateway = new FakeWorkItemGateway();
    finishers = new Map();
  });

  afterEach(async () => {
    for (const finisher of finishers.values()) {
      finisher({ status: 'succeeded', summary: 'Planned.' });
    }
    handle.close();
  });

  it('runs 2 jobs at once by default, and a raised number starts the queued jobs at the next look, without a restart', async () => {
    const queued = await Promise.all([1, 2, 3, 4].map((id) => queue(id)));
    const ids = queued.map((job) => job.id);
    const w = worker();

    expect(await w.pump()).toBe(2);
    expect(await statuses(ids)).toEqual(['running', 'running', 'queued', 'queued']);

    await settings.setOverrides(null, { jobsAtOnce: 4 });
    expect(await w.limit()).toBe(4);
    expect(await w.pump()).toBe(2);
    expect(await statuses(ids)).toEqual(['running', 'running', 'running', 'running']);
    expect(w.activeCount).toBe(4);
  });

  it('lowered, stops no running job, and starts no new one until the running ones are below it', async () => {
    await settings.setOverrides(null, { jobsAtOnce: 3 });
    const queued = await Promise.all([1, 2, 3, 4, 5].map((id) => queue(id)));
    const ids = queued.map((job) => job.id);
    const w = worker();
    expect(await w.pump()).toBe(3);

    await settings.setOverrides(null, { jobsAtOnce: 1 });
    expect(await w.pump()).toBe(0);
    expect(await statuses(ids)).toEqual(['running', 'running', 'running', 'queued', 'queued']);

    // Two jobs finish: one is still running, which is the limit, so nothing starts.
    await finish(w, ids[0]!);
    await finish(w, ids[1]!);
    expect(await w.pump()).toBe(0);
    expect(await statuses(ids)).toEqual(['succeeded', 'succeeded', 'running', 'queued', 'queued']);

    // The last of them finishes: there is room for one.
    await finish(w, ids[2]!);
    expect(await w.pump()).toBe(1);
    expect(await statuses(ids)).toEqual(['succeeded', 'succeeded', 'succeeded', 'running', 'queued']);
  });

  it('holds to the number the timings fix, whatever the setting says', async () => {
    await settings.setOverrides(null, { jobsAtOnce: 5 });
    const queued = await Promise.all([1, 2, 3].map((id) => queue(id)));
    const w = new Worker(jobs, gateway, held, createLogger('silent'), { concurrency: 1, pollIntervalMs: 60_000, limit: jobsAtOnceLimit(settings, 1) });

    expect(await w.pump()).toBe(1);
    expect(await statuses(queued.map((job) => job.id))).toEqual(['running', 'queued', 'queued']);
  });

  it('uses its default number when the setting cannot be read', async () => {
    const queued = await Promise.all([1, 2, 3].map((id) => queue(id)));
    const w = new Worker(jobs, gateway, held, createLogger('silent'), {
      concurrency: 1,
      pollIntervalMs: 60_000,
      limit: () => Promise.reject(new Error('the database is busy')),
    });

    expect(await w.limit()).toBe(1);
    expect(await w.pump()).toBe(1);
    expect(await statuses(queued.map((job) => job.id))).toEqual(['running', 'queued', 'queued']);
  });

  it('keeps what each job was measured to use with it when it ends, and nothing where it was not measured', async () => {
    const measured = await queue(1);
    const unmeasured = await queue(2);
    const started: string[] = [];
    const meter: JobMeter = {
      start: (jobId) => {
        started.push(jobId);
        return { stop: async () => (jobId === measured.id ? { peakMemoryMb: 612, cpuSeconds: 9.5 } : null) };
      },
    };
    const w = worker({ meter });

    expect(await w.pump()).toBe(2);
    await finish(w, measured.id);
    await finish(w, unmeasured.id);

    expect(started).toEqual([measured.id, unmeasured.id]);
    expect(await jobs.get(measured.id)).toMatchObject({ status: 'succeeded', peakMemoryMb: 612, cpuSeconds: 9.5 });
    expect(await jobs.get(unmeasured.id)).toMatchObject({ status: 'succeeded', peakMemoryMb: null, cpuSeconds: null });
    expect(await jobs.usageFiguresSince(0)).toEqual([{ peakMemoryMb: 612, cpuSeconds: 9.5, durationMs: expect.any(Number) }]);
  });
});

/**
 * Warm-ups of repos' caches (story 651) run in the room the jobs leave: one starts only when no
 * queued job can, and counts towards Jobs at once while it runs.
 */
describe('Warm-ups, in the room the jobs leave', () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let gateway: FakeWorkItemGateway;
  let finishers: Map<string, (outcome: StageOutcome) => void>;
  /** The warm-ups queued, oldest first, and each running one's way to finish, by its id. */
  let queuedWarmUps: string[];
  let warming: Map<string, { finish: () => void; signal: AbortSignal }>;

  const held: StageRunner = { run: (job) => new Promise((resolve) => finishers.set(job.id, resolve)) };
  const warmUps = {
    claim: async () => {
      const id = queuedWarmUps.shift();
      return id === undefined ? null : { id, run: (signal: AbortSignal) => new Promise<void>((resolve) => warming.set(id, { finish: resolve, signal })) };
    },
  };
  const worker = (hold?: () => Promise<{ paused: boolean; drain: null }>) =>
    new Worker(jobs, gateway, held, createLogger('silent'), { concurrency: 2, pollIntervalMs: 60_000, warmUps, ...(hold ? { hold } : {}), stopDeadlineMs: 1_000 });
  const queue = (workItemId: number) => {
    gateway.add({ project: PROJECT, id: workItemId, title: `Item ${workItemId}`, tags: ['factory:planning'] });
    return jobs.create({ project: PROJECT, workItemId, repo: 'Contoso Web', stage: 'plan', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: Date.now() });
  };
  const until = async (done: () => boolean | Promise<boolean>) => {
    while (!(await done())) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };

  beforeEach(async () => {
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
    gateway = new FakeWorkItemGateway();
    finishers = new Map();
    queuedWarmUps = [];
    warming = new Map();
  });

  afterEach(async () => {
    for (const finisher of finishers.values()) {
      finisher({ status: 'succeeded', summary: 'Planned.' });
    }
    for (const entry of warming.values()) {
      entry.finish();
    }
    handle.close();
  });

  it('starts a warm-up only once no queued job can start, and counts it as one running', async () => {
    const job = await queue(1);
    queuedWarmUps.push('w1', 'w2', 'w3');
    const w = worker();

    expect(await w.pump()).toBe(1);
    expect((await jobs.get(job.id))!.status).toBe('running');
    expect([...warming.keys()]).toEqual(['w1']);

    // Both places are taken: a job queued now waits for one.
    const next = await queue(2);
    expect(await w.pump()).toBe(0);
    expect((await jobs.get(next.id))!.status).toBe('queued');

    // The warm-up finishes: the worker looks again by itself, and the job takes its place before the next warm-up.
    warming.get('w1')!.finish();
    warming.delete('w1');
    await until(async () => (await jobs.get(next.id))!.status === 'running');
    expect([...warming.keys()]).toEqual([]);
    expect(queuedWarmUps).toEqual(['w2', 'w3']);
  });

  it('starts none while the queue is paused', async () => {
    queuedWarmUps.push('w1');
    const w = worker(async () => ({ paused: true, drain: null }));

    expect(await w.pump()).toBe(0);
    expect(warming.size).toBe(0);
    expect(queuedWarmUps).toEqual(['w1']);
  });

  it('stops the warm-ups running when the worker stops', async () => {
    queuedWarmUps.push('w1', 'w2');
    const w = worker();
    await w.pump();
    expect([...warming.keys()]).toEqual(['w1', 'w2']);
    for (const [, entry] of warming) {
      entry.signal.addEventListener('abort', () => entry.finish());
    }

    await w.stop();

    expect([...warming.values()].map((entry) => entry.signal.aborted)).toEqual([true, true]);
  });
});

/**
 * A review that waits for its pull request's pipeline run, once its agent has answered, takes none
 * of the places of Jobs at once from then on (`StageProgress`, `placesTaken`): a queued job or a
 * warm-up starts in its place. It is a running job in every other way.
 */
describe('A job that waits for something outside the factory, outside Jobs at once', () => {
  const RUN = { kind: 'pipeline' as const, run: '20261206.3', until: Date.now() + 45 * 60_000 };
  let handle: DbHandle;
  let jobs: JobRepository;
  let gateway: FakeWorkItemGateway;
  /** Each running stage, by its job's id: its way to finish, what it tells the worker with, and its signal. */
  let stages: Map<string, { finish: (outcome: StageOutcome) => void; progress: StageProgress; signal: AbortSignal }>;
  let queuedWarmUps: string[];
  let warming: Map<string, () => void>;
  let hold: Hold;

  /** A stage that runs until the test finishes it, or until it is cancelled. */
  const held: StageRunner = {
    run: (job, _workItem, signal, _settings, progress) =>
      new Promise((resolve) => {
        stages.set(job.id, { finish: resolve, progress: progress!, signal });
        signal.addEventListener('abort', () => resolve({ status: 'failed', error: 'The job was cancelled while it waited.', reason: 'cancelled' }), { once: true });
      }),
  };
  const warmUps = {
    claim: async () => {
      const id = queuedWarmUps.shift();
      return id === undefined ? null : { id, run: () => new Promise<void>((resolve) => warming.set(id, resolve)) };
    },
  };
  const worker = (concurrency = 1) => new Worker(jobs, gateway, held, createLogger('silent'), { concurrency, pollIntervalMs: 60_000, warmUps, hold: () => hold, stopDeadlineMs: 1_000 });
  const queue = (workItemId: number, stage: 'review' | 'plan' = 'plan') => {
    gateway.add({ project: PROJECT, id: workItemId, title: `Item ${workItemId}`, tags: [`factory:${stage === 'review' ? 'reviewing' : 'planning'}`] });
    return jobs.create({ project: PROJECT, workItemId, repo: 'Contoso Web', stage, triggeredBy: 'owner@example.com', triggerTag: `factory:${stage}`, triggeredAt: Date.now() });
  };
  const until = async (done: () => boolean | Promise<boolean>) => {
    while (!(await done())) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const statusOf = async (id: string) => (await jobs.get(id))!.status;
  /** The stage of a job the worker has taken, once it has started. */
  const stageOf = async (id: string) => {
    await until(() => stages.has(id));
    return stages.get(id)!;
  };
  /** A review the worker has started, whose agent has answered: it now waits for the pipeline run. */
  const waitingReview = async (w: Worker, workItemId = 1) => {
    const review = await queue(workItemId, 'review');
    // A look at the queue that was under way when the job was queued may have missed it: look until it has started.
    await until(async () => {
      await w.pump();
      return stages.has(review.id);
    });
    await stages.get(review.id)!.progress.waiting(RUN);
    return review;
  };

  beforeEach(async () => {
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
    gateway = new FakeWorkItemGateway();
    stages = new Map();
    queuedWarmUps = [];
    warming = new Map();
    hold = { paused: false, drain: null };
  });

  afterEach(async () => {
    for (const stage of stages.values()) {
      stage.finish({ status: 'succeeded', summary: 'Done.' });
    }
    for (const finish of warming.values()) {
      finish();
    }
    handle.close();
  });

  it('gives its place to the next queued job as soon as it waits, says what it waits for, and takes no place back', async () => {
    const w = worker();
    const review = await queue(1, 'review');
    const second = await queue(2);
    const third = await queue(3);
    expect(await w.pump()).toBe(1);
    expect([await statusOf(review.id), await statusOf(second.id)]).toEqual(['running', 'queued']);
    expect(w.busyCount).toBe(1);

    // The agent has answered, and the review waits: the worker looks at the queue by itself.
    await (await stageOf(review.id)).progress.waiting(RUN);
    await until(async () => (await statusOf(second.id)) === 'running');

    expect(await jobs.get(review.id)).toMatchObject({ status: 'running', waitingSince: expect.any(Number), waitingFor: RUN });
    expect(w.activeCount).toBe(2);
    expect(w.busyCount).toBe(1);
    // The one place is the second job's: the third waits for it.
    expect(await w.pump()).toBe(0);
    expect(await statusOf(third.id)).toBe('queued');

    // The run finished: the review posts, with no place. The wait is cleared, and nothing else changes.
    await stages.get(review.id)!.progress.waiting(null);
    expect(await jobs.get(review.id)).toMatchObject({ status: 'running', waitingSince: null, waitingFor: null });
    expect(w.busyCount).toBe(1);
    expect(await w.pump()).toBe(0);

    // The second job ends while the review is still posting: its place goes to the third.
    (await stageOf(second.id)).finish({ status: 'succeeded', summary: 'Planned.' });
    await until(async () => (await statusOf(second.id)) === 'succeeded');
    expect(await w.pump()).toBe(1);
    expect([await statusOf(review.id), await statusOf(third.id)]).toEqual(['running', 'running']);

    stages.get(review.id)!.finish({ status: 'succeeded', summary: 'Reviewed.' });
    await until(async () => (await statusOf(review.id)) === 'succeeded');
    await until(() => w.activeCount === 1);
    expect(w.busyCount).toBe(1);
  });

  it('gives its place to a warm-up when no job is queued', async () => {
    queuedWarmUps.push('w1');
    const w = worker();
    const review = await queue(1, 'review');
    expect(await w.pump()).toBe(1);
    expect(warming.size).toBe(0);

    await (await stageOf(review.id)).progress.waiting(RUN);
    await until(() => warming.has('w1'));

    expect(await statusOf(review.id)).toBe('running');
  });

  it('starts nothing in its place while the queue is paused, and still finishes', async () => {
    const w = worker();
    const review = await waitingReview(w);
    hold = { paused: true, drain: null };
    const next = await queue(2);

    expect(await w.pump()).toBe(0);
    expect(await statusOf(next.id)).toBe('queued');

    stages.get(review.id)!.finish({ status: 'succeeded', summary: 'Reviewed.' });
    await until(async () => (await statusOf(review.id)) === 'succeeded');
    expect(await jobs.get(review.id)).toMatchObject({ waitingSince: null, waitingFor: null });
  });

  it("is a running job to a drain: nothing starts in its place, and the drain's deadline cancels it", async () => {
    const w = worker();
    const review = await waitingReview(w);
    const next = await queue(2);
    const drain = { startedAt: Date.now(), deadline: Date.now() + 60_000, by: 'admin-command', reason: null };
    hold = { paused: false, drain };

    expect(await w.pump()).toBe(0);
    expect([await statusOf(review.id), await statusOf(next.id)]).toEqual(['running', 'queued']);
    // Still marked as running, which is what the drain command waits for.
    expect((await jobs.list({ status: ['running'] })).map((job) => job.id)).toEqual([review.id]);

    hold = { paused: false, drain: { ...drain, deadline: Date.now() - 1 } };
    await w.pump();
    await until(async () => (await statusOf(review.id)) === 'cancelled');

    expect(await jobs.get(review.id)).toMatchObject({ status: 'cancelled', waitingSince: null, waitingFor: null });
    expect(await statusOf(next.id)).toBe('queued');
  });

  it('is cancelled as a running job is, by a person and by a stop', async () => {
    const w = worker(2);
    const byPerson = await waitingReview(w, 1);
    const byStop = await waitingReview(w, 2);

    expect(w.cancel(byPerson.id)).toBe(true);
    await until(async () => (await statusOf(byPerson.id)) === 'cancelled');
    expect(await jobs.get(byPerson.id)).toMatchObject({ status: 'cancelled', waitingSince: null, waitingFor: null });

    await w.stop();
    expect(await jobs.get(byStop.id)).toMatchObject({ status: 'cancelled', waitingSince: null, waitingFor: null });
  });

  it('is put back in the queue like any running job when the service stopped without cancelling it, waiting for nothing', async () => {
    // What a run of the service that was killed left: a review marked as running and as waiting.
    const review = await queue(1, 'review');
    await jobs.claimNext();
    await jobs.startWaiting(review.id, RUN);

    expect(await worker().recoverInterrupted()).toEqual({ requeued: 1, failed: 0 });

    expect(await jobs.get(review.id)).toMatchObject({ status: 'queued', interruptions: 1, waitingSince: null, waitingFor: null });
  });
});
