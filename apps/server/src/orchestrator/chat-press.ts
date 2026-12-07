// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGE_LABELS, STAGES, type Stage } from '@sigil-factory/shared';
import type { JobRow } from '../db/schema.js';
import type { ButtonValue, PressAction } from '../notify/buttons.js';
import { nextAutoStage } from './transitions.js';

/**
 * Whether a button pressed in Slack still asks for something the factory can do, as
 * functions with no I/O. Who pressed is checked first (`orchestrator/chat-actions.ts`); then
 * the press is checked against the job as the factory's records have it now, since the
 * message may be old: the job may have been retried, cancelled or followed by another, or may
 * have finished.
 */

/** Why a press is refused, and, when the message's buttons no longer stand for anything, the line that replaces them. */
export interface PressRefusal {
  reason: string;
  /** Set when the buttons are out of date for everyone, not only for whoever pressed. */
  retire?: string;
}

const stageName = (stage: string) => ((STAGES as readonly string[]).includes(stage) ? STAGE_LABELS[stage as Stage] : stage);

const ENDED: Record<string, string> = { succeeded: 'finished', failed: 'failed', cancelled: 'been cancelled' };

/**
 * Why a press may not go ahead as the job stands now, or null when it may. `latest` is the
 * newest job of the work item; `active` whether the work item has a job queued or running.
 */
export function pressRefusal(action: PressAction, value: ButtonValue, job: JobRow | null, latest: string | null, active: boolean): PressRefusal | null {
  if (!job) {
    return { reason: 'The factory has no record of this job any more, so nothing was done.', retire: 'The job is no longer on record.' };
  }
  if (job.workItemId !== value.item) {
    return { reason: 'This button does not match the job it is about, so nothing was done.' };
  }
  const stage = stageName(job.stage);
  if (action === 'cancel') {
    const ended = ENDED[job.status];
    return ended ? { reason: `The ${stage} job has already ${ended}, so there is nothing to cancel.`, retire: `The job has ${ended}.` } : null;
  }
  const since = latest !== null && latest !== job.id;
  if (action === 'retry') {
    if (job.status !== 'failed') {
      return { reason: `The ${stage} job is ${job.status} now, not failed, so it was not retried.`, retire: `The job is ${job.status} now.` };
    }
    if (since) {
      return { reason: 'The work item has had another job since this one failed, so it was not retried. See its thread for where it stands.', retire: 'Retried or followed by another job since.' };
    }
    return active ? { reason: 'The work item already has a job queued or running, so it was not retried.' } : null;
  }
  if (job.status !== 'succeeded' || (action === 'approve-plan' && job.stage !== 'plan')) {
    return { reason: `This button is for a job that succeeded, and this ${stage} job is ${job.status}, so nothing was done.` };
  }
  if (since) {
    return { reason: 'The work item has moved on since this message: another job has been queued for it. Nothing was done.', retire: 'The work item has moved on since.' };
  }
  if (active) {
    return { reason: 'The work item has a job queued or running, so nothing was done.' };
  }
  if (action === 'advance' && (!value.stage || (nextAutoStage(job.stage as Stage) ?? null) !== value.stage)) {
    return { reason: `This button asks for a stage that does not follow ${stage}, so nothing was done.` };
  }
  return null;
}

/** Why a person is refused a press: their email is not on the list of people allowed to start jobs for the repo. */
export const notAllowedReason = (email: string, repo: string) =>
  `Your Slack account's email, ${email}, is not on the list of people allowed to start jobs for ${repo}, so nothing was done. The same list decides who may add the factory's tags.`;
