// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { FakeWorkItemGateway } from './fakes.js';
import type { StageOutcome, StageRunner } from './ports.js';
import { Worker } from './worker.js';

const PROJECT = 'Contoso Labs';
const MINUTE = 60_000;
const START = Date.UTC(2026, 10, 23, 14, 0, 0);

describe('Worker limits', () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let gateway: FakeWorkItemGateway;
  let clock: number;
  let outcomes: StageOutcome[];
  let runs: number;
  let allowed: boolean;

  const runner: StageRunner = {
    run: async () => {
      runs += 1;
      return outcomes.shift() ?? { status: 'succeeded', summary: 'Done.' };
    },
  };
  const limited: StageOutcome = { status: 'failed', error: 'Usage limit reached', reason: 'rate_limit', usage: { costUsd: 0.1, numTurns: 2 } };

  const worker = () =>
    new Worker(jobs, gateway, runner, createLogger('silent'), {
      concurrency: 1,
      pollIntervalMs: 60_000,
      usageLimitBackoffMs: [5 * MINUTE, 15 * MINUTE],
      hold: () => ({ paused: !allowed, drain: null }),
      now: () => clock,
    });

  const queue = () =>
    jobs.create({
      project: PROJECT,
      workItemId: 42,
      repo: 'Contoso Web',
      stage: 'plan',
      triggeredBy: 'owner@example.com',
      triggerTag: 'factory:plan',
      triggeredAt: START,
    });

  const pump = async (w: Worker) => {
    const started = await w.pump();
    await w.drain();
    return started;
  };

  beforeEach(async () => {
    handle = await openTestDatabase();
    clock = START;
    jobs = new JobRepository(handle.db, () => clock);
    gateway = new FakeWorkItemGateway();
    gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:planning'] });
    outcomes = [];
    runs = 0;
    allowed = true;
  });

  afterEach(() => handle.close());

  describe('usage limit', () => {
    it("puts the job back, keeps the stage's running tag on the work item, and says when it will retry", async () => {
      outcomes = [limited];
      const job = await queue();

      await pump(worker());

      expect(await jobs.get(job.id)).toMatchObject({ status: 'queued', attempts: 1, notBefore: START + 5 * MINUTE, costUsd: 0.1, numTurns: 2, error: null });
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:planning']);
      expect(gateway.comments).toEqual([
        {
          id: 42,
          markdown:
            "Claude's usage limit was reached during the **plan** stage. Sigil Factory will try again at about 14:05 UTC, and up to 2 times in all before giving up.",
        },
      ]);
    });

    it('does not run the job again before its time, then runs it', async () => {
      outcomes = [limited];
      const job = await queue();
      const w = worker();
      await pump(w);

      clock = START + 4 * MINUTE;
      expect(await pump(w)).toBe(0);

      clock = START + 5 * MINUTE;
      expect(await pump(w)).toBe(1);
      expect(await jobs.get(job.id)).toMatchObject({ status: 'succeeded', attempts: 1, costUsd: 0.1, numTurns: 2 });
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:awaiting-review']);
    });

    it('waits longer each time, comments only once, and adds up what each attempt used', async () => {
      outcomes = [limited, limited];
      const job = await queue();
      const w = worker();
      await pump(w);
      clock = START + 5 * MINUTE;

      await pump(w);

      expect(await jobs.get(job.id)).toMatchObject({ status: 'queued', attempts: 2, notBefore: START + 20 * MINUTE, costUsd: 0.2, numTurns: 4 });
      expect(gateway.comments).toHaveLength(1);
    });

    it('fails the job when the limit is still hit after the last retry', async () => {
      outcomes = [limited, limited, limited];
      const job = await queue();
      const w = worker();
      await pump(w);
      clock = START + 5 * MINUTE;
      await pump(w);
      clock = START + 20 * MINUTE;

      await pump(w);

      const done = await jobs.get(job.id);
      expect(done).toMatchObject({ status: 'failed', attempts: 2 });
      expect(done!.costUsd).toBeCloseTo(0.3);
      expect(done!.error).toBe("Claude's usage limit was still reached after 2 retries. Last error: Usage limit reached");
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:failed']);
      expect(runs).toBe(3);
    });

    it('fails other errors straight away', async () => {
      outcomes = [{ status: 'failed', error: 'The agent reached its turn limit before finishing', reason: 'error_max_turns' }];
      const job = await queue();

      await pump(worker());

      expect(await jobs.get(job.id)).toMatchObject({ status: 'failed', attempts: 0 });
    });
  });

  describe('holding the queue', () => {
    it('leaves jobs queued while starting is not allowed, and takes them once it is', async () => {
      const job = await queue();
      const w = worker();
      allowed = false;

      expect(await pump(w)).toBe(0);
      expect(await jobs.get(job.id)).toMatchObject({ status: 'queued' });

      allowed = true;
      expect(await pump(w)).toBe(1);
      expect(await jobs.get(job.id)).toMatchObject({ status: 'succeeded' });
    });
  });

  describe('costSince', () => {
    it('adds up the cost of jobs that finished in the period', async () => {
      const first = await queue();
      await jobs.claimNext();
      await jobs.finish(first.id, { status: 'succeeded', costUsd: 1.25 });
      clock = START + 60 * MINUTE;
      const second = await queue();
      await jobs.claimNext();
      await jobs.finish(second.id, { status: 'failed', error: 'x', costUsd: 0.5 });
      await queue();

      expect(await jobs.costSince(START)).toBeCloseTo(1.75);
      expect(await jobs.costSince(START + 30 * MINUTE)).toBeCloseTo(0.5);
      expect(await jobs.costSince(START + 120 * MINUTE)).toBe(0);
    });
  });
});
