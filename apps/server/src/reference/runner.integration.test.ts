// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { LIVE_LINES, STOPPED_RUN_MINUTES } from '@sigil-factory/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import type { DbHandle } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { auditLog } from '../db/schema.js';
import { openTestDatabase } from '../db/testing.js';
import type { SuiteOptions } from './plan.js';
import { ReferenceSuiteRunner, SuiteRefusal, type OpenSuite } from './runner.js';
import type { SuiteSetup } from './setup.js';
import { ReferenceRuns } from './store.js';

/**
 * The dashboard's runner of the reference suite against a real database, with the suite itself
 * replaced: what it is set up with, when it refuses, what it records, and how a run is followed,
 * cancelled and stopped. The suite's own steps are tested in `suite.integration.test.ts`.
 */

const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const START = Date.UTC(2026, 10, 27, 12, 0, 0);
const MINUTE = 60_000;

/** A suite that plans with `problems` and, when run, says its lines and waits until `finish` or its signal ends it. */
class FakeSuite implements OpenSuite {
  problems: string[] = [];
  /** How the run ends: with an exit code, or by throwing. */
  private ending: { resolve: (code: number) => void; reject: (error: Error) => void } | null = null;
  readonly setups: SuiteSetup[] = [];
  readonly ran: SuiteOptions[] = [];
  disposed = 0;
  /** Whether the run ends by itself once its signal aborts, as the real suite does after cleaning up. */
  endsOnAbort = true;

  open = async (setup: SuiteSetup): Promise<OpenSuite> => {
    this.setups.push(setup);
    return this;
  };
  async assess(options: SuiteOptions) {
    return { text: `The reference suite, in ${options.project} / ${options.repo}.`, problems: this.problems };
  }
  run(options: SuiteOptions): Promise<number> {
    this.ran.push(options);
    const setup = this.setups.at(-1)!;
    setup.out('\nRunning, as run gz0aa:\n');
    setup.out('  ok    refine: passed');
    return new Promise((resolve, reject) => {
      this.ending = { resolve, reject };
      setup.signal?.addEventListener('abort', () => {
        if (this.endsOnAbort) {
          setup.out('The run was cancelled.');
          resolve(1);
        }
      });
    });
  }
  dispose() {
    this.disposed += 1;
  }
  finish(code: number) {
    this.ending!.resolve(code);
  }
  fail(error: Error) {
    this.ending!.reject(error);
  }
  get setup() {
    return this.setups.at(-1)!;
  }
}

describe('the reference suite run from the dashboard', () => {
  let handle: DbHandle;
  let suite: FakeSuite;
  let clock: number;
  let factoryRunning: boolean;
  let cancelled: { jobId: string; user: string }[];
  let runner: ReferenceSuiteRunner;

  const make = (credentials: CredentialStore | null = new CredentialStore(handle.db, generateKey())) =>
    new ReferenceSuiteRunner({
      db: handle.db,
      credentials,
      factoryRunning: () => factoryRunning,
      cancelJob: async (jobId, user) => {
        cancelled.push({ jobId, user });
      },
      now: () => clock,
      open: suite.open,
    });
  const audited = async () => (await handle.db.select().from(auditLog)).filter((row) => row.action.startsWith('reference-suite.')).map((row) => [row.actor, row.action, row.target, row.detail]);
  /** Lets the run's promise chain settle. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(async () => {
    handle = await openTestDatabase();
    suite = new FakeSuite();
    clock = START;
    factoryRunning = true;
    cancelled = [];
    runner = make();
  });

  afterEach(async () => {
    await runner.stop(0);
    handle.close();
  });

  it('shows the plan for a repo, changing nothing, and cleans up after it', async () => {
    const plan = await runner.plan({ project: PROJECT, repo: REPO, timeoutMinutes: 90 });

    expect(plan).toEqual({ project: PROJECT, repo: REPO, text: 'The reference suite, in Contoso Labs / Contoso Web.', problems: [], blocked: null, timeoutMinutes: 90, fields: { requirement: [], bug: [] } });
    expect(suite.disposed).toBe(1);
    expect(suite.ran).toEqual([]);
    expect(await audited()).toEqual([]);
    expect(runner.view()).toEqual({ run: null });
  });

  it('refuses what it cannot be asked, and plans nothing without the master key', async () => {
    await expect(runner.plan({ project: ' ', repo: REPO })).rejects.toEqual(new SuiteRefusal('Choose the project and the repo to run the suite in.', 'invalid'));
    await expect(runner.start({ project: PROJECT, repo: REPO, timeoutMinutes: 1441 }, 'olga')).rejects.toMatchObject({ kind: 'invalid', message: 'The time limit is a whole number of minutes, from 1 to 1440.' });
    await expect(runner.plan({ project: PROJECT, repo: REPO, timeoutMinutes: 1.5 })).rejects.toMatchObject({ kind: 'invalid' });
    await expect(runner.plan({ project: PROJECT, repo: REPO, fields: { bug: [{ field: 'System.Tags', value: 'x' }] } })).rejects.toEqual(new SuiteRefusal('System.Tags is set by the suite itself, so a run cannot set it.', 'invalid'));
    await expect(runner.start({ project: PROJECT, repo: REPO, fields: JSON.parse('{"task": []}') }, 'olga')).rejects.toMatchObject({ kind: 'invalid' });
    await expect(make(null).plan({ project: PROJECT, repo: REPO })).rejects.toMatchObject({ kind: 'unavailable', message: "No master key is available, so the factory's Azure DevOps credential cannot be read." });
    expect(suite.setups).toEqual([]);
  });

  it('sets the suite up for the dashboard: the user as who ran it and who changed things, and the factory here as the service', async () => {
    await runner.start({ project: PROJECT, repo: REPO }, 'olga');

    expect(suite.setup).toMatchObject({ ranBy: 'olga', actor: 'olga' });
    expect(suite.setup.signal).toBeInstanceOf(AbortSignal);
    expect(await suite.setup.serviceUrl()).toBe('this service');
    factoryRunning = false;
    expect(await suite.setup.serviceUrl()).toBeNull();
    expect(suite.ran).toEqual([{ project: PROJECT, repo: REPO, out: null, timeoutMinutes: 60, keep: false, fields: { requirement: [], bug: [] }, yes: true }]);
  });

  it('refuses to start while the plan has problems, recording nothing', async () => {
    suite.problems = ['The factory is not running.', 'The repo is switched off.'];

    await expect(runner.start({ project: PROJECT, repo: REPO }, 'olga')).rejects.toEqual(new SuiteRefusal('The suite cannot run as things are: The factory is not running. The repo is switched off.', 'problems'));
    expect(suite.ran).toEqual([]);
    expect(suite.disposed).toBe(1);
    expect(await audited()).toEqual([]);
    expect(runner.view()).toEqual({ run: null });
  });

  it('starts a run, records who started it, and keeps what it says until it ends', async () => {
    const started = await runner.start({ project: PROJECT, repo: REPO, timeoutMinutes: 30, keep: true, fields: { bug: [{ field: 'Custom.Team', value: 'Platform' }] } }, 'olga');

    expect(started.run).toEqual({ project: PROJECT, repo: REPO, startedBy: 'olga', startedAt: START, finishedAt: null, state: 'running', cancelledBy: null, exitCode: null, runId: 'gz0aa', lines: ['', 'Running, as run gz0aa:', '', '  ok    refine: passed'] });
    expect(await audited()).toEqual([['olga', 'reference-suite.start', 'Contoso Labs/Contoso Web', { timeoutMinutes: 30, keep: true, fields: { requirement: [], bug: [{ field: 'Custom.Team', value: 'Platform' }] } }]]);

    clock = START + 40 * MINUTE;
    suite.finish(0);
    await settled();
    expect(runner.view().run).toMatchObject({ state: 'finished', finishedAt: START + 40 * MINUTE, exitCode: 0 });
    expect(suite.disposed).toBe(1);
  });

  it('runs one at a time', async () => {
    await runner.start({ project: PROJECT, repo: REPO }, 'olga');

    await expect(runner.start({ project: PROJECT, repo: 'Sigil Reference' }, 'sam')).rejects.toEqual(new SuiteRefusal('A run is under way in Contoso Labs/Contoso Web, started by olga. Only one runs at a time.', 'busy'));
    expect((await runner.plan({ project: PROJECT, repo: 'Sigil Reference' })).blocked).toBe('A run is under way in Contoso Labs/Contoso Web, started by olga. Only one runs at a time.');

    suite.finish(0);
    await settled();
    await runner.start({ project: PROJECT, repo: 'Sigil Reference' }, 'sam');
    expect(runner.view().run).toMatchObject({ repo: 'Sigil Reference', startedBy: 'sam', state: 'running' });
  });

  it('waits for a run from the admin command, until it has stopped', async () => {
    const runs = new ReferenceRuns(handle.db);
    await runs.addItem({ runId: 'gyzzz', project: PROJECT, repo: 'Sigil Reference', workItemId: 41, at: START - 30 * MINUTE });
    const jobs = new JobRepository(handle.db, () => START - 30 * MINUTE);
    const job = await jobs.create({ project: PROJECT, workItemId: 41, repo: 'Sigil Reference', stage: 'refine', triggeredBy: 'ana@example.com', triggerTag: 'factory:refine', triggeredAt: START - 30 * MINUTE });

    await expect(runner.start({ project: PROJECT, repo: REPO }, 'olga')).rejects.toEqual(new SuiteRefusal('Run gyzzz is under way in Contoso Labs/Sigil Reference. Only one runs at a time.', 'busy'));
    expect(suite.setups).toEqual([]);

    // Its job ended, and nothing has happened in it since.
    await jobs.finish(job.id, { status: 'failed' });
    clock = START + STOPPED_RUN_MINUTES * MINUTE;
    await runner.start({ project: PROJECT, repo: REPO }, 'olga');
    expect(runner.view().run?.state).toBe('running');
  });

  it('cancels the run: the case under way stops, its queued and running jobs are cancelled, and the run cleans up', async () => {
    // The suite takes a while to stop the case under way and clean up.
    suite.endsOnAbort = false;
    await runner.start({ project: PROJECT, repo: REPO }, 'olga');
    expect(await runner.cancel('sam')).toBe(true);

    expect(suite.setup.signal?.aborted).toBe(true);
    expect(runner.view().run).toMatchObject({ state: 'cancelling', cancelledBy: 'sam' });
    expect(runner.view().run?.lines).toContain('Cancelled by sam: stopping the case under way, then cleaning up.');
    expect(await runner.cancel('sam')).toBe(false);
    suite.finish(1);
    await settled();
    expect(runner.view().run).toMatchObject({ state: 'finished', exitCode: 1, cancelledBy: 'sam' });
    expect(await audited()).toEqual([
      ['olga', 'reference-suite.start', 'Contoso Labs/Contoso Web', { timeoutMinutes: 60, keep: false, fields: { requirement: [], bug: [] } }],
      ['sam', 'reference-suite.cancel', 'Contoso Labs/Contoso Web', { runId: 'gz0aa' }],
    ]);
    expect(await runner.cancel('sam')).toBe(false);
  });

  it("cancels the jobs of the case's work item that are queued or running, in the name of who started the run", async () => {
    const jobs = new JobRepository(handle.db);
    const job = (stage: 'refine' | 'plan' | 'implement') => jobs.create({ project: PROJECT, workItemId: 41, repo: REPO, stage, triggeredBy: 'ana@example.com', triggerTag: `factory:${stage}`, triggeredAt: START });
    const done = await job('refine');
    await jobs.finish(done.id, { status: 'succeeded' });
    const running = await job('plan');
    await jobs.claimNext();
    const queued = await job('implement');
    await runner.start({ project: PROJECT, repo: REPO }, 'olga');

    await suite.setup.cancelJobs!(PROJECT, 41);
    expect(cancelled.map((each) => each.jobId).sort()).toEqual([running.id, queued.id].sort());
    expect(cancelled.every((each) => each.user === 'olga')).toBe(true);
  });

  it('says why a run stopped when the suite failed', async () => {
    await runner.start({ project: PROJECT, repo: REPO }, 'olga');
    suite.fail(new Error('Azure DevOps is unavailable'));
    await settled();

    expect(runner.view().run).toMatchObject({ state: 'finished', exitCode: 1 });
    expect(runner.view().run?.lines.at(-1)).toBe('The run stopped: Azure DevOps is unavailable');
  });

  it(`keeps the last ${LIVE_LINES} lines`, async () => {
    await runner.start({ project: PROJECT, repo: REPO }, 'olga');
    for (let line = 1; line <= LIVE_LINES + 5; line += 1) {
      suite.setup.out(`line ${line}`);
    }

    const lines = runner.view().run!.lines;
    expect(lines).toHaveLength(LIVE_LINES);
    expect([lines[0], lines.at(-1)]).toEqual(['line 6', `line ${LIVE_LINES + 5}`]);
  });

  it('cancels the run when the service stops, and waits for it to clean up', async () => {
    await runner.start({ project: PROJECT, repo: REPO }, 'olga');
    await runner.stop();

    expect(suite.setup.signal?.aborted).toBe(true);
    expect(runner.view().run).toMatchObject({ state: 'finished', exitCode: 1 });
    expect(runner.view().run?.lines).toContain('The service is stopping, so the run is cancelled.');
  });

  it('stops waiting for a run that does not end in time', async () => {
    suite.endsOnAbort = false;
    await runner.start({ project: PROJECT, repo: REPO }, 'olga');
    await runner.stop(10);

    expect(runner.view().run?.state).toBe('running');
    suite.finish(1);
    await settled();
  });

  it('has nothing to stop or cancel when no run is going', async () => {
    await runner.stop();
    expect(await runner.cancel('sam')).toBe(false);
    expect(runner.view()).toEqual({ run: null });
  });
});
