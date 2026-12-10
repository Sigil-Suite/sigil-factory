// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES, type Stage } from '@sigil-factory/shared';
import type { UntrustedBlock } from './blocks.js';

/**
 * What each stage is, and what each kind of stage does, as tables the compiler holds every
 * stage and every kind to. The stage runner reads them instead of asking which stage or kind
 * it is running, so a new stage of an existing kind is one entry here and changes nothing in
 * the runner; a new kind has to answer every field below, and every step of its handler in
 * `kindHandlers` (`kind-handlers.ts`), before the build passes.
 */

/**
 * - `read`: reads the default branch and reports as a comment.
 * - `write`: works on the work item's branch; its changes are committed, pushed and put
 *   up as a pull request: a draft, unless the setting says ready.
 * - `review`: reads the work item's branch and posts findings on its pull request.
 * - `fix`: like `write`, but starts from the failed pipeline run of the pull request, or from
 *   its conflict with the branch it targets, which it merges in first (`merge.ts`).
 * - `address`: like `write`, but starts from the pull request's open review comments.
 * - `test`: like `write`, but starts from the pull request's change and adds tests for it.
 * - `notes`: reads the change, on the pull request's branch while it is open and on the
 *   default branch otherwise, and reports as a comment.
 */
export type StageKind = 'read' | 'write' | 'review' | 'fix' | 'address' | 'test' | 'notes';

export interface StageDefinition {
  /** Heading of the comment posted on the work item. */
  heading: string;
  kind: StageKind;
  /**
   * Whether its result is a text that a person reads and answers on the work item, so that
   * running it again is a rerun with feedback: a triage, a refinement, a plan, release notes.
   */
  revisesWithFeedback: boolean;
  /** Whether its answer may end with child tasks to create, while the job's settings switch that on: the plan. */
  proposesTasks: boolean;
  /**
   * What it does with the work item a plan is kept in (`plan-items.ts`): the plan writes its
   * result there; implement builds from it, once it is approved where approval is required.
   */
  planItem: 'writes' | 'builds' | null;
  /**
   * Whether its answer starts at a heading, so that a short lead-in before the first one is
   * taken off before it is posted (`withoutLeadIn`): the plan, which a person approves as it
   * is written. The other stages start with a line of their own, such as a verdict.
   */
  startsAtHeading: boolean;
  /**
   * Whether it is where work on the work item starts, so that a work item still proposed (New)
   * is moved to its type's State in progress (Active) once the job is past its checks
   * (`markStarted` in `orchestrator/work-item-states.ts`): implement.
   */
  startsWork: boolean;
}

/** True for the name of a stage, as a job row or a request gives it. */
export function isStage(value: string): value is Stage {
  return (STAGES as readonly string[]).includes(value);
}

export const STAGE_DEFINITIONS: Record<Stage, StageDefinition> = {
  triage: { heading: 'Triage', kind: 'read', revisesWithFeedback: true, proposesTasks: false, planItem: null, startsAtHeading: false, startsWork: false },
  refine: { heading: 'Refinement', kind: 'read', revisesWithFeedback: true, proposesTasks: false, planItem: null, startsAtHeading: false, startsWork: false },
  plan: { heading: 'Implementation plan', kind: 'read', revisesWithFeedback: true, proposesTasks: true, planItem: 'writes', startsAtHeading: true, startsWork: false },
  implement: { heading: 'Implementation', kind: 'write', revisesWithFeedback: false, proposesTasks: false, planItem: 'builds', startsAtHeading: false, startsWork: true },
  review: { heading: 'Review', kind: 'review', revisesWithFeedback: false, proposesTasks: false, planItem: null, startsAtHeading: false, startsWork: false },
  fix: { heading: 'Build fix', kind: 'fix', revisesWithFeedback: false, proposesTasks: false, planItem: null, startsAtHeading: false, startsWork: false },
  address: { heading: 'Review comments addressed', kind: 'address', revisesWithFeedback: false, proposesTasks: false, planItem: null, startsAtHeading: false, startsWork: false },
  test: { heading: 'Tests added', kind: 'test', revisesWithFeedback: false, proposesTasks: false, planItem: null, startsAtHeading: false, startsWork: false },
  'release-notes': { heading: 'Release notes', kind: 'notes', revisesWithFeedback: true, proposesTasks: false, planItem: null, startsAtHeading: false, startsWork: false },
};

/** The stages whose result is a text that a person reads and answers on the work item. Only these are rerun with feedback. */
export const revisesWithFeedback = (stage: Stage) => STAGE_DEFINITIONS[stage].revisesWithFeedback;

/** The heading of a review the factory started by itself after implement; see `orchestrator/automatic-review.ts`. */
export const AUTOMATIC_REVIEW_HEADING = 'Automatic review';

/** The headings of the comments that carry a stage's result: every stage's, and the automatic review's. */
export const RESULT_HEADINGS: readonly string[] = [...Object.values(STAGE_DEFINITIONS).map((definition) => definition.heading), AUTOMATIC_REVIEW_HEADING];

export interface KindRules {
  /**
   * What a stage of this kind does with the pull request that is open on the work item's
   * branch. Every kind that looks refuses one the factory did not open.
   * - `none`: does not look for one.
   * - `checks`: looks, so as not to push onto another's, and does not act on it.
   * - `optional`: acts on one while it is open, and does without otherwise.
   * - `required`: acts on one, and cannot run without it; `wantedFor` says what for, in the refusal.
   */
  pullRequest: { use: 'none' } | { use: 'checks' } | { use: 'optional' } | { use: 'required'; wantedFor: string };
  /**
   * What is checked out: the default branch, the work item's branch, or the work item's
   * branch while its pull request is open and the default branch otherwise.
   */
  checksOut: 'default-branch' | 'item-branch' | 'pull-request-branch';
  /** Whether it changes code, and so needs setup, verification and a push. */
  changesCode: boolean;
  /** The blocks of untrusted text its task holds for what it starts from, beyond the work item and a rerun's. */
  blocks: readonly UntrustedBlock[];
}

export const KIND_RULES: Record<StageKind, KindRules> = {
  read: { pullRequest: { use: 'none' }, checksOut: 'default-branch', changesCode: false, blocks: [] },
  write: { pullRequest: { use: 'checks' }, checksOut: 'item-branch', changesCode: true, blocks: [] },
  review: { pullRequest: { use: 'required', wantedFor: 'to review' }, checksOut: 'item-branch', changesCode: false, blocks: ['watched_files', 'dependency_changes', 'earlier_findings', 'last_review'] },
  fix: { pullRequest: { use: 'required', wantedFor: 'whose build or conflicts could be fixed' }, checksOut: 'item-branch', changesCode: true, blocks: ['pipeline_output', 'conflicted_files'] },
  address: { pullRequest: { use: 'required', wantedFor: 'whose review comments could be addressed' }, checksOut: 'item-branch', changesCode: true, blocks: ['review_comments', 'failed_step_logs'] },
  test: { pullRequest: { use: 'required', wantedFor: 'to add tests to' }, checksOut: 'item-branch', changesCode: true, blocks: [] },
  notes: { pullRequest: { use: 'optional' }, checksOut: 'pull-request-branch', changesCode: false, blocks: [] },
};

/** Whether a stage of this kind changes code, and so needs setup, verification and a push. */
export const changesCode = (kind: StageKind) => KIND_RULES[kind].changesCode;
/**
 * Whether a stage of this kind acts on the pull request the implement stage opened, and
 * so cannot run without one. Release notes use an open pull request when there is one,
 * and do without otherwise.
 */
export const needsPullRequest = (kind: StageKind) => KIND_RULES[kind].pullRequest.use === 'required';

/**
 * The blocks of untrusted text a stage's task can hold: the work item always; a rerun's
 * previous result, the work item's text as it was then where it changed, and feedback for a stage that is rerun with feedback; the approved plan for
 * a stage that builds from one; and what each kind of stage starts from. Each stage's prompt names exactly these, which a test checks against
 * the prompt files and against the tasks `taskMessage` writes.
 */
export function blocksFor(stage: Stage): UntrustedBlock[] {
  const { kind } = STAGE_DEFINITIONS[stage];
  return [
    'work_item',
    ...(revisesWithFeedback(stage) ? (['previous_result', 'earlier_work_item', 'feedback_comments'] as const) : []),
    ...(STAGE_DEFINITIONS[stage].planItem === 'builds' ? (['plan_item'] as const) : []),
    ...KIND_RULES[kind].blocks,
  ];
}

/** The branch a work item is built on. One branch per work item, so a later run continues the same work. */
export const branchFor = (workItemId: number) => `factory/wi-${workItemId}`;
