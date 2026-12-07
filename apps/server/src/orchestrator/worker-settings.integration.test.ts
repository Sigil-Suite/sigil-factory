// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../db/client.js';
import type { JobSettings } from '../db/job-settings.js';
import { JobRepository, type NewJob } from '../db/jobs.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { FakeWorkItemGateway } from './fakes.js';
import type { StageRunner } from './ports.js';
import { PLAN_APPROVAL_NOTE, Worker } from './worker.js';

const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';

const plan = (workItemId: number): NewJob => ({ project: PROJECT, workItemId, repo: REPO, stage: 'plan', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: 1_000 });

describe("the worker and a job's settings", () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let settings: SettingsRepository;
  let gateway: FakeWorkItemGateway;

  beforeEach(async () => {
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
    settings = new SettingsRepository(handle.db);
    gateway = new FakeWorkItemGateway();
    await settings.addRepo(PROJECT, REPO);
    // Both items run on by themselves after their plan, unless plans need approval.
    gateway.add({ project: PROJECT, id: 42, title: 'First', tags: ['factory:auto', 'factory:planning'] });
    gateway.add({ project: PROJECT, id: 43, title: 'Second', tags: ['factory:auto', 'factory:planning'] });
  });

  afterEach(() => handle.close());

  it('reads them once, when the job starts: a change made while it runs leaves it as it was and applies to the next job', async () => {
    await settings.setOverrides(null, { planApproval: false, maxCostPerJobUsd: 5, models: { plan: 'claude-sonnet-5-5' } });
    await settings.setOverrides({ project: PROJECT }, { dailyCostCapUsd: 20 });
    await settings.setVerifyCommands(PROJECT, REPO, ['npm test']);

    /** What each job was handed, and what the cap was decided on. */
    const handed: JobSettings[] = [];
    const decidedOn: JobSettings[] = [];
    let entered!: () => void;
    const running = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runner: StageRunner = {
      run: async (job, _item, _signal, jobSettings) => {
        handed.push(jobSettings);
        if (job.workItemId === 42) {
          entered();
          await held;
        }
        return { status: 'succeeded', summary: `Plan for ${job.workItemId}.` };
      },
    };
    const worker = new Worker(jobs, gateway, runner, createLogger('silent'), {
      concurrency: 1,
      pollIntervalMs: 60_000,
      settingsFor: (job) => settings.jobSettings(job),
      canRun: (_job, jobSettings) => {
        decidedOn.push(jobSettings);
        return true;
      },
    });

    const first = await jobs.create(plan(42));
    expect(await worker.pump()).toBe(1);
    await running;

    // Everything the job uses is changed while it runs.
    await settings.setOverrides(null, { planApproval: true, maxCostPerJobUsd: 9, models: { plan: 'claude-haiku-5-5' } });
    await settings.setOverrides({ project: PROJECT }, { dailyCostCapUsd: 30 });
    await settings.setVerifyCommands(PROJECT, REPO, ['npm run check']);
    await settings.setGuidance(PROJECT, REPO, { all: 'Use pnpm.' });
    release();
    await worker.drain();

    // The cap was decided on the very read the job ran with, and none of the changes reached it.
    expect(decidedOn[0]).toBe(handed[0]);
    expect(handed[0]).toMatchObject({ values: { planApproval: false, maxCostPerJobUsd: 5 }, dailyCap: { usd: 20, scope: { project: PROJECT } }, verifyCommands: ['npm test'], guidance: { repo: {} } });
    expect(handed[0]!.values.models.plan).toBe('claude-sonnet-5-5');
    // Its plan did not wait for approval, as its own settings said, though they say so now.
    expect((await jobs.get(first.id))?.status).toBe('succeeded');
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:auto', 'factory:implement']);
    expect(gateway.comments[0]).toEqual({ id: 42, markdown: 'Plan for 42.' });

    // The next job is handed the settings as they are now.
    await jobs.create(plan(43));
    expect(await worker.pump()).toBe(1);
    await worker.drain();

    expect(handed[1]).toMatchObject({ values: { planApproval: true, maxCostPerJobUsd: 9 }, dailyCap: { usd: 30, scope: { project: PROJECT } }, verifyCommands: ['npm run check'], guidance: { repo: { all: 'Use pnpm.' } } });
    expect(handed[1]!.values.models.plan).toBe('claude-haiku-5-5');
    expect(gateway.tagsOf(PROJECT, 43)).toEqual(['factory:auto', 'factory:awaiting-review']);
    expect(gateway.comments[1]).toEqual({ id: 43, markdown: `Plan for 43.\n\n${PLAN_APPROVAL_NOTE}` });
  });

  it('reads them again for a job it passed over, so a job held by its cap starts with the settings in force when it does', async () => {
    await settings.setOverrides({ project: PROJECT }, { dailyCostCapUsd: 20, maxCostPerJobUsd: 1 });
    const handed: JobSettings[] = [];
    let overCap = true;
    const worker = new Worker(
      jobs,
      gateway,
      {
        run: async (_job, _item, _signal, jobSettings) => {
          handed.push(jobSettings);
          return { status: 'succeeded', summary: 'Plan.' };
        },
      },
      createLogger('silent'),
      { concurrency: 1, pollIntervalMs: 60_000, settingsFor: (job) => settings.jobSettings(job), canRun: () => !overCap },
    );
    await jobs.create(plan(42));

    expect(await worker.pump()).toBe(0);
    await settings.setOverrides({ project: PROJECT }, { maxCostPerJobUsd: 2 });
    overCap = false;
    expect(await worker.pump()).toBe(1);
    await worker.drain();

    expect(handed.map((read) => read.values.maxCostPerJobUsd)).toEqual([2]);
  });
});
