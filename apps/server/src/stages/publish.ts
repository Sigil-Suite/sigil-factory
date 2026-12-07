// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { PrOpenMode, PrReviewerMode } from '@sigil-factory/shared';
import { MAX_PULL_REQUEST_DESCRIPTION_CHARS, SHORTENED_NOTE, type WorkItemContext, type WorkItemLinkOutcome } from '../orchestrator/ports.js';
import { mergeCommitMessage, mergedSentence, type MergeDone } from './merge.js';
import { commitTrailers, type BuiltFrom } from './plan-items.js';
import { link, threadWord } from './wording.js';

/**
 * What happens once the agent of a stage that changes code has finished, with no I/O: what
 * the factory's own verification says, what is committed, whether there is anything to
 * publish, who is asked to review, and what the comment leads with.
 */

export const NO_RESULT_ERROR = 'The agent finished without writing a result.';
/**
 * Said on a published result when the repo has no verification commands. The agent's report,
 * which follows it in the same comment, often says that the tests and the build pass: that is
 * the agent's account of what it ran, and the factory ran nothing of its own to check it. The
 * note keeps the two apart, and says where the commands are set.
 */
export const NO_VERIFICATION_NOTE =
  "**Not checked by the factory:** the repo has no verification commands, so what the report says about tests or a build is the agent's own account. Set them in the repo's Commands settings.";

export const verifiedNote = (commands: string[]) => `Verification passed: ${commands.map((command) => `\`${command}\``).join(', ')}.`;

export const verificationFailedError = (failure: string, answer: string) =>
  ["The change did not pass the repo's verification, so nothing was pushed.", '', failure, '', "The agent's report:", '', answer].join('\n');

/** What a stage that changes code starts from, beyond the work item itself. */
export interface WriteOrigin {
  /** Set for a fix job: the pipeline run it is fixing. */
  failedRun?: string;
  /** Set for an address job: the pull request and how many threads were open. */
  addressing?: { pullRequestId: number; threads: number };
  /** Set for a test job: the pull request whose change it adds tests for. */
  testing?: { pullRequestId: number };
  /** Set for a fix that merged the branch the pull request targets into its branch first: what the merge came to. */
  merging?: MergeDone;
  /** Set for implement: the job, who started it, and the plan's work item it built from, for the commit's trailers. */
  implementing?: { jobId: string; triggeredBy: string; plan: BuiltFrom | null };
}

/**
 * The message of the factory's commit. `name` is what the deployment calls the factory; a
 * commit message is plain text, so it goes in as it is. A fix whose commit is the merge, with
 * the agent's resolution of its conflicts, says so; a clean merge was committed on its own.
 * Implement's ends with trailers (`commitTrailers`): the work item, the plan it built from, the
 * job, and who started it and approved the plan.
 */
export function commitMessage(workItem: { id: number; title: string }, origin: WriteOrigin, name: string): string {
  if (origin.merging?.state === 'conflicts') {
    return mergeCommitMessage(workItem, origin.merging, name, origin.failedRun);
  }
  if (origin.testing) {
    return `Add tests for: ${workItem.title}\n\nWork item #${workItem.id}. Pull request ${origin.testing.pullRequestId}. By ${name}.`;
  }
  if (origin.failedRun !== undefined) {
    return `Fix the build for: ${workItem.title}\n\nWork item #${workItem.id}. Pipeline run ${origin.failedRun} failed. Fixed by ${name}.`;
  }
  if (origin.addressing) {
    const { pullRequestId, threads } = origin.addressing;
    return `Address review comments for: ${workItem.title}\n\nWork item #${workItem.id}. Pull request ${pullRequestId}, ${threads} open ${threadWord(threads)}. By ${name}.`;
  }
  const implemented = `${workItem.title}\n\nWork item #${workItem.id}. Implemented by ${name}.`;
  return origin.implementing ? `${implemented}\n\n${commitTrailers({ workItemId: workItem.id, ...origin.implementing }).join('\n')}` : implemented;
}

/**
 * What a run that changes code amounted to once its work was committed.
 * - `answered`: a job that changed no files and may end that way. For an address job,
 *   answering every comment without touching the code is a valid outcome; so is a test
 *   job whose agent found the change already covered.
 * - `nothing`: no files changed, so there is nothing to publish. On a branch that already
 *   had work, being ahead of the default branch is not enough: this run has to have
 *   added something.
 * - `publish`: there is something to push.
 */
export function commitOutcome(committed: { commit: string; commitsAhead: number }, startCommit: string, mayChangeNothing: boolean): 'answered' | 'nothing' | 'publish' {
  if (mayChangeNothing && committed.commit === startCommit) {
    return 'answered';
  }
  return committed.commitsAhead === 0 || committed.commit === startCommit ? 'nothing' : 'publish';
}

export function nothingChangedError(fixing: boolean, answer: string): string {
  const nothing = fixing
    ? 'The agent did not change any files, so the build is not fixed. Its report:'
    : 'The agent finished without changing any files, so there is nothing to review. Its report:';
  return `${nothing}\n\n${answer}`;
}

export const publishFailedError = (reason: string) => `The agent finished, but its changes could not be published: ${reason}`;

/**
 * The reviewer setting as it applies to a pull request: as set, except that one into a Feature
 * branch (a story's or a bug's of a Feature run) takes `required` as `optional`. Azure DevOps
 * will not let the run complete a pull request a required reviewer has not approved, and the run
 * completes those itself. The Feature's own pull request into the default branch keeps the
 * setting as it is.
 */
export function reviewerModeFor(mode: PrReviewerMode, intoFeatureBranch: boolean): PrReviewerMode {
  return intoFeatureBranch && mode === 'required' ? 'optional' : mode;
}

/** The reviewer to ask for on the pull request: the work item's owner, unless the setting is off or nobody is assigned. */
export function reviewerFor(mode: PrReviewerMode, assignedTo: WorkItemContext['assignedTo']): (NonNullable<WorkItemContext['assignedTo']> & { required: boolean }) | undefined {
  return mode !== 'off' && assignedTo ? { ...assignedTo, required: mode === 'required' } : undefined;
}

/**
 * True when a pull request the factory has just created got no reviewer although one was
 * wanted: the setting is not off, and the work item is assigned to nobody. A pull request
 * that was already open is not said to lack a reviewer: the factory adds one only when it
 * creates the pull request, and people may have added their own since.
 */
export function nobodyToReview(mode: PrReviewerMode, assignedTo: WorkItemContext['assignedTo'], created: boolean): boolean {
  return created && mode !== 'off' && !assignedTo;
}

/** Said when a reviewer was wanted and the work item has no owner to ask. */
export const NO_ASSIGNEE_NOTE = ' No reviewer was added: the work item is assigned to nobody.';

/**
 * What to say about the reviewer after the pull request was opened or updated. Starts with a
 * space when there is something to say. `nobodyAssigned` is `nobodyToReview`'s answer.
 */
export function reviewerNote(result: 'added' | 'failed' | undefined, reviewer: { name: string; required: boolean } | undefined, nobodyAssigned = false): string {
  if (!reviewer) {
    return nobodyAssigned ? NO_ASSIGNEE_NOTE : '';
  }
  return result === 'added'
    ? ` ${reviewer.name} was added as ${reviewer.required ? 'a required' : 'an optional'} reviewer.`
    : result === 'failed'
      ? ` ${reviewer.name} could not be added as a reviewer; add them on the pull request.`
      : '';
}

/**
 * What the work item's comment says of the pull request's link to it: nothing when the link is
 * there, whoever made it, and what to do when it is missing and could not be added.
 */
export function workItemLinkNote(result: WorkItemLinkOutcome | undefined): string {
  return result === 'failed' ? ' Azure DevOps did not link the pull request to this work item, and the factory could not add the link: add it under Development on the work item.' : '';
}

/**
 * The description of a pull request the factory opens: the notes of what the change touches
 * first, when there are any (the watched files, `watchedNote`, then the dependencies,
 * `dependencyNote`), so that they are seen before anything else and are not cut off with a long
 * report's end; then the agent's report, the line naming the model that wrote the change
 * (`credit`, from `modelsLine`), the line saying which plan it was built from (`builtFromLine`)
 * and the footer.
 *
 * It is made to fit `MAX_PULL_REQUEST_DESCRIPTION_CHARS`: a description that would be longer
 * is cut at the end of the report, which then says so (`SHORTENED_NOTE`), and the lines naming
 * the model and the plan, and the footer, are kept whole after it. The gateway's own shortening, from the
 * end, then has nothing to cut.
 */
export function pullRequestDescription(answer: string, workItemId: number, footer: string, notes = '', credit: string | null = null, plan: string | null = null): string {
  const head = [...(notes ? [notes, '', '---', ''] : []), answer].join('\n');
  const tail = ['', ...(credit ? [credit, ''] : []), '---', ...(plan ? [plan, ''] : []), `Work item #${workItemId}. ${footer}`].join('\n');
  if (head.length + 1 + tail.length <= MAX_PULL_REQUEST_DESCRIPTION_CHARS) {
    return `${head}\n${tail}`;
  }
  const room = Math.max(0, MAX_PULL_REQUEST_DESCRIPTION_CHARS - SHORTENED_NOTE.length - 1 - tail.length);
  return `${head.slice(0, room).trimEnd()}${SHORTENED_NOTE}\n${tail}`;
}

/** The sections an implement report has after its summary, as `prompts/implement.md` asks for them. */
const AFTER_SUMMARY = ['For the reviewer', 'Changes', 'Verification'];
/** A line that heads one of them: `## Changes`, `**Changes.**` or `3. **Changes**`, in any case. */
const SECTION_HEADING = new RegExp(`^\\s*(?:\\d+[.)]\\s*)?(?:#{1,6}\\s*[*_]{0,3}|[*_]{2,3})\\s*(?:${AFTER_SUMMARY.join('|')})(?![a-z0-9])`, 'im');
/** The label the summary may open with: `## Summary`, `**Summary.**` or `1. **Summary:**`. */
const SUMMARY_LABEL = /^\s*(?:\d+[.)]\s*)?(?:#{1,6}\s*)?[*_]{0,3}\s*Summary\s*[.:]?\s*[*_]{0,3}\s*[.:]?\s*/i;

/**
 * The summary of an implement report: its text up to the first section after the summary, with
 * the summary's own label taken off. The whole report, as it is, when it has none of those
 * sections or nothing before them.
 */
export function reportSummary(answer: string): string {
  const found = SECTION_HEADING.exec(answer);
  const summary = found ? answer.slice(0, found.index).replace(SUMMARY_LABEL, '').trim() : '';
  return summary || answer;
}

/** Said under the summary on the work item, where the rest of implement's report is. */
export const REPORT_ON_PULL_REQUEST = "The full report, with the changes and the verification, is the pull request's description.";

/**
 * What a stage's comment on the work item carries of the agent's report. Implement's, once it
 * has opened the pull request with the whole report as its description, carries the summary
 * and says where the rest is, so the report is read in one place, beside the diff. Every
 * other comment carries the whole report: another stage's, implement's on a pull request that
 * was already open, whose description is kept, and one whose description had to be shortened,
 * which says that the full text is on the work item.
 */
export function reportForWorkItem(answer: string, origin: WriteOrigin, created: boolean, shortened: boolean): string {
  if (!origin.implementing || !created || shortened) {
    return answer;
  }
  const summary = reportSummary(answer);
  return summary === answer ? answer : `${summary}\n\n${REPORT_ON_PULL_REQUEST}`;
}

/**
 * The first line of the comment for a run that pushed changes. `openAs` is how the factory
 * creates a pull request here; it is said only of one this run created, because one that was
 * already open may have been published, or made a draft again, by a person since.
 */
export function publishedLead(pullRequest: { id: number; url: string; created: boolean }, branch: string, origin: WriteOrigin, reviewNote: string, openAs: PrOpenMode = 'draft'): string {
  if (origin.testing) {
    return `Pushed new tests to pull request ${link(pullRequest)}.`;
  }
  if (origin.failedRun !== undefined || origin.merging) {
    // What became of the merge comes first, then what was pushed.
    const merged = origin.merging ? `${mergedSentence(origin.merging, branch)} ` : '';
    return origin.failedRun !== undefined
      ? `${merged}Pushed a fix for pipeline run ${origin.failedRun} to pull request ${link(pullRequest)}. The pipeline has to run again to confirm it.`
      : `${merged}Pushed the merge to pull request ${link(pullRequest)}.`;
  }
  if (origin.addressing) {
    const { threads } = origin.addressing;
    // What was posted in the threads, and which were resolved, follows it: see `addressedNote`.
    return `Pushed changes for ${threads} open review ${threadWord(threads)} to pull request ${link(pullRequest)}.`;
  }
  const did = !pullRequest.created ? 'Updated pull request' : openAs === 'draft' ? 'Opened draft pull request' : 'Opened pull request';
  return `${did} ${link(pullRequest)} from the branch \`${branch}\`.${reviewNote}`;
}
