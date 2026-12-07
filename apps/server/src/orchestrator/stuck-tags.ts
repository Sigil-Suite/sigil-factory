// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES, type Stage } from '@sigil-factory/shared';
import type { JobRow } from '../db/schema.js';
import { literalText } from '../stages/feedback.js';
import { isAutomaticReview } from './automatic-review.js';
import { isRunningTag, RUNNING_TAGS, STATUS_TAGS, TRIGGER_TAGS } from './tags.js';
import { tagsAfterAutomaticReview, tagsOnCancel, tagsOnFailure } from './transitions.js';

/**
 * The stuck-tag repair: a work item that carries a stage's running tag while no job of the
 * factory's is queued or running for it. Something cut the job's story short: its job could
 * not be stored after the claim, the process was killed between finishing a job and moving
 * the tags, or moving them gave up after repeated edits. Such an item is skipped by every
 * poll and refused by the dashboard until someone edits its tags, so the factory clears the
 * tag itself, once the item has been quiet for a while. Nothing here talks to Azure DevOps
 * or the database.
 */

/** How long an item must have been left alone, and its last job finished, before its running tag is taken for stuck. */
export const DEFAULT_STUCK_AFTER_MS = 15 * 60_000;

/** How often the poller looks for stuck tags: far less often than it looks for triggers. */
export const DEFAULT_REPAIR_INTERVAL_MS = 10 * 60_000;

/** The latest job of a work item, as far as the decision needs it. */
export type LatestJob = Pick<JobRow, 'id' | 'stage' | 'status' | 'automatic' | 'createdAt' | 'finishedAt'>;

export interface StuckTagFacts {
  tags: string[];
  /** When the work item last changed in Azure DevOps, in Unix milliseconds; null when it is not known. */
  changedAt: number | null;
  /** The item's latest job on record; null when it has none, which the retention policy may be why. */
  latest: LatestJob | null;
  /** Whether any job of the item is queued or running. */
  active: boolean;
  /**
   * The repo the item names (`findWorkItemRepo`), as this factory's settings see it: switched
   * on, not switched on, or none named. A Feature names none: its run's repo is its stories'.
   */
  repo: 'on' | 'off' | 'none';
  /** Whether this factory has a Feature run on record for the item. */
  featureRun: boolean;
  now: number;
  stuckAfterMs: number;
}

export type StuckTagDecision =
  | { action: 'leave'; why: 'not-running' | 'not-ours' | 'active' | 'recent' | 'unknown-age' }
  /**
   * Clear the running tags: `tags` are the item's tags after it, `cleared` the running tags
   * taken off. `latest` is the item's latest job when it can be the one behind the tag, and
   * null when it has none or its latest job is of another stage.
   */
  | { action: 'repair'; tags: string[]; cleared: string[]; latest: LatestJob | null };

/** Decides whether the item's running tag is stuck, and what the item's tags become if so. */
export function decideStuckTag(facts: StuckTagFacts): StuckTagDecision {
  const cleared = facts.tags.filter(isRunningTag);
  if (cleared.length === 0) {
    return { action: 'leave', why: 'not-running' };
  }
  // Another factory may work in the same project: an item is this one's only when it names a
  // repo switched on here, or names none and has a job or a Feature run here on record.
  if (facts.repo === 'off' || (facts.repo === 'none' && facts.latest === null && !facts.featureRun)) {
    return { action: 'leave', why: 'not-ours' };
  }
  // A job queued or running stands behind the tag; a postponed one waits with it on, as it should.
  if (facts.active) {
    return { action: 'leave', why: 'active' };
  }
  if (facts.changedAt === null) {
    return { action: 'leave', why: 'unknown-age' };
  }
  // Between a claim and its job, and between a job's end and its tags, the item is briefly like this: waiting rules those out.
  const quietSince = Math.max(facts.changedAt, facts.latest?.finishedAt ?? facts.latest?.createdAt ?? 0);
  if (facts.now - quietSince < facts.stuckAfterMs) {
    return { action: 'leave', why: 'recent' };
  }
  const behind = jobBehindTags(cleared, facts.latest);
  return { action: 'repair', tags: tagsAfterStuck(facts.tags, behind), cleared, latest: behind };
}

/**
 * The item's latest job, when it can be the job the running tags were set for: one of the
 * stage a tag names, or any job for the one tag older versions set for every stage. A job of
 * another stage is an earlier one (the plan before an implement whose job was never stored,
 * say), and saying anything of it would tell people about the wrong stage.
 */
export function jobBehindTags(cleared: readonly string[], latest: LatestJob | null): LatestJob | null {
  if (!latest) {
    return null;
  }
  const stages = cleared.map(stageOfRunningTag);
  return stages.some((stage) => stage === null || stage === latest.stage) ? latest : null;
}

/**
 * The tags the item would have had if its last job had been reported: awaiting review after
 * a success, or after an automatic review however it ended, as the worker gives them; nothing
 * after a cancel; failed after a failure, and when no job is on record, since the stage did
 * not get done. A success does not start the next stage, even with `factory:auto`: its
 * result was never posted, so a person looks first.
 */
export function tagsAfterStuck(tags: string[], latest: LatestJob | null): string[] {
  if (latest && (latest.status === 'succeeded' || isAutomaticReview(latest))) {
    return tagsAfterAutomaticReview(tags);
  }
  if (latest?.status === 'cancelled') {
    return tagsOnCancel(tags);
  }
  return tagsOnFailure(tags);
}

/** The stage a running tag says is running; null for the one tag older versions set for every stage. */
export function stageOfRunningTag(tag: string): Stage | null {
  const wanted = tag.trim().toLowerCase();
  return STAGES.find((stage) => RUNNING_TAGS[stage] === wanted) ?? null;
}

const OUTCOMES: Record<string, string> = { succeeded: 'succeeded', failed: 'failed', cancelled: 'was cancelled' };

/** The comment posted once on an item whose stuck tag was cleared: what was found, what was done, and what to do. */
export function stuckTagComment(name: string, decision: Extract<StuckTagDecision, { action: 'repair' }>): string {
  const tags = decision.cleared.map((tag) => `\`${tag.trim()}\``).join(' and ');
  const latest = decision.latest;
  const last = latest
    ? ` Its last job, ${latest.id.slice(0, 8)} (${latest.stage}), ${OUTCOMES[latest.status] ?? `ended as ${latest.status}`}, but the work item was not updated afterwards.`
    : ' The factory has no job of its own on record for that tag.';
  const status = [STATUS_TAGS.failed, STATUS_TAGS.awaitingReview].find((tag) => decision.tags.includes(tag));
  const stages = [...new Set(decision.cleared.map(stageOfRunningTag))];
  const retry =
    stages.length === 1 && stages[0]
      ? `To run the stage again, add the \`${TRIGGER_TAGS[stages[0]]}\` tag.`
      : `To run a stage again, add its tag, such as \`${TRIGGER_TAGS.implement}\`.`;
  return [
    `${literalText(name)} found this work item marked ${tags} with no job of its own queued or running for it, so the tag was left behind, most likely by a restart or a failed update.${last}`,
    '',
    `${literalText(name)} has removed the tag${status ? ` and marked the work item \`${status}\`` : ''}. ${retry}${latest ? ' The job\'s result, if it has one, is in the dashboard.' : ''}`,
  ].join('\n');
}
