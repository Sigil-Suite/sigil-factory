// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, type CliIo } from '../cli.js';
import { AuditLog } from '../db/audit.js';
import { openDatabase, type DbHandle } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { OperationalState } from '../db/operational-state.js';
import { createLogger } from '../logger.js';
import { FakeWorkItemGateway } from '../orchestrator/fakes.js';
import { DRAIN_DEADLINE_ERROR } from '../orchestrator/notices.js';
import type { StageOutcome, StageRunner } from '../orchestrator/ports.js';
import { Worker } from '../orchestrator/worker.js';
import { callOffDrain, clearDrainAtStart, recordDrainDeadline } from './actions.js';

const PROJECT = 'Contoso Labs';
const MINUTE = 60_000;
const START = Date.UTC(2026, 10, 26, 9, 42);

/** Waits for what the worker does once a job's stage has run, which happens after the runner returns. */
async function until(condition: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!(await condition())) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * A drain as the admin command runs it, beside a worker running jobs on the same database: the
 * command in this process, through `runCli`, with the clock and its waits handed in; the worker
 * with an agent that holds each job until the test lets it finish.
 */
describe('a drain before a stop', () => {
  let root: string;
  let handle: DbHandle;
  let jobs: JobRepository;
  let state: OperationalState;
  let audit: AuditLog;
  let gateway: FakeWorkItemGateway;
  let worker: Worker;
  let clock: number;
  let out: string[];
  let err: string[];
  /** Lets the job for a work item finish, as its agent would. */
  let release: Map<number, () => void>;
  /** What the command does each time it waits, in turn; the clock moves a few seconds at each. */
  let waits: (() => Promise<void>)[];

  const runner: StageRunner = {
    run: (job, _item, signal) =>
      new Promise<StageOutcome>((resolve) => {
        release.set(job.workItemId, () => resolve({ status: 'succeeded', summary: 'Done.' }));
        signal.addEventListener('abort', () => resolve({ status: 'failed', error: 'aborted' }));
      }),
  };

  const io = (): CliIo => ({
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    readSecret: async () => '',
    env: { SIGIL_FACTORY_DATA_DIR: path.join(root, 'data'), SIGIL_FACTORY_MASTER_KEY_FILE: path.join(root, 'master.key') },
    now: () => clock,
    sleep: async () => {
      clock += 2_000;
      const next = waits.shift();
      if (!next) {
        throw new Error('The command waited more often than the test expected.');
      }
      await next();
    },
  });
  const drain = (...args: string[]) => runCli(['drain', ...args], io());

  const queue = (workItemId: number) => jobs.create({ project: PROJECT, workItemId, repo: 'Contoso Web', stage: 'plan', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: clock });
  const status = async (id: string) => (await jobs.get(id))?.status;
  /** Lets the job finish and waits until the worker has recorded it. */
  const finish = async (workItemId: number, id: string) => {
    release.get(workItemId)!();
    await until(async () => (await status(id)) !== 'running', `job ${id} to finish`);
  };
  /** What the command printed, with each job's short ID in place of its ID. */
  const said = (ids: Record<string, string>) => out.map((line) => Object.entries(ids).reduce((text, [id, name]) => text.replaceAll(id.slice(0, 8), name), line));

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-drain-'));
    // The database the command opens, from the data folder its settings name.
    handle = await openDatabase(path.join(root, 'data', 'factory.db'));
    clock = START;
    jobs = new JobRepository(handle.db, () => clock);
    state = new OperationalState(handle.db);
    audit = new AuditLog(handle.db, () => clock);
    gateway = new FakeWorkItemGateway();
    for (const id of [42, 43, 44]) {
      gateway.add({ project: PROJECT, id, title: `Item ${id}`, tags: ['factory:planning'] });
    }
    worker = new Worker(jobs, gateway, runner, createLogger('silent'), {
      concurrency: 2,
      pollIntervalMs: 60_000,
      hold: () => state.queueHold(),
      onDrainDeadline: (ids) => recordDrainDeadline(audit, ids),
      now: () => clock,
    });
    out = [];
    err = [];
    release = new Map();
    waits = [];
  });

  afterEach(async () => {
    for (const finishing of release.values()) {
      finishing();
    }
    await worker.drain();
    handle.close();
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // On Windows the database file can stay locked briefly after close.
    }
  });

  const actions = async () => (await audit.list()).entries.map(({ actor, action }) => `${actor} ${action}`).reverse();

  it('waits for two running jobs to finish, cancels nothing, and returns 0; a queued job stays queued', async () => {
    const first = await queue(42);
    const second = await queue(43);
    expect(await worker.pump()).toBe(2);
    clock += MINUTE;
    const held = await queue(44);
    waits = [
      () => finish(42, first.id),
      async () => {
        // The worker looks at the queue while the drain is in force, and takes nothing.
        expect(await worker.pump()).toBe(0);
        await finish(43, second.id);
      },
    ];

    expect(await drain('--reason', 'Upgrading to 1.4')).toBe(0);

    expect(said({ [first.id]: '<first>', [second.id]: '<second>' })).toEqual([
      'Draining: no queued job starts, and running jobs carry on. At 10:13 (UTC), 30 minutes from now, the service cancels what is still running.',
      'Waiting for 2 jobs (Ctrl+C stops waiting; the drain stays in force):',
      '  <first> plan for Contoso Labs #42, running 1 minute',
      '  <second> plan for Contoso Labs #43, running 1 minute',
      'Finished: <first> plan for Contoso Labs #42 (succeeded). 1 job still running.',
      'Finished: <second> plan for Contoso Labs #43 (succeeded). No job is running.',
      'Drained: every job finished. Stop or upgrade the factory now; until then no queued job starts. To take jobs again instead: factory drain --cancel',
    ]);
    expect(err).toEqual([]);
    expect([await status(first.id), await status(second.id), await status(held.id)]).toEqual(['succeeded', 'succeeded', 'queued']);
    expect(gateway.comments.map((comment) => comment.markdown.split('\n')[0])).toEqual(['Done.', 'Done.']);
    expect(await state.getDrain()).toEqual({ startedAt: START + MINUTE, deadline: START + 31 * MINUTE, by: 'admin-command', reason: 'Upgrading to 1.4' });
    expect(await actions()).toEqual(['admin-command drain.start']);
    // The drain stays until a stop, a start or someone calls it off.
    expect(await worker.pump()).toBe(0);
  });

  it('cancels the job still running when the deadline passes, says why on its work item, and returns 1', async () => {
    const first = await queue(42);
    const second = await queue(43);
    expect(await worker.pump()).toBe(2);
    waits = [
      () => finish(42, first.id),
      async () => {
        clock = START + MINUTE;
        // The worker's next look at the queue after the deadline.
        await worker.pump();
        await until(async () => (await status(second.id)) === 'cancelled', 'the job to be cancelled');
      },
    ];

    expect(await drain('--deadline', '1')).toBe(1);

    expect(said({ [first.id]: '<first>', [second.id]: '<second>' }).slice(-3)).toEqual([
      'Finished: <first> plan for Contoso Labs #42 (succeeded). 1 job still running.',
      'Cancelled at the deadline: <second> plan for Contoso Labs #43. No job is running.',
      'The deadline passed, and the service cancelled 1 job that was still running. The factory is drained. Stop or upgrade the factory now; until then no queued job starts. To take jobs again instead: factory drain --cancel',
    ]);
    expect(await jobs.get(second.id)).toMatchObject({ status: 'cancelled', error: DRAIN_DEADLINE_ERROR });
    expect(await jobs.get(first.id)).toMatchObject({ status: 'succeeded', error: null });
    expect(gateway.comments.find((comment) => comment.id === 43)?.markdown).toBe(
      "Sigil Factory cancelled the **plan** stage because the factory was draining before a stop or an upgrade, and the drain's deadline passed before the job finished. Re-add the `factory:plan` tag to run it again.",
    );
    expect(gateway.tagsOf(PROJECT, 43)).toEqual([]);
    await until(async () => (await actions()).includes('factory drain.deadline'), 'the deadline to be recorded');
    expect(await actions()).toEqual(['admin-command drain.start', 'factory drain.deadline']);
    expect((await audit.list()).entries[0]!.detail).toEqual({ cancelled: [second.id] });
  });

  it('returns at once when nothing is running; calling the drain off lets the worker take jobs again', async () => {
    const job = await queue(42);

    expect(await drain()).toBe(0);
    expect(out.at(-1)).toBe('No job is running, so the factory is drained. Stop or upgrade the factory now; until then no queued job starts. To take jobs again instead: factory drain --cancel');
    expect(await worker.pump()).toBe(0);

    out = [];
    expect(await drain('--cancel')).toBe(0);
    expect(out).toEqual(['The drain is called off: the factory takes queued jobs again.']);
    expect(await worker.pump()).toBe(1);
    await finish(42, job.id);
    expect(await actions()).toEqual(['admin-command drain.start', 'admin-command drain.cancel']);

    out = [];
    expect(await drain('--cancel')).toBe(0);
    expect(out).toEqual(['No drain is in force.']);
  });

  it('stops waiting, with 1, when the drain is called off meanwhile', async () => {
    await queue(42);
    expect(await worker.pump()).toBe(1);
    waits = [
      async () => {
        await callOffDrain(handle.db, audit, 'ana');
      },
    ];

    expect(await drain()).toBe(1);

    expect(out.at(-1)).toBe('The drain was called off, so the factory takes queued jobs again; 1 job still running.');
    expect(await actions()).toEqual(['admin-command drain.start', 'ana drain.cancel']);
  });

  it('gives up, with 1, on jobs still marked as running well after the deadline, as when the service is not running', async () => {
    // A job left marked as running, and no worker to cancel it.
    await queue(42);
    await jobs.claimNext();
    waits = [
      async () => {
        clock = START + 3 * MINUTE;
      },
    ];

    expect(await drain('--deadline', '1')).toBe(1);

    expect(out.slice(-2)).toEqual([
      'The deadline passed 2 minutes ago, but 1 job is still marked as running.',
      'The service cancels what is running at the deadline, so it is most likely not running; the jobs are dealt with when it next starts.',
    ]);
  });

  it('refuses what it cannot do, and says why', async () => {
    expect(await drain('--then', 'stop')).toBe(1);
    expect(err).toEqual(['Usage: factory drain [--deadline <minutes>] [--reason <text>], or factory drain --cancel']);
    expect(await drain('--deadline', '0')).toBe(1);
    expect(err.at(-1)).toBe('The deadline is a whole number of minutes from 1 to 240.');
    expect(await state.getDrain()).toBeNull();
  });

  it('shows the drain in the status', async () => {
    expect(await drain('--reason', 'Upgrade')).toBe(0);
    out = [];

    expect(await runCli(['status'], io())).toBe(0);

    expect(out).toContain('Queue:            draining (no new job starts)');
    expect(out).toContain(
      'Drain:            in force since 09:42 (UTC), started by admin-command, because "Upgrade"; no queued job starts, and at 10:12 (UTC) the service cancels what is still running. End it with: factory drain --cancel',
    );
  });

  it('is ended by the next start, once, which records that the factory ended it', async () => {
    expect(await drain()).toBe(0);

    expect(await clearDrainAtStart(handle.db, audit)).toMatchObject({ by: 'admin-command', startedAt: START });
    expect(await clearDrainAtStart(handle.db, audit)).toBeNull();

    expect(await state.getDrain()).toBeNull();
    expect(await actions()).toEqual(['admin-command drain.start', 'factory drain.clear']);
  });
});
