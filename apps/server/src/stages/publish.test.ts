// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { addressReply, answeredWithoutChangesLead } from './address.js';
import {
  commitMessage,
  commitOutcome,
  NO_ASSIGNEE_NOTE,
  NO_VERIFICATION_NOTE,
  nobodyToReview,
  nothingChangedError,
  publishedLead,
  publishFailedError,
  REPORT_ON_PULL_REQUEST,
  reportForWorkItem,
  reportSummary,
  reviewerFor,
  reviewerModeFor,
  reviewerNote,
  verificationFailedError,
  verifiedNote,
  workItemLinkNote,
} from './publish.js';
import { alreadyCoveredLead, parseTestReport, testsReply } from './test-report.js';

const PR = { id: 7, url: 'https://dev.azure.com/example/_git/repo/pullrequest/7', targetBranch: 'main' };
const BRANCH = 'factory/wi-42';
const ITEM = { id: 42, title: 'Add export' };

describe('after the agent has finished', () => {
  it('reports what verification ran, or why it failed', () => {
    expect(verifiedNote(['npm run lint', 'npm test'])).toBe('Verification passed: `npm run lint`, `npm test`.');
    // With no commands the note keeps two things apart: what the agent says it ran, and that the factory ran nothing.
    expect(NO_VERIFICATION_NOTE).toBe(
      "**Not checked by the factory:** the repo has no verification commands, so what the report says about tests or a build is the agent's own account. Set them in the repo's Commands settings.",
    );
    expect(verificationFailedError('`npm test` exited with 1', 'I changed list.ts.')).toBe(
      "The change did not pass the repo's verification, so nothing was pushed.\n\n`npm test` exited with 1\n\nThe agent's report:\n\nI changed list.ts.",
    );
  });

  it('writes a commit message for each kind of change', () => {
    expect(commitMessage(ITEM, {}, 'Sigil Factory')).toBe('Add export\n\nWork item #42. Implemented by Sigil Factory.');
    expect(commitMessage(ITEM, { failedRun: '20261123.4' }, 'Sigil Factory')).toBe('Fix the build for: Add export\n\nWork item #42. Pipeline run 20261123.4 failed. Fixed by Sigil Factory.');
    expect(commitMessage(ITEM, { addressing: { pullRequestId: 7, threads: 2 } }, 'Sigil Factory')).toBe(
      'Address review comments for: Add export\n\nWork item #42. Pull request 7, 2 open threads. By Sigil Factory.',
    );
    expect(commitMessage(ITEM, { addressing: { pullRequestId: 7, threads: 1 } }, 'Sigil Factory')).toContain('1 open thread.');
    expect(commitMessage(ITEM, { testing: { pullRequestId: 7 } }, 'Sigil Factory')).toBe('Add tests for: Add export\n\nWork item #42. Pull request 7. By Sigil Factory.');
  });

  it('publishes only when this run added a commit', () => {
    expect(commitOutcome({ commit: 'new', commitsAhead: 1 }, 'old', false)).toBe('publish');
    expect(commitOutcome({ commit: 'new', commitsAhead: 3 }, 'old', true)).toBe('publish');
    // Nothing ahead of the default branch.
    expect(commitOutcome({ commit: 'old', commitsAhead: 0 }, 'old', false)).toBe('nothing');
    expect(commitOutcome({ commit: 'new', commitsAhead: 0 }, 'old', false)).toBe('nothing');
    // A resumed branch is ahead already; the run still has to have added something.
    expect(commitOutcome({ commit: 'old', commitsAhead: 2 }, 'old', false)).toBe('nothing');
  });

  it('counts an address job that changed no files as an answer', () => {
    expect(commitOutcome({ commit: 'old', commitsAhead: 2 }, 'old', true)).toBe('answered');
    expect(commitOutcome({ commit: 'old', commitsAhead: 0 }, 'old', true)).toBe('answered');
  });

  it('counts a test job that found the change covered and changed no files as done', () => {
    expect(commitOutcome({ commit: 'old', commitsAhead: 2 }, 'old', parseTestReport('Fine.\n\n```outcome\ncovered\n```').outcome === 'covered')).toBe('answered');
    // Without that word, a test job that changed nothing has nothing to publish.
    expect(commitOutcome({ commit: 'old', commitsAhead: 2 }, 'old', parseTestReport('Done.').outcome === 'covered')).toBe('nothing');
    // Saying "covered" does not stop tests that were added from being published.
    expect(commitOutcome({ commit: 'new', commitsAhead: 3 }, 'old', true)).toBe('publish');
  });

  it('says a run changed nothing, with the agent report', () => {
    expect(nothingChangedError(false, 'Report.')).toBe('The agent finished without changing any files, so there is nothing to review. Its report:\n\nReport.');
    expect(nothingChangedError(true, 'Report.')).toBe('The agent did not change any files, so the build is not fixed. Its report:\n\nReport.');
    expect(publishFailedError('remote rejected')).toBe('The agent finished, but its changes could not be published: remote rejected');
  });

  it('leads the comment with what was pushed', () => {
    const created = { id: 7, url: PR.url, created: true };
    expect(publishedLead(created, BRANCH, {}, '')).toBe(`Opened draft pull request [!7](${PR.url}) from the branch \`factory/wi-42\`.`);
    expect(publishedLead({ ...created, created: false }, BRANCH, {}, ' Ana was added as an optional reviewer.')).toBe(
      `Updated pull request [!7](${PR.url}) from the branch \`factory/wi-42\`. Ana was added as an optional reviewer.`,
    );
    expect(publishedLead(created, BRANCH, { failedRun: '20261123.4' }, ' ignored')).toBe(
      `Pushed a fix for pipeline run 20261123.4 to pull request [!7](${PR.url}). The pipeline has to run again to confirm it.`,
    );
    // What was posted in the threads follows this sentence: see `addressedNote`.
    expect(publishedLead(created, BRANCH, { addressing: { pullRequestId: 7, threads: 2 } }, '')).toBe(`Pushed changes for 2 open review threads to pull request [!7](${PR.url}).`);
    expect(publishedLead(created, BRANCH, { addressing: { pullRequestId: 7, threads: 1 } }, '')).toContain('1 open review thread to');
    expect(answeredWithoutChangesLead(PR)).toBe(`Answered the open review comments on pull request [!7](${PR.url}) without changing any files.`);
    expect(addressReply('Done.', 'Sigil Factory')).toBe('Done.\n\n_Sigil Factory, address stage._');
    expect(publishedLead(created, BRANCH, { testing: { pullRequestId: 7 } }, ' ignored')).toBe(`Pushed new tests to pull request [!7](${PR.url}).`);
    expect(alreadyCoveredLead(PR)).toBe(`No tests were added to pull request [!7](${PR.url}): the agent found its change already covered by the tests that are there.`);
    expect(testsReply('Added two tests.', 'Sigil Factory')).toBe('Added two tests.\n\n_Sigil Factory, test stage._');
  });

  it('leads a fix that merged the target branch in with the merge, and commits a resolution as the merge', () => {
    const created = { id: 7, url: PR.url, created: false };
    const conflicts = { state: 'conflicts' as const, targetBranch: 'main', files: ['a.ts'] };
    const clean = { state: 'clean' as const, targetBranch: 'main', files: [] };

    expect(publishedLead(created, BRANCH, { merging: conflicts }, '')).toBe(
      `Merged \`main\` into the branch \`factory/wi-42\`, resolving the conflicts in \`a.ts\`: the agent's account of each is below. Pushed the merge to pull request [!7](${PR.url}).`,
    );
    expect(publishedLead(created, BRANCH, { merging: clean, failedRun: '20261123.4' }, '')).toBe(
      `Merged \`main\` into the branch \`factory/wi-42\`, with no conflicts. Pushed a fix for pipeline run 20261123.4 to pull request [!7](${PR.url}). The pipeline has to run again to confirm it.`,
    );
    expect(commitMessage(ITEM, { merging: conflicts }, 'Sigil Factory')).toBe('Merge main for: Add export\n\nWork item #42. The branch conflicted with main: merged it with the conflicts in 1 file resolved. By Sigil Factory.');
    expect(commitMessage(ITEM, { merging: conflicts, failedRun: '20261123.4' }, 'Sigil Factory')).toMatch(/^Fix the build and merge main for: Add export\n/);
    // A clean merge was committed on its own before the agent ran: the agent's commit is the fix.
    expect(commitMessage(ITEM, { merging: clean, failedRun: '20261123.4' }, 'Sigil Factory')).toBe('Fix the build for: Add export\n\nWork item #42. Pipeline run 20261123.4 failed. Fixed by Sigil Factory.');
  });

  it('says whether the pull request it opened is a draft, and says neither of one it only updated', () => {
    const created = { id: 7, url: PR.url, created: true };
    expect(publishedLead(created, BRANCH, {}, '', 'draft')).toBe(`Opened draft pull request [!7](${PR.url}) from the branch \`factory/wi-42\`.`);
    expect(publishedLead(created, BRANCH, {}, '', 'ready')).toBe(`Opened pull request [!7](${PR.url}) from the branch \`factory/wi-42\`.`);
    expect(publishedLead(created, BRANCH, {}, ' Ana was added as a required reviewer.', 'ready')).toBe(
      `Opened pull request [!7](${PR.url}) from the branch \`factory/wi-42\`. Ana was added as a required reviewer.`,
    );
    // A pull request that was already open may have been published or made a draft by a person since.
    for (const openAs of ['draft', 'ready'] as const) {
      expect(publishedLead({ ...created, created: false }, BRANCH, {}, '', openAs)).toBe(`Updated pull request [!7](${PR.url}) from the branch \`factory/wi-42\`.`);
      expect(publishedLead(created, BRANCH, { testing: { pullRequestId: 7 } }, '', openAs)).toBe(`Pushed new tests to pull request [!7](${PR.url}).`);
    }
  });
});

describe("implement's report on the work item", () => {
  const IMPLEMENTING = { implementing: { jobId: 'job-1', triggeredBy: 'ana', plan: null } };

  it.each([
    ['bold labels', '**Summary.** It works.\n\n**For the reviewer.** None.\n\n**Changes.** a.ts'],
    ['headings', '## Summary\n\nIt works.\n\n## Changes\n\n- a.ts'],
    ['a numbered list', '1. **Summary.** It works.\n2. **Verification.** passed'],
    ['no label before it', 'It works.\n\n### Verification\n- passed'],
  ])('takes the summary up to the first section after it, with %s', (_, answer) => {
    expect(reportSummary(answer)).toBe('It works.');
  });

  it('keeps the whole report when it has none of the sections after the summary, or nothing before them', () => {
    expect(reportSummary('It works, and Changes were made.')).toBe('It works, and Changes were made.');
    expect(reportSummary('**Changes.** a.ts')).toBe('**Changes.** a.ts');
    expect(reportSummary('**Summary.**\n\n**Changes.** a.ts')).toBe('**Summary.**\n\n**Changes.** a.ts');
  });

  it('carries the summary and where the rest is only for implement, on a pull request it opened with a description that fits', () => {
    const answer = '**Summary.** It works.\n\n**Changes.** a.ts';
    expect(reportForWorkItem(answer, IMPLEMENTING, true, false)).toBe(`It works.\n\n${REPORT_ON_PULL_REQUEST}`);
    expect(reportForWorkItem(answer, IMPLEMENTING, false, false)).toBe(answer);
    expect(reportForWorkItem(answer, IMPLEMENTING, true, true)).toBe(answer);
    expect(reportForWorkItem(answer, { failedRun: '20261123.4' }, true, false)).toBe(answer);
    expect(reportForWorkItem('It works.', IMPLEMENTING, true, false)).toBe('It works.');
  });
});

describe('the reviewer', () => {
  const ana = { id: 'identity-ana', name: 'Ana Owner' };

  it('is the work item owner, optional or required', () => {
    expect(reviewerFor('optional', ana)).toEqual({ ...ana, required: false });
    expect(reviewerFor('required', ana)).toEqual({ ...ana, required: true });
  });

  it('takes required as optional on a pull request into a Feature branch, which the run completes itself, and leaves every other setting as it is (review B5)', () => {
    expect(reviewerModeFor('required', true)).toBe('optional');
    expect(reviewerModeFor('optional', true)).toBe('optional');
    expect(reviewerModeFor('off', true)).toBe('off');
    expect(reviewerModeFor('required', false)).toBe('required');
    expect(reviewerModeFor('optional', false)).toBe('optional');
    expect(reviewerModeFor('off', false)).toBe('off');
  });

  it('is nobody while the setting is off or nobody is assigned', () => {
    expect(reviewerFor('off', ana)).toBeUndefined();
    expect(reviewerFor('required', null)).toBeUndefined();
    expect(reviewerFor('optional', undefined)).toBeUndefined();
  });

  it('is mentioned when added, and when adding failed', () => {
    expect(reviewerNote('added', { name: 'Ana Owner', required: false })).toBe(' Ana Owner was added as an optional reviewer.');
    expect(reviewerNote('added', { name: 'Ana Owner', required: true })).toBe(' Ana Owner was added as a required reviewer.');
    expect(reviewerNote('failed', { name: 'Ana Owner', required: true })).toBe(' Ana Owner could not be added as a reviewer; add them on the pull request.');
    expect(reviewerNote(undefined, { name: 'Ana Owner', required: true })).toBe('');
    expect(reviewerNote('added', undefined)).toBe('');
  });

  it('says nothing of the link to the work item while it is there, and what to do when it could not be made', () => {
    expect(workItemLinkNote('linked')).toBe('');
    expect(workItemLinkNote('added')).toBe('');
    expect(workItemLinkNote(undefined)).toBe('');
    expect(workItemLinkNote('failed')).toBe(' Azure DevOps did not link the pull request to this work item, and the factory could not add the link: add it under Development on the work item.');
  });

  it('is missed only on a pull request the factory has just created, when one was wanted and nobody is assigned', () => {
    for (const mode of ['optional', 'required'] as const) {
      expect(nobodyToReview(mode, null, true)).toBe(true);
      expect(nobodyToReview(mode, undefined, true)).toBe(true);
      // Someone is assigned: whether they could be added is another sentence.
      expect(nobodyToReview(mode, ana, true)).toBe(false);
      // The pull request was already open: the factory adds a reviewer only when it creates one.
      expect(nobodyToReview(mode, null, false)).toBe(false);
    }
    // Off: nobody was wanted, so nothing is said.
    expect(nobodyToReview('off', null, true)).toBe(false);
    expect(nobodyToReview('off', ana, true)).toBe(false);
  });

  it('is said to be missing when the work item is assigned to nobody', () => {
    expect(NO_ASSIGNEE_NOTE).toBe(' No reviewer was added: the work item is assigned to nobody.');
    expect(reviewerNote(undefined, undefined, true)).toBe(NO_ASSIGNEE_NOTE);
    expect(reviewerNote(undefined, undefined, false)).toBe('');
    // With a reviewer to speak of, what became of them is said instead.
    expect(reviewerNote('added', { name: 'Ana Owner', required: false }, true)).toBe(' Ana Owner was added as an optional reviewer.');
    expect(publishedLead({ id: 7, url: PR.url, created: true }, BRANCH, {}, reviewerNote(undefined, undefined, true))).toBe(
      `Opened draft pull request [!7](${PR.url}) from the branch \`factory/wi-42\`. No reviewer was added: the work item is assigned to nobody.`,
    );
  });
});
