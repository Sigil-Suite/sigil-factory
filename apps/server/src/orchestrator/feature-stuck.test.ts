// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { StuckReason } from './feature-implement.js';
import type { FeatureRunChild } from './feature-runs.js';
import {
  decideStuck,
  dependentParkedComment,
  dependentsOf,
  featureParkedComment,
  noticeReason,
  NOT_RETRIED_FAILURES,
  parkedWaitComment,
  retriedLine,
  retryOf,
  stillParked,
  storyParkedComment,
  storyRetryComment,
  stuckPolicy,
  withoutParked,
  type ParkedStory,
} from './feature-stuck.js';

const failed = (step: 'plan' | 'check' | 'implement' | 'review' | 'address' | 'fix', fields: Partial<Extract<StuckReason, { kind: 'stage-failed' }>> = {}): StuckReason => ({ kind: 'stage-failed', step, status: 'failed', error: 'The agent gave up.', ...fields });
const child = (id: number, fields: Partial<FeatureRunChild> = {}): FeatureRunChild => ({ id, type: 'User Story', kind: 'story', title: `Story ${id}`, state: 'New', open: true, repo: 'Contoso Web', assignedTo: null, ...fields });

describe('what a stuck story is held to', () => {
  const settings = { stuckRetries: 1, stuckAction: 'stop' as const };

  it("takes the settings when the Plan says nothing, and the Plan's line where it does, its retries only when it gives them", () => {
    expect(stuckPolicy(null, settings)).toEqual({ retries: 1, action: 'stop', from: 'settings' });
    expect(stuckPolicy({ action: 'skip', retries: null }, settings)).toEqual({ retries: 1, action: 'skip', from: 'plan' });
    expect(stuckPolicy({ action: 'stop', retries: 0 }, { stuckRetries: 3, stuckAction: 'skip' })).toEqual({ retries: 0, action: 'stop', from: 'plan' });
  });
});

describe('which stuck stories are retried, and of what', () => {
  it('runs again a step that failed, ended with no pull request, or gave a review that could not be read', () => {
    expect(retryOf(failed('implement'))).toEqual({ counts: 'implement', runs: 'implement' });
    expect(retryOf(failed('check', { reason: 'protected_paths' }))).toEqual({ counts: 'check', runs: 'check' });
    expect(retryOf({ kind: 'no-pull-request', step: 'address' })).toEqual({ counts: 'address', runs: 'address' });
    expect(retryOf({ kind: 'review-unreadable', missing: 'criteria' })).toEqual({ counts: 'review', runs: 'review' });
  });

  it('writes a rejected plan again, counted against the check, and merges again a pull request that was not merged', () => {
    expect(retryOf({ kind: 'plan-rejected', reasons: 'It skips a criterion.' })).toEqual({ counts: 'check', runs: 'plan' });
    expect(retryOf({ kind: 'not-merged', pullRequestId: 7, error: 'TF401027' })).toEqual({ counts: 'merge', runs: 'merge' });
  });

  it('does not retry what a retry cannot change: a cancel, a dependency or set-up problem, the rounds used, an abandoned pull request, the bar', () => {
    expect(retryOf(failed('implement', { status: 'cancelled' }))).toBeNull();
    for (const reason of NOT_RETRIED_FAILURES) {
      expect(retryOf(failed('implement', { reason })), reason).toBeNull();
    }
    expect(NOT_RETRIED_FAILURES).toContain('new_dependencies');
    expect(retryOf({ kind: 'findings-remain', rounds: 4, high: 1, criteriaMet: true })).toBeNull();
    expect(retryOf({ kind: 'left-for-person', high: 1, criteriaMet: true, pullRequestId: 7, pullRequestUrl: 'u', left: [] })).toBeNull();
    expect(retryOf({ kind: 'conflict', rounds: 4 })).toBeNull();
    expect(retryOf({ kind: 'abandoned', pullRequestId: 7 })).toBeNull();
    expect(retryOf({ kind: 'bar', unmet: ['verification'] })).toBeNull();
  });
});

describe('what follows a stuck story', () => {
  it('retries while the step has retries left, counting each step on its own', () => {
    expect(decideStuck(failed('implement'), {}, { retries: 2, action: 'stop' })).toEqual({ action: 'retry', counts: 'implement', runs: 'implement', attempt: 1, of: 2 });
    expect(decideStuck(failed('implement'), { implement: 1, review: 2 }, { retries: 2, action: 'stop' })).toEqual({ action: 'retry', counts: 'implement', runs: 'implement', attempt: 2, of: 2 });
    expect(decideStuck(failed('review'), { implement: 2 }, { retries: 1, action: 'skip' })).toMatchObject({ action: 'retry', attempt: 1 });
  });

  it("then does what the policy says, with how many retries were made, or that none could help", () => {
    expect(decideStuck(failed('implement'), { implement: 2 }, { retries: 2, action: 'stop' })).toEqual({ action: 'stop', retried: 2, retryable: true });
    expect(decideStuck(failed('implement'), {}, { retries: 0, action: 'skip' })).toEqual({ action: 'skip', retried: 0, retryable: true });
    expect(decideStuck({ kind: 'conflict', rounds: 4 }, {}, { retries: 3, action: 'skip' })).toEqual({ action: 'skip', retried: 0, retryable: false });
  });
});

describe('the stories parked with a stuck one', () => {
  it('parks the later stories that depend on it by a Predecessor link, directly or through others, in the Build order', () => {
    const links = [{ id: 3, predecessors: [1] }, { id: 5, predecessors: [3] }, { id: 4 }, { id: 2, predecessors: [] }];
    expect(dependentsOf(1, [1, 2, 3, 4, 5], links)).toEqual([3, 5]);
    // The same link read from its other end: 1 names 4 as its Successor.
    expect(dependentsOf(1, [1, 2, 3, 4, 5], [...links, { id: 1, successors: [4] }])).toEqual([3, 4, 5]);
  });

  it('leaves out stories before it in the Build order, stories merged or parked already, and what depends only on those', () => {
    const links = [{ id: 0, predecessors: [1] }, { id: 3, predecessors: [1] }, { id: 5, predecessors: [3] }, { id: 6, predecessors: [1] }];
    expect(dependentsOf(1, [0, 1, 3, 5, 6], links, [3, 6])).toEqual([]);
    expect(dependentsOf(9, [1, 3], links)).toEqual([]);
    expect(dependentsOf(1, [1, 2], [])).toEqual([]);
  });

  it('holds the Feature only for parked stories still open under it, and keeps them out of the Build order', () => {
    const parked: ParkedStory[] = [
      { storyId: 1, title: 'One', stuck: failed('plan'), parkedAt: 1 },
      { storyId: 2, title: 'Two', dependsOn: 1, parkedAt: 1 },
      { storyId: 3, title: 'Three', dependsOn: 1, parkedAt: 1 },
      { storyId: 4, title: 'Four', dependsOn: 1, parkedAt: 1 },
    ];
    expect(stillParked(parked, [child(1), child(2, { open: false }), child(3, { resolved: true })]).map((story) => story.storyId)).toEqual([1]);
    expect(withoutParked([5, 1, 6, 2], parked)).toEqual([5, 6]);
  });
});

describe('what a stuck story says', () => {
  const stuck: ParkedStory = { storyId: 71, title: 'Export *all*', stuck: failed('implement'), parkedAt: 1 };
  const dependent: ParkedStory = { storyId: 73, title: 'Import', dependsOn: 71, parkedAt: 1 };

  it('says which step runs again, and the how-many-th time', () => {
    expect(storyRetryComment('Sigil Factory', 70, failed('implement'), { runs: 'implement', attempt: 1, of: 2 })).toBe(
      'Sigil Factory hit a problem in the build of this story in the run of Feature #70: its implement step failed:\n\nThe agent gave up.\n\nIts **implement** step runs again: retry 1 of 2.',
    );
    expect(storyRetryComment('Sigil Factory', 70, { kind: 'plan-rejected', reasons: 'No.' }, { runs: 'plan', attempt: 1, of: 1 })).toContain("Its plan is written again, given the check's reasons: retry 1 of 1.");
    expect(storyRetryComment('Sigil Factory', 70, { kind: 'not-merged', pullRequestId: 7, error: 'x' }, { runs: 'merge', attempt: 2, of: 3 })).toContain('Its pull request is merged again: retry 2 of 3.');
    expect(storyRetryComment('Sigil Factory', 70, failed('check'), { runs: 'check', attempt: 1, of: 1 })).toContain('Its **plan** step runs again');
  });

  it('says how many retries were made', () => {
    expect(retriedLine({ retried: 0, retryable: false })).toBe('A retry would not change this, so none was made.');
    expect(retriedLine({ retried: 0, retryable: true })).toBe('No retry is allowed for it.');
    expect(retriedLine({ retried: 1, retryable: true })).toBe('It was retried once first.');
    expect(retriedLine({ retried: 3, retryable: true })).toBe('It was retried 3 times first.');
  });

  it('tells a parked story, and those parked with it, why and how to carry on', () => {
    const parked = storyParkedComment('Sigil Factory', 70, failed('implement'), { retried: 1, retryable: true }, [dependent]);
    expect(parked).toContain('Sigil Factory could not finish the build of this story in the run of Feature #70: its implement step failed');
    expect(parked).toContain('It was retried once first. The story is parked, with the story that depends on it (#73 Import), and the run builds the rest of the Feature. It stays in its State.');
    expect(parked).toContain('put `factory:implement` back on the Feature: the parked stories are built again, in the Build order.');
    expect(storyParkedComment('Sigil Factory', 70, failed('plan'), { retried: 0, retryable: false }, [])).toContain('so none was made. The story is parked, and the run builds');
    expect(storyParkedComment('Sigil Factory', 70, failed('plan'), { retried: 0, retryable: true }, [dependent, { ...dependent, storyId: 74 }])).toContain('with the stories that depend on it (#73 Import, #74 Import)');
    expect(dependentParkedComment('Sigil Factory', 70, stuck)).toBe(
      'Sigil Factory parked this story in the run of Feature #70: it depends on #71 Export \\*all\\*, which is stuck. It is not built while that one is parked, and stays in its State. Deal with the stuck story, then put `factory:implement` back on the Feature: the parked stories are built again, in the Build order.',
    );
  });

  it('lists the parked stories on the Feature, as they are parked and when nothing else is left', () => {
    const list = '- #71 Export \\*all\\*: stuck: its implement step failed\n- #73 Import: depends on #71 Export \\*all\\*';
    expect(featureParkedComment('Sigil Factory', [stuck, dependent])).toBe(
      `Sigil Factory parked 2 stories of this Feature's run, and builds the rest. Parked so far:\n\n${list}\n\nThe Feature does not finish while a story is parked. Deal with the stuck story, then put \`factory:implement\` back on the Feature: the parked stories are built again, in the Build order.`,
    );
    expect(featureParkedComment('Sigil Factory', [stuck])).toContain('parked a story of');
    expect(parkedWaitComment('Sigil Factory', [stuck, dependent])).toContain(`2 stories are parked, so the Feature does not finish yet:\n\n${list}\n\nThe run waits for a person.`);
    expect(parkedWaitComment('Sigil Factory', [stuck])).toContain('One story is parked');
    // A story that depends on one the list does not hold is still listed, by ID.
    expect(featureParkedComment('Sigil Factory', [{ ...dependent, dependsOn: 99 }])).toContain('- #73 Import: depends on #99');
  });

  it('gives a notification the first line of the reason', () => {
    expect(noticeReason(failed('implement'))).toBe('its implement step failed');
    expect(noticeReason({ kind: 'conflict', rounds: 1 })).toBe('after 1 round of fix and review, its pull request still conflicts with the Feature branch.');
  });
});
