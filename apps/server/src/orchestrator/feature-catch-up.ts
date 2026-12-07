// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { isFeature } from './feature-runs.js';
import { TRIGGER_TAGS } from './tags.js';

/**
 * Keeping a Feature branch up to date with the default branch while implement builds on it.
 * Between two stories the run looks at the default branch's head; when it has moved since the
 * run last caught up, a catch-up job of the Feature merges it into the Feature branch before the
 * next story starts, so that each story is built on what was merged into the default branch
 * meanwhile (another Feature's pull request, say). The job is a fix with no pull request: it
 * merges, verifies and pushes with a plain push, and has the agent resolve conflicts. Nothing is
 * rebased. What the run decides is here; `FeatureImplementer` reads and acts.
 */

/**
 * Whether a job is a Feature run's catch-up: a fix of the Feature itself, queued by implement.
 * It is no attempt at fixing the Feature's pull request, so it is not counted as one.
 */
export const isCatchUpJob = (job: { stage: string; triggerTag: string; workItemType: string | null }): boolean =>
  job.stage === 'fix' && job.triggerTag === TRIGGER_TAGS.implement && isFeature(job.workItemType ?? '');

/** What the run does about the default branch before the next story starts. */
export type CatchUpDecision =
  /** Nothing: the Feature branch holds the default branch as last seen, or the setting is off, or the remote could not be read. */
  | { action: 'none' }
  /** Note the default branch's head as caught up to, with no job: the Feature branch is not made yet, or is the default branch itself. */
  | { action: 'record'; commit: string }
  /** Queue a catch-up job that merges the default branch, at least at `commit`, into the Feature branch. */
  | { action: 'queue'; commit: string };

export interface CatchUpFacts {
  /** The setting that lets the factory fix conflicts by itself (`autoFixConflicts`) for the run's repo. */
  enabled: boolean;
  /** The default branch's head, as the remote lists it now; null when it could not be read. */
  defaultHead: string | null;
  /** The Feature branch's head as the remote lists it; null when it does not list it. */
  featureHead: string | null;
  /** Whether the factory has made the Feature branch or found it on the remote (`branchSeenAt`). */
  branchSeen: boolean;
  /** The default branch's commit the run last caught up to, or tried to; null before the first time. */
  caughtUpTo: string | null;
}

/**
 * Whether a catch-up job runs before the next story. The run catches up only once the Feature
 * branch is on the remote and the default branch has a head the run has not caught up to; a
 * catch-up that failed is not tried again until the default branch moves once more. A branch the
 * remote lists at the default branch's head, or that the first job will make from it, is noted
 * as caught up with no job.
 */
export function decideCatchUp(facts: CatchUpFacts): CatchUpDecision {
  const head = facts.defaultHead;
  if (!facts.enabled || head === null || facts.caughtUpTo === head) {
    return { action: 'none' };
  }
  if (!facts.branchSeen || facts.featureHead === null || facts.featureHead === head) {
    // A branch not made yet is made from the default branch as it is then; one that the remote has lost is the job's to report.
    return facts.branchSeen && facts.featureHead === null ? { action: 'none' } : { action: 'record', commit: head };
  }
  return { action: 'queue', commit: head };
}
