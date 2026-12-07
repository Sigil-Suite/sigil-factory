// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { JobRow } from '../db/schema.js';

/**
 * What becomes of a job the factory finds still marked as running when it starts. A stop
 * of the service cancels running jobs, so a job found running was interrupted: the process
 * crashed, or it was killed before it could cancel the job (a power cut, a kill after the
 * stop timeout, or a stop on Windows, which ends the process at once). Nothing here talks to
 * the database or Azure DevOps.
 *
 * The job is started again once, from the beginning: one crash or one power cut is usually
 * nothing to do with the job, and running it again saves a person from noticing and adding
 * the tag back. It is not started a second time: each start pays for the agent again and
 * may post its comments twice, and a job that was running at two crashes in a row may well
 * be what crashes the process. It is then failed, as any other failed job is, and a person
 * decides.
 */

/** How many interruptions a job is started again after. One more fails it. */
export const MAX_INTERRUPTIONS = 1;

/** The transcript event that marks where an interrupted run ended and the next began. */
export const INTERRUPTED_EVENT = 'interrupted';

export type InterruptedDecision =
  /** Back in the queue, with a note in its transcript; the work item keeps its running tag. */
  | { action: 'requeue'; note: string }
  /** Failed, with this reason, which the usual failure comment carries. */
  | { action: 'fail'; error: string };

const times = (count: number) => (count === 1 ? 'once' : count === 2 ? 'twice' : `${count} times`);

/**
 * The decision for one job found running at start-up. `interruptions` counts this
 * interruption too: it is the job's count after it has been raised by one.
 */
export function decideInterrupted(job: Pick<JobRow, 'interruptions'>, max: number = MAX_INTERRUPTIONS): InterruptedDecision {
  if (job.interruptions > max) {
    return {
      action: 'fail',
      error:
        `The factory stopped ${times(job.interruptions)} while this job was running, without cancelling it: it crashed, or it was killed. ` +
        'It was not started again, because each start pays for the agent once more and may post the same comments twice.',
    };
  }
  return {
    action: 'requeue',
    note:
      'The factory stopped while this job was running, without cancelling it: it crashed, or it was killed. ' +
      `The job was put back in the queue and starts again from the beginning; what is above this note is from the run that was interrupted. It is started again ${times(max)} at most.`,
  };
}
