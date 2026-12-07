// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { StuckAction } from '@sigil-factory/shared';
import { literalText } from '../stages/feedback.js';
import { stuckReasonText, type StuckReason } from './feature-implement.js';
import type { StuckOverride } from './feature-plan.js';
import type { FeatureRunChild } from './feature-runs.js';
import { noticeOpening } from './notices.js';
import type { StoryJobStep } from './ports.js';
import { TRIGGER_TAGS } from './tags.js';

/**
 * What implement on a Feature does with a stuck story, with no I/O: whether the step it stopped
 * at is run again, and once its retries are used, whether the run stops at it or parks it with
 * the stories that depend on it and builds the rest; which stories those are; and what is said.
 * `FeatureImplementer.storyStuck` reads, asks this module, and acts.
 */

/** What a stuck story is held to: how many times a step of it is retried, and then stop or skip. From the Feature's Plan where it says, otherwise the settings. */
export interface StuckPolicy {
  retries: number;
  action: StuckAction;
  /** Where the action came from: the Plan's `## If a story gets stuck` line, or the settings for the repo. */
  from: 'plan' | 'settings';
}

/**
 * The policy for a run: the Plan's line where it has one (its action, and its retries when it
 * gives them), and the settings `stuckRetries` and `stuckAction` for the rest.
 */
export function stuckPolicy(override: StuckOverride | null, settings: { stuckRetries: number; stuckAction: StuckAction }): StuckPolicy {
  if (override === null) {
    return { retries: settings.stuckRetries, action: settings.stuckAction, from: 'settings' };
  }
  return { retries: override.retries ?? settings.stuckRetries, action: override.action, from: 'plan' };
}

/** What a story's steps are retried as: one of its job steps, or the merge of its pull request. */
export type RetryStep = StoryJobStep | 'merge';

/** How many times each step of a story has been retried since it was started or resumed (`feature_run_stories.retries`). */
export type StoryRetries = Partial<Record<RetryStep, number>>;

/**
 * Failures a retry cannot mend, by the stage's reason: a dependency the change may not add, and
 * the factory's own set-up (a missing credential, a model that is not an exact version, no
 * sandbox, no verification commands, a Feature branch that is gone or that another branch is in the way of).
 * A person has to act first.
 */
export const NOT_RETRIED_FAILURES: readonly string[] = ['new_dependencies', 'missing_credential', 'model_not_exact', 'sandbox_unavailable', 'verification_required', 'feature_branch_missing', 'feature_branch_blocked'];

/**
 * Whether a stuck story is worth a retry, and of what: the step that failed (`counts`, which its
 * retries are counted against) and the step that runs again (`runs`).
 * - A job that failed, or ended with no pull request, or a review that could not be read: that
 *   step again.
 * - A plan the independent check did not approve: the plan is written again, given the check's
 *   reasons; counted against the check.
 * - A pull request Azure DevOps did not merge: the merge again.
 * - Not retried: a job a person cancelled, a failure in `NOT_RETRIED_FAILURES`, findings or a
 *   conflict left after the last round (the rounds were the retries), findings an address round
 *   left for a person without changing a file (it would answer the same threads on the same
 *   commit again), a pull request a person abandoned, and a story that did not clear the bar at
 *   merging (nothing new would be judged).
 */
export function retryOf(reason: StuckReason): { counts: RetryStep; runs: RetryStep } | null {
  switch (reason.kind) {
    case 'stage-failed':
      return reason.status === 'cancelled' || (reason.reason !== undefined && NOT_RETRIED_FAILURES.includes(reason.reason)) ? null : { counts: reason.step, runs: reason.step };
    case 'no-pull-request':
      return { counts: reason.step, runs: reason.step };
    case 'review-unreadable':
      return { counts: 'review', runs: 'review' };
    case 'plan-rejected':
      return { counts: 'check', runs: 'plan' };
    case 'not-merged':
      return { counts: 'merge', runs: 'merge' };
    case 'findings-remain':
    case 'left-for-person':
    case 'conflict':
    case 'abandoned':
    case 'bar':
      return null;
  }
}

/** What follows a stuck story: a retry of a step (the `attempt`-th of `of`), or the policy's action, saying how many retries it had and whether it could have had any. */
export type StuckDecision =
  | { action: 'retry'; counts: RetryStep; runs: RetryStep; attempt: number; of: number }
  | { action: StuckAction; retried: number; retryable: boolean };

/** Decides what follows a stuck story, given its retries so far and the run's policy. */
export function decideStuck(reason: StuckReason, retries: StoryRetries, policy: Pick<StuckPolicy, 'retries' | 'action'>): StuckDecision {
  const retry = retryOf(reason);
  if (retry === null) {
    return { action: policy.action, retried: 0, retryable: false };
  }
  const done = retries[retry.counts] ?? 0;
  if (done < policy.retries) {
    return { action: 'retry', ...retry, attempt: done + 1, of: policy.retries };
  }
  return { action: policy.action, retried: done, retryable: true };
}

/** A story a run has parked: the one that got stuck, with why, or one parked because it depends on it. */
export interface ParkedStory {
  storyId: number;
  title: string;
  /** Why it is parked: it got stuck itself, or it depends on `dependsOn`, which did. */
  stuck?: StuckReason;
  dependsOn?: number;
  parkedAt: number;
}

/** A story's dependency links, as the children read gives them. */
export interface StoryLinks {
  id: number;
  predecessors?: readonly number[];
  successors?: readonly number[];
}

/**
 * The stories after `storyId` in the Build order that depend on it, directly or through other
 * stories, in the Build order: those with a Predecessor link to it, or that it has a Successor
 * link to (the same link, read from its other end). `leave` are left out, and not followed:
 * stories merged or parked already. The Plan's Build order has no syntax for a dependency, so
 * the links are the only source.
 */
export function dependentsOf(storyId: number, order: readonly number[], links: readonly StoryLinks[], leave: readonly number[] = []): number[] {
  const position = order.indexOf(storyId);
  const later = new Set(order.slice(position + 1).filter((id) => !leave.includes(id)));
  const dependsOn = (id: number, on: number) =>
    links.some((link) => link.id === id && (link.predecessors ?? []).includes(on)) || links.some((link) => link.id === on && (link.successors ?? []).includes(id));
  const found = new Set<number>();
  const queue = [storyId];
  while (queue.length > 0) {
    const on = queue.shift()!;
    for (const id of later) {
      if (!found.has(id) && dependsOn(id, on)) {
        found.add(id);
        queue.push(id);
      }
    }
  }
  return order.filter((id) => found.has(id));
}

/**
 * The parked stories that still hold the Feature: those that are still open children of it and
 * not Resolved. One a person Closed, Removed, Resolved or took out of the Feature is let go.
 */
export const stillParked = (parked: readonly ParkedStory[], children: readonly FeatureRunChild[]): ParkedStory[] =>
  parked.filter((story) => children.some((child) => child.id === story.storyId && child.open && child.resolved !== true));

/** The Build order without the parked stories: what the loop may build while they are parked. */
export const withoutParked = (order: readonly number[], parked: readonly ParkedStory[]): number[] => order.filter((id) => !parked.some((story) => story.storyId === id));

const STEP_WORDS: Record<RetryStep, string> = { plan: 'plan', check: 'plan', implement: 'implement', review: 'review', address: 'address', fix: 'fix', merge: 'merge' };

/** What a retry says on the story: why, and which step runs again, the n-th time of how many. */
export const storyRetryComment = (name: string, featureId: number, reason: StuckReason, retry: { runs: RetryStep; attempt: number; of: number }) =>
  [
    `${literalText(name)} hit a problem in the build of this story in the run of Feature #${featureId}: ${stuckReasonText(reason)}`,
    '',
    retry.runs === 'plan' && reason.kind === 'plan-rejected'
      ? `Its plan is written again, given the check's reasons: retry ${retry.attempt} of ${retry.of}.`
      : retry.runs === 'merge'
        ? `Its pull request is merged again: retry ${retry.attempt} of ${retry.of}.`
        : `Its **${STEP_WORDS[retry.runs]}** step runs again: retry ${retry.attempt} of ${retry.of}.`,
  ].join('\n');

/** The line a stop or a park adds about retries: how many were made, or why none was. */
export function retriedLine(decision: { retried: number; retryable: boolean }): string {
  if (!decision.retryable) {
    return 'A retry would not change this, so none was made.';
  }
  return decision.retried === 0 ? 'No retry is allowed for it.' : `It was retried ${decision.retried === 1 ? 'once' : `${decision.retried} times`} first.`;
}

const storyLine = (story: Pick<ParkedStory, 'storyId' | 'title'>) => `#${story.storyId} ${literalText(story.title)}`;

/** How to un-park, said wherever parked stories are listed. */
const unparkLine = `Deal with the stuck story, then put \`${TRIGGER_TAGS.implement}\` back on the Feature: the parked stories are built again, in the Build order.`;

/** What the stuck story is told when it is parked: why, and that the rest of the Feature goes on without it. */
export const storyParkedComment = (name: string, featureId: number, reason: StuckReason, decision: { retried: number; retryable: boolean }, dependents: readonly Pick<ParkedStory, 'storyId' | 'title'>[]) =>
  [
    `${noticeOpening(name, 'failed')}build of this story in the run of Feature #${featureId}: ${stuckReasonText(reason)}`,
    '',
    `${retriedLine(decision)} The story is parked${dependents.length > 0 ? `, with the ${dependents.length === 1 ? 'story that depends' : 'stories that depend'} on it (${dependents.map(storyLine).join(', ')})` : ''}, and the run builds the rest of the Feature. It stays in its State. ${unparkLine}`,
  ].join('\n');

/** What a story is told when it is parked because a story it depends on is stuck. */
export const dependentParkedComment = (name: string, featureId: number, stuck: Pick<ParkedStory, 'storyId' | 'title'>) =>
  `${literalText(name)} parked this story in the run of Feature #${featureId}: it depends on ${storyLine(stuck)}, which is stuck. It is not built while that one is parked, and stays in its State. ${unparkLine}`;

/** Why one parked story is parked, in a list. */
const parkedReason = (story: ParkedStory, titles: ReadonlyMap<number, string>) =>
  story.stuck ? `stuck: ${stuckReasonText(story.stuck).split('\n')[0]!.replace(/:$/, '')}` : `depends on #${story.dependsOn} ${literalText(titles.get(story.dependsOn ?? 0) ?? '')}`.trimEnd();

/** The list of parked stories, one line each with why. */
const parkedList = (parked: readonly ParkedStory[]) => {
  const titles = new Map(parked.map((story) => [story.storyId, story.title]));
  return parked.map((story) => `- ${storyLine(story)}: ${parkedReason(story, titles)}`);
};

/** What the Feature is told each time a story is parked: every story the run has parked, and that the rest are built. */
export const featureParkedComment = (name: string, parked: readonly ParkedStory[]) =>
  [
    `${literalText(name)} parked ${parked.length === 1 ? 'a story' : `${parked.length} stories`} of this Feature's run, and builds the rest. Parked so far:`,
    '',
    ...parkedList(parked),
    '',
    `The Feature does not finish while a story is parked. ${unparkLine}`,
  ].join('\n');

/** What the Feature is told when nothing but parked stories is left: the run waits for a person. */
export const parkedWaitComment = (name: string, parked: readonly ParkedStory[]) =>
  [`${literalText(name)} built every story of this Feature it could. ${parked.length === 1 ? 'One story is' : `${parked.length} stories are`} parked, so the Feature does not finish yet:`, '', ...parkedList(parked), '', `The run waits for a person. ${unparkLine}`].join('\n');

/** The reason a notification gives: the first line of the words the comments use, without its colon. */
export const noticeReason = (reason: StuckReason) => stuckReasonText(reason).split('\n')[0]!.replace(/:$/, '');
