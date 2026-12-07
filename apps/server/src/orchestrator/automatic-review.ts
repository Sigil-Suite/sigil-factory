// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { FACTORY_TRIGGER, type Stage } from '@sigil-factory/shared';
import type { NewJob } from '../db/jobs.js';
import type { JobRow } from '../db/schema.js';
import { noticeOpening } from './notices.js';
import { TRIGGER_TAGS } from './tags.js';

/**
 * The automatic review: a review job the factory queues by itself once implement has
 * opened or updated a pull request. Everything here is a decision or a sentence, with no
 * I/O; the worker does the queuing and the stage runner the reviewing.
 */

export interface FinishedJob {
  stage: Stage;
  /** The pull request the job opened or updated, when it did. */
  pullRequestId: number | undefined;
  /** True when the work item carried `factory:auto` when the job started. */
  autoTagged: boolean;
  /** The automatic review setting in force for the job's project and repo. */
  enabled: boolean;
}

/**
 * Whether the factory queues a review by itself after a job that succeeded. Only after
 * implement, only when there is a pull request to review, and never for a `factory:auto`
 * item: that one is given the `factory:review` tag and so is reviewed anyway.
 */
export function automaticReviewFollows(job: FinishedJob): boolean {
  return job.enabled && job.stage === 'implement' && job.pullRequestId !== undefined && !job.autoTagged;
}

/** True for a job that is an automatic review. */
export const isAutomaticReview = (job: Pick<JobRow, 'stage' | 'automatic'>) => job.automatic && job.stage === 'review';

/** The review job that follows an implement job. It waits in the queue like any other. */
export function automaticReviewJob(implement: Pick<JobRow, 'project' | 'workItemId' | 'workItemTitle' | 'workItemType' | 'repo'>, now: number): NewJob {
  return {
    project: implement.project,
    workItemId: implement.workItemId,
    workItemTitle: implement.workItemTitle ?? undefined,
    workItemType: implement.workItemType ?? undefined,
    repo: implement.repo,
    stage: 'review',
    triggeredBy: FACTORY_TRIGGER,
    triggerTag: TRIGGER_TAGS.review,
    triggeredAt: now,
    automatic: true,
  };
}

const STILL_OPEN = 'The implementation is not affected: its pull request is still open and waiting for review.';

/** Added to the implement stage's comment when an automatic review follows it. */
export const AUTOMATIC_REVIEW_QUEUED_NOTE = '**An automatic review of the pull request is queued.** Its result will be posted here.';

/** The same, for a safety-critical repo, whose automatic review posts every finding. */
export const SAFETY_CRITICAL_REVIEW_QUEUED_NOTE =
  '**An automatic review of the pull request is queued.** Its result will be posted here, with every finding, since the repo is safety-critical.';

/** The note added to the implement stage's comment, by whether the repo is safety-critical (`everyFinding`). */
export const automaticReviewQueuedNote = (everyFinding: boolean) => (everyFinding ? SAFETY_CRITICAL_REVIEW_QUEUED_NOTE : AUTOMATIC_REVIEW_QUEUED_NOTE);

// In each of the three comments below, `name` is what the deployment calls the factory.

/** The comment for an automatic review that failed. It says the review failed, not the implementation. */
export const automaticReviewFailedComment = (name: string, error: string) =>
  `${noticeOpening(name, 'failed')}automatic review of the pull request. ${STILL_OPEN}\n\n${error}\n\nAdd the \`${TRIGGER_TAGS.review}\` tag to have it reviewed.`;

/** The comment for an automatic review that was cancelled, before or after it started. */
export const automaticReviewCancelledComment = (name: string, by?: string) => `${noticeOpening(name, 'cancelled')}automatic review of the pull request${by ? `, at the request of ${by}` : ''}. ${STILL_OPEN}`;

/** The comment when the review job could not be put in the queue after all. */
export const automaticReviewNotQueuedComment = (name: string, reason: string) =>
  `${noticeOpening(name, 'notQueued')}automatic review of the pull request: ${reason}\n\n${STILL_OPEN} Add the \`${TRIGGER_TAGS.review}\` tag to have it reviewed.`;
