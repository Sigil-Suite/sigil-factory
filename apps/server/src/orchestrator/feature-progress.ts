// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FeatureRunTotals } from '@sigil-factory/shared';
import type { FeatureRunRow, JobRow } from '../db/schema.js';
import type { Logger } from '../logger.js';
import type { FeaturePhase } from './feature-runs.js';
import type { WorkItemGateway } from './ports.js';
import { replacing } from './signed.js';
import { TRIGGER_TAGS } from './tags.js';

/**
 * A Feature run's progress, with no I/O: the running total of its jobs and their estimated
 * cost, which every comment the run posts on its Feature ends with and its page shows; and
 * whether Retry on one of its jobs resumes it. There is no cost limit for a Feature: each of
 * its jobs is held to the limits per job and per day as any job is.
 */

/** What a run has spent so far, from its jobs (`jobs.feature_run_id`): those that started, whatever came of them, and their cost. */
export function runTotals(jobs: readonly Pick<JobRow, 'startedAt' | 'costUsd'>[]): FeatureRunTotals {
  const ran = jobs.filter((job) => job.startedAt !== null);
  return { jobs: ran.length, costUsd: ran.reduce((sum, job) => sum + job.costUsd, 0) };
}

/** Dollars to the cent: `$2.40`. */
export const dollars = (usd: number) => `$${usd.toFixed(2)}`;

/** The words that start the running total, by which a comment that has one already is known. */
export const RUNNING_TOTAL_START = 'So far this Feature run has run';

/** The running total, as the last line of a comment on the Feature. */
export const runningTotalLine = (totals: FeatureRunTotals) =>
  `${RUNNING_TOTAL_START} ${totals.jobs === 1 ? '1 job' : `${totals.jobs} jobs`}, at an estimated cost of ${dollars(totals.costUsd)} (at API rates). A Feature has no cost limit of its own: each job is held to the limits per job and per day.`;

/** A comment on the Feature with the running total under it; one that has it already is left as it is. */
export const withRunningTotal = (markdown: string, totals: FeatureRunTotals) => (markdown.includes(RUNNING_TOTAL_START) ? markdown : `${markdown.trimEnd()}\n\n${runningTotalLine(totals)}`);

/**
 * Whether a finished job is the triage of a bug that a Feature run had triaged, ready for the
 * Feature's owner to decide on: a triage that succeeded, of a run that has not finished. The job
 * is notified as any job is, to the bug's thread and its assignee; this tells the Feature's owner too.
 */
export const bugTriageReady = (job: Pick<JobRow, 'stage' | 'status'>, run: Pick<FeatureRunRow, 'state'> | undefined): run is Pick<FeatureRunRow, 'state'> =>
  job.stage === 'triage' && job.status === 'succeeded' && run !== undefined && run.state !== 'finished';

/** What Retry on a job of a Feature run does: resume the run in its phase, or nothing, with why. */
export type RunRetry = { resume: true; phase: FeaturePhase; tag: string } | { resume: false; reason: string };

/**
 * Whether Retry on a failed or cancelled job of a Feature run resumes the run, as putting the
 * phase's tag back on the Feature does: only a run that stopped, and only from a job of the phase
 * it stopped in. A run that is running carries on by itself; one that waits for a person, or has
 * finished, or a job of a phase the run has left, is not resumed by a Retry.
 */
export function runRetry(run: Pick<FeatureRunRow, 'phase' | 'state'> | undefined, job: Pick<JobRow, 'triggerTag'>): RunRetry {
  if (!run) {
    return { resume: false, reason: 'The Feature run this job was part of is not on record, so it cannot be resumed.' };
  }
  const tag = TRIGGER_TAGS[run.phase];
  switch (run.state) {
    case 'running':
      return { resume: false, reason: `The Feature run is still running ${run.phase}, and carries on by itself.` };
    case 'waiting':
      return { resume: false, reason: `The Feature run is waiting for a person in ${run.phase}, not stopped: Retry resumes a run that stopped. Add the tag of the phase you want to the Feature.` };
    case 'finished':
      return { resume: false, reason: 'The Feature run has finished.' };
    case 'stopped':
      return job.triggerTag === tag
        ? { resume: true, phase: run.phase, tag }
        : { resume: false, reason: `This job is from an earlier phase of the Feature run, which has moved on to ${run.phase} and stopped there. Retry the run's latest job, or put \`${tag}\` back on the Feature.` };
  }
}

/**
 * Wraps the work item gateway so that every comment the factory posts on a Feature that has a
 * run ends with the run's running total (`totalsOf`, null for a work item with no run): a
 * story merged, the run waiting, stopping or finishing, whichever phase says it. A total that
 * cannot be read is no reason to lose the comment, which is then posted without it.
 */
export function withFeatureRunTotals<T extends Pick<WorkItemGateway, 'addComment'>>(gateway: T, totalsOf: (project: string, id: number) => Promise<FeatureRunTotals | null>, logger: Logger): T {
  return replacing<T, WorkItemGateway>(gateway, {
    addComment: (addComment) => async (project, id, markdown) => {
      let totals: FeatureRunTotals | null = null;
      try {
        totals = await totalsOf(project, id);
      } catch (error) {
        logger.warn({ err: error, workItemId: id }, "could not read the Feature run's running total; the comment is posted without it");
      }
      return addComment(project, id, totals ? withRunningTotal(markdown, totals) : markdown);
    },
  });
}
