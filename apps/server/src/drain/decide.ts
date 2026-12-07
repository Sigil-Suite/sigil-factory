// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { DRAIN_MINUTES, localTime, parseDrainMinutes, parseDrainReason, type DrainState } from '@sigil-factory/shared';
import { DRAIN_DEADLINE_ERROR } from '../orchestrator/notices.js';

/**
 * The decisions of a drain before a stop, and what the admin command says about it: whether
 * the worker takes a job, how the command's wait goes and ends, and its words. No I/O; the
 * worker, `actions.ts` and `command.ts` act on what these say.
 */

/** What holds queued jobs back, as the worker reads it before it takes one. */
export interface Hold {
  paused: boolean;
  drain: DrainState | null;
}

/** Whether the worker takes the next queued job, and if not, why not. */
export type Take = 'take' | 'full' | 'draining' | 'paused';

/**
 * Whether the worker takes another job: not while as many as the limit are running, not while
 * a drain is in force, and not while the queue is paused. A drain is named before a pause,
 * since it says more: it ends in a stop. `hold` is null when it was not read, which the worker
 * does only when there is room.
 */
export function takeDecision({ running, limit, hold }: { running: number; limit: number; hold: Hold | null }): Take {
  if (running >= limit) {
    return 'full';
  }
  if (hold?.drain) {
    return 'draining';
  }
  return hold?.paused ? 'paused' : 'take';
}

/**
 * How many of the places of Jobs at once are taken: one by each running job that has not given
 * its place up, and one by each warm-up. A job gives its place up when it starts to wait for
 * something outside the factory with nothing heavy to do after it (`released`: a review, once its
 * agent has answered, waiting for its pull request's pipeline run), and takes none back. It is
 * still a running job to a pause, a drain, a stop and a cancel.
 */
export function placesTaken({ running, released, warming }: { running: number; released: number; warming: number }): number {
  return Math.max(0, running - released) + warming;
}

/** What the worker logs when it starts or stops holding queued jobs. */
export const HOLD_LOG: Record<Exclude<Take, 'full'>, string> = {
  take: 'the worker is taking jobs again',
  draining: 'the worker is holding queued jobs for a drain before a stop',
  paused: 'the worker is holding queued jobs while the queue is paused',
};

/** What the admin command's `drain` was asked to do. */
export type DrainArguments = { action: 'cancel' } | { action: 'start'; minutes: number; reason: string | null } | { action: 'problem'; problem: string };

export const DRAIN_USAGE = 'Usage: factory drain [--deadline <minutes>] [--reason <text>], or factory drain --cancel';

/** Reads `drain [--deadline <minutes>] [--reason <text>]` and `drain --cancel`. */
export function parseDrainArguments(args: readonly string[]): DrainArguments {
  if (args.length === 1 && args[0] === '--cancel') {
    return { action: 'cancel' };
  }
  let minutes: number = DRAIN_MINUTES.default;
  let reason: string | null = null;
  for (let index = 0; index < args.length; index += 2) {
    const [flag, value] = [args[index], args[index + 1]];
    if ((flag !== '--deadline' && flag !== '--reason') || value === undefined) {
      return { action: 'problem', problem: DRAIN_USAGE };
    }
    const parsed = flag === '--deadline' ? parseDrainMinutes(value) : parseDrainReason(value);
    if (!parsed.ok) {
      return { action: 'problem', problem: parsed.error };
    }
    if (flag === '--deadline') {
      minutes = parsed.value as number;
    } else {
      reason = parsed.value as string | null;
    }
  }
  return { action: 'start', minutes, reason };
}

/** A running job as the command lists it. */
export interface RunningJob {
  id: string;
  stage: string;
  project: string;
  workItemId: number;
  startedAt: number | null;
}

/** A job the command waited for, as it ended. */
export interface EndedJob extends RunningJob {
  status: string;
  error: string | null;
}

/**
 * How long past the deadline the command waits for the jobs still marked as running before it
 * gives up on the service: the worker looks every 5 seconds, and a cancelled job then has 20
 * seconds to say so on its work item. Past this the service is most likely not running.
 */
export const DRAIN_GRACE_MS = 60_000;
/** How often the command reads the jobs table while it waits. */
export const DRAIN_POLL_MS = 2_000;

/** How the wait stands: go on, or why it ends. */
export type DrainOutcome = 'wait' | 'drained' | 'called-off' | 'stale';

/** What changed since the last look, and how the wait stands. */
export interface DrainProgress {
  /** Jobs that were running at the last look and are not now. */
  finished: string[];
  /** Jobs running now that were not at the last look. */
  joined: RunningJob[];
  outcome: DrainOutcome;
}

/**
 * One look at the jobs while the command waits: which of those it waited for have finished,
 * which are new, and whether it is done. It is done when no job is running, when the drain is
 * no longer in force (someone called it off), or when jobs are still marked as running well
 * past the deadline, which the service would have cancelled had it been running.
 */
export function drainProgress({ waited, running, drain, now, graceMs = DRAIN_GRACE_MS }: { waited: readonly string[]; running: readonly RunningJob[]; drain: DrainState | null; now: number; graceMs?: number }): DrainProgress {
  const ids = new Set(running.map((job) => job.id));
  const before = new Set(waited);
  const finished = waited.filter((id) => !ids.has(id));
  const joined = running.filter((job) => !before.has(job.id));
  const outcome: DrainOutcome = !drain ? 'called-off' : running.length === 0 ? 'drained' : now > drain.deadline + graceMs ? 'stale' : 'wait';
  return { finished, joined, outcome };
}

/** True for a job the service cancelled because the drain's deadline passed. */
export const cancelledAtDeadline = (job: Pick<EndedJob, 'status' | 'error'>) => job.status === 'cancelled' && job.error === DRAIN_DEADLINE_ERROR;

/** The command's exit code: 0 once every job it waited for has finished, 1 when the deadline cancelled one or the wait ended otherwise. */
export const drainExitCode = (outcome: Exclude<DrainOutcome, 'wait'>, ended: readonly Pick<EndedJob, 'status' | 'error'>[]) => (outcome === 'drained' && !ended.some(cancelledAtDeadline) ? 0 : 1);

const jobsWord = (count: number) => `${count} ${count === 1 ? 'job' : 'jobs'}`;
const minutesWord = (count: number) => `${count} ${count === 1 ? 'minute' : 'minutes'}`;
const at = (time: number, zone: string) => `${localTime(time, zone)} (${zone})`;

/** One job, as the command lists it: its short ID, stage and work item, and how long it has run. */
export function jobLine(job: RunningJob, now: number): string {
  const running = job.startedAt === null ? '' : `, running ${minutesWord(Math.max(0, Math.floor((now - job.startedAt) / 60_000)))}`;
  return `  ${job.id.slice(0, 8)} ${job.stage} for ${job.project} #${job.workItemId}${running}`;
}

const AFTER = 'Stop or upgrade the factory now; until then no queued job starts. To take jobs again instead: factory drain --cancel';
const DRAINED_NOW = `No job is running, so the factory is drained. ${AFTER}`;

/** What the command says once it has started the drain: what the drain does, and what it waits for. */
export function drainStartLines({ drain, replaced, running, now, zone }: { drain: DrainState; replaced: DrainState | null; running: readonly RunningJob[]; now: number; zone: string }): string[] {
  const minutes = Math.round((drain.deadline - drain.startedAt) / 60_000);
  const lines = [`Draining: no queued job starts, and running jobs carry on. At ${at(drain.deadline, zone)}, ${minutesWord(minutes)} from now, the service cancels what is still running.`];
  if (replaced) {
    lines.push(`This replaces the drain ${replaced.by} started at ${at(replaced.startedAt, zone)}.`);
  }
  if (running.length === 0) {
    lines.push(DRAINED_NOW);
    return lines;
  }
  lines.push(`Waiting for ${jobsWord(running.length)} (Ctrl+C stops waiting; the drain stays in force):`, ...running.map((job) => jobLine(job, now)));
  return lines;
}

/** What the command says of a job it waited for that has ended, and of how many are left. */
export function finishedLine(job: EndedJob, left: number): string {
  const what = `${job.id.slice(0, 8)} ${job.stage} for ${job.project} #${job.workItemId}`;
  const ended = cancelledAtDeadline(job) ? `Cancelled at the deadline: ${what}.` : `Finished: ${what} (${job.status}).`;
  return `${ended} ${left === 0 ? 'No job is running.' : `${jobsWord(left)} still running.`}`;
}

/** What the command says of a job that started running while it waited, which it waits for too. */
export const joinedLine = (job: RunningJob, now: number) => `Also waiting for:\n${jobLine(job, now)}`;

/** What the command says as its wait ends. */
export function drainEndLines({ outcome, ended, running, drain, now }: { outcome: Exclude<DrainOutcome, 'wait'>; ended: readonly EndedJob[]; running: number; drain: DrainState; now: number }): string[] {
  switch (outcome) {
    case 'drained': {
      const cancelled = ended.filter(cancelledAtDeadline).length;
      return cancelled === 0 ? [`Drained: every job finished. ${AFTER}`] : [`The deadline passed, and the service cancelled ${jobsWord(cancelled)} that ${cancelled === 1 ? 'was' : 'were'} still running. The factory is drained. ${AFTER}`];
    }
    case 'called-off':
      return [`The drain was called off, so the factory takes queued jobs again${running === 0 ? '.' : `; ${jobsWord(running)} still running.`}`];
    case 'stale':
      return [
        `The deadline passed ${minutesWord(Math.floor((now - drain.deadline) / 60_000))} ago, but ${jobsWord(running)} ${running === 1 ? 'is' : 'are'} still marked as running.`,
        'The service cancels what is running at the deadline, so it is most likely not running; the jobs are dealt with when it next starts.',
      ];
  }
}

/** What `drain --cancel` says: that the drain is over, or that there was none. */
export const drainCancelledLine = (cancelled: DrainState | null) => (cancelled ? 'The drain is called off: the factory takes queued jobs again.' : 'No drain is in force.');

/** The line `status` shows while a drain is in force. */
export function drainStatusLine(drain: DrainState, zone: string, now: number): string {
  const why = drain.reason ? `, because "${drain.reason}"` : '';
  const end = now >= drain.deadline ? `its deadline, ${at(drain.deadline, zone)}, has passed` : `at ${at(drain.deadline, zone)} the service cancels what is still running`;
  return `Drain:            in force since ${at(drain.startedAt, zone)}, started by ${drain.by}${why}; no queued job starts, and ${end}. End it with: factory drain --cancel`;
}
