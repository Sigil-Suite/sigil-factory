// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from './client.js';
import { defaultJobSettings } from './job-settings.js';
import { JobRepository, textSha256, type NewJob } from './jobs.js';
import { ReferenceRuns } from '../reference/store.js';
import { jobTexts } from './schema.js';
import { openTestDatabase } from './testing.js';

const sample: NewJob = {
  project: 'Contoso Labs',
  workItemId: 42,
  repo: 'Contoso Web',
  stage: 'plan',
  triggeredBy: 'someone@example.com',
  triggerTag: 'factory:plan',
  triggeredAt: 1_000,
};

describe('JobRepository', () => {
  let handle: DbHandle;
  let clock: number;
  let repo: JobRepository;

  beforeEach(async () => {
    handle = await openTestDatabase();
    clock = 10_000;
    repo = new JobRepository(handle.db, () => clock);
  });

  afterEach(() => handle.close());

  it('creates a queued job with its provenance', async () => {
    const job = await repo.create(sample);
    expect(job.status).toBe('queued');
    expect(job.triggeredBy).toBe('someone@example.com');
    expect(job.triggerTag).toBe('factory:plan');
    expect(job.createdAt).toBe(10_000);
    expect(await repo.get(job.id)).toEqual(job);
  });

  it('marks a job as automatic only when it is created as one', async () => {
    const asked = await repo.create(sample);
    const automatic = await repo.create({ ...sample, stage: 'review', triggeredBy: 'factory', triggerTag: 'factory:review', automatic: true });

    expect(asked.automatic).toBe(false);
    expect((await repo.get(automatic.id))?.automatic).toBe(true);
  });

  describe("the reference suite's jobs", () => {
    /** The suite records a work item it created as its run's, as it does before it tags it. */
    const recordItem = (runId: string, workItemId: number, project = 'Contoso Labs') => new ReferenceRuns(handle.db).addItem({ runId, project, repo: 'Reference', workItemId, at: clock });
    const finished = async (job: { id: string }, costUsd: number, status: 'succeeded' | 'failed' = 'succeeded') => {
      await repo.claimNext();
      return repo.finish(job.id, { status, costUsd });
    };

    it("gives a job of a work item the suite created the run's ID, however the job comes to be created, and real work none", async () => {
      const before = await repo.create(sample);
      await recordItem('gywjx', 42);

      const first = await repo.create(sample);
      const automatic = await repo.create({ ...sample, stage: 'review', triggeredBy: 'factory', triggerTag: 'factory:review', automatic: true });
      const sameIdElsewhere = await repo.create({ ...sample, project: 'Sigil Docs' });
      const otherItem = await repo.create({ ...sample, workItemId: 43 });

      expect([first, automatic].map((job) => job.referenceRunId)).toEqual(['gywjx', 'gywjx']);
      expect((await repo.get(first.id))?.referenceRunId).toBe('gywjx');
      // A job created before the item was recorded, as every job from before this change was, stays an ordinary job.
      expect([before, sameIdElsewhere, otherItem].map((job) => job.referenceRunId)).toEqual([null, null, null]);
    });

    it('leaves them out of the list only when asked, and lists the jobs of a run', async () => {
      const work = await repo.create(sample);
      await recordItem('gywjx', 43);
      const suite = await repo.create({ ...sample, workItemId: 43 });

      expect((await repo.search({})).jobs.map((job) => job.id).sort()).toEqual([work.id, suite.id].sort());
      expect(await repo.search({ referenceSuite: false })).toMatchObject({ jobs: [{ id: work.id }], total: 1 });
      expect((await repo.search({ referenceSuite: true })).total).toBe(2);
      expect((await repo.forReferenceRuns(['gywjx'])).map((job) => job.id)).toEqual([suite.id]);
      expect(await repo.forReferenceRuns([])).toEqual([]);
    });

    it("counts their spend apart from real work's, and the daily cost cap's total counts both", async () => {
      const work = await repo.create(sample);
      await finished(work, 1.25);
      await recordItem('gywjx', 43);
      const suite = await repo.create({ ...sample, workItemId: 43 });
      await finished(suite, 0.75, 'failed');

      const statistics = await repo.statistics(0);
      expect(statistics.totals).toMatchObject({ jobs: 1, succeeded: 1, failed: 0, costUsd: 1.25 });
      expect(statistics.byStage).toEqual([expect.objectContaining({ stage: 'plan', jobs: 1, costUsd: 1.25 })]);
      expect(await repo.referenceSuiteSince(0)).toEqual({ jobs: 1, costUsd: 0.75 });
      expect(await repo.referenceSuiteSince(clock + 1)).toEqual({ jobs: 0, costUsd: 0 });
      expect((await repo.finishedSince(0)).map((job) => job.referenceRunId).sort()).toEqual(['gywjx', null].sort());
      // What the daily cost cap is held to: real money, whoever spent it.
      expect(await repo.costSince(0)).toBe(2);
    });
  });

  it('claims queued jobs oldest first and marks them running', async () => {
    const first = await repo.create(sample);
    clock = 11_000;
    const second = await repo.create({ ...sample, workItemId: 43 });
    clock = 12_000;

    const claimed = await repo.claimNext();
    expect(claimed?.id).toBe(first.id);
    expect(claimed?.status).toBe('running');
    expect(claimed?.startedAt).toBe(12_000);
    expect((await repo.claimNext())?.id).toBe(second.id);
    expect(await repo.claimNext()).toBeUndefined();
  });

  it('never hands the same job to two concurrent claims', async () => {
    await repo.create(sample);
    const claims = await Promise.all([repo.claimNext(), repo.claimNext(), repo.claimNext()]);
    expect(claims.filter((job) => job !== undefined)).toHaveLength(1);
  });

  it('reports whether a work item already has an active job', async () => {
    expect(await repo.hasActiveJob('Contoso Labs', 42)).toBe(false);
    const job = await repo.create(sample);
    expect(await repo.hasActiveJob('Contoso Labs', 42)).toBe(true);
    await repo.claimNext();
    expect(await repo.hasActiveJob('Contoso Labs', 42)).toBe(true);
    await repo.finish(job.id, { status: 'succeeded' });
    expect(await repo.hasActiveJob('Contoso Labs', 42)).toBe(false);
  });

  it('records the outcome, usage and duration when a job finishes', async () => {
    const job = await repo.create(sample);
    clock = 20_000;
    await repo.claimNext();
    clock = 65_000;
    const done = await repo.finish(job.id, {
      status: 'succeeded',
      costUsd: 0.74,
      numTurns: 9,
      inputTokens: 1200,
      branch: 'factory/42-x',
    });
    expect(done.status).toBe('succeeded');
    expect(done.costUsd).toBe(0.74);
    expect(done.numTurns).toBe(9);
    expect(done.branch).toBe('factory/42-x');
    expect(done.finishedAt).toBe(65_000);
    expect(done.durationMs).toBe(45_000);
  });

  it("counts the fix jobs finished since the last implement, leaving out a Feature run's catch-ups of its branch", async () => {
    const finished = async (job: Partial<NewJob>) => {
      const created = await repo.create({ ...sample, ...job });
      await repo.finish(created.id, { status: 'failed' });
      return created;
    };
    await finished({ stage: 'fix', triggerTag: 'factory:fix' });
    await finished({ stage: 'implement', triggerTag: 'factory:implement' });
    await finished({ stage: 'fix', triggerTag: 'factory:fix' });
    const current = await repo.create({ ...sample, stage: 'fix', triggerTag: 'factory:fix' });
    expect(await repo.countFixAttempts('Contoso Labs', 42, current.id)).toBe(1);

    // The Feature's catch-ups in implement are fix jobs of the Feature, but no attempt at its pull request.
    const feature = { workItemId: 70, workItemType: 'Feature', workItemTitle: 'Export' };
    await finished({ ...feature, stage: 'fix', triggerTag: 'factory:implement', automatic: true });
    await finished({ ...feature, stage: 'fix', triggerTag: 'factory:implement', automatic: true });
    await finished({ ...feature, stage: 'fix', triggerTag: 'factory:fix' });
    expect(await repo.countFixAttempts('Contoso Labs', 70, 'none')).toBe(1);
  });

  it('does not overwrite a job that already finished', async () => {
    const job = await repo.create(sample);
    await repo.claimNext();
    await repo.finish(job.id, { status: 'cancelled' });
    const again = await repo.finish(job.id, { status: 'succeeded' });
    expect(again.status).toBe('cancelled');
  });

  it('counts the interruptions of a running job, and puts it back in the queue', async () => {
    const job = await repo.create(sample);
    await repo.claimNext();

    expect((await repo.countInterruption(job.id))?.interruptions).toBe(1);
    expect((await repo.countInterruption(job.id))?.interruptions).toBe(2);
    const requeued = await repo.requeue(job.id);
    expect(requeued).toMatchObject({ status: 'queued', startedAt: null, interruptions: 2, attempts: 0 });

    // Only a running job is counted or put back.
    expect(await repo.countInterruption(job.id)).toBeUndefined();
    expect(await repo.requeue(job.id)).toBeUndefined();
    expect((await repo.get(job.id))?.interruptions).toBe(2);
  });

  describe('a job that waits for something outside the factory', () => {
    const RUN = { kind: 'pipeline' as const, run: '20261206.3', until: 2_710_000 };

    it('records since when and for what, keeps the start when what it waits for changes, and counts it', async () => {
      const job = await repo.create({ ...sample, stage: 'review' });
      await repo.claimNext();
      expect(await repo.countWaiting()).toBe(0);

      clock = 12_000;
      await repo.startWaiting(job.id, { ...RUN, run: null });
      expect(await repo.get(job.id)).toMatchObject({ status: 'running', waitingSince: 12_000, waitingFor: { kind: 'pipeline', run: null, until: 2_710_000 }, waitedMs: 0 });
      expect(await repo.countWaiting()).toBe(1);

      // The run of the commit appeared: the wait is the same one.
      clock = 40_000;
      await repo.startWaiting(job.id, RUN);
      expect(await repo.get(job.id)).toMatchObject({ waitingSince: 12_000, waitingFor: RUN, waitedMs: 0 });
      expect(await repo.countWaiting()).toBe(1);
    });

    it('clears the wait when it is over, and adds how long it lasted to what the job has waited', async () => {
      const job = await repo.create({ ...sample, stage: 'review' });
      await repo.claimNext();
      clock = 12_000;
      await repo.startWaiting(job.id, RUN);
      clock = 72_000;
      await repo.stopWaiting(job.id);

      expect(await repo.get(job.id)).toMatchObject({ status: 'running', waitingSince: null, waitingFor: null, waitedMs: 60_000 });
      expect(await repo.countWaiting()).toBe(0);
      // A job that is not waiting is left as it is.
      clock = 99_000;
      await repo.stopWaiting(job.id);
      expect((await repo.get(job.id))?.waitedMs).toBe(60_000);
    });

    it('records no wait for a job that is not running', async () => {
      const queued = await repo.create(sample);
      await repo.startWaiting(queued.id, RUN);
      expect(await repo.get(queued.id)).toMatchObject({ status: 'queued', waitingSince: null, waitingFor: null });

      await repo.claimNext();
      await repo.finish(queued.id, { status: 'succeeded' });
      await repo.startWaiting(queued.id, RUN);
      expect(await repo.get(queued.id)).toMatchObject({ status: 'succeeded', waitingSince: null, waitingFor: null });
    });

    it('leaves no job waiting once it stops running: finished, cancelled, postponed or put back after an interruption', async () => {
      const waiting = async (workItemId: number) => {
        clock = 10_000;
        const job = await repo.create({ ...sample, workItemId, stage: 'review' });
        await repo.claimNext();
        clock = 20_000;
        await repo.startWaiting(job.id, RUN);
        clock = 50_000;
        return job;
      };
      const over = { waitingSince: null, waitingFor: null, waitedMs: 30_000 };

      const finished = await waiting(1);
      expect(await repo.finish(finished.id, { status: 'succeeded' })).toMatchObject({ status: 'succeeded', durationMs: 40_000, ...over });
      const cancelled = await waiting(2);
      expect(await repo.finish(cancelled.id, { status: 'cancelled' })).toMatchObject({ status: 'cancelled', ...over });
      const postponed = await waiting(3);
      expect(await repo.postpone(postponed.id, 90_000)).toMatchObject({ status: 'queued', ...over });
      // The service stopped without cancelling it: at the next start it is put back, and waits for nothing.
      const interrupted = await waiting(4);
      await repo.countInterruption(interrupted.id);
      expect(await repo.requeue(interrupted.id)).toMatchObject({ status: 'queued', interruptions: 1, ...over });
      expect(await repo.countWaiting()).toBe(0);
    });

    it("leaves the wait out of how long a job held a place, for the recommendation's figures", async () => {
      const reviewed = await repo.create({ ...sample, stage: 'review' });
      await repo.claimNext();
      // Five minutes of the agent, then forty of waiting for the pipeline run.
      clock = 10_000 + 5 * 60_000;
      await repo.startWaiting(reviewed.id, RUN);
      clock += 40 * 60_000;
      await repo.stopWaiting(reviewed.id);
      await repo.finish(reviewed.id, { status: 'succeeded', peakMemoryMb: 800, cpuSeconds: 120 });
      const plain = await repo.create(sample);
      await repo.claimNext();
      clock += 60_000;
      await repo.finish(plain.id, { status: 'succeeded', peakMemoryMb: 500, cpuSeconds: 30 });

      expect((await repo.get(reviewed.id))?.durationMs).toBe(45 * 60_000);
      expect(await repo.usageFiguresSince(0)).toEqual(
        expect.arrayContaining([
          { peakMemoryMb: 800, cpuSeconds: 120, durationMs: 5 * 60_000 },
          { peakMemoryMb: 500, cpuSeconds: 30, durationMs: 60_000 },
        ]),
      );
    });
  });

  it('gives the latest job of each work item and whether the item has one queued or running', async () => {
    const old = await repo.create(sample);
    await repo.claimNext();
    await repo.finish(old.id, { status: 'failed', error: 'It broke.' });
    clock = 11_000;
    const latest = await repo.create(sample);
    await repo.claimNext();
    await repo.finish(latest.id, { status: 'succeeded' });
    clock = 12_000;
    const other = await repo.create({ ...sample, workItemId: 43 });

    const found = await repo.latestForWorkItems([
      { project: 'Contoso Labs', workItemId: 42 },
      { project: 'Contoso Labs', workItemId: 43 },
      { project: 'Contoso Labs', workItemId: 44 },
    ]);

    expect(found.get('Contoso Labs#42')).toMatchObject({ latest: { id: latest.id, status: 'succeeded' }, active: false });
    expect(found.get('Contoso Labs#43')).toMatchObject({ latest: { id: other.id, status: 'queued' }, active: true });
    expect(found.has('Contoso Labs#44')).toBe(false);
  });

  it('filters and counts jobs by status, newest first', async () => {
    const a = await repo.create(sample);
    clock = 11_000;
    const b = await repo.create({ ...sample, workItemId: 43 });
    await repo.claimNext();
    expect((await repo.list()).map((j) => j.id)).toEqual([b.id, a.id]);
    expect((await repo.list({ status: ['running'] })).map((j) => j.id)).toEqual([a.id]);
    expect((await repo.list({ status: ['queued'] })).map((j) => j.id)).toEqual([b.id]);
    expect(await repo.countByStatus('running')).toBe(1);
    expect(await repo.countByStatus('failed')).toBe(0);
  });

  it('counts every work item that has jobs, however few the list is limited to', async () => {
    expect(await repo.countWorkItems()).toBe(0);
    await repo.create(sample);
    await repo.create({ ...sample, stage: 'implement' });
    clock = 11_000;
    await repo.create({ ...sample, workItemId: 43 });
    clock = 12_000;
    // The same number in another project is another work item.
    await repo.create({ ...sample, project: 'Other Project' });

    expect(await repo.countWorkItems()).toBe(3);
    expect((await repo.workItems(2)).map((item) => `${item.project}/${item.workItemId}`)).toEqual(['Other Project/42', 'Contoso Labs/43']);
  });

  describe('what a job keeps for its record', () => {
    const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

    it('keeps the plan a plan job wrote and the plan an implement job built from, and none for a job with neither', async () => {
      const planned = await repo.create({ ...sample, stage: 'plan' });
      const built = await repo.create({ ...sample, workItemId: 43 });
      const other = await repo.create({ ...sample, workItemId: 44 });
      await repo.claimNext();
      await repo.claimNext();
      await repo.claimNext();

      await repo.finish(planned.id, { status: 'succeeded', plan: { role: 'wrote', id: 77, type: 'Plan', rev: 2, state: 'Draft', superseded: { id: 70, type: 'Plan' } } });
      await repo.recordPlan(built.id, { role: 'built', id: 77, type: 'Plan', rev: 3, state: 'Approved' });
      await repo.finish(other.id, { status: 'succeeded' });

      expect((await repo.get(planned.id))?.plan).toEqual({ role: 'wrote', id: 77, type: 'Plan', rev: 2, state: 'Draft', superseded: { id: 70, type: 'Plan' } });
      expect((await repo.get(built.id))?.plan).toEqual({ role: 'built', id: 77, type: 'Plan', rev: 3, state: 'Approved' });
      expect((await repo.get(other.id))?.plan).toBeNull();
    });

    it('stores what the agent was told, each text once by its SHA-256, and the job\u2019s reference to each', async () => {
      const first = await repo.create(sample);
      const second = await repo.create({ ...sample, workItemId: 43 });
      const instructions = 'You are the plan stage.\n\n## Guidance\nBe brief. \u00e9';

      expect(await repo.recordInstructions(first.id, { instructions, task: 'Plan 42.' })).toEqual({ instructionsSha256: sha(instructions), taskSha256: sha('Plan 42.') });
      clock = 20_000;
      await repo.recordInstructions(second.id, { instructions, task: 'Plan 43.' });

      expect(await repo.get(first.id)).toMatchObject({ instructionsSha256: sha(instructions), taskSha256: sha('Plan 42.') });
      expect(await repo.get(second.id)).toMatchObject({ instructionsSha256: sha(instructions), taskSha256: sha('Plan 43.') });
      const rows = await handle.db.select().from(jobTexts);
      expect(rows.map((row) => [row.text, row.createdAt, row.lastUsedAt]).sort()).toEqual([
        ['Plan 42.', 10_000, 10_000],
        ['Plan 43.', 20_000, 20_000],
        // Stored once, when first given, and marked used again when given again.
        [instructions, 10_000, 20_000],
      ].sort());
      expect(textSha256(instructions)).toBe(sha(instructions));
    });

    it('replaces the references when the run starts again, and stores no instructions when there are none', async () => {
      const job = await repo.create(sample);
      await repo.recordInstructions(job.id, { instructions: 'First.', task: 'Task.' });
      await repo.recordInstructions(job.id, { instructions: null, task: 'Task again.' });
      expect(await repo.get(job.id)).toMatchObject({ instructionsSha256: null, taskSha256: sha('Task again.') });
    });

    it('reads the texts of the given hashes, leaving out what it does not hold', async () => {
      const job = await repo.create(sample);
      const { instructionsSha256, taskSha256 } = await repo.recordInstructions(job.id, { instructions: 'Instructions.', task: 'Task.' });
      const found = await repo.texts([instructionsSha256, taskSha256, null, 'f'.repeat(64), taskSha256]);
      expect([...found.entries()].sort()).toEqual([
        [sha('Instructions.'), 'Instructions.'],
        [sha('Task.'), 'Task.'],
      ].sort());
      expect((await repo.texts([])).size).toBe(0);
    });

    it('stores the settings a job ran with and the comment posted as its result', async () => {
      const job = await repo.create(sample);
      expect(await repo.get(job.id)).toMatchObject({ settings: null, resultComment: null, instructionsSha256: null, taskSha256: null });
      const settings = { ...defaultJobSettings(), setupCommands: ['npm ci'], verifyCommands: ['npm test'] };
      await repo.recordSettings(job.id, settings);
      await repo.recordResultComment(job.id, '## Plan\n\n1. Do it.');
      expect(await repo.get(job.id)).toMatchObject({ settings: JSON.parse(JSON.stringify(settings)), resultComment: '## Plan\n\n1. Do it.' });
    });
  });

  it('appends events with increasing sequence numbers per job', async () => {
    const job = await repo.create(sample);
    const other = await repo.create({ ...sample, workItemId: 43 });
    await repo.appendEvent(job.id, 'assistant', { text: 'hello' });
    await repo.appendEvent(job.id, 'tool_use', { name: 'Read' });
    await repo.appendEvent(other.id, 'assistant', { text: 'separate' });

    const events = await repo.listEvents(job.id);
    expect(events.map((e) => e.seq)).toEqual([1, 2]);
    expect(events[0]?.payload).toEqual({ text: 'hello' });
    expect((await repo.listEvents(job.id, 1)).map((e) => e.type)).toEqual(['tool_use']);
    expect((await repo.listEvents(other.id)).map((e) => e.seq)).toEqual([1]);
  });

  it('knows the last pull request the factory worked on for a work item', async () => {
    expect(await repo.lastPullRequest(sample.project, sample.workItemId)).toBeNull();
    const finished = async (input: NewJob, pullRequestId?: number) => {
      const job = await repo.create(input);
      await repo.claimNext();
      await repo.finish(job.id, { status: 'succeeded', pullRequestId });
    };
    await finished({ ...sample, stage: 'implement' }, 7);
    await finished({ ...sample, stage: 'implement', workItemId: 43 }, 99);
    await finished({ ...sample, stage: 'implement', project: 'Other' }, 98);
    expect(await repo.lastPullRequest(sample.project, sample.workItemId)).toBe(7);

    // A later job on a newer pull request wins; one that touched none changes nothing.
    clock += 1_000;
    await finished({ ...sample, stage: 'implement' }, 12);
    clock += 1_000;
    await finished({ ...sample, stage: 'release-notes' });
    expect(await repo.lastPullRequest(sample.project, sample.workItemId)).toBe(12);
  });

  describe("the jobs of a Feature run", () => {
    it('marks a job with the run whose phase queued it, and lists the run\'s jobs oldest first, whatever became of them', async () => {
      const outside = await repo.create(sample);
      const own = await repo.create({ ...sample, workItemId: 70, stage: 'refine', featureRunId: 'run-1' });
      clock = 11_000;
      const story = await repo.create({ ...sample, workItemId: 71, stage: 'refine', featureRunId: 'run-1' });
      await repo.create({ ...sample, workItemId: 80, stage: 'refine', featureRunId: 'run-2' });
      await repo.finish(own.id, { status: 'failed', error: 'It broke.' });

      expect(outside).toMatchObject({ featureRunId: null, featureRunReportedAt: null });
      expect(own).toMatchObject({ featureRunId: 'run-1', featureRunReportedAt: null });
      expect((await repo.forFeatureRun('run-1')).map((job) => [job.id, job.status])).toEqual([
        [own.id, 'failed'],
        [story.id, 'queued'],
      ]);
      expect(await repo.forFeatureRun('no-such-run')).toEqual([]);
    });

    it('says whether a job of the run is still queued or running', async () => {
      const own = await repo.create({ ...sample, workItemId: 70, stage: 'refine', featureRunId: 'run-1' });
      const story = await repo.create({ ...sample, workItemId: 71, stage: 'refine', featureRunId: 'run-1' });
      await repo.create({ ...sample, workItemId: 80, stage: 'refine', featureRunId: 'run-2' });

      await repo.finish(own.id, { status: 'succeeded' });
      expect(await repo.hasActiveFeatureRunJob('run-1')).toBe(true);
      await repo.claimNext();
      expect(await repo.hasActiveFeatureRunJob('run-1')).toBe(true);
      await repo.finish(story.id, { status: 'cancelled' });

      expect(await repo.hasActiveFeatureRunJob('run-1')).toBe(false);
      expect(await repo.hasActiveFeatureRunJob('run-2')).toBe(true);
      expect(await repo.hasActiveFeatureRunJob('no-such-run')).toBe(false);
    });

    it("records when the run had dealt with a job's end, for that job alone", async () => {
      const own = await repo.create({ ...sample, workItemId: 70, stage: 'refine', featureRunId: 'run-1' });
      const story = await repo.create({ ...sample, workItemId: 71, stage: 'refine', featureRunId: 'run-1' });
      clock = 12_000;

      await repo.markReportedToFeatureRun(story.id);

      expect((await repo.get(story.id))!.featureRunReportedAt).toBe(12_000);
      expect((await repo.get(own.id))!.featureRunReportedAt).toBeNull();
    });
  });

  describe('the previous run of a stage', () => {
    /** A job that ran to its end at `finishedAt`, leaving the agent's answer in its transcript. */
    const ran = async (input: NewJob, finishedAt: number, status: 'succeeded' | 'failed' = 'succeeded', answer: string | null = 'An answer.') => {
      const job = await repo.create(input);
      await repo.claimNext();
      await repo.appendEvent(job.id, 'assistant', { content: [{ type: 'text', text: 'Thinking.' }] });
      if (answer !== null) {
        await repo.appendEvent(job.id, 'result', { subtype: 'success', text: answer });
      }
      clock = finishedAt;
      await repo.finish(job.id, { status });
      return job;
    };

    it('is the latest job of the same stage that succeeded for the work item, with what the agent wrote', async () => {
      await ran(sample, 20_000, 'succeeded', 'The first plan.');
      const second = await ran(sample, 30_000, 'succeeded', 'The second plan.');
      await ran(sample, 40_000, 'failed', 'Not a plan.');
      await ran({ ...sample, stage: 'refine' }, 50_000, 'succeeded', 'A refinement.');
      await ran({ ...sample, workItemId: 43 }, 60_000, 'succeeded', 'Another item’s plan.');
      await ran({ ...sample, project: 'Other' }, 70_000, 'succeeded', 'Another project’s plan.');
      const current = await repo.create(sample);

      expect(await repo.previousRun(current)).toEqual({ jobId: second.id, finishedAt: 30_000, result: 'The second plan.' });
    });

    it('is null when the stage has not succeeded for the work item before, and never the job itself', async () => {
      const only = await ran(sample, 20_000);

      expect(await repo.previousRun(only)).toBeNull();
      expect(await repo.previousRun(await repo.create({ ...sample, stage: 'refine' }))).toBeNull();
    });

    it('has no result when the transcript was removed, or holds no answer', async () => {
      const earlier = await ran(sample, 20_000);
      await handle.db.run(`delete from job_events where job_id = '${earlier.id}'`);
      const current = await repo.create(sample);

      expect(await repo.previousRun(current)).toEqual({ jobId: earlier.id, finishedAt: 20_000, result: null });

      const silent = await ran(sample, 30_000, 'succeeded', null);
      expect(await repo.previousRun(current)).toEqual({ jobId: silent.id, finishedAt: 30_000, result: null });
    });

    it('records on a job that it is a rerun with feedback, and leaves other jobs alone', async () => {
      const earlier = await ran(sample, 20_000);
      const current = await repo.create(sample);
      expect(current).toMatchObject({ feedbackComments: null, previousJobId: null });

      await repo.markRerun(current.id, { feedbackComments: 3, previousJobId: earlier.id });

      expect(await repo.get(current.id)).toMatchObject({ feedbackComments: 3, previousJobId: earlier.id, status: 'queued' });
      expect(await repo.get(earlier.id)).toMatchObject({ feedbackComments: null, previousJobId: null });
    });
  });
});
