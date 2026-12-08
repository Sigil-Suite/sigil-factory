// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  automaticReviewCancelledComment,
  automaticReviewFailedComment,
  automaticReviewFollows,
  automaticReviewJob,
  automaticReviewNotQueuedComment,
  automaticReviewQueuedNote,
  isAutomaticReview,
  type FinishedJob,
} from './automatic-review.js';

describe('automaticReviewFollows', () => {
  const implemented: FinishedJob = { stage: 'implement', pullRequestId: 7, autoTagged: false, enabled: true };

  it('follows an implement job that opened or updated a pull request, when the setting is on', () => {
    expect(automaticReviewFollows(implemented)).toBe(true);
  });

  it('does not follow while the setting is off', () => {
    expect(automaticReviewFollows({ ...implemented, enabled: false })).toBe(false);
  });

  it('does not follow a job with no pull request', () => {
    expect(automaticReviewFollows({ ...implemented, pullRequestId: undefined })).toBe(false);
  });

  it('follows only implement, never another stage, a review least of all', () => {
    for (const stage of ['refine', 'plan', 'review', 'fix', 'address', 'test', 'release-notes'] as const) {
      expect(automaticReviewFollows({ ...implemented, stage }), stage).toBe(false);
    }
  });

  it('leaves a factory:auto item alone: it is given the review tag and reviewed anyway', () => {
    expect(automaticReviewFollows({ ...implemented, autoTagged: true })).toBe(false);
  });
});

describe('isAutomaticReview', () => {
  it('is a review job the factory queued itself', () => {
    expect(isAutomaticReview({ stage: 'review', automatic: true })).toBe(true);
    expect(isAutomaticReview({ stage: 'review', automatic: false })).toBe(false);
    expect(isAutomaticReview({ stage: 'implement', automatic: true })).toBe(false);
  });
});

describe('automaticReviewJob', () => {
  it('is a review job for the same work item and repo, started by the factory', () => {
    expect(automaticReviewJob({ project: 'Contoso Labs', workItemId: 42, workItemTitle: 'Add export', workItemType: 'User Story', repo: 'Contoso Web' }, 5_000)).toEqual({
      project: 'Contoso Labs',
      workItemId: 42,
      workItemTitle: 'Add export',
      workItemType: 'User Story',
      repo: 'Contoso Web',
      stage: 'review',
      triggeredBy: 'factory',
      triggerTag: 'factory:review',
      triggeredAt: 5_000,
      automatic: true,
    });
  });

  it('carries no title or type when the implement job had none', () => {
    const review = automaticReviewJob({ project: 'P', workItemId: 1, workItemTitle: null, workItemType: null, repo: 'R' }, 0);
    expect(review.workItemTitle).toBeUndefined();
    expect(review.workItemType).toBeUndefined();
  });
});

describe('what the work item is told', () => {
  it('announces the review under the implement comment, and what it will post, by the lowest severity reviews post from', () => {
    expect(automaticReviewQueuedNote('high', false)).toBe(
      '**An automatic review of the pull request is queued.** Its result will be posted here, and on the pull request its high-severity findings; the rest are listed here.',
    );
    expect(automaticReviewQueuedNote('medium', false)).toBe(
      '**An automatic review of the pull request is queued.** Its result will be posted here, and on the pull request its findings of medium severity or higher; the rest are listed here.',
    );
    expect(automaticReviewQueuedNote('low', false)).toBe('**An automatic review of the pull request is queued.** Its result will be posted here, and on the pull request every finding.');
  });

  it('says a safety-critical repo’s automatic review posts every finding, whatever the setting', () => {
    for (const from of ['high', 'medium', 'low'] as const) {
      expect(automaticReviewQueuedNote(from, true)).toBe(
        '**An automatic review of the pull request is queued.** Its result will be posted here, and on the pull request every finding, since the repo is safety-critical.',
      );
    }
  });
  it('says the review failed, not the implementation', () => {
    expect(automaticReviewFailedComment('Sigil Factory', 'The agent ran out of turns.')).toBe(
      'Sigil Factory could not finish the automatic review of the pull request. The implementation is not affected: its pull request is still open and waiting for review.\n\nThe agent ran out of turns.\n\nAdd the `factory:review` tag to have it reviewed.',
    );
  });

  it('says a cancelled review leaves the implementation as it was, and who asked', () => {
    expect(automaticReviewCancelledComment('Sigil Factory')).toBe(
      'Sigil Factory cancelled the automatic review of the pull request. The implementation is not affected: its pull request is still open and waiting for review.',
    );
    expect(automaticReviewCancelledComment('Sigil Factory', 'ana')).toContain('pull request, at the request of ana. The implementation is not affected');
  });

  it("says each of them under the deployment's own name, written as plain text", () => {
    const written = 'Acme\\_Forge \\[QA\\]';

    expect(automaticReviewFailedComment('Acme_Forge [QA]', 'It broke.').startsWith(`${written} could not finish the automatic review of the pull request. `)).toBe(true);
    expect(automaticReviewCancelledComment('Acme_Forge [QA]', 'ana').startsWith(`${written} cancelled the automatic review of the pull request, at the request of ana. `)).toBe(true);
    expect(automaticReviewNotQueuedComment('Acme_Forge [QA]', 'Locked.').startsWith(`${written} could not queue the automatic review of the pull request: Locked.`)).toBe(true);
  });

  it('says when the review could not be queued', () => {
    expect(automaticReviewNotQueuedComment('Sigil Factory', 'The database is locked.')).toBe(
      'Sigil Factory could not queue the automatic review of the pull request: The database is locked.\n\nThe implementation is not affected: its pull request is still open and waiting for review. Add the `factory:review` tag to have it reviewed.',
    );
  });
});
