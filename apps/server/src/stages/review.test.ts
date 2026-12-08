// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AUTOMATIC_REVIEW_HEADING } from './definitions.js';
import type { Finding } from './findings.js';
import { EVERY_FINDING, findingPlace, heldBackFindings, postBar, postedFindings, reviewBarParagraph, reviewedLead, reviewPostsEvery, reviewReport, UNREADABLE_AUTOMATIC_REVIEW_NOTE, wholeReviewComment, withReviewBar, type PostBar } from './review.js';

const PR = { id: 7, url: 'https://dev.azure.com/example/_git/repo/pullrequest/7', targetBranch: 'main' };

describe('reviews', () => {
  const findings: Finding[] = [
    { severity: 'high', comment: 'Off by one.', file: 'src/list.ts', line: 12 },
    { severity: 'low', comment: 'Name is unclear.', file: 'src/list.ts' },
    { severity: 'medium', comment: 'No test.' },
  ];

  it('says where a finding is, when it names a file', () => {
    expect(findings.map(findingPlace)).toEqual(['`src/list.ts:12`: ', '`src/list.ts`: ', '']);
  });

  it('reports no findings, one, and several', () => {
    expect(reviewReport('Ready.', [], 0)).toEqual({ summary: 'Ready.', note: 'No findings.' });
    expect(reviewReport('Close.', findings.slice(0, 1), 1)).toEqual({ summary: 'Close.', note: '1 finding posted on the pull request.' });
    expect(reviewReport('Close.', findings, 3)).toEqual({ summary: 'Close.', note: '3 findings posted on the pull request.' });
  });

  it('lists every finding on the work item when some could not be posted', () => {
    expect(reviewReport('Close.', findings, 1)).toEqual({
      summary: 'Close.\n\n- `src/list.ts:12`: Off by one.\n- `src/list.ts`: Name is unclear.\n- No test.',
      note: '1 of 3 findings could be posted on the pull request; all of them are listed below.',
    });
  });

  it('counts a finding still open from an earlier review, which gets no new thread, as found (bug 692)', () => {
    expect(reviewReport('Close.', findings, 1, 2)).toEqual({ summary: 'Close.', note: '1 new finding posted on the pull request.' });
    expect(reviewReport('Close.', findings, 0, 3)).toEqual({ summary: 'Close.', note: '' });
    expect(reviewReport('Close.', findings, 0, 1)).toEqual({
      summary: 'Close.\n\n- `src/list.ts:12`: Off by one.\n- `src/list.ts`: Name is unclear.\n- No test.',
      note: '0 of 2 new findings could be posted on the pull request; all of them are listed below.',
    });
  });

  it('words the lead and a review posted whole', () => {
    expect(reviewedLead(PR, 'No findings.', 'No pipeline run was found for the pull request.')).toBe(
      `Pull request [!7](${PR.url}): No findings. No pipeline run was found for the pull request.`,
    );
    expect(wholeReviewComment('Looks fine.', 'Sigil Factory')).toBe('Looks fine.\n\n_Sigil Factory review._');
  });
});

describe('which findings a review posts', () => {
  const high: Finding = { severity: 'high', comment: 'Off by one.', file: 'src/list.ts', line: 12 };
  const alsoHigh: Finding = { severity: 'high', comment: 'The token is logged.' };
  const medium: Finding = { severity: 'medium', comment: 'No test.' };
  const low: Finding = { severity: 'low', comment: 'Name is unclear.', file: 'src/list.ts' };
  const fromHigh: PostBar = { from: 'high', everyFinding: false };
  const fromMedium: PostBar = { from: 'medium', everyFinding: false };
  const safetyCritical: PostBar = { from: 'high', everyFinding: true };

  it('takes the bar from the settings in force: the lowest severity, and every finding for a safety-critical repo', () => {
    expect(postBar({ reviewPostSeverity: 'medium', safetyCritical: false })).toEqual(fromMedium);
    expect(postBar({ reviewPostSeverity: 'high', safetyCritical: true })).toEqual(safetyCritical);
    expect(EVERY_FINDING).toEqual({ from: 'low', everyFinding: false });
  });

  it('posts the findings at or above the setting, in the order they were found, and holds back the rest', () => {
    const findings = [low, high, medium, alsoHigh];
    expect(postedFindings(findings, fromHigh)).toEqual([high, alsoHigh]);
    expect(heldBackFindings(findings, fromHigh)).toEqual([low, medium]);
    expect(postedFindings(findings, fromMedium)).toEqual([high, medium, alsoHigh]);
    expect(heldBackFindings(findings, fromMedium)).toEqual([low]);
    expect(postedFindings(findings, EVERY_FINDING)).toEqual(findings);
    expect(heldBackFindings(findings, EVERY_FINDING)).toEqual([]);
    expect(postedFindings([], fromHigh)).toEqual([]);
  });

  it('posts every finding for a safety-critical repo, whatever the setting', () => {
    expect(postedFindings([low, high, medium], safetyCritical)).toEqual([low, high, medium]);
    expect(heldBackFindings([low, high, medium], safetyCritical)).toEqual([]);
  });

  it('says how many findings from the setting up were posted, and counts and lists the ones held back by severity', () => {
    expect(reviewReport('Close.', [high, medium, low], 1, 0, fromHigh)).toEqual({
      summary: 'Close.\n\n**Held back**, below high severity and not posted:\n- Medium: No test.\n- Low: `src/list.ts`: Name is unclear.',
      note: "1 high-severity finding posted on the pull request. 2 findings below high severity held back (1 medium, 1 low): listed below, not posted, as this repo's reviews post findings from High.",
    });
    expect(reviewReport('Close.', [high, medium, low], 2, 0, fromMedium)).toEqual({
      summary: 'Close.\n\n**Held back**, below medium severity and not posted:\n- Low: `src/list.ts`: Name is unclear.',
      note: "2 findings of medium severity or higher posted on the pull request. 1 finding below medium severity held back (1 low): listed below, not posted, as this repo's reviews post findings from Medium.",
    });
  });

  it('says so when nothing is at or above the setting, with and without findings below it', () => {
    expect(reviewReport('Ready.', [], 0, 0, fromHigh)).toEqual({ summary: 'Ready.', note: 'No findings.' });
    expect(reviewReport('Ready.', [medium], 0, 0, fromHigh).note).toBe(
      "No high-severity findings. 1 finding below high severity held back (1 medium): listed below, not posted, as this repo's reviews post findings from High.",
    );
    expect(reviewReport('Ready.', [low], 0, 0, fromMedium).note).toMatch(/^No findings of medium severity or higher\. 1 finding below medium severity held back/);
  });

  it('holds nothing back and words it as before when every finding is posted', () => {
    expect(reviewReport('Close.', [high, medium, low], 3, 0, safetyCritical)).toEqual({ summary: 'Close.', note: '3 findings posted on the pull request.' });
    expect(reviewReport('Close.', [high, alsoHigh], 2, 0, fromHigh)).toEqual({ summary: 'Close.', note: '2 high-severity findings posted on the pull request.' });
  });

  it('counts a finding still open from an earlier review as found (bug 692)', () => {
    expect(reviewReport('Close.', [high, alsoHigh], 1, 1, fromHigh).note).toBe('1 new high-severity finding posted on the pull request.');
    expect(reviewReport('Close.', [high], 0, 1, fromHigh).note).toBe('');
    expect(reviewReport('Close.', [high, alsoHigh], 0, 1, fromHigh).note).toBe('0 of 1 new high-severity findings could be posted on the pull request; all of them are listed below.');
  });

  it('lists the posted findings on the work item when some could not be posted, before the ones held back', () => {
    expect(reviewReport('Close.', [high, low, alsoHigh], 1, 0, fromHigh)).toEqual({
      summary: 'Close.\n\n- `src/list.ts:12`: Off by one.\n- The token is logged.\n\n**Held back**, below high severity and not posted:\n- Low: `src/list.ts`: Name is unclear.',
      note: "1 of 2 high-severity findings could be posted on the pull request; all of them are listed below. 1 finding below high severity held back (1 low): listed below, not posted, as this repo's reviews post findings from High.",
    });
  });

  it('leads the comment with the pull request, what reached it, that a safety-critical repo posts every finding, and the pipeline', () => {
    expect(reviewPostsEvery(true)).toBe('The repo is safety-critical, so every finding is posted.');
    expect(reviewPostsEvery(false)).toBe('');
    expect(reviewedLead(PR, 'Note.', 'Pipeline note.', true)).toBe(`Pull request [!7](${PR.url}): Note. The repo is safety-critical, so every finding is posted. Pipeline note.`);
    expect(reviewedLead(PR, 'Note.', 'Pipeline note.', false)).toBe(reviewedLead(PR, 'Note.', 'Pipeline note.'));
  });

  it('says on the work item when an automatic review could not be read, under a heading that says it was automatic', () => {
    expect(AUTOMATIC_REVIEW_HEADING).toBe('Automatic review');
    expect(UNREADABLE_AUTOMATIC_REVIEW_NOTE).toBe('The review could not be read as a list of findings, so nothing was posted on the pull request. It is given below as the agent wrote it.');
  });
});

describe("what a Feature run's review is told of the bar", () => {
  it('names the severity, which findings are posted and which hold the pull request back', () => {
    expect(reviewBarParagraph({ from: 'high', everyFinding: false })).toBe(
      "**This repo's reviews post findings from High severity.** Only your high-severity findings are posted as threads on the pull request, and only they hold it back until they are addressed; the factory lists the others in its summary.",
    );
    expect(reviewBarParagraph({ from: 'medium', everyFinding: false })).toContain('Only your findings of medium severity or higher are posted as threads');
    expect(reviewBarParagraph({ from: 'low', everyFinding: false })).toBe(
      "**This repo's reviews post findings from Low severity.** Every finding of yours is posted as a thread on the pull request and holds it back until it is addressed.",
    );
    expect(reviewBarParagraph({ from: 'low', everyFinding: true })).toBe(reviewBarParagraph({ from: 'low', everyFinding: false }));
    expect(reviewBarParagraph({ from: 'medium', everyFinding: true })).toBe(
      "**This repo's reviews post findings from Medium severity.** The repo is safety-critical, so every finding of yours is posted as a thread on the pull request, but only your findings of medium severity or higher hold it back until they are addressed.",
    );
  });

  it('comes after the section for a review, and is left out for a plan', () => {
    expect(withReviewBar('Section.', { from: 'high', everyFinding: false })).toBe(`Section.\n\n${reviewBarParagraph({ from: 'high', everyFinding: false })}`);
    expect(withReviewBar('Section.', null)).toBe('Section.');
  });
});