// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES, type Stage } from '@sigil-factory/shared';
import { ALL_RUNNING_TAGS, AUTO_TAG, CONFLICT_TAG, RUNNING_TAGS, STATUS_TAGS, TRIGGER_TAGS, isRunningTag, stageFromTag } from './tags.js';

/**
 * Pure functions that decide what a work item's tags mean and what they become.
 * Nothing here talks to Azure DevOps or the database.
 */

export interface Trigger {
  stage: Stage;
  /** The tag as written on the work item, to remove when the job is claimed. */
  tag: string;
  /** True when `factory:auto` is present: chain stages without waiting for a human. */
  auto: boolean;
}

const lower = (tag: string) => tag.trim().toLowerCase();
const has = (tags: string[], wanted: string) => tags.some((t) => lower(t) === wanted);
const without = (tags: string[], unwanted: string[]) => tags.filter((t) => !unwanted.includes(lower(t)));
const withTag = (tags: string[], tag: string) => (has(tags, tag) ? tags : [...tags, tag]);

/** The stage that `factory:auto` moves to after `stage` succeeds, or null when the chain stops. */
export function nextAutoStage(stage: Stage): Stage | null {
  switch (stage) {
    case 'refine':
      return 'plan';
    case 'plan':
      return 'implement';
    case 'implement':
      return 'review';
    // After triage a person decides whether the bug is real and worth fixing, and how: the
    // chain does not carry on into refining or planning a bug nobody has judged.
    // After review there is an open, reviewed pull request: a human takes over.
    // Fix runs only in response to a failed build, and address only when a person asks
    // for review comments to be dealt with; neither is part of the chain. Nor is test,
    // which would change the code after it was reviewed, nor release notes, which are
    // wanted when the work is about to ship: a person asks for each.
    case 'triage':
    case 'review':
    case 'fix':
    case 'address':
    case 'test':
    case 'release-notes':
      return null;
  }
}

/**
 * Finds the stage a work item is asking for. Returns null when there is no trigger
 * tag or when the factory is already working on the item. If several trigger tags
 * are present, the earliest stage in the lifecycle wins.
 */
export function detectTrigger(tags: string[]): Trigger | null {
  if (isRunning(tags)) {
    return null;
  }
  let found: { stage: Stage; tag: string } | null = null;
  for (const tag of tags) {
    const stage = stageFromTag(tag);
    if (stage && (!found || STAGES.indexOf(stage) < STAGES.indexOf(found.stage))) {
      found = { stage, tag };
    }
  }
  if (!found) {
    return null;
  }
  return { ...found, auto: has(tags, AUTO_TAG) };
}

const ALL_TRIGGERS = Object.values(TRIGGER_TAGS);
/**
 * Every tag that says where an item stands: each stage's running tag, the one running tag
 * older versions set, and the statuses. Whatever moves an item on clears all of them, so a
 * running tag left behind by an older version goes with the next change.
 */
const ALL_STATUS: string[] = [...ALL_RUNNING_TAGS, ...Object.values(STATUS_TAGS)];

/**
 * Tags after the factory takes a work item: the trigger and old statuses go, and the tag
 * that says the stage is running (`factory:implementing` for implement) is added. The final
 * tags are statuses too, so an item that was done or abandoned is taken like any other.
 */
export function tagsOnClaim(tags: string[], stage: Stage): string[] {
  return withTag(without(tags, [TRIGGER_TAGS[stage], ...ALL_STATUS]), RUNNING_TAGS[stage]);
}

/**
 * The tags that undo a claim on a work item whose job could not be stored: from `current`,
 * the tags it has now, what the claim added (`claimed` and not `before`) comes off and what
 * it took off (`before` and not `claimed`) goes back. Anything changed since the claim is
 * left as it is. With nothing changed, they are the tags from before the claim: the trigger
 * is back, so the next poll tries again, or, for a start from the dashboard, which added no
 * trigger, the item is as it was.
 */
export function tagsOnRelease(before: string[], claimed: string[], current: string[]): string[] {
  const added = claimed.filter((tag) => !has(before, lower(tag))).map(lower);
  const taken = before.filter((tag) => !has(claimed, lower(tag)));
  return taken.reduce((tags, tag) => (has(tags, lower(tag)) ? tags : [...tags, tag]), without(current, added));
}

/**
 * Tags after a stage succeeds. With `factory:auto` the next stage's trigger is added;
 * otherwise the item is marked as awaiting review so a human can advance it. With
 * `holdAfterPlan`, a plan always waits for a person, even with `factory:auto`. With
 * `mergedTarget`, a fix merged the branch the pull request targets into its branch, so the
 * conflict tag goes as well. With `finalTag`, the tag the item's finished pull request gave
 * it (`finalTagAfter`), a stage that keeps it (`keepsFinalTag`) sets it again in place of
 * `factory:awaiting-review`: release notes written after the merge leave the item done.
 */
export function tagsOnSuccess(tags: string[], stage: Stage, options: { holdAfterPlan?: boolean; mergedTarget?: boolean; finalTag?: string | null } = {}): string[] {
  const cleared = without(tags, options.mergedTarget === true ? [...ALL_STATUS, CONFLICT_TAG] : ALL_STATUS);
  const next = chainedStage(stage, has(tags, AUTO_TAG), options.holdAfterPlan === true);
  if (next) {
    return withTag(cleared, TRIGGER_TAGS[next]);
  }
  return withTag(cleared, options.finalTag && keepsFinalTag(stage) ? options.finalTag : STATUS_TAGS.awaitingReview);
}

/**
 * Whether a stage that succeeds on an item whose pull request is already finished gives the
 * item its final tag back. Review, fix, address and test work on that pull request and release
 * notes describe it, so the item stays done or abandoned. Triage, refine and plan begin new work
 * on the item, which waits for a person again, and implement opens a pull request of its own.
 */
export function keepsFinalTag(stage: Stage): boolean {
  switch (stage) {
    case 'review':
    case 'fix':
    case 'address':
    case 'test':
    case 'release-notes':
      return true;
    case 'triage':
    case 'refine':
    case 'plan':
    case 'implement':
      return false;
  }
}

/**
 * The final tag for an item whose newest factory pull request has this status, as the watcher
 * stored it: `factory:done` once completed, `factory:abandoned` once abandoned, and none while it
 * is open or when there is none.
 */
export function finalTagAfter(status: string | null | undefined): string | null {
  return status === 'completed' ? STATUS_TAGS.done : status === 'abandoned' ? STATUS_TAGS.abandoned : null;
}

/**
 * The stage `factory:auto` starts after `stage` succeeds on an item that carries it (`auto`),
 * or null when the item is left awaiting a person. With plan approval on (`holdAfterPlan`),
 * the chain waits after plan until a person approves it; `factory:auto` stays, so the chain
 * carries on from there by itself.
 */
export function chainedStage(stage: Stage, auto: boolean, holdAfterPlan: boolean): Stage | null {
  return auto && !(holdAfterPlan && stage === 'plan') ? nextAutoStage(stage) : null;
}

/**
 * Tags after implement succeeds and the factory queues a review by itself: the item goes
 * from `factory:implementing` to `factory:reviewing`, because the factory is still working
 * on it. No trigger tag is added, even with `factory:auto`, so the queued review is the
 * only one.
 */
export function tagsOnAutomaticReviewQueued(tags: string[]): string[] {
  return withTag(without(tags, ALL_STATUS), RUNNING_TAGS.review);
}

/**
 * Tags after an automatic review ends, however it ended. The implementation succeeded
 * and its pull request is open, so the item is awaiting review again: a review the
 * factory started by itself never marks the item failed.
 */
export function tagsAfterAutomaticReview(tags: string[]): string[] {
  return withTag(without(tags, ALL_STATUS), STATUS_TAGS.awaitingReview);
}

/** Tags after a stage fails. Re-adding the trigger tag retries it. */
export function tagsOnFailure(tags: string[]): string[] {
  return withTag(without(tags, ALL_STATUS), STATUS_TAGS.failed);
}

/** Tags after a job is cancelled: the factory lets go of the item without a verdict. */
export function tagsOnCancel(tags: string[]): string[] {
  return without(tags, ALL_STATUS);
}

/**
 * Tags once the pull request the factory opened for the item is completed or abandoned: the
 * status tag gives way to the final one (`factory:done` or `factory:abandoned`), and a
 * conflict tag goes, since there is no pull request left to conflict. Every other tag stays, a
 * trigger tag included, so the final tag never stops later work.
 */
export function tagsOnPullRequestFinished(tags: string[], finalTag: string): string[] {
  return withTag(without(tags, [...ALL_STATUS, CONFLICT_TAG]), finalTag);
}

/** Tags once the watcher has found the item's pull request in conflict with the branch it targets: the conflict tag is added, and nothing else changes. */
export const tagsOnConflict = (tags: string[]): string[] => withTag(tags, CONFLICT_TAG);

/** Tags once the item's pull request merges again: the conflict tag goes, and nothing else changes. */
export const tagsOnConflictCleared = (tags: string[]): string[] => without(tags, [CONFLICT_TAG]);

/**
 * True while the factory is working on the item, as its tags say: it carries the running
 * tag of any stage, or the one running tag older versions set.
 */
export function isRunning(tags: string[]): boolean {
  return tags.some(isRunningTag);
}

/** Tags after a trigger is refused (not allowed, or no usable repo): the trigger is removed. */
export function tagsOnRefusal(tags: string[]): string[] {
  return without(tags, ALL_TRIGGERS);
}
