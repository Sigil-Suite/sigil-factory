// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AUTOMATIC_REVIEW_HEADING } from './definitions.js';
import type { Finding } from './findings.js';
import { automaticReviewFindings, automaticReviewLead, automaticReviewPosts, automaticReviewReport, findingPlace, highSeverityFindings, reviewedLead, reviewReport, UNREADABLE_AUTOMATIC_REVIEW_NOTE, wholeReviewComment } from './review.js';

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

describe('automatic reviews', () => {
  const high: Finding = { severity: 'high', comment: 'Off by one.', file: 'src/list.ts', line: 12 };
  const alsoHigh: Finding = { severity: 'high', comment: 'The token is logged.' };
  const medium: Finding = { severity: 'medium', comment: 'No test.' };
  const low: Finding = { severity: 'low', comment: 'Name is unclear.', file: 'src/list.ts' };
  const HINT = 'Add the `factory:review` tag for a review that posts every finding.';

  it('posts only the high-severity findings, in the order they were found', () => {
    expect(highSeverityFindings([low, high, medium, alsoHigh])).toEqual([high, alsoHigh]);
    expect(highSeverityFindings([low, medium])).toEqual([]);
    expect(highSeverityFindings([])).toEqual([]);
  });

  it('says how many high-severity findings were posted and how many lower ones were not', () => {
    expect(automaticReviewReport('Close.', [high, medium, low], 1)).toEqual({
      summary: 'Close.',
      note: `1 high-severity finding posted on the pull request. 2 lower-severity findings, not posted. ${HINT}`,
    });
    expect(automaticReviewReport('Close.', [high, alsoHigh, low], 2)).toEqual({
      summary: 'Close.',
      note: `2 high-severity findings posted on the pull request. 1 lower-severity finding, not posted. ${HINT}`,
    });
  });

  it('says so when nothing is high-severity, with and without lower findings', () => {
    expect(automaticReviewReport('Ready.', [], 0)).toEqual({
      summary: 'Ready.',
      note: 'No findings.',
    });
    expect(automaticReviewReport('Ready.', [medium], 0)).toEqual({
      summary: 'Ready.',
      note: `No high-severity findings. 1 lower-severity finding, not posted. ${HINT}`,
    });
  });

  it('counts a high-severity finding still open from an earlier review as found (bug 692)', () => {
    expect(automaticReviewReport('Close.', [high, alsoHigh, low], 1, 1)).toEqual({ summary: 'Close.', note: `1 new high-severity finding posted on the pull request. 1 lower-severity finding, not posted. ${HINT}` });
    expect(automaticReviewReport('Close.', [high], 0, 1)).toEqual({ summary: 'Close.', note: '' });
    expect(automaticReviewReport('Close.', [high, alsoHigh], 0, 1).note).toBe('0 of 1 new high-severity findings could be posted on the pull request; all of them are listed below.');
  });

  it('never gives the text of a lower-severity finding', () => {
    const report = automaticReviewReport('Close.', [high, medium, low], 0);

    expect(report.summary).not.toContain(medium.comment);
    expect(report.summary).not.toContain(low.comment);
    expect(report.note).not.toContain(medium.comment);
  });

  it('lists the high-severity findings on the work item when some could not be posted', () => {
    expect(automaticReviewReport('Close.', [high, low, alsoHigh], 1)).toEqual({
      summary: 'Close.\n\n- `src/list.ts:12`: Off by one.\n- The token is logged.',
      note: `1 of 2 high-severity findings could be posted on the pull request; all of them are listed below. 1 lower-severity finding, not posted. ${HINT}`,
    });
    expect(automaticReviewReport('Close.', [high], 0).note).toBe(
      '0 of 1 high-severity findings could be posted on the pull request; all of them are listed below.',
    );
  });

  it('leads the comment with the pull request, what reached it and the pipeline, under a heading that says the review was automatic', () => {
    expect(AUTOMATIC_REVIEW_HEADING).toBe('Automatic review');
    expect(automaticReviewLead(PR, 'Note.', 'Pipeline note.')).toBe(`Pull request [!7](${PR.url}): Note. Pipeline note.`);
    expect(UNREADABLE_AUTOMATIC_REVIEW_NOTE).toBe('The review could not be read as a list of findings, so nothing was posted on the pull request. It is given below as the agent wrote it.');
  });

  describe('for a safety-critical repo', () => {
    it('posts every finding, in the order they were found, and only the high-severity ones otherwise', () => {
      expect(automaticReviewFindings([low, high, medium, alsoHigh], true)).toEqual([low, high, medium, alsoHigh]);
      expect(automaticReviewFindings([low, high, medium, alsoHigh], false)).toEqual([high, alsoHigh]);
      expect(automaticReviewFindings([], true)).toEqual([]);
    });

    it('says in its lead that it posts every finding, and why', () => {
      expect(automaticReviewPosts(true)).toBe('The repo is safety-critical, so every finding is posted.');
      expect(automaticReviewPosts(false)).toBe('');
      expect(automaticReviewLead(PR, 'Note.', 'Pipeline note.', true)).toBe(`Pull request [!7](${PR.url}): Note. The repo is safety-critical, so every finding is posted. Pipeline note.`);
      expect(automaticReviewLead(PR, 'Note.', 'Pipeline note.', false)).toBe(automaticReviewLead(PR, 'Note.', 'Pipeline note.'));
    });
  });
});
