// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RetentionCounts } from '@sigil-factory/shared';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendAuditEntry } from '../audit/writer.js';
import type { DbHandle } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { PullRequestRecords } from '../db/pull-requests.js';
import { auditLog, jobEvents, jobs as jobsTable, jobTexts, referenceRuns, settings as settingsTable, slackMessages, slackThreads, webhookDeliveries } from '../db/schema.js';
import { OperationalState } from '../db/operational-state.js';
import { SettingsRepository } from '../db/settings.js';
import { SlackStore } from '../db/slack.js';
import { openTestDatabase } from '../db/testing.js';
import { ReferenceRuns } from '../reference/store.js';
import { clonePath } from '../workspace/folders.js';
import { noCounts, WORKSPACE_GRACE_MS } from './policy.js';
import { RetentionRunner, type RetentionOptions } from './runner.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 24, 12);
const counts = (set: Partial<RetentionCounts> = {}): RetentionCounts => ({ ...noCounts(), ...set });

describe('retention policy', () => {
  let handle: DbHandle;
  let clock: number;
  let jobs: JobRepository;
  let settings: SettingsRepository;
  let workDir: string | null;

  const now = () => clock;
  const runner = (options: Partial<RetentionOptions> = {}) => new RetentionRunner({ db: handle.db, now, ...options });
  /** Does `task` as if it were `daysAgo` days ago. */
  const at = async <T>(daysAgo: number, task: () => Promise<T>): Promise<T> => {
    clock = NOW - daysAgo * DAY;
    try {
      return await task();
    } finally {
      clock = NOW;
    }
  };

  const queuedJob = (daysAgo: number, workItemId = 42) =>
    at(daysAgo, () => jobs.create({ project: 'Contoso Labs', workItemId, repo: 'Contoso Web', stage: 'plan', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: clock }));
  const runningJob = (daysAgo: number, events = 2) =>
    at(daysAgo, async () => {
      const job = await queuedJob(daysAgo);
      await handle.db.update(jobsTable).set({ status: 'running', startedAt: clock }).where(eq(jobsTable.id, job.id));
      for (let index = 0; index < events; index += 1) {
        await jobs.appendEvent(job.id, 'assistant', { text: `message ${index}` });
      }
      return job;
    });
  /** A job that ran and finished `daysAgo` days ago, with a transcript of `events` messages. */
  const finishedJob = async (daysAgo: number, events = 3, status: 'succeeded' | 'failed' | 'cancelled' = 'succeeded') => {
    const job = await runningJob(daysAgo, events);
    return at(daysAgo, () => jobs.finish(job.id, { status, costUsd: 1.5 }));
  };
  const eventsOf = async (jobId: string) => (await jobs.listEvents(jobId)).length;
  const delivery = (daysAgo: number) => handle.db.insert(webhookDeliveries).values({ eventType: 'workitem.updated', resource: '42', result: 'accepted', payload: null, receivedAt: NOW - daysAgo * DAY });
  // Written through the chain itself, which takes any action name: these tests tell entries apart by theirs.
  const entry = (daysAgo: number, action: string) => at(daysAgo, () => appendAuditEntry(handle.db, { at: clock, actor: 'ana', action }));
  const auditActions = async () => (await handle.db.select().from(auditLog).orderBy(auditLog.id)).map((row) => row.action);

  beforeEach(async () => {
    handle = await openTestDatabase();
    clock = NOW;
    jobs = new JobRepository(handle.db, now);
    settings = new SettingsRepository(handle.db, now);
    workDir = null;
  });

  afterEach(() => {
    handle.close();
    if (workDir) {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  describe('with no period set', () => {
    it('removes nothing, however old, and writes nothing to the audit log', async () => {
      const old = await finishedJob(4000);
      await delivery(4000);
      await entry(4000, 'sign-in');

      expect(await runner().preview()).toEqual(noCounts());
      expect(await runner().apply('factory')).toEqual(noCounts());

      expect(await jobs.get(old.id)).toMatchObject({ status: 'succeeded', transcriptRemovedAt: null });
      expect(await eventsOf(old.id)).toBe(3);
      expect(await handle.db.select().from(webhookDeliveries)).toHaveLength(1);
      expect(await auditActions()).toEqual(['sign-in']);
    });

    it('still notes when it ran', async () => {
      const state = new OperationalState(handle.db);
      expect(await state.getRetentionLastRun()).toBeNull();
      await runner().apply('factory');
      expect(await state.getRetentionLastRun()).toEqual({ at: NOW, removed: noCounts(), heldByHolds: 0 });
    });

    it('removes nothing for a period below the minimum that reached the database some other way', async () => {
      await handle.db.insert(settingsTable).values([
        { key: 'retention/audit', value: '1', updatedAt: NOW },
        { key: 'retention/jobs', value: '0', updatedAt: NOW },
      ]);
      const old = await finishedJob(400);
      await entry(400, 'sign-in');

      expect(await settings.getRetentionPeriods()).toEqual({ transcripts: null, jobs: null, webhooks: null, audit: null });
      expect(await runner().apply('factory')).toEqual(noCounts());
      expect(await jobs.get(old.id)).toBeDefined();
      expect(await auditActions()).toEqual(['sign-in']);
    });
  });

  describe('transcripts', () => {
    beforeEach(() => settings.setRetentionPeriod('transcripts', 30));

    it('removes the transcript of a job that finished longer ago than the period, and keeps the job with its cost and outcome', async () => {
      const old = await finishedJob(31, 4, 'failed');
      const recent = await finishedJob(29);

      expect(await runner().preview()).toEqual(counts({ transcripts: 1 }));
      expect(await runner().apply('factory')).toEqual(counts({ transcripts: 1 }));

      expect(await eventsOf(old.id)).toBe(0);
      expect(await jobs.get(old.id)).toMatchObject({ status: 'failed', costUsd: 1.5, finishedAt: NOW - 31 * DAY, transcriptRemovedAt: NOW });
      expect(await eventsOf(recent.id)).toBe(3);
      expect((await jobs.get(recent.id))?.transcriptRemovedAt).toBeNull();
    });

    it("removes a failed holdout's output with the transcript, and keeps a recent one's", async () => {
      const failedHoldout = async (daysAgo: number) => {
        const job = await runningJob(daysAgo, 1);
        return at(daysAgo, () => jobs.finish(job.id, { status: 'failed', error: 'The holdout suite failed.', holdoutOutput: 'the scenario itself' }));
      };
      const old = await failedHoldout(31);
      const recent = await failedHoldout(29);

      await runner().apply('factory');

      expect(await jobs.get(old.id)).toMatchObject({ error: 'The holdout suite failed.', holdoutOutput: null, transcriptRemovedAt: NOW });
      expect(await jobs.get(recent.id)).toMatchObject({ holdoutOutput: 'the scenario itself', transcriptRemovedAt: null });
    });

    it('never touches a job that is queued or running, however long ago it started', async () => {
      const queued = await queuedJob(400);
      const running = await runningJob(400, 5);

      expect(await runner().apply('factory')).toEqual(noCounts());
      expect(await eventsOf(running.id)).toBe(5);
      expect((await jobs.get(running.id))?.transcriptRemovedAt).toBeNull();
      expect((await jobs.get(queued.id))?.transcriptRemovedAt).toBeNull();
    });

    it('does not say a transcript was removed from a job that never had one', async () => {
      const silent = await finishedJob(100, 0, 'cancelled');

      expect(await runner().apply('factory')).toEqual(noCounts());
      expect((await jobs.get(silent.id))?.transcriptRemovedAt).toBeNull();
    });

    it("keeps what a job pinned or was given of a plan's sources with the job, and removes them with it, never counting them as a transcript (story 900)", async () => {
      const plan = await finishedJob(31, 2);
      await handle.db.insert(jobEvents).values({ jobId: plan.id, seq: 99, type: 'sources', payload: { stage: 'plan', pinned: ['Contoso Labs/Contoso Docs@0123 /a.md'], notPinned: [], plan: { id: 7, rev: 1 } }, createdAt: NOW - 31 * DAY });

      expect(await runner().apply('factory')).toEqual(counts({ transcripts: 1 }));

      expect((await jobs.listEvents(plan.id)).map((event) => [event.type, event.payload])).toEqual([['sources', { stage: 'plan', pinned: ['Contoso Labs/Contoso Docs@0123 /a.md'], notPinned: [], plan: { id: 7, rev: 1 } }]]);
      expect(await jobs.get(plan.id)).toMatchObject({ transcriptRemovedAt: NOW });
      // What is kept is no transcript left to remove: the next run finds nothing.
      expect(await runner().preview()).toEqual(noCounts());
      expect(await runner().apply('factory')).toEqual(noCounts());
      // The job goes, and its sources with it.
      await settings.setRetentionPeriod('jobs', 30);
      expect(await runner().apply('factory')).toEqual(counts({ jobs: 1 }));
      expect(await handle.db.select().from(jobEvents)).toHaveLength(0);
    });

    it('leaves analytics as they were', async () => {
      await finishedJob(31);
      await finishedJob(40, 2, 'failed');
      const before = await jobs.statistics(0);

      await runner().apply('factory');
      expect(await jobs.statistics(0)).toEqual(before);
    });
  });

  describe('job records', () => {
    beforeEach(() => settings.setRetentionPeriod('jobs', 30));

    it('removes a job that finished longer ago than the period, with its transcript, however it ended', async () => {
      const old = [await finishedJob(31), await finishedJob(90, 2, 'failed'), await finishedJob(45, 0, 'cancelled')];
      const recent = await finishedJob(29);

      expect(await runner().preview()).toEqual(counts({ jobs: 3 }));
      expect(await runner().apply('factory')).toEqual(counts({ jobs: 3 }));

      for (const job of old) {
        expect(await jobs.get(job.id)).toBeUndefined();
      }
      expect(await handle.db.select().from(jobEvents)).toHaveLength(3);
      expect(await eventsOf(recent.id)).toBe(3);
    });

    it('leaves the record of the pull request a removed job opened: it is still the factory\'s', async () => {
      const records = new PullRequestRecords(handle.db, now);
      const job = await finishedJob(90);
      await at(90, () => records.recordOpened({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7, workItemId: 42, branch: 'factory/wi-42' }));
      // Every kind of record has a period, and all of them are long past.
      await settings.setRetentionPeriod('transcripts', 30);
      await settings.setRetentionPeriod('webhooks', 30);

      expect(await runner().apply('factory')).toEqual(counts({ jobs: 1 }));

      expect(await jobs.get(job.id)).toBeUndefined();
      expect(await records.isRecorded({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 })).toBe(true);
      expect(await records.watched()).toHaveLength(1);
    });

    it('never removes a job that is queued or running', async () => {
      const queued = await queuedJob(400);
      const running = await runningJob(400);

      expect(await runner().preview()).toEqual(noCounts());
      expect(await runner().apply('factory')).toEqual(noCounts());
      expect((await jobs.get(queued.id))?.status).toBe('queued');
      expect((await jobs.get(running.id))?.status).toBe('running');
      expect(await eventsOf(running.id)).toBe(2);
    });

    it('leaves the work items list and a work item’s history showing only what is kept', async () => {
      const gone = await finishedJob(60);
      const kept = await finishedJob(5);
      const goneEntirely = await at(60, () => jobs.create({ project: 'Contoso Labs', workItemId: 77, repo: 'Contoso Web', stage: 'plan', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: clock }));
      await at(60, () => jobs.finish(goneEntirely.id, { status: 'cancelled' }));

      await runner().apply('factory');

      expect((await jobs.listForWorkItem('Contoso Labs', 42)).map((job) => job.id)).toEqual([kept.id]);
      expect(await jobs.workItems()).toEqual([{ project: 'Contoso Labs', workItemId: 42, jobs: 1, costUsd: 1.5, lastActivityAt: NOW - 5 * DAY }]);
      expect(await jobs.listForWorkItem('Contoso Labs', 77)).toEqual([]);
      expect(await jobs.get(gone.id)).toBeUndefined();
    });

    it('counts a transcript that goes with its job once, as a job', async () => {
      await settings.setRetentionPeriod('transcripts', 7);
      const whole = await finishedJob(31);
      const transcriptOnly = await finishedJob(8);

      expect(await runner().preview()).toEqual(counts({ jobs: 1, transcripts: 1 }));
      expect(await runner().apply('factory')).toEqual(counts({ jobs: 1, transcripts: 1 }));
      expect(await jobs.get(whole.id)).toBeUndefined();
      expect(await jobs.get(transcriptOnly.id)).toMatchObject({ transcriptRemovedAt: NOW });
      expect(await handle.db.select().from(jobEvents)).toHaveLength(0);
    });
  });

  describe("what is kept about the Slack app", () => {
    let slack: SlackStore;
    /** A message posted `daysAgo` days ago in the thread `threadTs`, about `jobId`. */
    const message = (daysAgo: number, ts: string, jobId: string | null, threadTs = ts) =>
      at(daysAgo, () => slack.recordMessage({ channelId: 'C1', ts, threadTs, project: 'Contoso Labs', workItemId: 42, jobId, event: jobId ? 'job-failed' : 'credential-expiring' }));
    const thread = (daysAgo: number, workItemId: number, threadTs: string) => at(daysAgo, () => slack.startThread('Contoso Labs', workItemId, 'C1', threadTs));
    const messageTs = async () => (await handle.db.select({ ts: slackMessages.ts }).from(slackMessages)).map((row) => row.ts).sort();
    const threadItems = async () => (await handle.db.select({ workItemId: slackThreads.workItemId }).from(slackThreads)).map((row) => row.workItemId).sort();

    beforeEach(() => {
      slack = new SlackStore(handle.db, now);
    });

    it('removes nothing of it while job records are kept for ever', async () => {
      await message(400, '1.1', null);
      await thread(400, 42, '1.1');

      await runner().apply('factory');

      expect(await messageTs()).toEqual(['1.1']);
      expect(await threadItems()).toEqual([42]);
    });

    it("removes a job's messages with the job, messages with no job by their age, and threads nothing was posted in for the period", async () => {
      await settings.setRetentionPeriod('jobs', 30);
      const old = await finishedJob(40);
      const kept = await finishedJob(10);
      await message(40, '1.1', old.id);
      // A job that is still recorded keeps its messages, however old they are.
      await message(40, '1.2', kept.id, '1.1');
      await message(40, '1.3', null);
      await message(40, '1.4', 'a-job-removed-before');
      await message(5, '1.5', null);
      await thread(40, 42, '1.1');
      await thread(5, 43, '1.5');
      await at(31, () => slack.startThread('Contoso Labs', 44, 'C2', '2.1'));
      await at(2, () => slack.touchThread('Contoso Labs', 44, 'C2'));

      expect(await runner().apply('factory')).toEqual(counts({ jobs: 1 }));

      expect(await messageTs()).toEqual(['1.2', '1.5']);
      expect(await threadItems()).toEqual([43, 44]);
      // A later message about the work item starts a new thread.
      expect(await slack.thread('Contoso Labs', 42, 'C1')).toBeNull();
    });

    it("keeps the messages of a job a retention hold keeps", async () => {
      await settings.setRetentionPeriod('jobs', 30);
      await settings.setOverrides(null, { retentionHold: true });
      const held = await finishedJob(40);
      await message(40, '1.1', held.id);

      await runner().apply('factory');

      expect(await messageTs()).toEqual(['1.1']);
    });

    it('removes them in batches, and stops between batches when the run is stopped', async () => {
      await settings.setRetentionPeriod('jobs', 30);
      for (let index = 0; index < 5; index += 1) {
        await message(40, `1.${index}`, null);
        await thread(40, 100 + index, `1.${index}`);
      }
      let pauses = 0;
      const controller = new AbortController();
      await runner({ batchSize: 2, pause: async () => void (++pauses === 1 && controller.abort()) }).apply('factory', { signal: controller.signal });
      expect((await messageTs()).length).toBe(3);
      expect(await threadItems()).toHaveLength(5);

      await runner({ batchSize: 2 }).apply('factory');
      expect(await messageTs()).toEqual([]);
      expect(await threadItems()).toEqual([]);
    });
  });

  describe('webhook deliveries', () => {
    it('removes the deliveries received longer ago than the period', async () => {
      await settings.setRetentionPeriod('webhooks', 7);
      await delivery(8);
      await delivery(30);
      await delivery(6);

      expect(await runner().preview()).toEqual(counts({ webhooks: 2 }));
      expect(await runner().apply('factory')).toEqual(counts({ webhooks: 2 }));
      expect((await handle.db.select().from(webhookDeliveries)).map((row) => row.receivedAt)).toEqual([NOW - 6 * DAY]);
    });

    it('removes them in batches in the order they arrived, so a run that is stopped leaves the later ones', async () => {
      await settings.setRetentionPeriod('webhooks', 7);
      // The order they arrived in is not the order of their times, so the two cannot be confused.
      for (const daysAgo of [8, 30, 20, 9, 40]) {
        await delivery(daysAgo);
      }
      const stop = new AbortController();

      const removed = await runner({ batchSize: 2, pause: async () => stop.abort() }).apply('factory', { signal: stop.signal });

      expect(removed).toEqual(counts({ webhooks: 2 }));
      expect((await handle.db.select().from(webhookDeliveries).orderBy(webhookDeliveries.id)).map((row) => row.receivedAt)).toEqual([20, 9, 40].map((daysAgo) => NOW - daysAgo * DAY));
    });
  });

  describe('the audit log', () => {
    beforeEach(() => settings.setRetentionPeriod('audit', 90));

    it('removes the entries older than the period and records that it did, with how many and the time they covered', async () => {
      await entry(200, 'sign-in');
      await entry(150, 'job.cancel');
      await entry(91, 'queue.pause');
      await entry(89, 'queue.resume');
      await entry(1, 'sign-in');

      expect(await runner().preview()).toEqual(counts({ audit: 3 }));
      expect(await runner().apply('factory')).toEqual(counts({ audit: 3 }));

      const rows = await handle.db.select().from(auditLog).orderBy(auditLog.id);
      expect(rows.map((row) => row.action)).toEqual(['queue.resume', 'sign-in', 'retention.audit', 'retention.apply']);
      expect(rows[2]).toMatchObject({
        at: NOW,
        actor: 'factory',
        target: null,
        detail: { entries: 3, from: new Date(NOW - 200 * DAY).toISOString(), to: new Date(NOW - 91 * DAY).toISOString(), firstId: 1, lastId: 3 },
      });
    });

    it('never removes, in the same run, the entry that records the removal, even when every other entry goes', async () => {
      await entry(400, 'sign-in');
      await entry(300, 'sign-in');

      expect(await runner().apply('ana')).toEqual(counts({ audit: 2 }));
      expect(await auditActions()).toEqual(['retention.audit', 'retention.apply']);
    });

    it('removes entries only from the old end, in order: an old entry written after a newer one waits for it', async () => {
      await entry(200, 'first');
      await entry(10, 'newer');
      // The clock was set back: this entry is older than the period but sits after one that is kept.
      await entry(120, 'out-of-order');

      expect(await runner().preview()).toEqual(counts({ audit: 1 }));
      expect(await runner().apply('factory')).toEqual(counts({ audit: 1 }));
      expect(await auditActions()).toEqual(['newer', 'out-of-order', 'retention.audit', 'retention.apply']);
    });

    it('writes nothing when no entry is old enough', async () => {
      await entry(89, 'sign-in');

      expect(await runner().apply('factory')).toEqual(noCounts());
      expect(await auditActions()).toEqual(['sign-in']);
    });

    it('writes nothing when the log is empty', async () => {
      expect(await runner().apply('factory')).toEqual(noCounts());
      expect(await auditActions()).toEqual([]);
    });
  });

  describe('a run', () => {
    const everything = async () => {
      await settings.setRetentionPeriod('transcripts', 7);
      await settings.setRetentionPeriod('jobs', 30);
      await settings.setRetentionPeriod('webhooks', 7);
      await settings.setRetentionPeriod('audit', 90);
      await finishedJob(8, 5);
      await finishedJob(31, 5);
      for (let index = 0; index < 7; index += 1) {
        await delivery(10 + index);
        await entry(100 + index, 'sign-in');
      }
    };

    it('writes one entry with the counts per kind, under the name of who ran it', async () => {
      await everything();

      const removed = await runner().apply('ana');
      expect(removed).toEqual(counts({ transcripts: 1, jobs: 1, webhooks: 7, audit: 7 }));

      const rows = await handle.db.select().from(auditLog).where(eq(auditLog.action, 'retention.apply'));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actor: 'ana', at: NOW, target: null, detail: { transcripts: 1, jobs: 1, webhooks: 7, audit: 7, workspaces: 0 } });
      expect(await new OperationalState(handle.db).getRetentionLastRun()).toEqual({ at: NOW, removed, heldByHolds: 0 });
    });

    it('removes exactly what the preview said it would', async () => {
      await everything();
      const preview = await runner().preview();
      expect(await runner().apply('factory')).toEqual(preview);
    });

    it('does nothing the second time, and writes nothing more', async () => {
      await everything();
      await runner().apply('factory');
      const entries = await auditActions();

      expect(await runner().preview()).toEqual(noCounts());
      expect(await runner().apply('factory')).toEqual(noCounts());
      expect(await auditActions()).toEqual(entries);
    });

    it('removes everything in small batches, pausing between them', async () => {
      await everything();
      let pauses = 0;
      const removed = await runner({
        batchSize: 2,
        pause: async () => {
          pauses += 1;
        },
      }).apply('factory');

      expect(removed).toEqual(counts({ transcripts: 1, jobs: 1, webhooks: 7, audit: 7 }));
      expect(await handle.db.select().from(jobEvents)).toHaveLength(0);
      expect(await handle.db.select().from(webhookDeliveries)).toHaveLength(0);
      expect(await auditActions()).toEqual(['retention.audit', 'retention.apply']);
      // Five events at two a statement is two pauses for each job; seven rows is three for each of the others.
      expect(pauses).toBeGreaterThanOrEqual(10);
    });

    it('takes more jobs than fit in one batch', async () => {
      await settings.setRetentionPeriod('jobs', 30);
      await settings.setRetentionPeriod('transcripts', 7);
      for (let index = 0; index < 55; index += 1) {
        await finishedJob(40, 1);
        await finishedJob(10, 1);
      }

      expect(await runner().apply('factory')).toEqual(counts({ jobs: 55, transcripts: 55 }));
      expect(await handle.db.select().from(jobsTable)).toHaveLength(55);
      expect(await handle.db.select().from(jobEvents)).toHaveLength(0);
    });

    it('is one run when asked twice at once', async () => {
      await everything();
      const one = runner();
      const [first, second] = await Promise.all([one.apply('factory'), one.apply('ana')]);

      expect(second).toEqual(first);
      expect(await handle.db.select().from(auditLog).where(eq(auditLog.action, 'retention.apply'))).toHaveLength(1);
      // The run after that is a new one.
      expect(await one.apply('ana')).toEqual(noCounts());
    });

    it('stops at the next batch when the service is shutting down, and finishes the next time', async () => {
      await everything();
      const stopping = new AbortController();
      stopping.abort();

      expect(await runner().apply('factory', { signal: stopping.signal })).toEqual(noCounts());
      expect(await handle.db.select().from(jobsTable)).toHaveLength(2);
      expect(await runner().apply('factory')).toEqual(counts({ transcripts: 1, jobs: 1, webhooks: 7, audit: 7 }));
    });

    it('picks up a transcript a stopped run left half removed', async () => {
      await settings.setRetentionPeriod('transcripts', 7);
      const job = await finishedJob(8, 5);
      const stopping = new AbortController();
      const removed = await runner({
        batchSize: 2,
        pause: async () => stopping.abort(),
      }).apply('factory', { signal: stopping.signal });

      // Stopped after the first two rows: the job already says its transcript is being removed.
      expect(removed).toEqual(noCounts());
      expect(await eventsOf(job.id)).toBeLessThan(5);
      expect(await runner().apply('factory')).toEqual(counts({ transcripts: 1 }));
      expect(await eventsOf(job.id)).toBe(0);
    });

    it('records what it had removed when it fails part way', async () => {
      await everything();
      await handle.db.run(sql`create trigger keep_audit before delete on audit_log begin select raise(abort, 'no'); end`);

      await expect(runner().apply('factory')).rejects.toThrow();
      const [summary] = await handle.db.select().from(auditLog).where(eq(auditLog.action, 'retention.apply'));
      expect(summary?.detail).toMatchObject({ transcripts: 1, jobs: 1, webhooks: 7, audit: 0 });
    });
  });

  describe('workspaces left on disk', () => {
    const workspace = (name: string) => {
      const folder = path.join(workDir!, 'workspaces', name);
      fs.mkdirSync(path.join(folder, 'src'), { recursive: true });
      fs.writeFileSync(path.join(folder, 'src', 'file.txt'), 'left behind');
      return folder;
    };

    beforeEach(() => {
      workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-retention-'));
    });

    it('removes the workspace of a job that finished a while ago, with no period set, and leaves every other folder', async () => {
      const finished = await finishedJob(2);
      const justFinished = await finishedJob(0);
      const running = await runningJob(3);
      const folders = { finished: workspace(finished.id), justFinished: workspace(justFinished.id), running: workspace(running.id), unknown: workspace('not-a-job') };
      const clone = clonePath(workDir!, 'Contoso Labs', 'Contoso Web');
      fs.mkdirSync(clone, { recursive: true });
      clock = NOW + WORKSPACE_GRACE_MS - 1;

      expect(await runner({ workDir }).preview()).toEqual(counts({ workspaces: 1 }));
      expect(await runner({ workDir }).apply('factory')).toEqual(counts({ workspaces: 1 }));

      expect(fs.existsSync(folders.finished)).toBe(false);
      expect(fs.existsSync(folders.justFinished)).toBe(true);
      expect(fs.existsSync(folders.running)).toBe(true);
      expect(fs.existsSync(folders.unknown)).toBe(true);
      // Clones of repos are never removed.
      expect(fs.existsSync(clone)).toBe(true);
      expect((await handle.db.select().from(auditLog)).map((row) => [row.action, row.detail])).toEqual([['retention.apply', counts({ workspaces: 1 })]]);
    });

    it("removes a finished job's home folder with its workspace, and one left without its workspace, counted once each", async () => {
      const home = (name: string) => {
        const folder = path.join(workDir!, 'homes', name);
        fs.mkdirSync(path.join(folder, '.npm'), { recursive: true });
        return folder;
      };
      const both = await finishedJob(2);
      const homeOnly = await finishedJob(2);
      const running = await runningJob(3);
      const folders = { workspace: workspace(both.id), home: home(both.id), alone: home(homeOnly.id), running: home(running.id) };

      expect(await runner({ workDir }).apply('factory')).toEqual(counts({ workspaces: 2 }));

      expect([fs.existsSync(folders.workspace), fs.existsSync(folders.home), fs.existsSync(folders.alone), fs.existsSync(folders.running)]).toEqual([false, false, false, true]);
    });

    it("removes a finished job's plugins folder with its workspace, and one left alone, and keeps a running job's (story 848)", async () => {
      const plugins = (name: string) => {
        const folder = path.join(workDir!, 'plugins', name);
        fs.mkdirSync(path.join(folder, 'lint', '.claude-plugin'), { recursive: true });
        return folder;
      };
      const both = await finishedJob(2);
      const pluginsOnly = await finishedJob(2);
      const running = await runningJob(3);
      const folders = { workspace: workspace(both.id), plugins: plugins(both.id), alone: plugins(pluginsOnly.id), running: plugins(running.id) };

      expect(await runner({ workDir }).apply('factory')).toEqual(counts({ workspaces: 2 }));

      expect([fs.existsSync(folders.workspace), fs.existsSync(folders.plugins), fs.existsSync(folders.alone), fs.existsSync(folders.running)]).toEqual([false, false, false, true]);
    });

    it('removes a job’s workspace before its record, so the folder is not left with nothing to say whose it was', async () => {
      await settings.setRetentionPeriod('jobs', 30);
      const old = await finishedJob(31);
      const folder = workspace(old.id);

      expect(await runner({ workDir }).apply('factory')).toEqual(counts({ jobs: 1, workspaces: 1 }));
      expect(fs.existsSync(folder)).toBe(false);
    });

    it('finds nothing where no job has run yet, or when it is not told where the work folder is', async () => {
      const finished = await finishedJob(2);
      expect(await runner({ workDir }).apply('factory')).toEqual(noCounts());

      const folder = workspace(finished.id);
      expect(await runner().apply('factory')).toEqual(noCounts());
      expect(fs.existsSync(folder)).toBe(true);
    });
  });

  describe('retention holds', () => {
    /** A job of `repo` in `project` that finished `daysAgo` days ago, with a transcript, told `task` with the given instructions. */
    const heldJob = async (daysAgo: number, where: { project?: string; repo: string }, told: { instructions: string; task: string } | null = null) =>
      at(daysAgo, async () => {
        const job = await jobs.create({ project: where.project ?? 'Contoso Labs', workItemId: 42, repo: where.repo, stage: 'plan', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: clock });
        await handle.db.update(jobsTable).set({ status: 'running', startedAt: clock }).where(eq(jobsTable.id, job.id));
        if (told) {
          await jobs.recordInstructions(job.id, told);
        }
        await jobs.appendEvent(job.id, 'assistant', { text: 'message' });
        return jobs.finish(job.id, { status: 'succeeded' });
      });
    const texts = async () => (await handle.db.select({ text: jobTexts.text }).from(jobTexts)).map((row) => row.text).sort();
    const hold = async (level: { project: string; repo?: string } | null, held: boolean) => {
      if (level === null) {
        await settings.setOverrides(null, { retentionHold: held });
        return;
      }
      await settings.addRepo(level.project, level.repo ?? 'Contoso Web');
      await settings.setOverrides(level, { retentionHold: held });
    };

    beforeEach(async () => {
      await settings.setRetentionPeriod('jobs', 60);
      await settings.setRetentionPeriod('transcripts', 30);
    });

    it('removes nothing of any job while the factory holds everything, and says how many it kept back', async () => {
      await hold(null, true);
      const old = await heldJob(90, { repo: 'Contoso Web' }, { instructions: 'The plan stage.', task: 'Plan 42.' });
      const transcriptOnly = await heldJob(40, { repo: 'Other' });
      const young = await heldJob(1, { repo: 'Other' });

      expect(await runner().preview()).toEqual(noCounts());
      expect(await runner().heldByHolds()).toBe(2);
      expect(await runner().apply('ana')).toEqual(noCounts());

      expect(await jobs.get(old.id)).toMatchObject({ transcriptRemovedAt: null, taskSha256: expect.any(String) });
      expect([await eventsOf(old.id), await eventsOf(transcriptOnly.id), await eventsOf(young.id)]).toEqual([1, 1, 1]);
      expect(await texts()).toEqual(['Plan 42.', 'The plan stage.']);
      expect(await new OperationalState(handle.db).getRetentionLastRun()).toEqual({ at: NOW, removed: noCounts(), heldByHolds: 2 });
      // Nothing was removed, so the run writes no entry; what it kept back is in its last run.
      expect(await auditActions()).toEqual([]);
    });

    it('keeps the jobs of a held repo, removes the others, and records both', async () => {
      await hold({ project: 'Contoso Labs', repo: 'Contoso Web' }, true);
      const held = await heldJob(90, { repo: 'Contoso Web' });
      const heldTranscript = await heldJob(40, { repo: 'Contoso Web' });
      const free = await heldJob(90, { repo: 'Other' });
      const freeTranscript = await heldJob(40, { repo: 'Other' });

      expect(await runner().preview()).toEqual(counts({ jobs: 1, transcripts: 1 }));
      expect(await runner().apply('ana')).toEqual(counts({ jobs: 1, transcripts: 1 }));

      expect(await jobs.get(held.id)).toMatchObject({ transcriptRemovedAt: null });
      expect([await eventsOf(held.id), await eventsOf(heldTranscript.id)]).toEqual([1, 1]);
      expect(await jobs.get(free.id)).toBeUndefined();
      expect(await jobs.get(freeTranscript.id)).toMatchObject({ transcriptRemovedAt: NOW });
      const [applied] = await handle.db.select().from(auditLog).where(eq(auditLog.action, 'retention.apply'));
      expect(applied?.detail).toEqual({ ...counts({ jobs: 1, transcripts: 1 }), heldByHolds: 2 });
    });

    it('resolves each repo’s hold as the settings do: a repo’s own over its project’s, its project’s over the factory’s', async () => {
      await hold({ project: 'Contoso Labs' }, true);
      await hold({ project: 'Contoso Labs', repo: 'Released' }, false);
      await hold(null, true);
      await hold({ project: 'Ops', repo: 'Infra' }, false);
      const projectHeld = await heldJob(90, { repo: 'Contoso Web' });
      const repoReleased = await heldJob(90, { repo: 'Released' });
      const factoryHeld = await heldJob(90, { project: 'Ops', repo: 'Other' });
      const opsReleased = await heldJob(90, { project: 'Ops', repo: 'Infra' });

      expect(await runner().apply('factory')).toEqual(counts({ jobs: 2 }));
      expect([await jobs.get(projectHeld.id), await jobs.get(repoReleased.id), await jobs.get(factoryHeld.id), await jobs.get(opsReleased.id)].map((job) => job !== undefined)).toEqual([true, false, true, false]);
    });

    it('lets the policy remove a repo’s jobs again once its hold is off', async () => {
      await hold({ project: 'Contoso Labs', repo: 'Contoso Web' }, true);
      const old = await heldJob(90, { repo: 'Contoso Web' });
      expect(await runner().apply('factory')).toEqual(noCounts());

      await hold({ project: 'Contoso Labs', repo: 'Contoso Web' }, false);
      expect(await runner().heldByHolds()).toBe(0);
      expect(await runner().apply('factory')).toEqual(counts({ jobs: 1 }));
      expect(await jobs.get(old.id)).toBeUndefined();
    });

    it('removes a text an agent was told with the last job that used it, and keeps one a kept job uses', async () => {
      await heldJob(90, { repo: 'Other' }, { instructions: 'The plan stage.', task: 'Plan 42.' });
      await heldJob(91, { repo: 'Other' }, { instructions: 'The plan stage.', task: 'Plan 43.' });
      expect(await texts()).toEqual(['Plan 42.', 'Plan 43.', 'The plan stage.']);

      // A young job still uses the instructions: they stay with it, and the tasks of the two old jobs go.
      await heldJob(1, { repo: 'Other' }, { instructions: 'The plan stage.', task: 'Plan 44.' });
      expect(await runner().apply('factory')).toEqual(counts({ jobs: 2 }));
      expect(await texts()).toEqual(['Plan 44.', 'The plan stage.']);
    });

    it('keeps the texts of a held job, and a text given since the cut-off that no job refers to yet', async () => {
      await hold({ project: 'Contoso Labs', repo: 'Contoso Web' }, true);
      await heldJob(90, { repo: 'Contoso Web' }, { instructions: 'Held instructions.', task: 'Held task.' });
      const stray = await heldJob(90, { repo: 'Other' }, { instructions: 'Stray instructions.', task: 'Stray task.' });
      // A job that has just been told these, caught between storing the texts and referring to them.
      const young = await heldJob(1, { repo: 'Other' }, { instructions: 'New instructions.', task: 'New task.' });
      await handle.db.update(jobsTable).set({ instructionsSha256: null, taskSha256: null }).where(eq(jobsTable.id, young.id));

      expect(await runner().apply('factory')).toEqual(counts({ jobs: 1 }));
      expect(await jobs.get(stray.id)).toBeUndefined();
      expect(await texts()).toEqual(['Held instructions.', 'Held task.', 'New instructions.', 'New task.']);
    });

    it('removes unused texts in batches', async () => {
      for (let index = 0; index < 5; index += 1) {
        await heldJob(90, { repo: 'Other' }, { instructions: `Instructions ${index}.`, task: `Task ${index}.` });
      }
      expect(await runner({ batchSize: 3 }).apply('factory')).toEqual(counts({ jobs: 5 }));
      expect(await texts()).toEqual([]);
    });
  });

  describe("the reference suite's runs", () => {
    /** A run of the suite, recorded as the admin command records it, `daysAgo` days ago. */
    const run = (id: string, passed: boolean, daysAgo: number) =>
      handle.db.insert(referenceRuns).values({ id, startedAt: NOW - daysAgo * DAY - 1000, finishedAt: NOW - daysAgo * DAY, ranBy: 'olga', project: 'Contoso Labs', repo: 'Reference', passed, reportSha256: 'ab'.repeat(32), versions: {}, report: {} });
    /** A job of a work item the run created, which finished `daysAgo` days ago with a transcript and the texts its agent was told. */
    const suiteJob = async (runId: string, workItemId: number, daysAgo: number) => {
      await new ReferenceRuns(handle.db).addItem({ runId, project: 'Contoso Labs', repo: 'Reference', workItemId, at: NOW - daysAgo * DAY });
      return at(daysAgo, async () => {
        const job = await jobs.create({ project: 'Contoso Labs', workItemId, repo: 'Reference', stage: 'plan', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: clock });
        await handle.db.update(jobsTable).set({ status: 'running', startedAt: clock }).where(eq(jobsTable.id, job.id));
        await jobs.recordInstructions(job.id, { instructions: `Instructions of ${runId}.`, task: `Task of ${runId}.` });
        await jobs.appendEvent(job.id, 'assistant', { text: 'message' });
        return jobs.finish(job.id, { status: 'succeeded', costUsd: 0.2 });
      });
    };
    const texts = async () => (await handle.db.select({ text: jobTexts.text }).from(jobTexts)).map((row) => row.text).sort();

    beforeEach(async () => {
      await settings.setRetentionPeriod('jobs', 60);
      await settings.setRetentionPeriod('transcripts', 30);
    });

    it('never removes the jobs, transcripts or texts of the run that holds the validated versions, and lets every other run follow the periods', async () => {
      await run('old-pass', true, 200);
      await run('validated', true, 100);
      await run('later-fail', false, 95);
      const older = await suiteJob('old-pass', 41, 200);
      const kept = await suiteJob('validated', 51, 100);
      const keptTranscript = await suiteJob('validated', 52, 40);
      const failed = await suiteJob('later-fail', 61, 95);
      const failedTranscript = await suiteJob('later-fail', 62, 40);
      const work = await finishedJob(90);

      expect(await runner().preview()).toEqual(counts({ jobs: 3, transcripts: 1 }));
      expect(await runner().apply('factory')).toEqual(counts({ jobs: 3, transcripts: 1 }));

      expect(await jobs.get(kept.id)).toMatchObject({ referenceRunId: 'validated', transcriptRemovedAt: null });
      expect([await eventsOf(kept.id), await eventsOf(keptTranscript.id)]).toEqual([1, 1]);
      // The failed run's job of 40 days ago stays without its transcript, and so do the texts it refers to.
      expect(await texts()).toEqual(['Instructions of later-fail.', 'Instructions of validated.', 'Task of later-fail.', 'Task of validated.']);
      for (const gone of [older, failed, work]) {
        expect(await jobs.get(gone.id)).toBeUndefined();
      }
      expect(await jobs.get(failedTranscript.id)).toMatchObject({ transcriptRemovedAt: NOW });
      // The runs themselves are kept for good; they are not counted as kept back by a hold.
      expect((await handle.db.select().from(referenceRuns)).map((row) => row.id).sort()).toEqual(['later-fail', 'old-pass', 'validated']);
      expect(await runner().heldByHolds()).toBe(0);
    });

    it('lets the jobs of the run that was validated before go once a later run passes', async () => {
      await run('first', true, 100);
      const first = await suiteJob('first', 41, 100);
      expect(await runner().apply('factory')).toEqual(noCounts());
      expect(await jobs.get(first.id)).toBeDefined();

      await run('second', true, 1);
      expect(await runner().apply('factory')).toEqual(counts({ jobs: 1 }));
      expect(await jobs.get(first.id)).toBeUndefined();
    });

    it("removes a run's jobs by the periods while no run has passed, as for real work", async () => {
      await run('failed', false, 100);
      const failed = await suiteJob('failed', 41, 100);
      expect(await runner().apply('factory')).toEqual(counts({ jobs: 1 }));
      expect(await jobs.get(failed.id)).toBeUndefined();
    });
  });
});
