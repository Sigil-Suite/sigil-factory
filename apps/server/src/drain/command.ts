// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { newDrain } from '@sigil-factory/shared';
import { ADMIN_COMMAND_ACTOR } from '../credentials/rotate-master-key.js';
import { AuditLog } from '../db/audit.js';
import type { Db } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { OperationalState } from '../db/operational-state.js';
import { SettingsRepository } from '../db/settings.js';
import { callOffDrain, startDrain } from './actions.js';
import {
  DRAIN_GRACE_MS,
  DRAIN_POLL_MS,
  drainCancelledLine,
  drainEndLines,
  drainExitCode,
  drainProgress,
  drainStartLines,
  finishedLine,
  joinedLine,
  parseDrainArguments,
  type EndedJob,
  type RunningJob,
} from './decide.js';

/** What was typed cannot be done. The message is for the person at the terminal. */
export class DrainCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DrainCommandError';
  }
}

export interface DrainCommandDeps {
  db: Db;
  out: (line: string) => void;
  /** Replaceable for tests: the clock, and the wait between two looks at the jobs. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  graceMs?: number;
}

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The admin command's `drain` and `drain --cancel`. `drain` puts a drain in force in the
 * database, which the service sees at its worker's next look at the queue, then waits, reading
 * the jobs table, until no job is running: it says which jobs it waits for and each one as it
 * ends. It returns 0 when every job finished, and 1 when the deadline passed and the service
 * cancelled what was left, when the drain was called off meanwhile, or when jobs stay marked as
 * running long after the deadline (the service is then most likely not running). What follows a
 * drain, a stop or an upgrade, is the caller's: the factory does not stop by itself.
 */
export async function runDrainCommand(args: string[], deps: DrainCommandDeps): Promise<number> {
  const asked = parseDrainArguments(args);
  if (asked.action === 'problem') {
    throw new DrainCommandError(asked.problem);
  }
  const audit = new AuditLog(deps.db);
  if (asked.action === 'cancel') {
    deps.out(drainCancelledLine(await callOffDrain(deps.db, audit, ADMIN_COMMAND_ACTOR)));
    return 0;
  }

  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? sleepFor;
  const jobs = new JobRepository(deps.db);
  const state = new OperationalState(deps.db);
  const zone = await new SettingsRepository(deps.db).dayZone();
  // Oldest first: the list is newest first, and jobs started together keep the order they were queued in.
  const runningNow = async (): Promise<RunningJob[]> =>
    (await jobs.list({ status: ['running'], limit: 1_000 }))
      .reverse()
      .map(({ id, stage, project, workItemId, startedAt }) => ({ id, stage, project, workItemId, startedAt }))
      .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));

  const drain = newDrain(now(), asked.minutes, ADMIN_COMMAND_ACTOR, asked.reason);
  const replaced = await startDrain(deps.db, audit, drain);
  let running = await runningNow();
  drainStartLines({ drain, replaced, running, now: now(), zone }).forEach((line) => deps.out(line));
  if (running.length === 0) {
    return 0;
  }

  const ended: EndedJob[] = [];
  let waited = running.map((job) => job.id);
  const known = new Map(running.map((job) => [job.id, job]));
  for (;;) {
    await sleep(deps.pollMs ?? DRAIN_POLL_MS);
    running = await runningNow();
    const current = await state.getDrain();
    const progress = drainProgress({ waited, running, drain: current, now: now(), graceMs: deps.graceMs ?? DRAIN_GRACE_MS });
    for (const job of progress.joined) {
      known.set(job.id, job);
      deps.out(joinedLine(job, now()));
    }
    for (const [index, id] of progress.finished.entries()) {
      const row = await jobs.get(id);
      const job: EndedJob = { ...known.get(id)!, status: row?.status ?? 'removed', error: row?.error ?? null };
      ended.push(job);
      // Those that ended at the same look are told one by one, each with the count after it.
      deps.out(finishedLine(job, running.length + progress.finished.length - 1 - index));
    }
    waited = running.map((job) => job.id);
    if (progress.outcome !== 'wait') {
      drainEndLines({ outcome: progress.outcome, ended, running: running.length, drain: current ?? drain, now: now() }).forEach((line) => deps.out(line));
      return drainExitCode(progress.outcome, ended);
    }
  }
}
