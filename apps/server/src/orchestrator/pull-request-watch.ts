// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { FACTORY_TRIGGER } from '@sigil-factory/shared';
import type { NewJob } from '../db/jobs.js';
import type { ConflictSeen, JobRow } from '../db/schema.js';
import { literalText } from '../stages/feedback.js';
import { codeSpan, conflictFilesSentence } from '../stages/merge.js';
import { notStartedLead } from './notices.js';
import type { PullRequestReviewer, PullRequestState, WorkItemSnapshot } from './ports.js';
import { CONFLICT_TAG, STATUS_TAGS, TRIGGER_TAGS } from './tags.js';

/**
 * Watching the pull requests the factory opened: what one look at a pull request means for
 * its work item. Everything here is a decision or a sentence, with no I/O; the watcher
 * (`pull-request-watcher.ts`) does the reading and the acting around these decisions.
 */

/** The vote Azure DevOps shows as "Waiting for author". */
export const WAITING_FOR_AUTHOR = -5;

/** After this many reads in a row have failed, a pull request is read less often. */
export const FAILURES_BEFORE_BACKING_OFF = 5;
/** How long to leave a pull request alone between reads once it is backing off. */
export const BACK_OFF_MS = 60 * 60_000;

/**
 * Whether a recorded pull request is read on this poll. One that could not be read several
 * times in a row (deleted, or the token may no longer see it) is read once an hour instead
 * of on every poll; it is never given up on, so one that comes back is picked up again.
 */
export function dueForCheck(record: { failures: number; checkedAt: number | null }, now: number): boolean {
  return record.failures < FAILURES_BEFORE_BACKING_OFF || record.checkedAt === null || now - record.checkedAt >= BACK_OFF_MS;
}

/**
 * True when a read failed because Azure DevOps says the thing does not exist: an error that
 * carries the HTTP status 404, as the Azure DevOps client's errors do. A network error, a
 * refused credential (401, 403) or a server error (5xx) is not that: the thing may well be
 * there, so those reads are tried again.
 */
export const isGone = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { status?: unknown }).status === 404;

/** Each reviewer's vote, by their identity: what the record remembers of one look. */
export const votesOf = (reviewers: PullRequestReviewer[]): Record<string, number> => Object.fromEntries(reviewers.map((reviewer) => [reviewer.id, reviewer.vote]));

/**
 * The reviewers whose vote became "Waiting for author" since the last look. A reviewer who
 * was not seen before counts as having had no vote. With nothing remembered (`previous` is
 * null) nobody is returned: a vote that was there before the factory was watching is not
 * acted on, only a change it sees.
 */
export function newWaitingVotes(previous: Record<string, number> | null, reviewers: PullRequestReviewer[]): PullRequestReviewer[] {
  if (previous === null) {
    return [];
  }
  return reviewers.filter((reviewer) => reviewer.vote === WAITING_FOR_AUTHOR && (previous[reviewer.id] ?? 0) !== WAITING_FOR_AUTHOR);
}

/** What the watcher can find out about a pull request, beyond its state, when a decision needs it. */
export type WatchFact = 'superseded' | 'setting' | 'allowed' | 'busy' | 'threads' | 'conflicts' | 'fix-setting' | 'target-head';

/**
 * What is known at one look at a recorded pull request. The record's remembered votes and
 * the state read from Azure DevOps are always there; each other fact is left out until the
 * decision asks for it, so that nothing is read that the decision does not turn on.
 */
export interface WatchFacts {
  /** Each reviewer's vote at the last look; null when nothing is remembered yet. */
  previousVotes: Record<string, number> | null;
  /** The pull request as read; null when Azure DevOps says it does not exist. */
  state: PullRequestState | null;
  /**
   * What Azure DevOps says no longer exists: the pull request (or its repo), or the work item
   * it was opened for. There is then nothing left to tag or to address.
   */
  gone?: 'pull-request' | 'work-item';
  /** True when the factory has opened a newer pull request for the same work item. */
  superseded?: boolean;
  /** The automatic address setting in force for the pull request's repo. */
  autoAddress?: boolean;
  /** For each reviewer whose vote is new, by identity: whether they are allowed to start jobs. */
  allowed?: Record<string, boolean>;
  /** True while a job for the work item is queued or running, or the item carries a running tag (a stage's, or the old `factory:running`). */
  busy?: boolean;
  /** How many comment threads are open on the pull request. */
  openThreads?: number;
  /** The conflict the record remembers having said so of; null, or left out, when none is. */
  previousConflict?: ConflictSeen | null;
  /** The files Azure DevOps lists the conflict in; null when the list could not be read. */
  conflictFiles?: string[] | null;
  /** The automatic conflict fix setting in force for the pull request's repo. */
  autoFixConflicts?: boolean;
  /** The commit the branch the pull request targets is at now; null when it could not be read (bug 754). */
  targetHead?: string | null;
}

export type WatchDecision =
  /** The decision turns on something not yet known: find it out and ask again. */
  | { action: 'need'; fact: WatchFact }
  /** The pull request or its work item no longer exists: stop watching, and change nothing. */
  | { action: 'gone'; what: 'pull-request' | 'work-item' }
  /** Nothing to do now. `votes` is what to remember; `settled` when the pull request need not be looked at again. */
  | { action: 'nothing'; votes: Record<string, number> | null; settled: boolean }
  /** The pull request is finished: replace the work item's status tag with the final one, then stop watching. */
  | { action: 'tag'; tag: string; votes: Record<string, number> }
  /** Queue an address job for the work item, started by these reviewers' votes. */
  | { action: 'queue-address'; voters: PullRequestReviewer[]; votes: Record<string, number> }
  /** Say once on the work item why a vote started nothing. */
  | { action: 'note'; reason: 'not-allowed' | 'no-open-threads'; voters: PullRequestReviewer[]; votes: Record<string, number> }
  /**
   * The pull request conflicts with the branch it targets, and the factory has not said so of
   * this conflict: tag the work item, say so on it with the files when known, queue a fix when
   * `queueFix`, and remember `conflict`.
   */
  | { action: 'conflict'; files: string[] | null; queueFix: boolean; conflict: ConflictSeen; votes: Record<string, number> }
  /** The conflict the factory said so of is gone: Azure DevOps says the pull request merges. Take the tag off, and forget it. */
  | { action: 'conflict-cleared'; votes: Record<string, number> }
  /** The merge Azure DevOps worked out is of an earlier head of the target branch: ask it to work the merge out again, and act on its answer at a later poll (bug 754). */
  | { action: 'restart-merge'; votes: Record<string, number> };

/**
 * Decides what one look at a recorded pull request leads to.
 *
 * - Gone: when Azure DevOps says the pull request, or the work item it was opened for, does
 *   not exist, the record is settled with nothing tagged and nothing queued.
 * - Completed or abandoned: the work item gets its final tag, unless a newer pull request of
 *   the factory's has taken this one's place (then it is only settled), or the item is busy
 *   (then it waits for a later poll).
 * - Still open: a reviewer's vote that became "Waiting for author" queues an address job,
 *   when automatic address is on, the reviewer is allowed to start jobs, the item is free and
 *   the pull request has an open thread to address. A vote by someone not allowed, or with no
 *   open thread, is noted once. A vote that finds the item busy is left as new, so that a
 *   later poll acts on it.
 * - Still open, with no vote to act on: its merge status decides, as `decideConflict` says.
 *
 * Whatever is decided, `votes` is what the record remembers afterwards, which is what makes
 * each vote count once.
 */
export function decideWatch(facts: WatchFacts): WatchDecision {
  const { state, previousVotes } = facts;
  if (facts.gone !== undefined || state === null) {
    return { action: 'gone', what: facts.gone ?? 'pull-request' };
  }
  const seen = votesOf(state.reviewers);

  if (state.status !== 'active') {
    if (facts.superseded === undefined) {
      return { action: 'need', fact: 'superseded' };
    }
    if (facts.superseded) {
      return { action: 'nothing', votes: seen, settled: true };
    }
    if (facts.busy === undefined) {
      return { action: 'need', fact: 'busy' };
    }
    if (facts.busy) {
      return { action: 'nothing', votes: previousVotes, settled: false };
    }
    return { action: 'tag', tag: state.status === 'completed' ? STATUS_TAGS.done : STATUS_TAGS.abandoned, votes: seen };
  }

  const fresh = newWaitingVotes(previousVotes, state.reviewers);
  if (fresh.length === 0) {
    return decideConflict(facts, seen);
  }
  if (facts.autoAddress === undefined) {
    return { action: 'need', fact: 'setting' };
  }
  if (!facts.autoAddress) {
    // Remembered as seen, so that switching the setting on later does not act on it.
    return decideConflict(facts, seen);
  }
  if (facts.allowed === undefined) {
    return { action: 'need', fact: 'allowed' };
  }
  const allowed = facts.allowed;
  const voters = fresh.filter((reviewer) => allowed[reviewer.id] === true);
  if (voters.length === 0) {
    return { action: 'note', reason: 'not-allowed', voters: fresh, votes: seen };
  }
  if (facts.busy === undefined) {
    return { action: 'need', fact: 'busy' };
  }
  if (facts.busy) {
    // The votes that would have started a job are remembered as they were, so they are new again next time.
    const pending = Object.fromEntries(voters.map((reviewer) => [reviewer.id, previousVotes?.[reviewer.id] ?? 0]));
    return { action: 'nothing', votes: { ...seen, ...pending }, settled: false };
  }
  if (facts.openThreads === undefined) {
    return { action: 'need', fact: 'threads' };
  }
  if (facts.openThreads === 0) {
    return { action: 'note', reason: 'no-open-threads', voters, votes: seen };
  }
  return { action: 'queue-address', voters, votes: seen };
}

/**
 * What the merge status of an open pull request leads to, once no vote is to be acted on;
 * `votes` is what the record remembers either way. Azure DevOps works the merge out by
 * itself, some time after a branch moves, so only its two settled answers are acted on:
 * anything else (`notSet`, `queued`, `rejectedByPolicy`, `failure`) changes nothing and says
 * nothing.
 *
 * - `conflicts`, at a head of the branch the record has not said so of: the work item is
 *   tagged and told once, with the files when their list can be read, and a fix is queued when
 *   automatic conflict fixing is on. Conflicts at the head already said so of are the same
 *   conflict, however many polls see them; at a new head (the branch was pushed, and still
 *   conflicts) they are a new one.
 * - `succeeded`, with a conflict remembered: the tag goes, and the conflict is forgotten.
 *
 * Both wait while the item is busy, so that the tags of an item a job is working on are left
 * to the job: a later poll acts on them.
 *
 * Azure DevOps does not always work the merge out again when only the target branch moves, so a
 * settled answer that is neither of these may be out of date (bug 754). When the target branch
 * has moved on from the head the merge was worked out with, the merge is restarted, busy or not:
 * that changes no tag, and a later poll acts on the new answer as above.
 */
export function decideConflict(facts: WatchFacts, votes: Record<string, number>): WatchDecision {
  const state = facts.state!;
  const previous = facts.previousConflict ?? null;
  const nothing: WatchDecision = { action: 'nothing', votes, settled: false };
  const found = state.mergeStatus === 'conflicts' && (previous === null || previous.sourceCommit !== state.sourceCommit);
  const cleared = state.mergeStatus === 'succeeded' && previous !== null;
  if (!found && !cleared) {
    if ((state.mergeStatus !== 'succeeded' && state.mergeStatus !== 'conflicts') || !state.targetCommit) {
      return nothing;
    }
    if (facts.targetHead === undefined) {
      return { action: 'need', fact: 'target-head' };
    }
    return facts.targetHead !== null && facts.targetHead !== state.targetCommit ? { action: 'restart-merge', votes } : nothing;
  }
  if (facts.busy === undefined) {
    return { action: 'need', fact: 'busy' };
  }
  if (facts.busy) {
    return nothing;
  }
  if (cleared) {
    return { action: 'conflict-cleared', votes };
  }
  if (facts.conflictFiles === undefined) {
    return { action: 'need', fact: 'conflicts' };
  }
  if (facts.autoFixConflicts === undefined) {
    return { action: 'need', fact: 'fix-setting' };
  }
  return { action: 'conflict', files: facts.conflictFiles, queueFix: facts.autoFixConflicts, conflict: { sourceCommit: state.sourceCommit, fixQueued: facts.autoFixConflicts }, votes };
}

/** The reviewers' names as a phrase: "Ana", "Ana and Ben", "Ana, Ben and Cy". */
export function namesOf(voters: Pick<PullRequestReviewer, 'name'>[]): string {
  const names = voters.map((voter) => voter.name);
  return names.length <= 1 ? (names[0] ?? 'A reviewer') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** True for a job that is an automatic address: queued by the factory after a "Waiting for author" vote. */
export const isAutomaticAddress = (job: Pick<JobRow, 'stage' | 'automatic'>) => job.automatic && job.stage === 'address';

/**
 * The address job a vote starts. It waits in the queue like any other, and says who voted
 * as the one who started it.
 */
export function automaticAddressJob(pullRequest: { project: string; repo: string; workItemId: number }, workItem: Pick<WorkItemSnapshot, 'title' | 'type'>, voters: Pick<PullRequestReviewer, 'name'>[], now: number): NewJob {
  return {
    project: pullRequest.project,
    workItemId: pullRequest.workItemId,
    workItemTitle: workItem.title,
    workItemType: workItem.type,
    repo: pullRequest.repo,
    stage: 'address',
    triggeredBy: namesOf(voters),
    triggerTag: TRIGGER_TAGS.address,
    triggeredAt: now,
    automatic: true,
  };
}

const voted = (voters: Pick<PullRequestReviewer, 'name'>[], pullRequestId: number) => `${literalText(namesOf(voters))} voted Waiting for author on pull request ${pullRequestId}`;
const ADDRESS_HINT = `add the \`${TRIGGER_TAGS.address}\` tag to have the review comments addressed`;

// In each of the three comments below, `name` is what the deployment calls the factory.

/** Said on the work item when a vote has queued an address job. */
export const automaticAddressQueuedComment = (name: string, voters: Pick<PullRequestReviewer, 'name'>[], pullRequestId: number) =>
  `${literalText(name)} started **address** by itself: ${voted(voters, pullRequestId)}. Its result will be posted here.`;

/** Said once when the people who voted may not start jobs. */
export const voteNotAllowedComment = (name: string, voters: Pick<PullRequestReviewer, 'name'>[], pullRequestId: number) =>
  `${notStartedLead(name, 'address')}: ${voted(voters, pullRequestId)}, but ${voters.length === 1 ? 'is' : 'are'} not on the list of people allowed to trigger the factory. Someone on the list can ${ADDRESS_HINT}.`;

/** Said once when a vote found nothing to address. */
export const voteWithoutThreadsComment = (name: string, voters: Pick<PullRequestReviewer, 'name'>[], pullRequestId: number) =>
  `${notStartedLead(name, 'address')}: ${voted(voters, pullRequestId)}, but the pull request has no open review comments to address. Leave a comment on the pull request saying what to change, then ${ADDRESS_HINT}.`;

/** True for a job that is an automatic conflict fix: queued by the factory when it found the pull request in conflict. */
export const isAutomaticFix = (job: Pick<JobRow, 'stage' | 'automatic'>) => job.automatic && job.stage === 'fix';

/** The fix job a conflict starts. It waits in the queue like any other, and the factory is the one who started it. */
export function automaticFixJob(pullRequest: { project: string; repo: string; workItemId: number }, workItem: Pick<WorkItemSnapshot, 'title' | 'type'>, now: number): NewJob {
  return {
    project: pullRequest.project,
    workItemId: pullRequest.workItemId,
    workItemTitle: workItem.title,
    workItemType: workItem.type,
    repo: pullRequest.repo,
    stage: 'fix',
    triggeredBy: FACTORY_TRIGGER,
    triggerTag: TRIGGER_TAGS.fix,
    triggeredAt: now,
    automatic: true,
  };
}

/** What a fix does with a conflicted pull request, as the watcher's comment says it. */
const fixResolves = (target: string, branch: string) => `fix merges ${target} into the branch ${branch}, has the conflicts resolved, verifies the result and pushes the merge`;

/**
 * Said once on the work item when its pull request is found in conflict with the branch it
 * targets. `queued` says the factory started a fix by itself, as it does unless automatic
 * conflict fixing is switched off; otherwise it says how to have one. Either way it says how to
 * resolve the conflict by hand, and that the item carries the conflict tag until the pull
 * request merges again. `name` is what the deployment calls the factory.
 */
export function conflictFoundComment(name: string, conflict: { pullRequestId: number; targetBranch: string; branch: string; files: string[] | null; queued: boolean }): string {
  const target = codeSpan(conflict.targetBranch);
  const branch = codeSpan(conflict.branch);
  return [
    `Pull request ${conflict.pullRequestId} conflicts with ${target}, so Azure DevOps cannot complete it as it is. ${conflictFilesSentence(conflict.files)}`,
    '',
    conflict.queued
      ? `${literalText(name)} started **fix** by itself to resolve it: ${fixResolves(target, branch)}. Its result will be posted here. A conflict starts a fix by itself unless "Fix conflicts automatically" is switched off for this repo, its project or the factory.`
      : `"Fix conflicts automatically" is switched off for this repo, so nothing was started. To have ${literalText(name)} resolve it, add the \`${TRIGGER_TAGS.fix}\` tag: ${fixResolves(target, branch)}.`,
    '',
    `Or resolve it by hand: merge ${target} into ${branch} and push. The work item is tagged \`${CONFLICT_TAG}\` until the pull request merges again.`,
  ].join('\n');
}

/** Said on the work item when the conflict it was told of is gone and the item still carried the tag: someone resolved it without a fix. */
export const conflictClearedComment = (pullRequestId: number, targetBranch: string) =>
  `Pull request ${pullRequestId} no longer conflicts with ${codeSpan(targetBranch)}, so the \`${CONFLICT_TAG}\` tag is taken off.`;
