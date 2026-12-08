// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { atOrAbove, findingsFrom, type ReviewSeverity } from '@sigil-factory/shared';
import { literalText } from '../stages/feedback.js';
import type { FeatureRunChild } from './feature-runs.js';
import { noticeOpening } from './notices.js';
import type { PullRequestState, StoryJobStep, StoryStageResult } from './ports.js';
import { hasTag, RUNNING_TAGS, TRIGGER_TAGS } from './tags.js';

/**
 * The decisions of implement on a Feature, with no I/O: given where a story stands and what
 * just ended, what comes next; whether a story clears the bar for merging; which story is
 * built next; where a story that stopped resumes; and what is said on the Feature and the
 * story. `feature-implementer.ts` reads, asks this module, and acts.
 *
 * Implement on a Feature builds the stories one at a time, in the approved Plan's Build order.
 * Each story goes through its steps as jobs of the run, one job at a time: its plan, the
 * independent check of that plan, implement, review, then address (for findings at or above the
 * severity reviews post from, `reviewPostSeverity`, or unmet acceptance criteria) or fix (for a conflict with the Feature branch) and review
 * again, for as many rounds as the settings allow. A story that clears the bar is merged into
 * the Feature branch; a story that cannot go on is stuck.
 */

/**
 * Where a story of the run stands (`feature_run_stories.step`): one of its job steps, merging,
 * merged into the Feature branch, or dropped: a person Closed or Removed it while the run built it,
 * and the run stopped building it (`storyDropped`).
 */
export const STORY_STEPS = ['plan', 'check', 'implement', 'review', 'address', 'fix', 'merge', 'merged', 'dropped'] as const;
export type StoryStep = (typeof STORY_STEPS)[number];

/** A review's finding, as a story's record keeps it. */
export interface StoryFinding {
  severity: ReviewSeverity;
  comment: string;
  file?: string;
  line?: number;
}

/** What the run's record holds of a story that the decisions read. */
export interface StoryProgress {
  step: StoryStep;
  /** The address and fix rounds the story has had since it was last started or resumed. */
  rounds: number;
  /** The story's pull request into the Feature branch, once implement opened it. */
  pullRequestId: number | null;
  /** The commit of the story's branch that its last review read. */
  reviewedCommit: string | null;
  /** What the last job that changed code said of the repo's verification commands: they passed, or the repo has none. Null before any. */
  verification: 'passed' | 'none' | null;
  /** Whether the last review found every acceptance criterion met; null before a review, or when it gave no verdict that could be read. */
  criteriaMet: boolean | null;
  /**
   * The findings of the last review at or above the severity it posted from (`reviewPostSeverity`):
   * those that send the story back for an address round. Named for the default, High, as it is stored.
   */
  highFindings: number;
}

/** A story that has just been started: nothing done yet. */
export const NEW_STORY: StoryProgress = { step: 'plan', rounds: 0, pullRequestId: null, reviewedCommit: null, verification: null, criteriaMet: null, highFindings: 0 };

/**
 * Why a story cannot go on, as data: what `FeatureImplementer.storyStuck` is given, and FR-07
 * decides by (retry, skip, or stop). Each says what happened in words with `stuckReasonText`.
 */
export type StuckReason =
  /** A job of the story failed, or was cancelled. `reason` is the stage's own (`new_dependencies` for a dependency it may not add). */
  | { kind: 'stage-failed'; step: StoryJobStep; status: 'failed' | 'cancelled'; error: string; reason?: string }
  /** The independent check did not approve the story's plan. */
  | { kind: 'plan-rejected'; reasons: string }
  /** Findings at or above the severity the review posted from (`from`, High when left out), or acceptance criteria the review found unmet, are left after the rounds the settings allow. */
  | { kind: 'findings-remain'; rounds: number; high: number; criteriaMet: boolean | null; from?: ReviewSeverity }
  /**
   * An address round changed no file and pushed nothing while findings that send the story back (`from`), or acceptance
   * criteria the review found unmet, are left: its answer left them for a person, and a review of
   * the same commit would find the same. `left` is each thread the answer left for a person, with
   * what it wrote there.
   */
  | { kind: 'left-for-person'; high: number; criteriaMet: boolean | null; pullRequestId: number; pullRequestUrl: string; left: { threadId: number; text: string }[]; from?: ReviewSeverity }
  /** The pull request still conflicts with the Feature branch after the rounds the settings allow. */
  | { kind: 'conflict'; rounds: number }
  /** The review gave no list of findings, or no verdict on the acceptance criteria, that could be read. */
  | { kind: 'review-unreadable'; missing: 'findings' | 'criteria' }
  /** A job that should have opened or acted on the story's pull request found none. */
  | { kind: 'no-pull-request'; step: StoryJobStep }
  /** Azure DevOps refused to complete the pull request, or did not merge it. */
  | { kind: 'not-merged'; pullRequestId: number; error: string }
  /** Someone abandoned the story's pull request. */
  | { kind: 'abandoned'; pullRequestId: number }
  /** At merging, the story did not clear the bar on something the rounds do not fix. */
  | { kind: 'bar'; unmet: BarItem[] };

/** How a job of a story ended, as the run reads it (`FeatureJobEnd` with the job's step). */
export interface StoryJobOutcome {
  step: StoryJobStep;
  status: 'succeeded' | 'failed' | 'cancelled';
  /** For one that failed or was cancelled: what it said, and why when the stage knew. */
  error?: string;
  reason?: string;
  /** What the stage reported for the run to decide by; null when it reported nothing. */
  result: StoryStageResult | null;
  pullRequestId: number | null;
  /** The commit the job checked out: for a review, the commit it reviewed. */
  commit: string | null;
}

/** What comes after a job of a story, or after a look at its pull request. */
export type StoryDecision =
  /** Queue the story's next job. `round` is true for an address or a fix round, which counts against the setting. */
  | { action: 'queue'; step: StoryJobStep; round: boolean }
  /** The story's last review cleared the bar: merge its pull request. */
  | { action: 'merge' }
  | { action: 'stuck'; reason: StuckReason };

/** A story's record after a job, and what comes next. `lowerFindings` is set after a review: the findings below the severity it posted from, which do not block. */
export interface AfterStoryJob {
  progress: StoryProgress;
  decision: StoryDecision;
  lowerFindings?: StoryFinding[];
}

/** An address or a fix round, while the story has rounds left; stuck once it has none. `from` is the severity the last review posted from. */
function round(progress: StoryProgress, step: 'address' | 'fix', allowed: number, from: ReviewSeverity = 'high'): StoryDecision {
  if (progress.rounds < allowed) {
    return { action: 'queue', step, round: true };
  }
  return step === 'fix'
    ? { action: 'stuck', reason: { kind: 'conflict', rounds: progress.rounds } }
    : { action: 'stuck', reason: { kind: 'findings-remain', rounds: progress.rounds, high: progress.highFindings, criteriaMet: progress.criteriaMet, from } };
}

/**
 * What a story's record becomes after one of its jobs, and what comes next. A job that failed
 * or was cancelled leaves the story stuck. After the plan comes its check; after an approved
 * check, implement; after a job that changed code (implement, address, fix), a review, once it
 * has a pull request. An address round that changed no file while a finding that sends the story back or an
 * unmet criterion is left leaves the story stuck at once (`left-for-person`), whatever rounds
 * are left: a review of the same commit would find the same. After a review: a fix round for a conflict with the Feature branch, an
 * address round for a finding at or above the severity the review posted from (its `postFrom`, or
 * `from`, the setting `reviewPostSeverity` in force, for a review that did not say) or an unmet acceptance
 * criterion, each while the story has rounds left (`allowedRounds`, the setting), and otherwise the merge.
 * The findings below that severity are kept on the story (`lowerFindings`) for the review of the whole Feature.
 */
export function afterStoryJob(progress: StoryProgress, outcome: StoryJobOutcome, allowedRounds: number, from: ReviewSeverity = 'high'): AfterStoryJob {
  const stuck = (reason: StuckReason): AfterStoryJob => ({ progress, decision: { action: 'stuck', reason } });
  if (outcome.status !== 'succeeded') {
    return stuck({ kind: 'stage-failed', step: outcome.step, status: outcome.status, error: outcome.error ?? `The ${outcome.step} step did not succeed.`, ...(outcome.reason ? { reason: outcome.reason } : {}) });
  }
  const result = outcome.result ?? {};
  switch (outcome.step) {
    case 'plan':
      return result.plan && result.plan.trim().length > 0
        ? { progress, decision: { action: 'queue', step: 'check', round: false } }
        : stuck({ kind: 'stage-failed', step: 'plan', status: 'failed', error: 'The plan job wrote no plan for the story.' });
    case 'check':
      return result.check?.approved === true
        ? { progress, decision: { action: 'queue', step: 'implement', round: false } }
        : stuck({ kind: 'plan-rejected', reasons: result.check?.reasons.trim() || 'The check gave no verdict that could be read.' });
    case 'implement':
    case 'address':
    case 'fix': {
      const next: StoryProgress = { ...progress, pullRequestId: outcome.pullRequestId ?? progress.pullRequestId, verification: result.verification ?? progress.verification };
      if (next.pullRequestId === null) {
        return { progress: next, decision: { action: 'stuck', reason: { kind: 'no-pull-request', step: outcome.step } } };
      }
      // An address round that pushed nothing leaves the commit as reviewed: what it did not change, it left for a person.
      if (outcome.step === 'address' && result.unchanged && (progress.highFindings > 0 || progress.criteriaMet === false)) {
        const { pullRequestUrl, left } = result.unchanged;
        return { progress: next, decision: { action: 'stuck', reason: { kind: 'left-for-person', high: progress.highFindings, criteriaMet: progress.criteriaMet, pullRequestId: next.pullRequestId, pullRequestUrl, left, from } } };
      }
      return { progress: next, decision: { action: 'queue', step: 'review', round: false } };
    }
    case 'review': {
      const review = result.review;
      if (!review || review.findings === null) {
        return stuck({ kind: 'review-unreadable', missing: 'findings' });
      }
      const bar = review.postFrom ?? from;
      const high = review.findings.filter((finding) => atOrAbove(finding.severity, bar)).length;
      const next: StoryProgress = { ...progress, pullRequestId: outcome.pullRequestId ?? progress.pullRequestId, reviewedCommit: outcome.commit, criteriaMet: review.criteriaMet, highFindings: high };
      const lowerFindings = review.findings.filter((finding) => !atOrAbove(finding.severity, bar)).map(({ severity, comment, file, line }) => ({ severity, comment, ...(file ? { file } : {}), ...(line ? { line } : {}) }));
      if (review.criteriaMet === null) {
        return { progress: next, decision: { action: 'stuck', reason: { kind: 'review-unreadable', missing: 'criteria' } }, lowerFindings };
      }
      if (review.conflict) {
        return { progress: next, decision: round(next, 'fix', allowedRounds, bar), lowerFindings };
      }
      if (high > 0 || !review.criteriaMet) {
        return { progress: next, decision: round(next, 'address', allowedRounds, bar), lowerFindings };
      }
      return { progress: next, decision: { action: 'merge' }, lowerFindings };
    }
  }
}

/** What the bar for merging asks, each by name: verification passed, the acceptance criteria met, no finding left at or above the severity reviews post from, no conflict with the Feature branch. */
export type BarItem = 'verification' | 'criteria' | 'findings' | 'conflict';

/** The facts the bar is judged on: the story's record and its pull request as Azure DevOps gives it now. */
export interface BarFacts {
  progress: StoryProgress;
  state: Pick<PullRequestState, 'mergeStatus'>;
}

/**
 * The bar a story clears before its pull request is completed into the Feature branch: what it
 * does not meet, none when it clears it. The repo's verification commands passed for the last
 * job that changed code (a repo with none has nothing to fail), the last review found every
 * acceptance criterion met and left no finding at or above the severity it posted from, and Azure DevOps reports no
 * conflict with the Feature branch.
 */
export function storyBar({ progress, state }: BarFacts): BarItem[] {
  return [
    ...(progress.verification === null ? ['verification' as const] : []),
    ...(progress.criteriaMet !== true ? ['criteria' as const] : []),
    ...(progress.highFindings > 0 ? ['findings' as const] : []),
    ...(state.mergeStatus === 'conflicts' ? ['conflict' as const] : []),
  ];
}

/** What to do with a story's pull request at merging. */
export type MergeDecision = StoryDecision | { action: 'complete'; sourceCommit: string } | { action: 'merged' };

/**
 * What to do with a story whose review cleared the bar, given its pull request as it is now. A
 * pull request completed already is merged (as after a restart part-way); one abandoned leaves the
 * story stuck. A conflict is a fix round while rounds are left; anything else under the bar
 * leaves it stuck. A branch that moved since its review (Azure DevOps gives another head) is
 * reviewed again, and so is one with no review on record. Otherwise it is completed at the commit
 * that was reviewed.
 */
export function decideMerge(progress: StoryProgress, state: Pick<PullRequestState, 'status' | 'mergeStatus' | 'sourceCommit'>, allowedRounds: number): MergeDecision {
  const pullRequestId = progress.pullRequestId ?? 0;
  if (state.status === 'completed') {
    return { action: 'merged' };
  }
  if (state.status === 'abandoned') {
    return { action: 'stuck', reason: { kind: 'abandoned', pullRequestId } };
  }
  const unmet = storyBar({ progress, state });
  if (unmet.includes('conflict')) {
    return round(progress, 'fix', allowedRounds);
  }
  if (unmet.length > 0) {
    return { action: 'stuck', reason: { kind: 'bar', unmet } };
  }
  if (progress.reviewedCommit === null || (state.sourceCommit !== null && state.sourceCommit !== progress.reviewedCommit)) {
    return { action: 'queue', step: 'review', round: false };
  }
  return { action: 'complete', sourceCommit: progress.reviewedCommit };
}

/**
 * A pull request the factory asked Azure DevOps to complete, as it reads afterwards: merged,
 * still being merged, abandoned meanwhile, or not merged after all (a policy or the merge
 * itself refused it, and it is still active).
 */
export function completionState(state: Pick<PullRequestState, 'status' | 'mergeStatus'>): 'merged' | 'merging' | 'abandoned' | 'refused' {
  if (state.status === 'completed') {
    return 'merged';
  }
  if (state.status === 'abandoned') {
    return 'abandoned';
  }
  return state.mergeStatus === 'conflicts' || state.mergeStatus === 'failure' || state.mergeStatus === 'rejectedByPolicy' ? 'refused' : 'merging';
}

/**
 * Where a story resumes when its run is started again after it stopped on it: its plan is
 * written again when it stopped before implement; implement runs again (and carries on from its
 * branch and pull request) when it stopped there or has no pull request; a story with a pull
 * request is reviewed again, and one that was merging is merged. A story a person Closed or
 * Removed while it was built, and opened again, is reviewed again when it has a pull request, and
 * planned afresh when it has none.
 */
export function resumeStep(progress: Pick<StoryProgress, 'step' | 'pullRequestId'>): StoryJobStep | 'merge' {
  switch (progress.step) {
    case 'plan':
    case 'check':
      return 'plan';
    case 'implement':
      return 'implement';
    case 'merge':
    case 'merged':
      return progress.pullRequestId === null ? 'implement' : 'merge';
    case 'dropped':
      return progress.pullRequestId === null ? 'plan' : 'review';
    case 'review':
    case 'address':
    case 'fix':
      return progress.pullRequestId === null ? 'implement' : 'review';
  }
}

/**
 * Whether the run stops building a story it has in hand: a person set it to a State in the
 * Completed or Removed category (Closed, Removed) since its turn came. One set back to New, or to
 * any other open State, is built on; one the run could not read is too.
 */
export const storyDropped = (child: Pick<FeatureRunChild, 'open'> | undefined): boolean => child !== undefined && !child.open;

/** What the Feature is told when the run stops building a story a person Closed or Removed: its pull request, left open, and how to have it built again. */
export function storyDroppedComment(name: string, story: { id: number; title: string; state: string }, pullRequestId: number | null): string {
  const pullRequest =
    pullRequestId === null
      ? 'It has no pull request yet.'
      : `Its pull request ${pullRequestId} into the Feature branch is left open: abandon it if the work is not wanted.`;
  return `${literalText(name)} stopped building story #${story.id} ${literalText(story.title)}: it was set to **${literalText(story.state)}** while the run built it. ${pullRequest} The run goes on with the next story; set the story back to an open State, and put \`${TRIGGER_TAGS.implement}\` back if the run has stopped, to have it built again.`;
}

/** What the loop is told between stories: the approved order, the children as just read, what is merged, the story it was on, and the Feature's tags now. */
export interface NextStoryInput {
  /** The order to build by: the approved Build order, then the stories added since (`buildOrder` in `feature-run-changes.ts`). */
  order: readonly number[];
  children: readonly FeatureRunChild[];
  /** The stories this run has merged into the Feature branch. */
  merged: readonly number[];
  /** The story the run was building and did not merge, when there is one: it is built first while it can be. */
  inProgress: number | null;
  featureTags: readonly string[];
  /** The bugs under the Feature that a person set to a State in progress (Active), by ID: each is built before the next story of the order. None when left out. */
  activeBugs?: readonly number[];
  /** True while the factory's queue is paused or a drain is in force: no new story starts. */
  factoryHeld?: boolean;
  /** False once the Plan the run builds by is no longer Approved as the run read it (`planStands`): no new story starts. True when left out. */
  planApproved?: boolean;
}

/**
 * What the loop does next between stories: build a story (or a bug), wait for a person, hold while
 * the factory is paused (the run stays running, and is moved on once it is not), or nothing is left.
 */
export type NextStory =
  | { action: 'build'; storyId: number }
  | { action: 'wait'; reason: 'implement-tag-removed' | 'plan-not-approved' }
  | { action: 'hold'; reason: 'factory-paused' }
  | { action: 'none' };

/**
 * What the loop does between stories (FR-08: bugs and changes during a run). Nothing new starts
 * once the Feature carries neither `factory:implement` nor its running tag
 * (`factory:implementing`), and the run waits for a person. Otherwise the story the run was on,
 * while it can still be built; then a bug a person set to Active, lowest ID first; then the first
 * story in the order that is not built yet. A story or bug is skipped when it is no longer a child
 * of the Feature, or is Closed, Removed or Resolved (`open` and `resolved` as the run read the
 * children just now), or this run merged it. A new story or bug does not start while the factory
 * is paused (the run holds) or the Plan is no longer Approved (the run waits for it); when there
 * is none to start, nothing is left either way.
 */
export function nextStory(input: NextStoryInput): NextStory {
  if (!hasTag(input.featureTags, TRIGGER_TAGS.implement) && !hasTag(input.featureTags, RUNNING_TAGS.implement)) {
    return { action: 'wait', reason: 'implement-tag-removed' };
  }
  const children = new Map(input.children.map((child) => [child.id, child]));
  const buildable = (id: number) => {
    const child = children.get(id);
    return child !== undefined && child.open && child.resolved !== true && !input.merged.includes(id);
  };
  if (input.inProgress !== null && buildable(input.inProgress)) {
    return { action: 'build', storyId: input.inProgress };
  }
  const bug = [...(input.activeBugs ?? [])].sort((a, b) => a - b).find((id) => children.get(id)?.kind === 'bug' && buildable(id));
  const next = bug ?? input.order.find(buildable);
  if (next === undefined) {
    return { action: 'none' };
  }
  if (input.factoryHeld === true) {
    return { action: 'hold', reason: 'factory-paused' };
  }
  if (input.planApproved === false) {
    return { action: 'wait', reason: 'plan-not-approved' };
  }
  return { action: 'build', storyId: next };
}

/** The words for a bar item, as a stuck story's comment lists it. */
const BAR_WORDS: Record<BarItem, string> = {
  verification: "no verification result is on record for the story's last change",
  criteria: 'the review did not find every acceptance criterion met',
  findings: 'a finding at or above the severity reviews post from is left',
  conflict: 'the pull request conflicts with the Feature branch',
};

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** What a review left that blocks the merge: its findings at or above the severity it posted from (`from`), and acceptance criteria it found unmet. */
function leftText(high: number, criteriaMet: boolean | null, from: ReviewSeverity = 'high'): string {
  const left = [high > 0 ? `${high} ${findingsFrom(high, from)} ${high === 1 ? 'is' : 'are'} left` : null, criteriaMet === false ? 'the review did not find every acceptance criterion met' : null].filter((part): part is string => part !== null);
  return left.join(', and ') || 'the review still did not clear the bar';
}

/** How many of the threads an address job left for a person a stuck story's comment quotes, and how much of what it wrote for each. */
const MAX_LEFT_QUOTED = 5;
const MAX_LEFT_CHARACTERS = 600;

/** One thread an address job left for a person, quoted as it wrote it, cut short when long. */
function leftQuote({ threadId, text }: { threadId: number; text: string }): string {
  const said = text.trim() === '' ? 'It gave no reason.' : text.length > MAX_LEFT_CHARACTERS ? `${text.slice(0, MAX_LEFT_CHARACTERS).trimEnd()}…` : text;
  return `**Thread ${threadId}.** ${said}`
    .split('\n')
    .map((line) => `> ${line}`.trimEnd())
    .join('\n');
}

/**
 * What an address job that changed no file said a person has to do: each thread it left for a
 * person quoted as its reply there (the first few, each cut short when long), with a link to the
 * pull request the replies are on. Said for a stuck story, and for the Feature's own pull request.
 */
export function leftForPersonSaid(input: { pullRequestId: number; pullRequestUrl: string; left: readonly { threadId: number; text: string }[] }): string {
  const where = `pull request [${input.pullRequestId}](${input.pullRequestUrl})`;
  if (input.left.length === 0) {
    return `No reply of the address job named a thread left for a person: read its replies on ${where}.`;
  }
  const more = input.left.length - MAX_LEFT_QUOTED;
  return [`What the address job said a person has to do, in its replies on ${where}:`, ...input.left.slice(0, MAX_LEFT_QUOTED).map(leftQuote), ...(more > 0 ? [`And ${plural(more, 'more thread', 'more threads')}, on the pull request.`] : [])].join('\n\n');
}

/** Why a story is stuck, in plain words, for the comments on the story and the Feature. */
export function stuckReasonText(reason: StuckReason): string {
  switch (reason.kind) {
    case 'stage-failed':
      return `its ${reason.step} step ${reason.status === 'cancelled' ? 'was cancelled' : 'failed'}:\n\n${reason.error}`;
    case 'plan-rejected':
      return `the independent check did not approve the story's plan:\n\n${reason.reasons}`;
    case 'findings-remain':
      return `after ${plural(reason.rounds, 'round', 'rounds')} of address and review, ${leftText(reason.high, reason.criteriaMet, reason.from)}.`;
    case 'left-for-person':
      return `its address job changed no file and left the review's findings for a person: ${leftText(reason.high, reason.criteriaMet, reason.from)}.\n\nA review of the same commit would find the same, so no further review or address round was run. ${leftForPersonSaid(reason)}`;
    case 'conflict':
      return `after ${plural(reason.rounds, 'round', 'rounds')} of fix and review, its pull request still conflicts with the Feature branch.`;
    case 'review-unreadable':
      return reason.missing === 'findings' ? 'the review gave no list of findings that could be read, so the factory cannot tell whether a finding that holds the story back is left.' : 'the review gave no verdict on the acceptance criteria that could be read.';
    case 'no-pull-request':
      return `its ${reason.step} step ended with no pull request for the story.`;
    case 'not-merged':
      return `Azure DevOps did not merge pull request ${reason.pullRequestId} into the Feature branch:\n\n${reason.error}`;
    case 'abandoned':
      return `its pull request ${reason.pullRequestId} was abandoned.`;
    case 'bar':
      return `it did not clear the bar for merging: ${reason.unmet.map((item) => BAR_WORDS[item]).join('; ')}.`;
  }
}

/** How to carry on once a person has dealt with a stuck story, said on the story and on the Feature. */
const resumeLine = (featureId: number) => `Put \`${TRIGGER_TAGS.implement}\` back on Feature #${featureId} to carry on: the run resumes at this story, from where it stands.`;

/** The comment on a stuck story: why it stopped, and that the run stopped with it. */
export const storyStuckComment = (name: string, featureId: number, reason: StuckReason) =>
  [`${noticeOpening(name, 'failed')}build of this story in the run of Feature #${featureId}: ${stuckReasonText(reason)}`, '', `The run stopped here, and nothing more of the Feature is built. ${resumeLine(featureId)}`].join('\n');

/** The comment on the Feature when a story is stuck: which story, why, and how to carry on. */
export const featureStuckComment = (name: string, story: { id: number; title: string }, reason: StuckReason, featureId: number) =>
  [
    `${noticeOpening(name, 'failed')}**implement** phase of this Feature, at story #${story.id} ${literalText(story.title)}: ${stuckReasonText(reason)}`,
    '',
    `The stories merged so far stay in the Feature branch. ${resumeLine(featureId)}`,
  ].join('\n');

/** What the story is told once its pull request is merged into the Feature branch: the State it was set to, or its type when it has no Resolved State, or why the move failed. */
export function storyMergedComment(name: string, merged: { pullRequestId: number; branch: string; resolved: { state: string } | { left: string } | { failed: string } | { kept: string } }): string {
  const state =
    'state' in merged.resolved
      ? `This story is now **${literalText(merged.resolved.state)}**; it is Closed when the Feature's pull request into the default branch is completed.`
      : 'kept' in merged.resolved
        ? `Its State, ${literalText(merged.resolved.kept)}, was set while the run built it, so it is left as it is; the Feature's run records it as merged.`
        : 'left' in merged.resolved
        ? `Its type, ${literalText(merged.resolved.left)}, has no Resolved State, so its State is left as it is; the Feature's run records it as merged.`
        : `It could not be set to Resolved (${merged.resolved.failed}); the Feature's run records it as merged.`;
  return `${literalText(name)} merged pull request ${merged.pullRequestId} into the Feature branch \`${merged.branch}\`: it cleared the bar (verification, acceptance criteria, no finding that holds it back, no conflict). ${state}`;
}

/** What the Feature is told as each story is merged: which, how far the run is, and what comes next. */
export const featureStoryMergedComment = (name: string, merged: { id: number; title: string; pullRequestId: number; branch: string; done: number; total: number }) =>
  `${literalText(name)} merged story #${merged.id} ${literalText(merged.title)} into \`${merged.branch}\` (pull request ${merged.pullRequestId}): ${merged.done} of ${merged.total} ${merged.total === 1 ? 'story' : 'stories'} in the Build order merged.`;

/**
 * THE SEAM for FR-09's answer: what the Feature is told when no story is left to build, while the
 * pull request into the default branch is not built. The run waits for a person.
 */
export const allStoriesMergedComment = (name: string, branch: string, stories: readonly { id: number; title: string }[]) =>
  [
    `${literalText(name)} built every story of this Feature: each is merged into the Feature branch \`${branch}\`.`,
    '',
    ...(stories.length > 0 ? [...stories.map((story) => `- #${story.id} ${literalText(story.title)}`), ''] : []),
    "Opening the Feature's pull request into the default branch is not built yet: open it from the Feature branch by hand. The run waits for a person.",
  ].join('\n');

/** What the Feature is told when the loop finds `factory:implement` taken off it between stories (FR-08 extends this). */
export const implementPausedComment = (name: string) =>
  `${literalText(name)} started no further story: \`${TRIGGER_TAGS.implement}\` is no longer on this Feature. The stories merged so far stay in the Feature branch. Put \`${TRIGGER_TAGS.implement}\` back to carry on.`;

/** Why implement on a Feature does not start without an approved Plan, which it builds by. */
export const noApprovedPlanError = (featureId: number) =>
  `Implement on a Feature builds its stories in the order of the Feature's approved Plan, and Feature #${featureId} has none. Add \`${TRIGGER_TAGS.plan}\`, then move the Plan it writes to Approved: implement starts by itself.`;
