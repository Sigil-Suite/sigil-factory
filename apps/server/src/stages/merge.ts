// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Stage } from '@sigil-factory/shared';
import type { BuildInfo, MergeStatus, PullRequestState } from '../orchestrator/ports.js';
import { CONFLICT_TAG, TRIGGER_TAGS } from '../orchestrator/tags.js';
import { defuseBlocks, untrustedBlock } from './blocks.js';
import type { Finding } from './findings.js';
import { withFactorySection } from './prompt-sections.js';
import type { StagePrompt } from './prompts.js';
import { buildRefusal, fixAttemptsRefusal } from './refusals.js';
import { link } from './wording.js';

/**
 * A pull request in conflict with the branch it targets, with no I/O: when a fix merges that
 * branch in, what it does after the merge, whether the agent left conflict markers, and what
 * is said of it in the task, the commit, the comment, a failure and a review.
 *
 * Azure DevOps' merge status decides whether a fix merges at all, because a fix has to decide
 * that before anything is checked out, and because it is what the pull request shows people
 * and what the watcher tagged the work item for. What the merge then does is git's, on the
 * branches as just fetched: it is exact for the commit that is pushed, where the service's
 * status may lag behind a push by minutes.
 */

/** Text as an inline code span in Markdown, with a fence longer than any run of backticks it holds. */
export function codeSpan(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = '`'.repeat(longest + 1);
  return longest === 0 ? `${fence}${text}${fence}` : `${fence} ${text} ${fence}`;
}

/** The files a conflict is in, as a sentence: each as code, or that Azure DevOps did not list them. */
export function conflictFilesSentence(files: readonly string[] | null): string {
  if (files === null || files.length === 0) {
    return 'Azure DevOps did not list the files in conflict.';
  }
  return `The ${files.length === 1 ? 'file' : 'files'} in conflict: ${files.map(codeSpan).join(', ')}.`;
}

/** What a fix job does with the pull request it was started for. */
export type FixStart =
  /** It stops before anything is checked out, for this reason. */
  | { action: 'refuse'; error: string }
  /** It runs: on the failed pipeline run when `failedRun`, and merging the target branch in first when `merge`. */
  | { action: 'run'; failedRun: boolean; merge: boolean };

/**
 * Whether a fix job runs, and on what. It stops once the limit of attempts is reached, as it
 * always has. Otherwise a failed pipeline run is a reason to run, and so is a pull request that
 * Azure DevOps reports in conflict (`conflicted`), and a latest run that built the merge with an
 * earlier head of the target branch (`outdated`, bug 754), which would otherwise give a reason
 * not to run that no longer holds. With none of them, it stops for the reason the latest run
 * gives (`buildRefusal`), as it did before it merged anything. A failed run is fixed as it
 * always was, without the target branch merged in unless the pull request conflicts.
 */
export function decideFixStart(input: { earlierAttempts: number; limit: number; build: BuildInfo | null; conflicted: boolean; outdated?: boolean; pullRequestId: number; branch: string }): FixStart {
  const tooMany = fixAttemptsRefusal(input.earlierAttempts, input.limit, input.pullRequestId);
  if (tooMany) {
    return { action: 'refuse', error: tooMany };
  }
  const refusal = buildRefusal(input.build, input.pullRequestId, input.branch);
  const outdated = refusal !== null && input.outdated === true;
  if (refusal !== null && !input.conflicted && !outdated) {
    return { action: 'refuse', error: refusal };
  }
  return { action: 'run', failedRun: refusal === null, merge: input.conflicted || outdated };
}

/** What `outdatedBuild` reads of a pull request's merge, as `getState` gives it. */
export type MergeSeen = Pick<PullRequestState, 'mergeStatus' | 'targetCommit' | 'mergeCommit'>;

/** True once Azure DevOps has worked a merge out: neither still at it (`queued`) nor saying nothing (`notSet`). */
export const mergeWorkedOut = (status: MergeStatus) => status !== 'queued' && status !== 'notSet';

/**
 * Whether the latest pipeline run of a pull request built its merge with an earlier head of the
 * target branch than the one the merge has now (bug 754). `before` is the merge Azure DevOps had
 * worked out when the fix started, and `after` the one it worked out once asked to again.
 *
 * Only a run of the pull request's merge ref is judged, once the merge succeeds: a run of the
 * branch itself merged nothing, and a conflict is a reason to merge of its own. The run built
 * the current merge when it built the merge Azure DevOps had (its commit is that merge commit:
 * seen live, a run's `sourceVersion` is the pull request's `lastMergeCommit`) and the target
 * branch had not moved by the time the merge was worked out again. A run of any other merge
 * commit is outdated: Azure DevOps has worked the merge out since it was queued.
 */
export function outdatedBuild(build: BuildInfo | null, pullRequestId: number, before: MergeSeen, after: MergeSeen): boolean {
  if (!build || build.ref !== `refs/pull/${pullRequestId}/merge` || !build.commit || after.mergeStatus !== 'succeeded' || !after.targetCommit) {
    return false;
  }
  if (build.commit === after.mergeCommit) {
    return false;
  }
  return build.commit !== before.mergeCommit || before.targetCommit !== after.targetCommit;
}

/** What git's merge of the target branch came to, as `WorkspaceManager.mergeTarget` gives it. */
export type MergeOutcome = 'up-to-date' | 'clean' | 'conflicts';

/**
 * What a fix does once the target branch is merged in:
 * - `agent`: the agent runs, on the conflicts or on the failed run, or both;
 * - `push`: a clean merge and no failed run: the factory verifies the merge and pushes it, and
 *   no agent is run;
 * - `nothing`: the branch already holds the target branch and there is no failed run.
 */
export function afterMerge(outcome: MergeOutcome, failedRun: boolean): 'agent' | 'push' | 'nothing' {
  if (outcome === 'conflicts' || failedRun) {
    return 'agent';
  }
  return outcome === 'clean' ? 'push' : 'nothing';
}

/** What a fix that merged the target branch tells the agent, the commit and the comment of the merge. */
export interface MergeDone {
  state: MergeOutcome;
  /** The branch the pull request targets, which was merged in. */
  targetBranch: string;
  /** The files git stopped on, with its markers in them; empty unless `state` is `conflicts`. */
  files: string[];
  /** The merge commit, for a clean merge the factory committed before the agent ran: the agent's own change is measured from it. */
  commit?: string;
  /**
   * The number of the pipeline run that built the pull request with an earlier head of the
   * target branch, when that, and not a conflict, is why the target branch was merged in (bug 754).
   */
  outdatedRun?: string;
}

/** A conflict marker git writes, at the start of a line: `<<<<<<<`, `=======`, `>>>>>>>`, and the `|||||||` of a three-way style. */
const MARKER = /^(?:<{7}|>{7}|\|{7})(?: |$)|^={7}$/;

const linesOf = (text: string) => text.split(/\r?\n/);

/**
 * The lines of a resolved file, numbered from 1, that are conflict markers git left: lines
 * that look like a marker and are in neither side's version of the file (`sides`, null for a
 * side that does not have it). A line of seven `=` that one side already had, such as the
 * underline of a Markdown heading, is the file's own and is not counted.
 */
export function leftoverMarkers(text: string, sides: readonly (string | null)[]): number[] {
  const own = new Set(sides.flatMap((side) => (side === null ? [] : linesOf(side).filter((line) => MARKER.test(line)))));
  return linesOf(text).flatMap((line, index) => (MARKER.test(line) && !own.has(line) ? [index + 1] : []));
}

/** A file the agent left conflict markers in, with their lines. */
export interface MarkersLeft {
  path: string;
  lines: number[];
}

const lineList = (lines: number[]) => `${lines.length === 1 ? 'line' : 'lines'} ${lines.join(', ')}`;

/** Why a fix pushed nothing: the agent's resolution still holds conflict markers. */
export const markersLeftError = (left: MarkersLeft[], answer: string) =>
  [
    `The agent did not resolve every conflict: conflict markers are still in ${left.map((file) => `${codeSpan(file.path)} (${lineList(file.lines)})`).join(', ')}, so nothing was committed or pushed.`,
    '',
    "The agent's report:",
    '',
    answer,
  ].join('\n');

/** Why a fix pushed nothing: git still holds paths of the merge as unmerged once the agent's work is staged. */
export const unmergedError = (paths: string[], answer: string) =>
  [`Git still holds ${paths.map(codeSpan).join(', ')} as unmerged once the agent's work is staged, so nothing was committed or pushed.`, '', "The agent's report:", '', answer].join('\n');

/** Why a fix stopped: git could not merge the target branch into the branch, for a reason other than conflicts. */
export const mergeFailedError = (targetBranch: string, branch: string, reason: string) =>
  `${codeSpan(targetBranch)} could not be merged into the branch ${codeSpan(branch)}, so nothing was changed: ${reason}`;

/** The sentence a fix's comment gives the merge: what was merged into the branch, and how. */
export function mergedSentence(merge: MergeDone, branch: string): string {
  const target = codeSpan(merge.targetBranch);
  if (merge.state === 'up-to-date') {
    return `The branch ${codeSpan(branch)} already held ${target}, so nothing was merged.`;
  }
  if (merge.state === 'clean') {
    return `Merged ${target} into the branch ${codeSpan(branch)}, with no conflicts.`;
  }
  return `Merged ${target} into the branch ${codeSpan(branch)}, resolving the conflicts in ${merge.files.map(codeSpan).join(', ')}: the agent's account of each is below.`;
}

/** The comment of a fix that merged the target branch in cleanly and had nothing else to fix: no agent was run. */
export const mergePushedLead = (pullRequest: { id: number; url: string }, merge: MergeDone, branch: string, verified: string) =>
  `${outdatedSentence(merge)}${mergedSentence(merge, branch)} Pushed the merge to pull request ${link(pullRequest)}${merge.outdatedRun === undefined ? '' : ', so that its pipeline builds it with the current one'}. Nothing else needed fixing, so no agent was run. ${verified}`;

/** The comment of a fix that found the branch already holding the target branch and had no failed run to fix. */
export const alreadyMergedLead = (pullRequest: { id: number; url: string }, merge: MergeDone, branch: string) =>
  merge.outdatedRun === undefined
    ? `${mergedSentence(merge, branch)} Pull request ${link(pullRequest)} had no failed pipeline run to fix either, so nothing was pushed and no agent was run. Azure DevOps may not have worked out the merge again since the branch last changed; the \`${CONFLICT_TAG}\` tag is taken off.`
    : `${outdatedSentence(merge)}${mergedSentence(merge, branch)} Pull request ${link(pullRequest)} had no failed pipeline run to fix either, so nothing was pushed and no agent was run: its next pipeline run builds it with the current \`${merge.targetBranch}\`.`;

/** What a fix that merged the target branch in for an outdated pipeline run says of that run first; nothing otherwise. */
const outdatedSentence = (merge: MergeDone) =>
  merge.outdatedRun === undefined ? '' : `Pipeline run ${merge.outdatedRun} built the pull request with an earlier ${codeSpan(merge.targetBranch)}, which has moved on since. `;

/** How a merge commit message says what the merge came to. */
const mergedWith = (merge: MergeDone) => (merge.files.length === 0 ? 'with no conflicts' : `with the conflicts in ${merge.files.length} ${merge.files.length === 1 ? 'file' : 'files'} resolved`);

/**
 * The message of a fix's merge commit: one the factory makes before the agent fixes a failed
 * run on top of it, or pushes alone, or that holds the agent's resolution of the conflicts.
 * With `failedRun`, the commit holds the fix of that run too.
 */
export function mergeCommitMessage(workItem: { id: number; title: string }, merge: MergeDone, name: string, failedRun?: string): string {
  const target = merge.targetBranch;
  if (failedRun !== undefined) {
    return `Fix the build and merge ${target} for: ${workItem.title}\n\nWork item #${workItem.id}. Pipeline run ${failedRun} failed, and the branch conflicted with ${target}: merged it ${mergedWith(merge)}. Fixed by ${name}.`;
  }
  if (merge.outdatedRun !== undefined) {
    return `Merge ${target} for: ${workItem.title}\n\nWork item #${workItem.id}. Pipeline run ${merge.outdatedRun} built the pull request with an earlier ${target}: merged the current one ${mergedWith(merge)}. By ${name}.`;
  }
  return `Merge ${target} for: ${workItem.title}\n\nWork item #${workItem.id}. The branch conflicted with ${target}: merged it ${mergedWith(merge)}. By ${name}.`;
}

/** Why a fix pushed nothing: the merge, which had no conflicts and needed no agent, did not pass the repo's verification. */
export const mergeVerificationFailedError = (targetBranch: string, failure: string) =>
  [
    `The merge of ${codeSpan(targetBranch)} into the branch had no conflicts, but it did not pass the repo's verification, so nothing was pushed and no agent was run.`,
    '',
    failure,
    '',
    'The two branches do not work together as they are: a person needs to look at what each changed.',
  ].join('\n');

/**
 * What a fix's task says of the merge, for the agent: nothing for a branch that already held the
 * target branch; for a clean merge, that it is committed and the failed run is to be fixed on
 * top; for conflicts, the files git stopped on, in a block of their own, since their names come
 * from the repo, and that the setup commands have not been run.
 */
export function mergeTask(merge: MergeDone | undefined, pullRequest: { id: number; targetBranch: string }, failedRun: boolean): string {
  if (!merge || merge.state === 'up-to-date') {
    return '';
  }
  const target = `\`${defuseBlocks(merge.targetBranch)}\``;
  if (merge.state === 'clean') {
    return `\n\nPull request ${pullRequest.id} conflicted with ${target} in Azure DevOps. The factory has merged \`origin/${defuseBlocks(merge.targetBranch)}\` into the branch checked out here, with no conflicts, and committed the merge: fix the failed run on top of it.`;
  }
  return [
    '',
    '',
    `Pull request ${pullRequest.id} conflicts with ${target}. The factory has started merging \`origin/${defuseBlocks(merge.targetBranch)}\` into the branch checked out here, and git stopped on conflicts in these files, which hold its conflict markers:`,
    '',
    untrustedBlock('conflicted_files', merge.files.join('\n')),
    '',
    failedRun
      ? "Resolve the conflicts first, then fix the failed run. The repo's setup commands have not been run, because they may need a file in conflict: run them yourself once the conflicts are resolved, if you need them."
      : "There is no failed pipeline run to fix: resolve the conflicts and change nothing else. The repo's setup commands have not been run, because they may need a file in conflict: run them yourself once the conflicts are resolved, if you need them.",
  ].join('\n');
}

/** The stages given the factory's instructions for resolving conflicts, when there are conflicts. */
export const asksForFixConflicts = (stage: Stage) => stage === 'fix';

/**
 * Adds the factory's instructions for resolving conflicts, `text`, to the fix stage's prompt,
 * when its merge stopped on conflicts (`on`). They come after the stage's own and before the
 * guidance. The version gains `+conflicts-` and a hash of the text, so a job's record shows it
 * was given them.
 */
export function withFixConflicts(prompt: StagePrompt, on: boolean, text: string | null): StagePrompt {
  return on ? withFactorySection(prompt, 'conflicts', text) : prompt;
}

/**
 * The finding a review adds when Azure DevOps reports the pull request in conflict with the
 * branch it targets: high severity, since the pull request cannot be completed as it is, with
 * the files when known and how to have it resolved. The review itself changes nothing.
 */
export const conflictFinding = (targetBranch: string, files: readonly string[] | null): Finding => ({
  severity: 'high',
  comment: `This pull request conflicts with ${codeSpan(targetBranch)}, so it cannot be completed as it is. ${conflictFilesSentence(files)} Add the \`${TRIGGER_TAGS.fix}\` tag to have the factory merge ${codeSpan(targetBranch)} into the branch and resolve the conflicts, or resolve them by hand.`,
});
