// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import {
  chainedStage,
  detectTrigger,
  finalTagAfter,
  isRunning,
  keepsFinalTag,
  nextAutoStage,
  tagsAfterAutomaticReview,
  tagsOnAutomaticReviewQueued,
  tagsOnCancel,
  tagsOnClaim,
  tagsOnConflict,
  tagsOnConflictCleared,
  tagsOnFailure,
  tagsOnPullRequestFinished,
  tagsOnRefusal,
  tagsOnRelease,
  tagsOnSuccess,
} from './transitions.js';

describe('detectTrigger', () => {
  it('finds a trigger tag and its modifiers', () => {
    expect(detectTrigger(['mvp', 'factory:plan', 'factory:auto', 'repo:Contoso Web'])).toEqual({
      stage: 'plan',
      tag: 'factory:plan',
      auto: true,
    });
  });

  it('returns null without a trigger tag', () => {
    expect(detectTrigger(['mvp', 'factory:awaiting-review', 'factory:auto'])).toBeNull();
  });

  it('ignores an item the factory is already working on', () => {
    expect(detectTrigger(['factory:running', 'factory:review'])).toBeNull();
  });

  it('picks the earliest stage when several triggers are present', () => {
    expect(detectTrigger(['factory:implement', 'factory:refine'])?.stage).toBe('refine');
  });

  it('puts triage before every other stage: a bug is triaged before it is refined', () => {
    expect(detectTrigger(['factory:refine', 'factory:triage'])).toEqual({ stage: 'triage', tag: 'factory:triage', auto: false });
    expect(detectTrigger(['Factory:Triage', 'factory:plan', 'factory:auto'])).toEqual({ stage: 'triage', tag: 'Factory:Triage', auto: true });
  });

  it('finds the tags of the test and release notes stages, after every earlier stage', () => {
    expect(detectTrigger(['mvp', 'factory:test'])).toEqual({ stage: 'test', tag: 'factory:test', auto: false });
    expect(detectTrigger(['Factory:Release-Notes', 'factory:auto'])).toEqual({ stage: 'release-notes', tag: 'Factory:Release-Notes', auto: true });
    expect(detectTrigger(['factory:release-notes', 'factory:test'])?.stage).toBe('test');
    expect(detectTrigger(['factory:test', 'factory:address'])?.stage).toBe('address');
  });

  it('matches tags regardless of case and keeps the original spelling', () => {
    expect(detectTrigger(['Factory:Plan'])).toMatchObject({ stage: 'plan', tag: 'Factory:Plan', auto: false });
  });
});

describe('tag transitions', () => {
  it("claims an item: trigger and old statuses out, the stage's running tag in, other tags kept", () => {
    expect(tagsOnClaim(['mvp', 'factory:plan', 'factory:failed', 'factory:auto'], 'plan')).toEqual([
      'mvp',
      'factory:auto',
      'factory:planning',
    ]);
  });

  it('marks success as awaiting review when a human advances stages', () => {
    expect(tagsOnSuccess(['mvp', 'factory:running'], 'plan')).toEqual(['mvp', 'factory:awaiting-review']);
  });

  it('chains to the next stage with factory:auto', () => {
    expect(tagsOnSuccess(['factory:auto', 'factory:running'], 'plan')).toEqual(['factory:auto', 'factory:implement']);
    expect(tagsOnSuccess(['factory:auto', 'factory:running'], 'implement')).toEqual(['factory:auto', 'factory:review']);
  });

  it('holds the auto chain after plan when plans need approval, and only after plan', () => {
    expect(tagsOnSuccess(['factory:auto', 'factory:running'], 'plan', { holdAfterPlan: true })).toEqual(['factory:auto', 'factory:awaiting-review']);
    expect(tagsOnSuccess(['factory:auto', 'factory:running'], 'refine', { holdAfterPlan: true })).toEqual(['factory:auto', 'factory:plan']);
    expect(tagsOnSuccess(['factory:auto', 'factory:running'], 'implement', { holdAfterPlan: true })).toEqual(['factory:auto', 'factory:review']);
    expect(tagsOnSuccess(['mvp', 'factory:running'], 'plan', { holdAfterPlan: true })).toEqual(['mvp', 'factory:awaiting-review']);
  });

  it('stops the auto chain after review and after fix', () => {
    expect(tagsOnSuccess(['factory:auto', 'factory:running'], 'review')).toEqual(['factory:auto', 'factory:awaiting-review']);
    expect(tagsOnSuccess(['factory:auto', 'factory:running'], 'fix')).toEqual(['factory:auto', 'factory:awaiting-review']);
  });

  it('marks failure and cancellation', () => {
    expect(tagsOnFailure(['mvp', 'factory:running'])).toEqual(['mvp', 'factory:failed']);
    expect(tagsOnCancel(['mvp', 'factory:running'])).toEqual(['mvp']);
  });

  it('moves the item from implementing to reviewing while an automatic review is queued, and adds no trigger even with factory:auto', () => {
    expect(tagsOnAutomaticReviewQueued(['mvp', 'factory:implementing'])).toEqual(['mvp', 'factory:reviewing']);
    expect(tagsOnAutomaticReviewQueued(['mvp', 'factory:failed'])).toEqual(['mvp', 'factory:reviewing']);
    expect(tagsOnAutomaticReviewQueued(['factory:auto', 'factory:implementing'])).toEqual(['factory:auto', 'factory:reviewing']);
    // An implement job that an older version claimed leaves the old tag behind: it goes too.
    expect(tagsOnAutomaticReviewQueued(['mvp', 'factory:running'])).toEqual(['mvp', 'factory:reviewing']);
    expect(tagsOnAutomaticReviewQueued(['mvp', 'factory:reviewing'])).toEqual(['mvp', 'factory:reviewing']);
    // The factory does not pick up an item that says reviewing, so the queued review is the only one.
    expect(detectTrigger(tagsOnAutomaticReviewQueued(['factory:auto', 'factory:implementing']))).toBeNull();
    expect(detectTrigger([...tagsOnAutomaticReviewQueued(['factory:implementing']), 'factory:review'])).toBeNull();
  });

  it('puts the item back to awaiting review after an automatic review, never to failed', () => {
    expect(tagsAfterAutomaticReview(['mvp', 'factory:reviewing'])).toEqual(['mvp', 'factory:awaiting-review']);
    expect(tagsAfterAutomaticReview(['mvp', 'factory:running'])).toEqual(['mvp', 'factory:awaiting-review']);
    expect(tagsAfterAutomaticReview(['mvp', 'factory:failed'])).toEqual(['mvp', 'factory:awaiting-review']);
    expect(tagsAfterAutomaticReview(['mvp', 'factory:awaiting-review'])).toEqual(['mvp', 'factory:awaiting-review']);
  });

  it('removes every trigger tag on refusal', () => {
    expect(tagsOnRefusal(['mvp', 'factory:plan', 'factory:implement'])).toEqual(['mvp']);
  });

  describe('undoing a claim whose job could not be stored', () => {
    it('gives back the tags from before the claim, trigger and status included, when nothing has changed since', () => {
      const before = ['mvp', 'factory:plan', 'factory:failed', 'factory:auto'];
      expect(tagsOnRelease(before, tagsOnClaim(before, 'plan'), tagsOnClaim(before, 'plan'))).toEqual(['mvp', 'factory:auto', 'factory:plan', 'factory:failed']);
    });

    it('takes off only the running tag for a start from the dashboard, which added no trigger', () => {
      const before = ['mvp', 'factory:awaiting-review'];
      expect(tagsOnRelease(before, tagsOnClaim(before, 'implement'), ['mvp', 'factory:implementing'])).toEqual(['mvp', 'factory:awaiting-review']);
    });

    it('keeps what a person changed since the claim', () => {
      const before = ['mvp', 'factory:plan'];
      const claimed = tagsOnClaim(before, 'plan');
      expect(tagsOnRelease(before, claimed, ['factory:planning', 'urgent'])).toEqual(['urgent', 'factory:plan']);
      // A trigger the person added back already is not added twice, however it is written.
      expect(tagsOnRelease(before, claimed, ['mvp', 'factory:planning', 'Factory:Plan'])).toEqual(['mvp', 'Factory:Plan']);
    });

    it('compares tags whole and in any case, and gives back a tag as it was written', () => {
      const before = ['MVP', ' Factory:Plan '];
      expect(tagsOnRelease(before, ['MVP', 'factory:planning'], ['mvp', 'FACTORY:PLANNING'])).toEqual(['mvp', ' Factory:Plan ']);
    });
  });
});

describe('the final tags', () => {
  it('replaces the status tag with the final one when the pull request is finished, and leaves every other tag', () => {
    expect(tagsOnPullRequestFinished(['mvp', 'factory:awaiting-review', 'factory:auto'], 'factory:done')).toEqual(['mvp', 'factory:auto', 'factory:done']);
    expect(tagsOnPullRequestFinished(['factory:failed', 'area:export'], 'factory:abandoned')).toEqual(['area:export', 'factory:abandoned']);
    // An item with no status tag gets the final one; a trigger someone has just added stays for intake.
    expect(tagsOnPullRequestFinished(['mvp', 'factory:release-notes'], 'factory:done')).toEqual(['mvp', 'factory:release-notes', 'factory:done']);
    // One final tag gives way to the other, and setting it twice changes nothing.
    expect(tagsOnPullRequestFinished(['factory:abandoned'], 'factory:done')).toEqual(['factory:done']);
    expect(tagsOnPullRequestFinished(['mvp', 'factory:done'], 'factory:done')).toEqual(['mvp', 'factory:done']);
  });

  it('does not block later work: a trigger on a done or abandoned item starts a job, and the claim clears the final tag', () => {
    expect(detectTrigger(['factory:done', 'factory:release-notes'])).toEqual({ stage: 'release-notes', tag: 'factory:release-notes', auto: false });
    expect(detectTrigger(['factory:abandoned', 'factory:implement'])).toMatchObject({ stage: 'implement' });
    expect(tagsOnClaim(['mvp', 'factory:done', 'factory:release-notes'], 'release-notes')).toEqual(['mvp', 'factory:writing-release-notes']);
    expect(tagsOnClaim(['factory:abandoned', 'factory:implement'], 'implement')).toEqual(['factory:implementing']);
    // And the job's own result replaces it like any other status, unless the pull request is still finished (below).
    expect(tagsOnSuccess(['factory:writing-release-notes'], 'release-notes')).toEqual(['factory:awaiting-review']);
    expect(tagsOnFailure(['factory:done'])).toEqual(['factory:failed']);
    expect(tagsOnCancel(['mvp', 'factory:abandoned'])).toEqual(['mvp']);
  });

  it('is given back by a stage that comes after the pull request, when that pull request is still finished', () => {
    // Release notes written after the merge, as on story 293: the item stays done.
    expect(tagsOnSuccess(['mvp', 'factory:writing-release-notes'], 'release-notes', { finalTag: 'factory:done' })).toEqual(['mvp', 'factory:done']);
    expect(tagsOnSuccess(['factory:reviewing', 'factory:auto'], 'review', { finalTag: 'factory:abandoned' })).toEqual(['factory:auto', 'factory:abandoned']);
    for (const stage of ['fix', 'address', 'test'] as const) {
      expect(tagsOnSuccess([], stage, { finalTag: 'factory:done' })).toEqual(['factory:done']);
    }
    // Triage, refine and plan begin new work, which waits for a person; implement opens a pull request of its own.
    for (const stage of ['triage', 'refine', 'plan', 'implement'] as const) {
      expect(tagsOnSuccess([], stage, { finalTag: 'factory:done' })).toEqual(['factory:awaiting-review']);
    }
    // Where factory:auto carries on, the next stage's trigger is what is added.
    expect(tagsOnSuccess(['factory:auto'], 'plan', { finalTag: 'factory:done' })).toEqual(['factory:auto', 'factory:implement']);
    // With no finished pull request, as before.
    expect(tagsOnSuccess([], 'release-notes', { finalTag: null })).toEqual(['factory:awaiting-review']);
  });

  it('keeps the final tag for the stages that come after a pull request only', () => {
    expect(STAGES.filter((stage) => keepsFinalTag(stage))).toEqual([
      'review',
      'fix',
      'address',
      'test',
      'release-notes',
    ]);
  });

  it('reads the final tag from the status of the newest pull request the factory opened for the item', () => {
    expect(finalTagAfter('completed')).toBe('factory:done');
    expect(finalTagAfter('abandoned')).toBe('factory:abandoned');
    expect(finalTagAfter('active')).toBeNull();
    expect(finalTagAfter(null)).toBeNull();
    expect(finalTagAfter(undefined)).toBeNull();
  });

  it('takes the conflict tag off when the pull request is finished', () => {
    expect(tagsOnPullRequestFinished(['mvp', 'factory:conflict', 'factory:awaiting-review'], 'factory:done')).toEqual(['mvp', 'factory:done']);
    expect(tagsOnPullRequestFinished([' Factory:Conflict '], 'factory:abandoned')).toEqual(['factory:abandoned']);
  });

  it('reads from the tags whether the factory is working on the item', () => {
    expect(isRunning(['mvp', ' Factory:Running '])).toBe(true);
    expect(isRunning(['mvp', ' Factory:Implementing '])).toBe(true);
    expect(isRunning(['factory:awaiting-review', 'factory:done'])).toBe(false);
    expect(isRunning([])).toBe(false);
  });
});

describe('the conflict tag', () => {
  it('is added once when a conflict is found, and taken off when it clears, with every other tag left', () => {
    expect(tagsOnConflict(['mvp', 'factory:awaiting-review'])).toEqual(['mvp', 'factory:awaiting-review', 'factory:conflict']);
    expect(tagsOnConflict(['factory:conflict'])).toEqual(['factory:conflict']);
    expect(tagsOnConflictCleared(['mvp', ' Factory:Conflict ', 'factory:awaiting-review'])).toEqual(['mvp', 'factory:awaiting-review']);
    expect(tagsOnConflictCleared(['mvp'])).toEqual(['mvp']);
  });

  it('stays through a claim, a failure and a success that merged nothing, and goes with a fix that merged the target branch', () => {
    expect(tagsOnClaim(['factory:conflict', 'factory:fix'], 'fix')).toEqual(['factory:conflict', 'factory:fixing']);
    expect(tagsOnFailure(['factory:conflict', 'factory:fixing'])).toEqual(['factory:conflict', 'factory:failed']);
    expect(tagsOnCancel(['factory:conflict', 'factory:fixing'])).toEqual(['factory:conflict']);
    expect(tagsOnSuccess(['factory:conflict', 'factory:fixing'], 'fix')).toEqual(['factory:conflict', 'factory:awaiting-review']);
    expect(tagsOnSuccess(['factory:conflict', 'factory:fixing'], 'fix', { mergedTarget: true })).toEqual(['factory:awaiting-review']);
    expect(detectTrigger(['factory:conflict'])).toBeNull();
  });
});

describe('the running tag of each stage', () => {
  const RUNNING = [
    ['triage', 'factory:triaging'],
    ['refine', 'factory:refining'],
    ['plan', 'factory:planning'],
    ['implement', 'factory:implementing'],
    ['review', 'factory:reviewing'],
    ['fix', 'factory:fixing'],
    ['address', 'factory:addressing'],
    ['test', 'factory:testing'],
    ['release-notes', 'factory:writing-release-notes'],
  ] as const;

  it.each(RUNNING)('claims an item for %s with %s, in place of its trigger', (stage, running) => {
    expect(tagsOnClaim(['mvp', `factory:${stage}`], stage)).toEqual(['mvp', running]);
    // Claimed twice, the tag is there once.
    expect(tagsOnClaim(tagsOnClaim(['mvp', `factory:${stage}`], stage), stage)).toEqual(['mvp', running]);
  });

  it.each(RUNNING)('counts an item as being worked on while %s runs (%s), and starts nothing else for it', (_stage, running) => {
    expect(isRunning(['mvp', running])).toBe(true);
    expect(isRunning([running.toUpperCase()])).toBe(true);
    for (const trigger of ['factory:triage', 'factory:refine', 'factory:plan', 'factory:implement', 'factory:review', 'factory:fix', 'factory:address', 'factory:test', 'factory:release-notes']) {
      expect(detectTrigger([running, trigger]), trigger).toBeNull();
    }
  });

  it.each(RUNNING)('clears the tag of %s (%s) on success, failure and cancel, and when its pull request is finished', (stage, running) => {
    expect(tagsOnSuccess(['mvp', running], stage)).toEqual(['mvp', 'factory:awaiting-review']);
    expect(tagsOnFailure(['mvp', running])).toEqual(['mvp', 'factory:failed']);
    expect(tagsOnCancel(['mvp', running])).toEqual(['mvp']);
    expect(tagsAfterAutomaticReview(['mvp', running])).toEqual(['mvp', 'factory:awaiting-review']);
    expect(tagsOnPullRequestFinished(['mvp', running], 'factory:done')).toEqual(['mvp', 'factory:done']);
  });

  it('replaces the running tag of one stage with the next one claimed', () => {
    expect(tagsOnClaim(['mvp', 'factory:planning', 'factory:implement'], 'implement')).toEqual(['mvp', 'factory:implementing']);
    expect(tagsOnClaim(['factory:reviewing', 'factory:awaiting-review'], 'address')).toEqual(['factory:addressing']);
  });

  it('chains with factory:auto from the running tag of a stage to the trigger of the next', () => {
    expect(tagsOnSuccess(['factory:auto', 'factory:refining'], 'refine')).toEqual(['factory:auto', 'factory:plan']);
    expect(tagsOnSuccess(['factory:auto', 'factory:planning'], 'plan')).toEqual(['factory:auto', 'factory:implement']);
    expect(tagsOnSuccess(['factory:auto', 'factory:planning'], 'plan', { holdAfterPlan: true })).toEqual(['factory:auto', 'factory:awaiting-review']);
    expect(tagsOnSuccess(['factory:auto', 'factory:implementing'], 'implement')).toEqual(['factory:auto', 'factory:review']);
  });

  it('leaves a trigger tag that only looks like a running tag alone, and the other way round', () => {
    // `factory:plan` is not `factory:planning`: a plan that is running does not lose a tag it does not own.
    expect(isRunning(['factory:plan', 'factory:test', 'factory:fix', 'factory:review'])).toBe(false);
    expect(tagsOnCancel(['factory:planning', 'factory:plan'])).toEqual(['factory:plan']);
    expect(tagsOnRefusal(['factory:plan', 'factory:planning'])).toEqual(['factory:planning']);
  });
});

describe('the one running tag of older versions', () => {
  it('still counts as running, so nothing new is started for the item', () => {
    expect(isRunning(['mvp', 'factory:running'])).toBe(true);
    expect(detectTrigger(['factory:running', 'factory:implement'])).toBeNull();
    expect(detectTrigger(['Factory:Running', 'factory:plan', 'factory:auto'])).toBeNull();
  });

  it('is never set: no transition adds it', () => {
    for (const stage of ['triage', 'refine', 'plan', 'implement', 'review', 'fix', 'address', 'test', 'release-notes'] as const) {
      expect(tagsOnClaim([`factory:${stage}`], stage)).not.toContain('factory:running');
      expect(tagsOnSuccess(['factory:auto'], stage)).not.toContain('factory:running');
    }
    for (const tags of [tagsOnAutomaticReviewQueued(['mvp']), tagsAfterAutomaticReview(['mvp']), tagsOnFailure(['mvp']), tagsOnCancel(['mvp']), tagsOnRefusal(['mvp']), tagsOnPullRequestFinished(['mvp'], 'factory:done')]) {
      expect(tags).not.toContain('factory:running');
    }
  });

  it('is cleared wherever a running tag is: success, failure, cancel, the next claim, a finished pull request', () => {
    expect(tagsOnSuccess(['mvp', 'factory:running'], 'implement')).toEqual(['mvp', 'factory:awaiting-review']);
    expect(tagsOnSuccess(['factory:auto', 'Factory:Running'], 'plan')).toEqual(['factory:auto', 'factory:implement']);
    expect(tagsOnFailure(['mvp', 'factory:running'])).toEqual(['mvp', 'factory:failed']);
    expect(tagsOnCancel(['mvp', 'factory:running'])).toEqual(['mvp']);
    expect(tagsOnClaim(['mvp', 'factory:running', 'factory:fix'], 'fix')).toEqual(['mvp', 'factory:fixing']);
    expect(tagsOnPullRequestFinished(['mvp', 'factory:running'], 'factory:abandoned')).toEqual(['mvp', 'factory:abandoned']);
  });

  it('goes together with a new running tag on an item that carries both', () => {
    const both = ['mvp', 'factory:running', 'factory:implementing'];
    expect(isRunning(both)).toBe(true);
    expect(detectTrigger([...both, 'factory:review'])).toBeNull();
    expect(tagsOnSuccess(both, 'implement')).toEqual(['mvp', 'factory:awaiting-review']);
    expect(tagsOnFailure(both)).toEqual(['mvp', 'factory:failed']);
    expect(tagsOnCancel(both)).toEqual(['mvp']);
    expect(tagsOnAutomaticReviewQueued(both)).toEqual(['mvp', 'factory:reviewing']);
    expect(tagsAfterAutomaticReview(['mvp', 'factory:running', 'factory:reviewing'])).toEqual(['mvp', 'factory:awaiting-review']);
    expect(tagsOnClaim([...both, 'factory:address'], 'address')).toEqual(['mvp', 'factory:addressing']);
    expect(tagsOnPullRequestFinished(both, 'factory:done')).toEqual(['mvp', 'factory:done']);
    // Two stages' tags at once, which only a hand edit could leave: both go as well.
    expect(tagsOnCancel(['factory:planning', 'factory:testing', 'factory:running'])).toEqual([]);
  });
});

describe('nextAutoStage', () => {
  it('follows refine, plan, implement, review and then stops', () => {
    expect(nextAutoStage('refine')).toBe('plan');
    expect(nextAutoStage('plan')).toBe('implement');
    expect(nextAutoStage('implement')).toBe('review');
    expect(nextAutoStage('review')).toBeNull();
    expect(nextAutoStage('address')).toBeNull();
    expect(nextAutoStage('fix')).toBeNull();
  });

  it('is chained to only on an item tagged factory:auto, and not after a plan held for approval', () => {
    expect(chainedStage('refine', true, false)).toBe('plan');
    expect(chainedStage('refine', false, false)).toBeNull();
    expect(chainedStage('plan', true, true)).toBeNull();
    expect(chainedStage('implement', true, true)).toBe('review');
    expect(chainedStage('review', true, false)).toBeNull();
  });

  it('stops after triage, and never moves to it: a person decides what becomes of a bug', () => {
    expect(nextAutoStage('triage')).toBeNull();
    for (const stage of ['triage', 'refine', 'plan', 'implement', 'review', 'fix', 'address', 'test', 'release-notes'] as const) {
      expect(nextAutoStage(stage)).not.toBe('triage');
    }
    // With factory:auto on the item, triage ends at awaiting review.
    expect(tagsOnSuccess(['factory:auto', 'factory:triaging'], 'triage')).toEqual(['factory:auto', 'factory:awaiting-review']);
  });

  it('never moves on from test or release notes, and never moves to them', () => {
    expect(nextAutoStage('test')).toBeNull();
    expect(nextAutoStage('release-notes')).toBeNull();
    for (const stage of ['triage', 'refine', 'plan', 'implement', 'review', 'fix', 'address', 'test', 'release-notes'] as const) {
      expect(['test', 'release-notes']).not.toContain(nextAutoStage(stage));
    }
    // With factory:auto on the item, each still ends at awaiting review.
    expect(tagsOnSuccess(['factory:auto', 'factory:running'], 'test')).toEqual(['factory:auto', 'factory:awaiting-review']);
    expect(tagsOnSuccess(['factory:auto', 'factory:running'], 'release-notes')).toEqual(['factory:auto', 'factory:awaiting-review']);
  });

  it('takes the tags of test and release notes off on claim and on refusal', () => {
    expect(tagsOnClaim(['mvp', 'factory:test', 'factory:awaiting-review'], 'test')).toEqual(['mvp', 'factory:testing']);
    expect(tagsOnClaim(['factory:release-notes'], 'release-notes')).toEqual(['factory:writing-release-notes']);
    expect(tagsOnRefusal(['mvp', 'factory:test', 'factory:release-notes'])).toEqual(['mvp']);
  });
});
