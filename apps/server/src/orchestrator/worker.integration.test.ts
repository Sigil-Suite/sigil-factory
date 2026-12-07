// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ScopeValues, Stage } from '@sigil-factory/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from '../db/audit.js';
import type { DbHandle } from '../db/client.js';
import { defaultJobSettings, type JobSettings } from '../db/job-settings.js';
import { JobRepository, type NewJob } from '../db/jobs.js';
import type { JobRow } from '../db/schema.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { auditedJobs } from './audited.js';
import { SAFETY_CRITICAL_REVIEW_QUEUED_NOTE } from './automatic-review.js';
import { FakeWorkItemGateway } from './fakes.js';
import type { StageOutcome, StageRunner } from './ports.js';
import { signedWorkItems } from './signed.js';
import { PLAN_APPROVAL_NOTE, Worker } from './worker.js';

const PROJECT = 'Contoso Labs';

function newJob(overrides: Partial<NewJob> = {}): NewJob {
  return {
    project: PROJECT,
    workItemId: 42,
    repo: 'Contoso Web',
    stage: 'plan',
    triggeredBy: 'owner@example.com',
    triggerTag: 'factory:plan',
    triggeredAt: 1_000,
    ...overrides,
  };
}

describe('Worker', () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let gateway: FakeWorkItemGateway;

  const worker = (runner: StageRunner, concurrency = 1) =>
    new Worker(jobs, gateway, runner, createLogger('silent'), { concurrency, pollIntervalMs: 60_000 });

  const runnerReturning = (outcome: StageOutcome): StageRunner => ({ run: async () => outcome });
  /** What `settingsFor` gives every job: the built-in defaults with these values in force. */
  const settingsWith = (values: Partial<ScopeValues>) => (): JobSettings => {
    const defaults = defaultJobSettings();
    return { ...defaults, values: { ...defaults.values, ...values } };
  };

  beforeEach(async () => {
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
    gateway = new FakeWorkItemGateway();
    gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['mvp', 'factory:planning'] });
  });

  afterEach(() => handle.close());

  describe('the tag that says a stage is running', () => {
    const RUNNING = [
      ['refine', 'factory:refining'],
      ['plan', 'factory:planning'],
      ['implement', 'factory:implementing'],
      ['review', 'factory:reviewing'],
      ['fix', 'factory:fixing'],
      ['address', 'factory:addressing'],
      ['test', 'factory:testing'],
      ['release-notes', 'factory:writing-release-notes'],
    ] as const;
    /** A runner that notes the tags the work item carries while the stage runs. */
    const noting = (seen: string[][], outcome: StageOutcome): StageRunner => ({
      run: async (_job, item) => {
        seen.push([...item.tags]);
        return outcome;
      },
    });
    const cancelling: StageRunner = {
      run: (_job, _item, signal) =>
        new Promise<StageOutcome>((resolve) => {
          signal.addEventListener('abort', () => resolve({ status: 'failed', error: 'aborted' }));
        }),
    };

    it.each(RUNNING)('is on the work item while a %s job runs (%s), and is gone once it has succeeded, failed or been cancelled', async (stage, running) => {
      const seen: string[][] = [];
      const claimed = async () => {
        const item = await gateway.getWorkItem(PROJECT, 42);
        await gateway.setTags(PROJECT, 42, item.rev, ['mvp', running]);
        return jobs.create(newJob({ stage, triggerTag: `factory:${stage}` }));
      };

      await claimed();
      const succeeding = worker(noting(seen, { status: 'succeeded', summary: 'Done.' }));
      await succeeding.pump();
      await succeeding.drain();
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);

      await claimed();
      const failing = worker(noting(seen, { status: 'failed', error: 'It broke.' }));
      await failing.pump();
      await failing.drain();
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:failed']);

      const cancelled = await claimed();
      const stopping = worker(cancelling);
      await stopping.pump();
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', running]);
      stopping.cancel(cancelled.id);
      await stopping.drain();
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp']);

      // The stage ran with its own tag on the item, and nothing put the old one there.
      expect(seen).toEqual([
        ['mvp', running],
        ['mvp', running],
      ]);
    });

    it.each([
      ['merged the target branch in', { status: 'succeeded', summary: 'Merged.', mergedTarget: true }, ['mvp', 'factory:awaiting-review']],
      ['succeeded without merging', { status: 'succeeded', summary: 'Fixed.' }, ['mvp', 'factory:conflict', 'factory:awaiting-review']],
      ['failed', { status: 'failed', error: 'It broke.' }, ['mvp', 'factory:conflict', 'factory:failed']],
    ] as const)('takes the conflict tag off a fix that %s, and only then', async (_how, outcome, tags) => {
      const item = await gateway.getWorkItem(PROJECT, 42);
      await gateway.setTags(PROJECT, 42, item.rev, ['mvp', 'factory:conflict', 'factory:fixing']);
      await jobs.create(newJob({ stage: 'fix', triggerTag: 'factory:fix', triggeredBy: 'factory', automatic: true }));
      const w = worker(runnerReturning(outcome));

      await w.pump();
      await w.drain();

      expect(gateway.tagsOf(PROJECT, 42)).toEqual(tags);
    });

    it.each([
      ['succeeded', { status: 'succeeded', summary: 'Done.' }, ['mvp', 'factory:awaiting-review']],
      ['failed', { status: 'failed', error: 'It broke.' }, ['mvp', 'factory:failed']],
    ] as const)('takes the one running tag of an older version off when a job it left behind has %s', async (_how, outcome, tags) => {
      // As an upgrade in the middle of a job leaves it: the job in the queue, the old tag on the item.
      const item = await gateway.getWorkItem(PROJECT, 42);
      await gateway.setTags(PROJECT, 42, item.rev, ['mvp', 'factory:running']);
      await jobs.create(newJob({ stage: 'implement', triggerTag: 'factory:implement' }));
      const w = worker(runnerReturning(outcome));

      await w.pump();
      await w.drain();

      expect(gateway.tagsOf(PROJECT, 42)).toEqual(tags);
    });

    it('takes the old tag off when such a job is cancelled, and both tags off an item that carries the old and a new one', async () => {
      const item = await gateway.getWorkItem(PROJECT, 42);
      await gateway.setTags(PROJECT, 42, item.rev, ['mvp', 'factory:running']);
      const first = await jobs.create(newJob({ stage: 'implement', triggerTag: 'factory:implement' }));
      const w = worker(cancelling);
      await w.pump();
      w.cancel(first.id);
      await w.drain();
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp']);

      const again = await gateway.getWorkItem(PROJECT, 42);
      await gateway.setTags(PROJECT, 42, again.rev, ['mvp', 'factory:running', 'factory:implementing']);
      await jobs.create(newJob({ stage: 'implement', triggerTag: 'factory:implement' }));
      const second = worker(runnerReturning({ status: 'succeeded', summary: 'Done.' }));
      await second.pump();
      await second.drain();
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
    });
  });

  it('tells the finished-job hook about every job once it has been reported, succeeded or failed', async () => {
    const finished: { id: string; status: string }[] = [];
    const outcomes: StageOutcome[] = [{ status: 'succeeded', summary: 'Here is the plan.' }, { status: 'failed', error: 'The build failed.' }];
    const w = new Worker(jobs, gateway, { run: async () => outcomes.shift()! }, createLogger('silent'), {
      concurrency: 1,
      pollIntervalMs: 60_000,
      onFinished: (job) => {
        // The hook sees the stored result and the work item as the factory left it.
        finished.push({ id: job!.id, status: job!.status });
        expect(gateway.tagsOf(PROJECT, 42)).not.toContain('factory:planning');
      },
    });
    const first = await jobs.create(newJob({ stage: 'plan' }));
    await w.pump();
    await w.drain();
    const second = await jobs.create(newJob({ stage: 'plan' }));
    await w.pump();
    await w.drain();

    expect(finished).toEqual([
      { id: first.id, status: 'succeeded' },
      { id: second.id, status: 'failed' },
    ]);
  });

  it('tells the hooks of each start, and of what follows each finish: whether a person moves the item on, and the plan written', async () => {
    const started: string[] = [];
    const after: { stage: string; awaitingPerson: boolean; plan: unknown }[] = [];
    const plan = { id: 901, type: 'Plan', rev: 1, url: 'https://dev.azure.com/example/x/_workitems/edit/901', approval: 'state' as const };
    const outcomes: StageOutcome[] = [{ status: 'succeeded', summary: 'Here is the plan.', plan }, { status: 'succeeded', summary: 'Refined.' }, { status: 'failed', error: 'The build failed.' }];
    const w = new Worker(jobs, gateway, { run: async () => outcomes.shift()! }, createLogger('silent'), {
      concurrency: 1,
      pollIntervalMs: 60_000,
      onStarted: (job) => void started.push(job.stage),
      onFinished: (job, what) => void after.push({ stage: job!.stage, ...what }),
    });
    for (const stage of ['plan', 'refine', 'implement'] as const) {
      await jobs.create(newJob({ stage }));
      await w.pump();
      await w.drain();
    }
    // With factory:auto on the item, refine carries on into plan by itself.
    const item = await gateway.getWorkItem(PROJECT, 42);
    await gateway.setTags(PROJECT, 42, item.rev, [...item.tags, 'factory:auto']);
    outcomes.push({ status: 'succeeded', summary: 'Refined again.' });
    await jobs.create(newJob({ stage: 'refine' }));
    await w.pump();
    await w.drain();

    expect(started).toEqual(['plan', 'refine', 'implement', 'refine']);
    expect(after).toEqual([
      { stage: 'plan', awaitingPerson: true, plan },
      { stage: 'refine', awaitingPerson: true, plan: null },
      { stage: 'implement', awaitingPerson: false, plan: null },
      { stage: 'refine', awaitingPerson: false, plan: null },
    ]);
  });

  it('does not let a failing started-job hook stop the job', async () => {
    const job = await jobs.create(newJob({ stage: 'plan' }));
    const w = new Worker(jobs, gateway, runnerReturning({ status: 'succeeded', summary: 'Here is the plan.' }), createLogger('silent'), {
      concurrency: 1,
      pollIntervalMs: 60_000,
      onStarted: () => {
        throw new Error('the chat service is down');
      },
    });

    await w.pump();
    await w.drain();

    expect((await jobs.get(job.id))?.status).toBe('succeeded');
  });

  it('does not let a failing finished-job hook change the outcome', async () => {
    const job = await jobs.create(newJob({ stage: 'plan' }));
    const w = new Worker(jobs, gateway, runnerReturning({ status: 'succeeded', summary: 'Here is the plan.' }), createLogger('silent'), {
      concurrency: 1,
      pollIntervalMs: 60_000,
      onFinished: () => {
        throw new Error('the chat service is down');
      },
    });

    await w.pump();
    await w.drain();

    expect((await jobs.get(job.id))?.status).toBe('succeeded');
  });

  it('adds a link to the job in the dashboard when its address is known', async () => {
    const job = await jobs.create(newJob({ stage: 'refine' }));
    const w = new Worker(jobs, gateway, runnerReturning({ status: 'succeeded', summary: 'Here is the plan.' }), createLogger('silent'), {
      concurrency: 1,
      pollIntervalMs: 60_000,
      jobUrl: (linked) => `https://factory.example.com/#/jobs/${linked.id}`,
    });

    await w.pump();
    await w.drain();

    expect(gateway.comments).toEqual([{ id: 42, markdown: `Here is the plan.

[Open this job in Sigil Factory](https://factory.example.com/#/jobs/${job.id})` }]);
  });

  it('keeps with the job the settings it ran with and the comment posted as its result, for its record', async () => {
    const job = await jobs.create(newJob({ stage: 'refine' }));
    const settings = settingsWith({ maxCostPerJobUsd: 3 })();
    const w = new Worker(jobs, gateway, runnerReturning({ status: 'succeeded', summary: 'Refined.' }), createLogger('silent'), {
      concurrency: 1,
      pollIntervalMs: 60_000,
      settingsFor: () => ({ ...settings, verifyCommands: ['npm test'] }),
      jobUrl: (linked) => `https://factory.example.com/#/jobs/${linked.id}`,
    });

    await w.pump();
    await w.drain();

    const stored = await jobs.get(job.id);
    expect(stored?.settings).toEqual(JSON.parse(JSON.stringify({ ...settings, verifyCommands: ['npm test'] })));
    expect(stored?.resultComment).toBe(gateway.comments[0]!.markdown);
    expect(stored?.resultComment).toContain('Refined.');
  });

  it('keeps no comment with a job whose comment could not be posted, and still finishes it', async () => {
    const job = await jobs.create(newJob());
    // The same work items, with Azure DevOps refusing every comment.
    const refusing: FakeWorkItemGateway = Object.assign(Object.create(gateway) as FakeWorkItemGateway, {
      addComment: () => Promise.reject(new Error('Azure DevOps is not answering')),
    });
    const w = new Worker(jobs, refusing, runnerReturning({ status: 'succeeded', summary: 'Here is the plan.' }), createLogger('silent'), { concurrency: 1, pollIntervalMs: 60_000 });

    await w.pump();
    await w.drain();

    expect(await jobs.get(job.id)).toMatchObject({ status: 'succeeded', resultComment: null, settings: expect.any(Object) });
  });

  describe("under the deployment's own name and signature", () => {
    const SIGNATURE = '_\u2014 Questions to the platform team_';
    const named = (runner: StageRunner) =>
      new Worker(jobs, signedWorkItems(gateway, () => 'Questions to the platform team', createLogger('silent')), runner, createLogger('silent'), {
        concurrency: 1,
        pollIntervalMs: 60_000,
        jobUrl: (linked) => `https://factory.example.com/#/jobs/${linked.id}`,
        factoryName: async () => 'Acme_Forge [QA]',
      });

    it('links to the job under the name, and ends a result with the signature, under the approval note and the link', async () => {
      const job = await jobs.create(newJob());
      const w = named(runnerReturning({ status: 'succeeded', summary: '## Implementation plan\n\n1. A step.\n\n---\n_Acme\\_Forge \\[QA\\], plan stage. Prompt v1, repo at 01234567._' }));

      await w.pump();
      await w.drain();

      expect(gateway.comments).toEqual([
        {
          id: 42,
          markdown: [
            '## Implementation plan',
            '',
            '1. A step.',
            '',
            '---',
            '_Acme\\_Forge \\[QA\\], plan stage. Prompt v1, repo at 01234567._',
            '',
            PLAN_APPROVAL_NOTE,
            '',
            `[Open this job in Acme\\_Forge \\[QA\\]](https://factory.example.com/#/jobs/${job.id})`,
            '',
            SIGNATURE,
          ].join('\n'),
        },
      ]);
    });

    it('says that a stage failed under the name, with the signature last', async () => {
      const job = await jobs.create(newJob());
      const w = named(runnerReturning({ status: 'failed', error: 'Tests did not pass.' }));

      await w.pump();
      await w.drain();

      expect(gateway.comments[0]!.markdown).toBe(
        `Acme\\_Forge \\[QA\\] could not finish the **plan** stage.\n\nTests did not pass.\n\nRe-add the \`factory:plan\` tag to retry.\n\n[Open this job in Acme\\_Forge \\[QA\\]](https://factory.example.com/#/jobs/${job.id})\n\n${SIGNATURE}`,
      );
    });

    it('says that a running stage was cancelled under the name, with the signature last', async () => {
      const job = await jobs.create(newJob());
      const w = named({
        run: (_job, _item, signal) =>
          new Promise<StageOutcome>((resolve) => {
            signal.addEventListener('abort', () => resolve({ status: 'failed', error: 'aborted' }));
          }),
      });

      await w.pump();
      w.cancel(job.id);
      await w.drain();

      expect(gateway.comments[0]!.markdown).toBe(`Acme\\_Forge \\[QA\\] cancelled the **plan** stage.\n\n[Open this job in Acme\\_Forge \\[QA\\]](https://factory.example.com/#/jobs/${job.id})\n\n${SIGNATURE}`);
    });

    it('runs the job and reports it as Sigil Factory when the name cannot be read', async () => {
      await jobs.create(newJob({ stage: 'refine' }));
      const w = new Worker(jobs, gateway, runnerReturning({ status: 'failed', error: 'It broke.' }), createLogger('silent'), {
        concurrency: 1,
        pollIntervalMs: 60_000,
        factoryName: () => {
          throw new Error('The database is locked.');
        },
      });

      await w.pump();
      await w.drain();

      expect(gateway.comments[0]!.markdown).toBe('Sigil Factory could not finish the **refine** stage.\n\nIt broke.\n\nRe-add the `factory:plan` tag to retry.');
    });
  });

  it('still posts the comment when the link cannot be worked out', async () => {
    await jobs.create(newJob({ stage: 'refine' }));
    const w = new Worker(jobs, gateway, runnerReturning({ status: 'succeeded', summary: 'Here is the plan.' }), createLogger('silent'), {
      concurrency: 1,
      pollIntervalMs: 60_000,
      jobUrl: async () => {
        throw new Error('database closed');
      },
    });

    await w.pump();
    await w.drain();

    expect(gateway.comments).toEqual([{ id: 42, markdown: 'Here is the plan.' }]);
  });

  it('always holds a plan for approval when the item is not automatic, whatever the override says', async () => {
    for (const override of [true, false]) {
      gateway.comments.length = 0;
      await jobs.create(newJob());
      const w = new Worker(jobs, gateway, runnerReturning({ status: 'succeeded', summary: 'Here is the plan.' }), createLogger('silent'), { concurrency: 1, pollIntervalMs: 60_000, settingsFor: settingsWith({ planApproval: override }) });

      await w.pump();
      await w.drain();

      expect(gateway.tagsOf(PROJECT, 42), String(override)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(gateway.comments[0]!.markdown, String(override)).toBe(`Here is the plan.\n\n${PLAN_APPROVAL_NOTE}`);
    }
  });

  it('does not add the approval note to stages other than plan', async () => {
    await jobs.create(newJob({ stage: 'refine' }));
    const w = new Worker(jobs, gateway, runnerReturning({ status: 'succeeded', summary: 'Refined.' }), createLogger('silent'), { concurrency: 1, pollIntervalMs: 60_000, settingsFor: settingsWith({ planApproval: true }) });

    await w.pump();
    await w.drain();

    expect(gateway.comments[0]!.markdown).toBe('Refined.');
  });

  it('holds an automatic work item after its plan when plans need approval, and says how to approve', async () => {
    gateway.add({ project: PROJECT, id: 43, title: 'Auto item', tags: ['factory:auto', 'factory:planning'] });
    await jobs.create(newJob({ workItemId: 43, stage: 'plan' }));
    const w = new Worker(jobs, gateway, runnerReturning({ status: 'succeeded', summary: 'Here is the plan.' }), createLogger('silent'), { concurrency: 1, pollIntervalMs: 60_000, settingsFor: settingsWith({ planApproval: true }) });

    await w.pump();
    await w.drain();

    expect(gateway.tagsOf(PROJECT, 43)).toEqual(['factory:auto', 'factory:awaiting-review']);
    expect(gateway.comments[0]!.markdown).toBe(`Here is the plan.\n\n${PLAN_APPROVAL_NOTE}`);
  });

  it('lets an automatic work item run on after its plan when approval is switched off', async () => {
    gateway.add({ project: PROJECT, id: 43, title: 'Auto item', tags: ['factory:auto', 'factory:planning'] });
    await jobs.create(newJob({ workItemId: 43, stage: 'plan' }));
    const w = new Worker(jobs, gateway, runnerReturning({ status: 'succeeded', summary: 'Here is the plan.' }), createLogger('silent'), { concurrency: 1, pollIntervalMs: 60_000, settingsFor: settingsWith({ planApproval: false }) });

    await w.pump();
    await w.drain();

    expect(gateway.tagsOf(PROJECT, 43)).toEqual(['factory:auto', 'factory:implement']);
    expect(gateway.comments[0]!.markdown).toBe('Here is the plan.');
  });

  it('runs a queued job, posts its summary and marks the item awaiting review', async () => {
    const job = await jobs.create(newJob({ stage: 'refine' }));
    const w = worker(
      runnerReturning({ status: 'succeeded', summary: 'Here is the plan.', usage: { costUsd: 0.5, numTurns: 7 } }),
    );

    expect(await w.pump()).toBe(1);
    await w.drain();

    const done = await jobs.get(job.id);
    expect(done).toMatchObject({ status: 'succeeded', costUsd: 0.5, numTurns: 7 });
    expect(gateway.comments).toEqual([{ id: 42, markdown: 'Here is the plan.' }]);
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
    expect(w.activeCount).toBe(0);
  });

  describe('a stage that runs after the item\'s pull request is finished', () => {
    const runAfterMerge = async (stage: Stage, finalTagFor: (job: JobRow) => string | null | Promise<string | null>) => {
      const asked: string[] = [];
      const after: { awaitingPerson: boolean }[] = [];
      const w = new Worker(jobs, gateway, runnerReturning({ status: 'succeeded', summary: 'Written.' }), createLogger('silent'), {
        concurrency: 1,
        pollIntervalMs: 60_000,
        finalTagFor: (job) => {
          asked.push(job.stage);
          return finalTagFor(job);
        },
        onFinished: (_job, what) => void after.push({ awaitingPerson: what.awaitingPerson }),
      });
      await jobs.create(newJob({ stage, triggerTag: `factory:${stage}` }));
      await w.pump();
      await w.drain();
      return { asked, after };
    };

    it('gives the item its final tag back, as release notes after the merge did not (story 293), and leaves it for nobody', async () => {
      const { asked, after } = await runAfterMerge('release-notes', () => 'factory:done');

      expect(asked).toEqual(['release-notes']);
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:done']);
      expect(after).toEqual([{ awaitingPerson: false }]);
    });

    it('marks the item awaiting review as before when its pull request is open, or none was opened', async () => {
      const { after } = await runAfterMerge('release-notes', () => null);

      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(after).toEqual([{ awaitingPerson: true }]);
    });

    it('does not ask for a stage that begins new work, which waits for a person again', async () => {
      const { asked } = await runAfterMerge('refine', () => 'factory:done');

      expect(asked).toEqual([]);
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
    });

    it('marks the item awaiting review when it cannot be read whether the pull request is finished', async () => {
      await runAfterMerge('release-notes', () => Promise.reject(new Error('database is locked')));

      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
    });
  });

  it('adds the next trigger when the item carries factory:auto and plans need no approval', async () => {
    gateway.add({ project: PROJECT, id: 43, title: 'Auto item', tags: ['factory:auto', 'factory:planning'] });
    await jobs.create(newJob({ workItemId: 43 }));
    const w = new Worker(jobs, gateway, runnerReturning({ status: 'succeeded', summary: 'Plan.' }), createLogger('silent'), { concurrency: 1, pollIntervalMs: 60_000, settingsFor: settingsWith({ planApproval: false }) });

    await w.pump();
    await w.drain();

    expect(gateway.tagsOf(PROJECT, 43)).toEqual(['factory:auto', 'factory:implement']);
  });

  it('records a failure, explains it on the work item and marks it failed', async () => {
    const job = await jobs.create(newJob());
    const w = worker(runnerReturning({ status: 'failed', error: 'Tests did not pass.' }));

    await w.pump();
    await w.drain();

    expect(await jobs.get(job.id)).toMatchObject({ status: 'failed', error: 'Tests did not pass.' });
    expect(gateway.comments[0]?.markdown).toContain('Tests did not pass.');
    expect(gateway.comments[0]?.markdown).toContain('`factory:plan`');
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:failed']);
  });

  it("keeps a failed holdout's output with the job, and posts only the job's error", async () => {
    const job = await jobs.create(newJob());
    const w = worker(runnerReturning({ status: 'failed', error: 'The holdout suite failed: a holdout command exited with code 1.', reason: 'holdout_failed', holdoutOutput: 'assert refund == 41.17' }));

    await w.pump();
    await w.drain();

    expect(await jobs.get(job.id)).toMatchObject({ status: 'failed', error: 'The holdout suite failed: a holdout command exited with code 1.', holdoutOutput: 'assert refund == 41.17' });
    expect(gateway.comments[0]?.markdown).toContain('The holdout suite failed');
    expect(gateway.comments[0]?.markdown).not.toContain('41.17');
  });

  it('keeps no holdout output for any other failure', async () => {
    const job = await jobs.create(newJob());
    const w = worker(runnerReturning({ status: 'failed', error: 'Tests did not pass.' }));

    await w.pump();
    await w.drain();

    expect(await jobs.get(job.id)).toMatchObject({ status: 'failed', holdoutOutput: null });
  });

  it('treats a runner that throws as a failed job', async () => {
    const job = await jobs.create(newJob());
    const w = worker({
      run: async () => {
        throw new Error('agent process exited');
      },
    });

    await w.pump();
    await w.drain();

    expect(await jobs.get(job.id)).toMatchObject({ status: 'failed', error: 'agent process exited' });
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:failed']);
  });

  it('cancels a running job and releases the work item without a verdict', async () => {
    const job = await jobs.create(newJob());
    const w = worker({
      run: (_job, _item, signal) =>
        new Promise<StageOutcome>((resolve) => {
          signal.addEventListener('abort', () => resolve({ status: 'failed', error: 'aborted' }));
        }),
    });

    await w.pump();
    expect(w.cancel(job.id)).toBe(true);
    await w.drain();

    expect((await jobs.get(job.id))?.status).toBe('cancelled');
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp']);
    expect(w.cancel(job.id)).toBe(false);
  });

  it('never runs more jobs at once than the concurrency limit', async () => {
    gateway.add({ project: PROJECT, id: 43, title: 'b', tags: ['factory:planning'] });
    gateway.add({ project: PROJECT, id: 44, title: 'c', tags: ['factory:planning'] });
    await jobs.create(newJob({ workItemId: 42 }));
    await jobs.create(newJob({ workItemId: 43 }));
    await jobs.create(newJob({ workItemId: 44 }));

    const release: (() => void)[] = [];
    // Runners are entered asynchronously: this says when the given number of them are waiting to be released.
    const waiting: { count: number; resolve: () => void }[] = [];
    const entered = (count: number) => new Promise<void>((resolve) => (release.length >= count ? resolve() : waiting.push({ count, resolve })));
    const w = worker(
      {
        run: () =>
          new Promise<StageOutcome>((resolve) => {
            release.push(() => resolve({ status: 'succeeded', summary: 'ok' }));
            waiting.filter((entry) => release.length >= entry.count).forEach((entry) => entry.resolve());
          }),
      },
      2,
    );

    expect(await w.pump()).toBe(2);
    expect(w.activeCount).toBe(2);
    expect(await jobs.countByStatus('queued')).toBe(1);

    await entered(2);
    release.forEach((fn) => fn());
    await w.drain();

    expect(await w.pump()).toBe(1);
    await entered(3);
    release[2]!();
    await w.drain();
    expect(await jobs.countByStatus('succeeded')).toBe(3);
  });

  describe('automatic review', () => {
    const IMPLEMENTED: StageOutcome = { status: 'succeeded', summary: 'Opened the pull request.', branch: 'factory/wi-42', pullRequestId: 7 };
    const implementJob = (overrides: Partial<NewJob> = {}) => newJob({ stage: 'implement', triggerTag: 'factory:implement', workItemTitle: 'Add export', ...overrides });
    /** A worker with the setting on, whose runner answers each stage from `outcomes`. */
    const reviewing = (outcomes: Partial<Record<string, StageOutcome>>, options: { enabled?: boolean; jobs?: JobRepository } = {}) =>
      new Worker(options.jobs ?? jobs, gateway, { run: async (job) => outcomes[job.stage] ?? { status: 'failed', error: `no outcome for ${job.stage}` } }, createLogger('silent'), {
        concurrency: 1,
        pollIntervalMs: 60_000,
        settingsFor: settingsWith({ autoReview: options.enabled ?? true }),
        now: () => 9_000,
      });
    const run = async (w: Worker) => {
      await w.pump();
      await w.drain();
    };

    // The item is claimed for implement before each of these, as intake leaves it.
    beforeEach(async () => {
      const item = await gateway.getWorkItem(PROJECT, 42);
      await gateway.setTags(PROJECT, 42, item.rev, ['mvp', 'factory:implementing']);
    });

    it('queues a review for the same work item when implement has opened a pull request, and moves the item from implementing to reviewing', async () => {
      const implement = await jobs.create(implementJob());
      const w = reviewing({ implement: IMPLEMENTED });

      await run(w);

      const [review, ...others] = (await jobs.list()).filter((job) => job.id !== implement.id);
      expect(others).toEqual([]);
      expect(review).toMatchObject({
        project: PROJECT,
        workItemId: 42,
        workItemTitle: 'Add export',
        repo: 'Contoso Web',
        stage: 'review',
        status: 'queued',
        automatic: true,
        triggeredBy: 'factory',
        triggerTag: 'factory:review',
        triggeredAt: 9_000,
      });
      expect(await jobs.get(implement.id)).toMatchObject({ status: 'succeeded', pullRequestId: 7, automatic: false });
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:reviewing']);
      expect(gateway.comments).toHaveLength(1);
      expect(gateway.comments[0]!.markdown).toContain('Opened the pull request.\n\n**An automatic review of the pull request is queued.**');
    });

    it('says the queued review posts every finding when the repo is safety-critical', async () => {
      await jobs.create(implementJob());
      const w = new Worker(jobs, gateway, { run: async () => IMPLEMENTED }, createLogger('silent'), {
        concurrency: 1,
        pollIntervalMs: 60_000,
        settingsFor: settingsWith({ autoReview: true, safetyCritical: true }),
      });

      await run(w);

      expect(gateway.comments).toHaveLength(1);
      expect(gateway.comments[0]!.markdown).toContain(`Opened the pull request.\n\n${SAFETY_CRITICAL_REVIEW_QUEUED_NOTE}`);
      expect(gateway.comments[0]!.markdown).not.toContain('only high-severity');
    });

    it('runs the queued review like any other job, then marks the item awaiting review', async () => {
      await jobs.create(implementJob());
      const w = reviewing({ implement: IMPLEMENTED, review: { status: 'succeeded', summary: '## Automatic review', pullRequestId: 7 } });

      await run(w);
      await run(w);

      expect((await jobs.list()).map((job) => [job.stage, job.status])).toEqual([
        ['review', 'succeeded'],
        ['implement', 'succeeded'],
      ]);
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(gateway.comments.at(-1)!.markdown).toBe('## Automatic review');
      // A review does not start another review.
      expect(await w.pump()).toBe(0);
    });

    it('holds the queued review while the queue is paused or its daily cap is reached', async () => {
      await jobs.create(implementJob());
      let paused = false;
      let overCap = false;
      const w = new Worker(jobs, gateway, { run: async () => IMPLEMENTED }, createLogger('silent'), {
        concurrency: 1,
        pollIntervalMs: 60_000,
        settingsFor: settingsWith({ autoReview: true }),
        hold: () => ({ paused, drain: null }),
        canRun: () => !overCap,
      });
      await run(w);

      paused = true;
      expect(await w.pump()).toBe(0);
      paused = false;
      overCap = true;
      expect(await w.pump()).toBe(0);

      expect(await jobs.countByStatus('queued')).toBe(1);
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:reviewing']);
    });

    it('sets reviewing, never the old tag, for an implement job that an older version claimed', async () => {
      const item = await gateway.getWorkItem(PROJECT, 42);
      await gateway.setTags(PROJECT, 42, item.rev, ['mvp', 'factory:running']);
      await jobs.create(implementJob());

      await run(reviewing({ implement: IMPLEMENTED }));

      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:reviewing']);
    });

    it('queues nothing while the setting is off, without a pull request, or after another stage', async () => {
      const cases: [string, Partial<NewJob>, StageOutcome, boolean][] = [
        ['the setting is off', { stage: 'implement' }, IMPLEMENTED, false],
        ['there is no pull request', { stage: 'implement' }, { status: 'succeeded', summary: 'Nothing to open.' }, true],
        ['the job is a fix', { stage: 'fix' }, IMPLEMENTED, true],
        ['the job is a review a person asked for', { stage: 'review' }, IMPLEMENTED, true],
      ];
      for (const [name, job, outcome, enabled] of cases) {
        await jobs.create(newJob(job));

        await run(reviewing({ [job.stage!]: outcome }, { enabled }));

        expect(await jobs.countByStatus('queued'), name).toBe(0);
        expect(gateway.tagsOf(PROJECT, 42), name).toEqual(['mvp', 'factory:awaiting-review']);
        expect(gateway.comments.at(-1)!.markdown, name).not.toContain('automatic review');
      }
    });

    it('leaves a factory:auto item to its review tag, so it is reviewed once', async () => {
      gateway.add({ project: PROJECT, id: 43, title: 'Auto item', tags: ['factory:auto', 'factory:implementing'] });
      await jobs.create(implementJob({ workItemId: 43 }));

      await run(reviewing({ implement: IMPLEMENTED }));

      expect(await jobs.countByStatus('queued')).toBe(0);
      expect(gateway.tagsOf(PROJECT, 43)).toEqual(['factory:auto', 'factory:review']);
    });

    it('says the automatic review failed, not the implementation, and leaves the item awaiting review', async () => {
      const implement = await jobs.create(implementJob());
      const w = reviewing({ implement: IMPLEMENTED, review: { status: 'failed', error: 'The agent ran out of turns.' } });

      await run(w);
      await run(w);

      const review = (await jobs.list()).find((job) => job.stage === 'review')!;
      expect(review).toMatchObject({ status: 'failed', error: 'The agent ran out of turns.', automatic: true });
      expect(await jobs.get(implement.id)).toMatchObject({ status: 'succeeded', pullRequestId: 7 });
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
      const comment = gateway.comments.at(-1)!.markdown;
      expect(comment).toContain('Sigil Factory could not finish the automatic review of the pull request. The implementation is not affected');
      expect(comment).toContain('The agent ran out of turns.');
      expect(comment).not.toContain('could not finish the **review** stage');
    });

    it('still marks a failed review that a person asked for as failed', async () => {
      await jobs.create(newJob({ stage: 'review', triggerTag: 'factory:review' }));

      await run(reviewing({ review: { status: 'failed', error: 'The agent ran out of turns.' } }));

      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:failed']);
      expect(gateway.comments[0]!.markdown).toContain('could not finish the **review** stage');
    });

    it('leaves the item awaiting review when a running automatic review is cancelled', async () => {
      const review = await jobs.create(newJob({ stage: 'review', triggeredBy: 'factory', triggerTag: 'factory:review', automatic: true }));
      const w = worker({
        run: (_job, _item, signal) =>
          new Promise<StageOutcome>((resolve) => {
            signal.addEventListener('abort', () => resolve({ status: 'failed', error: 'aborted' }));
          }),
      });

      await w.pump();
      w.cancel(review.id);
      await w.drain();

      expect((await jobs.get(review.id))?.status).toBe('cancelled');
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(gateway.comments[0]!.markdown).toContain('cancelled the automatic review');
    });

    it('records the queuing as the factory acting, and nothing for a job a person started', async () => {
      const audit = new AuditLog(handle.db);
      const audited = auditedJobs(jobs, (entry) => audit.record(entry), createLogger('silent'));
      await jobs.create(implementJob());

      await run(reviewing({ implement: IMPLEMENTED }, { jobs: audited }));

      const review = (await jobs.list()).find((job) => job.stage === 'review')!;
      const { entries } = await audit.list();
      expect(entries.map(({ actor, action, target, detail }) => ({ actor, action, target, detail }))).toEqual([
        { actor: 'factory', action: 'factory.auto-review', target: `${PROJECT}#42`, detail: { job: review.id, stage: 'review' } },
      ]);
      await audited.create(newJob());
      expect((await audit.list()).total).toBe(1);
    });

    it('releases the item and says so when the review cannot be queued', async () => {
      await jobs.create(implementJob());
      // A queue that takes and finishes jobs as usual but cannot add one.
      const broken = new Proxy(jobs, {
        get: (target, property) =>
          property === 'create'
            ? async () => {
                throw new Error('The database is locked.');
              }
            : (Reflect.get(target, property) as (...args: unknown[]) => unknown).bind(target),
      });

      await run(reviewing({ implement: IMPLEMENTED }, { jobs: broken }));

      expect(await jobs.countByStatus('queued')).toBe(0);
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(gateway.comments.at(-1)!.markdown).toContain('Sigil Factory could not queue the automatic review of the pull request: The database is locked.');
    });

    it('starts no job whose settings cannot be read: it stays queued and runs once they can be', async () => {
      const implement = await jobs.create(implementJob());
      let readable = false;
      const w = new Worker(jobs, gateway, { run: async () => IMPLEMENTED }, createLogger('silent'), {
        concurrency: 1,
        pollIntervalMs: 60_000,
        settingsFor: () => {
          if (!readable) throw new Error('database closed');
          return settingsWith({ autoReview: false })();
        },
      });

      expect(await w.pump()).toBe(0);
      expect((await jobs.get(implement.id))?.status).toBe('queued');
      expect(gateway.comments).toEqual([]);

      readable = true;
      await run(w);
      expect((await jobs.get(implement.id))?.status).toBe('succeeded');
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(gateway.comments).toEqual([{ id: 42, markdown: 'Opened the pull request.' }]);
    });
  });

  it('still records the result when the work item cannot be updated', async () => {
    const job = await jobs.create(newJob({ workItemId: 999 }));
    const w = worker(runnerReturning({ status: 'succeeded', summary: 'done' }));

    await w.pump();
    await w.drain();

    // Work item 999 does not exist in the gateway, so loading it fails the job cleanly.
    expect((await jobs.get(job.id))?.status).toBe('failed');
  });

  it('does not start a pump while one is under way, so two cannot both pass the concurrency check', async () => {
    await jobs.create(newJob());
    await jobs.create(newJob({ workItemId: 43 }));
    gateway.add({ project: PROJECT, id: 43, title: 'Second', tags: ['factory:planning'] });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let asked = 0;
    const w = new Worker(jobs, gateway, runnerReturning({ status: 'succeeded', summary: 'Done.' }), createLogger('silent'), {
      concurrency: 1,
      pollIntervalMs: 60_000,
      // The first pump waits here, after which it would claim a job.
      hold: async () => {
        asked += 1;
        await held;
        return { paused: false, drain: null };
      },
    });

    const first = w.pump();
    const second = w.pump();
    expect(second).toBe(first);
    release();

    expect(await second).toBe(1);
    await w.drain();
    // Two pumps at once would each have asked, and each claimed a job.
    expect(asked).toBe(1);
    expect(await jobs.countByStatus('succeeded')).toBe(1);
    expect(await jobs.countByStatus('queued')).toBe(1);
  });

  describe('a stop of the service', () => {
    const untilAborted: StageRunner = {
      run: (_job, _item, signal) =>
        new Promise<StageOutcome>((resolve) => {
          signal.addEventListener('abort', () => resolve({ status: 'failed', error: 'aborted' }));
        }),
    };

    it('cancels the running jobs, says why on their work items and gives them their tags back', async () => {
      const job = await jobs.create(newJob());
      const w = worker(untilAborted);
      await w.pump();
      expect(w.activeCount).toBe(1);

      await w.stop();

      expect(await jobs.get(job.id)).toMatchObject({ status: 'cancelled', error: 'Cancelled because the factory was stopping.' });
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp']);
      expect(gateway.comments).toEqual([
        { id: 42, markdown: 'Sigil Factory cancelled the **plan** stage because the service was stopping, for an upgrade or a restart. Re-add the `factory:plan` tag to run it again.' },
      ]);
      // A stopped worker starts nothing more.
      await jobs.create(newJob({ workItemId: 43 }));
      expect(await w.pump()).toBe(0);
    });

    it('records a job that has not stopped by the deadline as cancelled, so the next start does not run it again', async () => {
      const job = await jobs.create(newJob());
      const stuck: StageRunner = { run: () => new Promise<StageOutcome>(() => undefined) };
      const w = new Worker(jobs, gateway, stuck, createLogger('silent'), { concurrency: 1, pollIntervalMs: 60_000, stopDeadlineMs: 20 });
      await w.pump();

      await w.stop();

      expect(await jobs.get(job.id)).toMatchObject({ status: 'cancelled', error: 'Cancelled because the factory was stopping.' });
      expect(await w.recoverInterrupted()).toEqual({ requeued: 0, failed: 0 });
    });
  });

  describe('jobs a crash or a kill left running', () => {
    const interrupted = async (interruptions = 0) => {
      const job = await jobs.create(newJob({ stage: 'implement', triggerTag: 'factory:implement' }));
      await jobs.claimNext();
      for (let count = 0; count < interruptions; count += 1) {
        await jobs.countInterruption(job.id);
      }
      return job;
    };

    it('puts a job interrupted once back in the queue with a note in its transcript, and leaves the work item as it is', async () => {
      const job = await interrupted();
      const w = worker(runnerReturning({ status: 'succeeded', summary: 'Done.' }));

      expect(await w.recoverInterrupted()).toEqual({ requeued: 1, failed: 0 });

      expect(await jobs.get(job.id)).toMatchObject({ status: 'queued', startedAt: null, interruptions: 1 });
      const [note] = await jobs.listEvents(job.id);
      expect(note).toMatchObject({ type: 'interrupted', payload: { interruptions: 1, message: expect.stringContaining('starts again from the beginning') } });
      expect(gateway.comments).toEqual([]);
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:planning']);
    });

    it('fails a job interrupted a second time, with the usual failure comment and tags', async () => {
      const job = await interrupted(1);
      const finished: (string | undefined)[] = [];
      const w = new Worker(jobs, gateway, runnerReturning({ status: 'succeeded', summary: 'Done.' }), createLogger('silent'), {
        concurrency: 1,
        pollIntervalMs: 60_000,
        onFinished: (row) => {
          finished.push(row?.status);
        },
      });

      expect(await w.recoverInterrupted()).toEqual({ requeued: 0, failed: 1 });

      expect(await jobs.get(job.id)).toMatchObject({ status: 'failed', interruptions: 2, error: expect.stringContaining('The factory stopped twice while this job was running') });
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:failed']);
      expect(gateway.comments).toEqual([
        {
          id: 42,
          markdown:
            'Sigil Factory could not finish the **implement** stage.\n\nThe factory stopped twice while this job was running, without cancelling it: it crashed, or it was killed. It was not started again, because each start pays for the agent once more and may post the same comments twice.\n\nRe-add the `factory:implement` tag to retry.',
        },
      ]);
      expect(finished).toEqual(['failed']);
    });

    it('leaves queued and finished jobs alone', async () => {
      const queued = await jobs.create(newJob());
      const w = worker(runnerReturning({ status: 'succeeded', summary: 'Done.' }));

      expect(await w.recoverInterrupted()).toEqual({ requeued: 0, failed: 0 });
      expect(await jobs.get(queued.id)).toMatchObject({ status: 'queued', interruptions: 0 });
    });
  });
});
