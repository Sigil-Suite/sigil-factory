// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { atOrAbove, findingsFrom, type ReviewSeverity } from '@sigil-factory/shared';
import { literalText } from '../stages/feedback.js';
import { leftForPersonSaid } from './feature-implement.js';
import { problemList } from './feature-plan.js';
import { listed, PROPOSAL_SKIP_REASONS, type ProposalSkip } from './feature-refine.js';
import { featureTags, type FeaturePhase, type FeatureRunState } from './feature-runs.js';
import { AUTO_TAG, hasTag, TRIGGER_TAGS } from './tags.js';
import { tagsOnCancel } from './transitions.js';

/**
 * What `factory:auto` on a Feature decides, with no I/O. As on a story, `factory:auto` starts
 * nothing by itself: a phase tag starts the run, and auto carries it on from one phase to the
 * next by putting the next phase's tag on the Feature, which intake takes as it takes a tag a
 * person adds (so `allow-factory-auto` and who may start jobs are checked again for each). Refine
 * is followed by plan, which first writes refine's proposals to the stories; the Plan waits for
 * approval while plan approval is on for the repo, and with it off implement starts from the Plan
 * as written. Implement is followed by the pull request into the default branch with or without
 * auto. A person completes that pull request, always.
 */

/** The phase `factory:auto` starts once `phase` ends with the run waiting for a person, or null when the run waits. `planApproval` is the repo's setting (`plan-approval-override`). */
export function featureAutoNext(phase: FeaturePhase, input: { auto: boolean; planApproval: boolean }): FeaturePhase | null {
  if (!input.auto) {
    return null;
  }
  switch (phase) {
    case 'refine':
      return 'plan';
    case 'plan':
      return input.planApproval ? null : 'implement';
    // Implement opens the pull request into the default branch once every story is merged, with or without auto. The phases on
    // that pull request are followed by a person's completing it, or by a fix or an address round (`afterFeatureReview`).
    case 'implement':
    case 'review':
    case 'address':
    case 'fix':
    case 'release-notes':
      return null;
  }
}

/**
 * The Feature's tags once a phase of its run has ended in `state`: as `featureTags` says, except
 * that a phase that ends waiting for a person on a Feature tagged `factory:auto` is followed by the
 * next phase's tag in place of `factory:awaiting-review` (`featureAutoNext`). The tags are read
 * just before they are written, so a `factory:auto` taken off meanwhile stops the chain.
 */
export function featureTagsAfter(tags: string[], phase: FeaturePhase, state: FeatureRunState, input: { planApproval: boolean }): string[] {
  const next = state === 'waiting' ? featureAutoNext(phase, { auto: hasTag(tags, AUTO_TAG), planApproval: input.planApproval }) : null;
  if (next === null) {
    return featureTags(tags, phase, state);
  }
  const cleared = tagsOnCancel(tags);
  return hasTag(cleared, TRIGGER_TAGS[next]) ? cleared : [...cleared, TRIGGER_TAGS[next]];
}

/**
 * Whether a `factory:implement` tag on a Feature builds from its Plan as it is written, approved by
 * nobody: the Feature carries `factory:auto`, plan approval is off for the repo, and the run waits
 * at the end of its plan. As on a story, whoever added the tag is held to who may start jobs, and
 * `allow-factory-auto` to the repo's setting. Otherwise implement builds only from an approved Plan.
 */
export function takesWrittenPlan(input: { phase: FeaturePhase; auto: boolean; planApproval: boolean; run: { phase: string; state: string } | undefined }): boolean {
  return input.phase === 'implement' && input.auto && !input.planApproval && input.run?.phase === 'plan' && input.run.state === 'waiting';
}

/** The comment on a Feature whose `factory:implement` would build from its Plan as written, and whose Build order cannot be read. The tag is taken off. */
export function writtenPlanUnreadableComment(name: string, plan: { id: number; type: string }, problems: readonly string[], tag: string): string {
  return [
    `${literalText(name)} did not start **implement**: the Build order in ${plan.type} #${plan.id} cannot be read.`,
    '',
    problemList(problems),
    '',
    `Plan approval is off for this repo and this Feature carries \`factory:auto\`, so implement builds from the Plan as it is written. Correct the Plan's Description, then add the \`${tag}\` tag to this Feature again. The format is in "The Plan's fixed part" in docs/using-the-factory.md.`,
  ].join('\n');
}

/** The heading the factory adds to a Feature's Plan under `factory:auto`. The Plan's parser does not read it (`readBuildOrder`). */
export const REFINE_CHANGED_HEADING = 'What refine changed';

/** What refine changed of a Feature's stories, for the Plan written after it without anyone looking (`refineChangedSection`). */
export interface RefineChanged {
  /** What the Feature's own refine job said of the breakdown, as posted on the Feature; null when it is not on record. */
  findings: string | null;
  /** The stories whose proposal was written to them, by ID. */
  applied: number[];
  /** The stories whose proposal was left, each with why. */
  skipped: { id: number; reason: ProposalSkip }[];
  /** The query that lists the stories in `applied` (`workItemsQueryUrl`); null when none was written. */
  query: { url: string; exact: boolean } | null;
}

/**
 * The body of a stage's comment (`stageComment`): its heading line and the footer under its last
 * rule taken off. Null for no comment, or one with nothing left.
 */
export function commentBody(comment: string | null): string | null {
  if (comment === null) {
    return null;
  }
  const end = comment.lastIndexOf('\n\n---\n');
  const body = (end === -1 ? comment : comment.slice(0, end)).replace(/^## [^\n]*(?:\n|$)/, '').trim();
  return body.length > 0 ? body : null;
}

/** Text as a Markdown quote, each line of it: no heading, numbered line or code fence in it can be read as the Plan's own. */
const quoted = (text: string) =>
  text
    .split('\n')
    .map((line) => (line.trim().length === 0 ? '>' : `> ${line}`))
    .join('\n');

/**
 * The section the factory adds at the end of a Feature's Plan when plan followed refine by
 * `factory:auto`: which stories had refine's proposals written to them without anyone looking,
 * with a link that lists them, the ones left as they were, how to disagree, and the breakdown
 * findings, quoted so that nothing in them is read as the Plan's fixed part.
 */
export function refineChangedSection(changed: RefineChanged): string {
  const { applied, skipped, query } = changed;
  const lines = [`## ${REFINE_CHANGED_HEADING}`, ''];
  if (applied.length > 0) {
    const link = query === null ? '' : query.exact ? ` [List the changed stories](${query.url}).` : ` [List this Feature's stories](${query.url}): there are too many changed stories for a link that lists only them.`;
    lines.push(
      `This Feature carries \`factory:auto\`, so refine's proposals were written to ${applied.length} ${applied.length === 1 ? 'story' : 'stories'} without waiting for anyone: ${listed(applied)}.${link}`,
    );
  } else {
    lines.push("This Feature carries `factory:auto`, and refine's proposals were written to no story.");
  }
  for (const reason of Object.keys(PROPOSAL_SKIP_REASONS) as ProposalSkip[]) {
    const ids = skipped.filter((each) => each.reason === reason).map((each) => each.id);
    if (ids.length > 0) {
      lines.push('', `Left as ${ids.length === 1 ? 'it is' : 'they are'}, because ${PROPOSAL_SKIP_REASONS[reason][ids.length === 1 ? 0 : 1]}: ${listed(ids)}.`);
    }
  }
  if (applied.length > 0) {
    lines.push('', 'To undo a change, edit the story, then send this Plan back: comment on it with what to change and add `factory:plan` to the Feature again.');
  }
  const findings = changed.findings?.trim() ?? '';
  if (findings.length > 0) {
    lines.push('', 'What refine found in how the Feature is broken down, as it said on the Feature:', '', quoted(findings));
  }
  return lines.join('\n');
}

/** A Feature's Plan with the section on what refine changed at its end; as it was without one. */
export function withRefineChanged(plan: string, section: string | null | undefined): string {
  return section ? `${plan.trimEnd()}\n\n${section}` : plan;
}

/**
 * What the review of the whole Feature reported, as `factory:auto` acts on it: its findings (null when they could not be read), what the pipeline
 * made of the change, and the lowest severity it posted from (`reviewPostSeverity`; High when left out).
 */
export interface FeatureReviewReport {
  findings: readonly { severity: ReviewSeverity }[] | null;
  pipeline?: 'failed' | 'passed' | 'unknown';
  postFrom?: ReviewSeverity;
}

/** The lowest severity of finding that sends the Feature's pull request back for an address round: what the review posted from. */
export const reviewBar = (review: Pick<FeatureReviewReport, 'postFrom'> | undefined): ReviewSeverity => review?.postFrom ?? 'high';

/** What follows a job of the Feature's own on its pull request into the default branch, under `factory:auto`. */
export type AfterFeatureJob =
  /** Nothing: the run waits for a person, who completes the pull request or asks for more. */
  | { action: 'wait' }
  /** Another job on the pull request: a review after a fix or an address; a fix or an address round after a review (`round`). */
  | { action: 'queue'; stage: 'review' | 'fix' | 'address'; round: boolean }
  /** The rounds ran out with a problem left, or an address changed no file (`left`): the run stops, and the Feature's owner is told. */
  | { action: 'stop'; problem: 'failed-run' | 'findings' | 'left'; rounds: number };

/**
 * What `factory:auto` does once a job of the Feature on its pull request into the default branch
 * has succeeded (`phase`, `auto`: the Feature carries `factory:auto` and the repo allows it). A fix
 * or an address is followed by a review of the whole Feature again, except an address that changed
 * no file (`addressUnchanged`), which stops the run at once: it left the findings for a person. After a review, a failed
 * pipeline run starts fix, and else a finding at or above the severity the review posted from
 * (`reviewPostSeverity`, `reviewBar`) starts address, each as one round while
 * the run has started fewer than `allowedRounds` (the setting `fixAndAddressRounds`); with the
 * rounds used up and a problem left, the run stops. A review with nothing to fix, or whose findings
 * could not be read, leaves the pull request to a person. Release notes, and every job without
 * `factory:auto`, are followed by nothing. A person completes the pull request, always.
 */
export function afterFeatureJob(input: { phase: FeaturePhase; auto: boolean; review?: FeatureReviewReport; addressUnchanged?: boolean; rounds: number; allowedRounds: number }): AfterFeatureJob {
  if (!input.auto) {
    return { action: 'wait' };
  }
  // An address that pushed nothing left the review's findings for a person: reviewing the same commit again would find the same.
  if (input.phase === 'address' && input.addressUnchanged === true) {
    return { action: 'stop', problem: 'left', rounds: input.rounds };
  }
  if (input.phase === 'fix' || input.phase === 'address') {
    return { action: 'queue', stage: 'review', round: false };
  }
  if (input.phase !== 'review' || !input.review) {
    return { action: 'wait' };
  }
  const failed = input.review.pipeline === 'failed';
  const from = reviewBar(input.review);
  const found = (input.review.findings ?? []).some((finding) => atOrAbove(finding.severity, from));
  if (!failed && !found) {
    return { action: 'wait' };
  }
  if (input.rounds >= input.allowedRounds) {
    return { action: 'stop', problem: failed ? 'failed-run' : 'findings', rounds: input.rounds };
  }
  return { action: 'queue', stage: failed ? 'fix' : 'address', round: true };
}

const roundsWord = (count: number) => (count === 1 ? 'round' : 'rounds');

/** What is left once the rounds ran out on findings, in a line: said on the Feature and in the notice to its owner. */
export const roundsOutFindings = (from: ReviewSeverity) => `the review of the whole Feature still leaves ${findingsFrom(2, from)} open`;

/** What the Feature is told when `factory:auto` starts a fix or an address round on its pull request by itself. */
export function autoRoundComment(name: string, input: { stage: 'fix' | 'address'; round: number; allowedRounds: number; pullRequestId: number; from?: ReviewSeverity }): string {
  const why = input.stage === 'fix' ? "the pipeline run of the Feature's pull request failed" : `the review of the whole Feature left ${findingsFrom(2, input.from ?? 'high')} open`;
  return `${literalText(name)} started **${input.stage}** on pull request ${input.pullRequestId} by itself, because ${why} and this Feature carries \`factory:auto\`: round ${input.round} of ${input.allowedRounds}. The Feature is reviewed again once it is done. Completing the pull request is left to a person.`;
}

/** What the Feature is told when `factory:auto` stops because the address job on its pull request changed no file: what it left for a person, and what a person can do. */
export function addressLeftComment(name: string, input: { pullRequestId: number; pullRequestUrl: string; left: readonly { threadId: number; text: string }[] }): string {
  return [
    `${literalText(name)} stopped the run of this Feature: on pull request ${input.pullRequestId}, the address job changed no file and left the review's findings for a person. A review of the same commit would find the same, so no further review or address round was run.`,
    '',
    leftForPersonSaid(input),
    '',
    'Deal with it, or push a change to the Feature branch, then add `factory:review` or `factory:address` to this Feature to have the factory go on. Completing the pull request is left to a person.',
  ].join('\n');
}

/** What the Feature is told when the fix and address rounds ran out with a problem left on its pull request: the run stops, and what a person can do. */
export function roundsOutComment(name: string, input: { problem: 'failed-run' | 'findings'; rounds: number; pullRequestId: number; from?: ReviewSeverity }): string {
  const left = input.problem === 'failed-run' ? 'its pipeline run still fails' : roundsOutFindings(input.from ?? 'high');
  const used = input.rounds === 0 ? 'The fix and address rounds are set to 0 for this repo, so none was started' : `${input.rounds} fix and address ${roundsWord(input.rounds)} did not settle it`;
  return [
    `${literalText(name)} stopped the run of this Feature: on pull request ${input.pullRequestId}, ${left}. ${used}.`,
    '',
    'Look at the pull request. Add `factory:fix` or `factory:address` to this Feature to have the factory try again, or push a change to the Feature branch yourself. Completing the pull request is left to a person.',
  ].join('\n');
}
