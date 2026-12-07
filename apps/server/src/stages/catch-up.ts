// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { defuseBlocks, untrustedBlock } from './blocks.js';
import { codeSpan, type MergeDone } from './merge.js';

/**
 * What a catch-up job of a Feature run says (`orchestrator/feature-catch-up.ts`): a fix with no
 * pull request, which merges the default branch into the Feature branch between two stories.
 * The task for the agent when the merge stopped on conflicts, the merge commit's message, and the
 * lead of the comment the run posts on the Feature.
 */

/** Why the Feature branch is merged at all, said in the comment and the task. */
const WHY = 'so that the stories still to build start from what was merged into it since the Feature branch was made';

/** What a catch-up job's merge did, as the comment on the Feature says it. */
function caughtUpSentence(merge: MergeDone, branch: string): string {
  const target = codeSpan(merge.targetBranch);
  if (merge.state === 'up-to-date') {
    return `The Feature branch ${codeSpan(branch)} already held ${target}, so nothing was merged.`;
  }
  if (merge.state === 'clean') {
    return `Merged ${target} into the Feature branch ${codeSpan(branch)}, with no conflicts, ${WHY}.`;
  }
  return `Merged ${target} into the Feature branch ${codeSpan(branch)}, ${WHY}, resolving the conflicts in ${merge.files.map(codeSpan).join(', ')}: the agent's account of each is below.`;
}

/** The comment of a catch-up whose merge was clean: verified and pushed, no agent run. */
export const catchUpPushedLead = (merge: MergeDone, branch: string, verified: string) => `${caughtUpSentence(merge, branch)} Pushed the merge to the Feature branch; no agent was run. ${verified}`;

/** The comment of a catch-up that found the Feature branch already holding the default branch. */
export const catchUpNothingLead = (merge: MergeDone, branch: string) => `${caughtUpSentence(merge, branch)} Nothing was pushed and no agent was run.`;

/** The comment of a catch-up whose conflicts the agent resolved: verified and pushed. */
export const catchUpResolvedLead = (merge: MergeDone, branch: string, verified: string) => `${caughtUpSentence(merge, branch)} Pushed the merge to the Feature branch. ${verified}`;

/** The message of a catch-up's merge commit. */
export function catchUpCommitMessage(feature: { id: number; title: string }, merge: MergeDone, name: string): string {
  const resolved = merge.files.length === 0 ? 'with no conflicts' : `with the conflicts in ${merge.files.length} ${merge.files.length === 1 ? 'file' : 'files'} resolved`;
  return `Merge ${merge.targetBranch} into the Feature branch of: ${feature.title}\n\nFeature #${feature.id}. Brought the Feature branch up to date with ${merge.targetBranch} between two stories, ${resolved}. By ${name}.`;
}

/**
 * What a catch-up's task says of its merge, for the agent: run only when git stopped on
 * conflicts. The files are in a block of their own, since their names come from the repo.
 */
export function catchUpTask(merge: MergeDone | undefined, branch: string): string {
  if (!merge || merge.state !== 'conflicts') {
    return '';
  }
  const target = defuseBlocks(merge.targetBranch);
  return [
    '',
    '',
    `The branch checked out here, \`${defuseBlocks(branch)}\`, is the Feature branch the stories of this Feature are built on, and \`${target}\` has moved on since it was made. The factory is merging \`origin/${target}\` into it, ${WHY}, and git stopped on conflicts in these files, which hold its conflict markers:`,
    '',
    untrustedBlock('conflicted_files', merge.files.join('\n')),
    '',
    "Resolve the conflicts so that both sides' changes are kept and work together, and change nothing else. The repo's setup commands have not been run, because they may need a file in conflict: run them yourself once the conflicts are resolved, if you need them.",
  ].join('\n');
}
