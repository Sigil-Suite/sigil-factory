// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { BuildInfo, FailedSteps, OpenPullRequest, OpenReviewThread } from '../orchestrator/ports.js';
import { defuseBlocks, untrustedBlock } from './blocks.js';
import type { StageKind } from './definitions.js';
import { catchUpTask } from './catch-up.js';
import { mergeTask, type MergeDone } from './merge.js';
import { dependencyTask, NO_DEPENDENCY_CHANGES, type DependencyReport } from './dependency-changes.js';
import { earlierFindingsTask, type EarlierFinding } from './earlier-findings.js';
import { changesCheckTask, FULL_REVIEW, type ReviewScope } from './review-scope.js';
import { watchedTask, type WatchedHit } from './path-checks.js';
import { planTask, type BuiltFrom } from './plan-items.js';
import { addressPipelineTask, RUN_FAILED_STEPS } from './pipeline.js';
import { threadWord } from './wording.js';

/**
 * The task given to the agent, with no I/O: the work item, a rerun's previous result and
 * feedback, and whatever each kind of stage starts from.
 */

/** How many open threads one address job takes on, and how much of each comment it reads. */
export const MAX_THREADS = 40;
export const MAX_COMMENT_CHARS = 4_000;

/**
 * The open threads as text for the agent, for the `<review_comments>` block. Reviewers'
 * words are data: the block defuses anything in them that looks like a block's tag.
 */
export function renderThreads(threads: OpenReviewThread[]): string {
  return threads
    .map((thread) => {
      const place = thread.filePath ? ` (${thread.filePath}${thread.line ? `, line ${thread.line}` : ''})` : '';
      const said = thread.comments.map((comment) => {
        const text = comment.text.length > MAX_COMMENT_CHARS ? `${comment.text.slice(0, MAX_COMMENT_CHARS)} (shortened)` : comment.text;
        return `${comment.author}: ${text}`;
      });
      return [`Thread ${thread.id}${place}`, ...said].join('\n');
    })
    .join('\n\n');
}

/** The failed pipeline run a fix job starts from, and the output of its failed steps. */
export interface FailedRun {
  build: BuildInfo;
  log: string;
}

export interface TaskParts {
  /** The work item rendered for the stage. */
  base: string;
  kind: StageKind;
  branch?: string;
  /** True when the branch already held earlier work for the item. */
  resumed: boolean;
  /** The pull request a review, fix or address job acts on. */
  pullRequest: Pick<OpenPullRequest, 'id' | 'targetBranch'> | null;
  /** The failed pipeline run a fix job starts from, when it has one. */
  failure: FailedRun | null;
  /** For a fix of a pull request in conflict: what merging the branch it targets came to. */
  merge?: MergeDone;
  /** The open review threads an address job starts from. */
  openThreads: OpenReviewThread[];
  /** For a rerun with feedback: the previous result and the comments since, as `rerunMessage` renders them. */
  rerun?: string | null;
  /** For release notes: where to look for the change. */
  notes?: NotesOrigin;
  /** For an address job: the pull request's latest run, when it failed on the commit checked out, with its failed steps (story 712). */
  failedPipeline?: { build: BuildInfo; failed: FailedSteps } | null;
  /** For a review: the watched files the pull request's change touches, with why each is watched. */
  watched?: WatchedHit[];
  /** For a review: what the pull request's change does to the repo's dependencies. */
  dependencies?: DependencyReport;
  /** For a review: the findings of earlier reviews of the pull request whose threads are still open. */
  earlierFindings?: EarlierFinding[];
  /** For a review: a full review, or a check of the changes since the last review, with that review's commit and answer (bug 739). A full review when left out. */
  reviewScope?: ReviewScope;
  /** For the catch-up job of a Feature run: the Feature branch it merges the default branch into. */
  catchUp?: string;
  /** For implement: the plan's work item it builds from, when the work item has one. */
  plan?: BuiltFrom | null;
}

/** What a release notes job is told about where the work item's change is. */
export interface NotesOrigin {
  workItemId: number;
  /** The branch checked out when no pull request is open: the Feature branch of the work item's Feature run, when it is built in one, and the repo's default branch otherwise. */
  baseBranch: string;
  /** The repo's default branch, when it is known; it differs from `baseBranch` only for a work item built on a Feature branch. */
  defaultBranch?: string | null;
  /** The last pull request the factory worked on for the item, when it has a record of one and none is open. */
  knownPullRequestId: number | null;
}

/** The branch a release notes job has checked out with no pull request open, as its task names it. */
const checkedOutBase = ({ baseBranch, defaultBranch }: Pick<NotesOrigin, 'baseBranch' | 'defaultBranch'>) =>
  defaultBranch && defaultBranch !== baseBranch
    ? `the Feature branch \`${baseBranch}\`, which the stories of this work item's Feature are built on and merged into in place of the default branch \`${defaultBranch}\`,`
    : `the default branch \`${baseBranch}\``;

/**
 * Where a release notes job finds the change. While the work item's pull request is open,
 * the change is its branch against the branch it merges into. After that the branch may be
 * gone and the work is on the default branch, so the agent is told how to look for its
 * commits there, and to say so when it cannot find them instead of guessing.
 */
export function notesChange(notes: NotesOrigin, branch: string | undefined, pullRequest: Pick<OpenPullRequest, 'id' | 'targetBranch'> | null): string {
  if (pullRequest && branch) {
    return [
      `Pull request ${pullRequest.id} for this work item is still open. It merges the branch \`${branch}\`, which is checked out here, into \`${pullRequest.targetBranch}\`.`,
      `See the change with \`git diff origin/${pullRequest.targetBranch}...HEAD\` and \`git log origin/${pullRequest.targetBranch}..HEAD\`.`,
      'The change is not merged yet: write the notes for what it does once it is.',
    ].join(' ');
  }
  const known = notes.knownPullRequestId;
  return [
    `There is no open pull request for this work item, so ${checkedOutBase(notes)} is checked out here. If the work was merged, its commits are on this branch.`,
    known === null
      ? ''
      : ` The factory last worked on this item in pull request ${known}. A completed pull request usually leaves a commit whose message begins "Merged PR ${known}": look for it with \`git log --grep="Merged PR ${known}"\`.`,
    ` Commits for this item usually name it: look for them with \`git log --grep="#${notes.workItemId}"\`, and check that a match is about this work item and not another whose number begins the same way.`,
    ' Read what the commits changed with `git show`.',
    ' If you cannot find the change, do not guess at it: write the notes from the work item alone, and say in them that the change itself could not be found.',
  ].join('');
}

/** `TaskParts` as each kind reads it: its branch names, which come from Azure DevOps, defused. */
type DefusedParts = Omit<TaskParts, 'base' | 'kind' | 'rerun'>;

/** What each kind of stage starts from beyond the work item and a rerun's feedback, as its task says it. */
const STARTS_FROM: Record<StageKind, (parts: DefusedParts) => string> = {
  read: () => '',
  write: ({ branch, resumed, plan }) => [resumed ? `\nThe branch \`${branch}\` already holds earlier work for this item. Continue from it.` : '', plan ? planTask(plan) : ''].join(''),
  review: ({ branch, pullRequest, watched, dependencies, earlierFindings, reviewScope }) =>
    pullRequest
      ? [
          `\nPull request ${pullRequest.id} merges the branch \`${branch}\`, which is checked out here, into \`${pullRequest.targetBranch}\`. See the change with \`git diff origin/${pullRequest.targetBranch}...HEAD\`.`,
          watchedTask(watched ?? []),
          dependencyTask(dependencies ?? NO_DEPENDENCY_CHANGES),
          earlierFindingsTask(earlierFindings ?? []),
          changesCheckTask(reviewScope ?? FULL_REVIEW, pullRequest.targetBranch),
        ].join('')
      : '',
  fix: ({ branch, pullRequest, failure, merge, catchUp }) =>
    catchUp !== undefined
      ? catchUpTask(merge, catchUp)
      : pullRequest && (failure || merge)
      ? [
          failure
            ? [
                '',
                defuseBlocks(`Pipeline "${failure.build.pipeline}" run ${failure.build.number} failed (${failure.build.result}) for pull request ${pullRequest.id}, which merges the branch \`${branch}\`, checked out here, into \`${pullRequest.targetBranch}\`.`),
                '',
                untrustedBlock('pipeline_output', failure.log),
                '',
                RUN_FAILED_STEPS,
              ].join('\n')
            : '',
          mergeTask(merge, pullRequest, failure !== null),
        ].join('')
      : '',
  address: ({ branch, pullRequest, openThreads, failedPipeline }) =>
    openThreads.length > 0 && pullRequest
      ? [
          '',
          `Pull request ${pullRequest.id} merges the branch \`${branch}\`, checked out here, into \`${pullRequest.targetBranch}\`. It has ${openThreads.length} open review ${threadWord(openThreads.length)}:`,
          '',
          untrustedBlock('review_comments', renderThreads(openThreads)),
          ...(failedPipeline && failedPipeline.failed.steps.length > 0 ? ['', addressPipelineTask(failedPipeline, pullRequest.id)] : []),
        ].join('\n')
      : '',
  test: ({ branch, pullRequest }) =>
    pullRequest
      ? `\nPull request ${pullRequest.id} merges the branch \`${branch}\`, which is checked out here, into \`${pullRequest.targetBranch}\`. See the change to cover with \`git diff origin/${pullRequest.targetBranch}...HEAD\`.`
      : '',
  notes: ({ branch, pullRequest, notes }) => (notes ? `\n\n${notesChange(notes, branch, pullRequest)}` : ''),
};

/**
 * The task given to the agent: the work item, then whatever this kind of stage starts
 * from. Pipeline output, pipeline results, review comments, and the names of the watched
 * files and the dependencies a review's change touches are untrusted, so each sits
 * in a block with every block's tag defused inside it (`blocks.ts`). A rerun's previous
 * result and feedback arrive already rendered that way, by `rerunMessage` in `feedback.ts`.
 */
export function taskMessage({ base, kind, rerun, pullRequest: given, notes: givenNotes, ...parts }: TaskParts): string {
  // Branch names come from Azure DevOps. They sit outside the blocks, but are defused all the same.
  const pullRequest = given && { ...given, targetBranch: defuseBlocks(given.targetBranch) };
  const notes = givenNotes && { ...givenNotes, baseBranch: defuseBlocks(givenNotes.baseBranch), ...(givenNotes.defaultBranch ? { defaultBranch: defuseBlocks(givenNotes.defaultBranch) } : {}) };
  return [base, rerun ? `\n\n${rerun}` : '', STARTS_FROM[kind]({ ...parts, pullRequest, notes })].join('');
}
