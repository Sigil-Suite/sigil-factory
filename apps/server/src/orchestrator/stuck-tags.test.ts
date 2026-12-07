// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { decideStuckTag, DEFAULT_REPAIR_INTERVAL_MS, jobBehindTags, DEFAULT_STUCK_AFTER_MS, stageOfRunningTag, stuckTagComment, tagsAfterStuck, type LatestJob, type StuckTagFacts } from './stuck-tags.js';

const NOW = 10 * 60 * 60_000;
const MINUTE = 60_000;

const job = (overrides: Partial<LatestJob> = {}): LatestJob => ({ id: '3f9a41c2-aaaa-bbbb', stage: 'implement', status: 'failed', automatic: false, createdAt: NOW - 60 * MINUTE, finishedAt: NOW - 30 * MINUTE, ...overrides });
const facts = (overrides: Partial<StuckTagFacts> = {}): StuckTagFacts => ({
  tags: ['mvp', 'factory:implementing'],
  changedAt: NOW - 60 * MINUTE,
  latest: job(),
  active: false,
  repo: 'on',
  featureRun: false,
  now: NOW,
  stuckAfterMs: DEFAULT_STUCK_AFTER_MS,
  ...overrides,
});

describe('decideStuckTag', () => {
  it('waits a quarter of an hour, and looks every ten minutes', () => {
    expect(DEFAULT_STUCK_AFTER_MS).toBe(15 * MINUTE);
    expect(DEFAULT_REPAIR_INTERVAL_MS).toBe(10 * MINUTE);
  });

  it('clears a running tag left with no job behind it, once the item and its last job have been quiet long enough', () => {
    expect(decideStuckTag(facts())).toEqual({ action: 'repair', tags: ['mvp', 'factory:failed'], cleared: ['factory:implementing'], latest: job() });
  });

  it('never touches an item whose job is queued or running, however old', () => {
    expect(decideStuckTag(facts({ active: true, changedAt: 0 }))).toEqual({ action: 'leave', why: 'active' });
  });

  it('leaves an item with no running tag', () => {
    expect(decideStuckTag(facts({ tags: ['mvp', 'factory:awaiting-review'] }))).toEqual({ action: 'leave', why: 'not-running' });
  });

  it('leaves an item that changed lately, as one does between its claim and its job', () => {
    expect(decideStuckTag(facts({ latest: null, changedAt: NOW - 14 * MINUTE }))).toEqual({ action: 'leave', why: 'recent' });
    expect(decideStuckTag(facts({ latest: null, changedAt: NOW - 15 * MINUTE }))).toMatchObject({ action: 'repair' });
  });

  it('leaves an item whose last job finished lately, as one is between the end of a job and its tags', () => {
    // The claim was long ago; the job ran for hours and has only just finished.
    expect(decideStuckTag(facts({ changedAt: NOW - 5 * 60 * MINUTE, latest: job({ finishedAt: NOW - MINUTE }) }))).toEqual({ action: 'leave', why: 'recent' });
    expect(decideStuckTag(facts({ changedAt: NOW - 5 * 60 * MINUTE, latest: job({ finishedAt: null, createdAt: NOW - MINUTE }) }))).toEqual({ action: 'leave', why: 'recent' });
  });

  it('leaves an item in a repo that is not switched on here, however old: another factory may be working on it', () => {
    expect(decideStuckTag(facts({ repo: 'off', changedAt: 0 }))).toEqual({ action: 'leave', why: 'not-ours' });
    expect(decideStuckTag(facts({ repo: 'off', latest: null, changedAt: 0 }))).toEqual({ action: 'leave', why: 'not-ours' });
  });

  it('leaves an item that names no repo only when it has no job or Feature run here on record, as a Feature of another factory has', () => {
    expect(decideStuckTag(facts({ repo: 'none', latest: null }))).toEqual({ action: 'leave', why: 'not-ours' });
    expect(decideStuckTag(facts({ repo: 'none' }))).toEqual({ action: 'repair', tags: ['mvp', 'factory:failed'], cleared: ['factory:implementing'], latest: job() });
    expect(decideStuckTag(facts({ repo: 'none', latest: null, featureRun: true }))).toEqual({ action: 'repair', tags: ['mvp', 'factory:failed'], cleared: ['factory:implementing'], latest: null });
  });

  it('clears the tag of an item in a repo switched on here though it has no job on record, as when its job was never stored', () => {
    expect(decideStuckTag(facts({ repo: 'on', latest: null }))).toEqual({ action: 'repair', tags: ['mvp', 'factory:failed'], cleared: ['factory:implementing'], latest: null });
  });

  it('leaves an item whose age is not known', () => {
    expect(decideStuckTag(facts({ changedAt: null }))).toEqual({ action: 'leave', why: 'unknown-age' });
  });

  it('takes off every running tag, the one older versions set included, whatever its case', () => {
    expect(decideStuckTag(facts({ tags: ['factory:running', ' Factory:Reviewing ', 'mvp'], latest: null }))).toEqual({ action: 'repair', tags: ['mvp', 'factory:failed'], cleared: ['factory:running', ' Factory:Reviewing '], latest: null });
  });
});

describe('decideStuckTag, when the latest job is of another stage', () => {
  it("says nothing of an earlier stage's job: the tag is cleared as one with no job behind it", () => {
    // The plan succeeded; implement's job was never stored, and its running tag was left.
    const plan = job({ stage: 'plan', status: 'succeeded' });
    expect(decideStuckTag(facts({ latest: plan }))).toEqual({ action: 'repair', tags: ['mvp', 'factory:failed'], cleared: ['factory:implementing'], latest: null });
  });

  it('still waits on the earlier job having finished lately', () => {
    expect(decideStuckTag(facts({ changedAt: NOW - 5 * 60 * MINUTE, latest: job({ stage: 'plan', finishedAt: NOW - MINUTE }) }))).toEqual({ action: 'leave', why: 'recent' });
  });
});

describe('jobBehindTags', () => {
  it("takes the latest job for a tag of its stage, or for the one tag older versions set, and not for another stage's tag", () => {
    const implement = job();
    expect(jobBehindTags(['factory:implementing'], implement)).toBe(implement);
    expect(jobBehindTags(['factory:running'], implement)).toBe(implement);
    expect(jobBehindTags(['factory:planning', 'factory:implementing'], implement)).toBe(implement);
    expect(jobBehindTags(['factory:reviewing'], implement)).toBeNull();
    expect(jobBehindTags(['factory:implementing'], null)).toBeNull();
  });
});

describe('tagsAfterStuck', () => {
  it('gives the item the status its last job would have left', () => {
    const tags = ['mvp', 'factory:auto', 'factory:planning'];
    expect(tagsAfterStuck(tags, job({ status: 'succeeded', stage: 'plan' }))).toEqual(['mvp', 'factory:auto', 'factory:awaiting-review']);
    expect(tagsAfterStuck(tags, job({ status: 'failed' }))).toEqual(['mvp', 'factory:auto', 'factory:failed']);
    expect(tagsAfterStuck(tags, job({ status: 'cancelled' }))).toEqual(['mvp', 'factory:auto']);
    expect(tagsAfterStuck(tags, null)).toEqual(['mvp', 'factory:auto', 'factory:failed']);
    // An automatic review never marks the item failed: the implementation stands.
    expect(tagsAfterStuck(['factory:reviewing'], job({ stage: 'review', automatic: true, status: 'failed' }))).toEqual(['factory:awaiting-review']);
    expect(tagsAfterStuck(['factory:reviewing'], job({ stage: 'review', automatic: true, status: 'cancelled' }))).toEqual(['factory:awaiting-review']);
  });
});

describe('stageOfRunningTag', () => {
  it('reads the stage from its running tag, and none from the old one', () => {
    expect(stageOfRunningTag(' Factory:Implementing ')).toBe('implement');
    expect(stageOfRunningTag('factory:writing-release-notes')).toBe('release-notes');
    expect(stageOfRunningTag('factory:running')).toBeNull();
  });
});

describe('stuckTagComment', () => {
  const repair = (overrides: Partial<StuckTagFacts> = {}) => {
    const decision = decideStuckTag(facts(overrides));
    if (decision.action !== 'repair') {
      throw new Error('expected a repair');
    }
    return decision;
  };

  it('says what was found, what was done and how to run the stage again', () => {
    expect(stuckTagComment('Sigil Factory', repair())).toBe(
      [
        'Sigil Factory found this work item marked `factory:implementing` with no job of its own queued or running for it, so the tag was left behind, most likely by a restart or a failed update. Its last job, 3f9a41c2 (implement), failed, but the work item was not updated afterwards.',
        '',
        "Sigil Factory has removed the tag and marked the work item `factory:failed`. To run the stage again, add the `factory:implement` tag. The job's result, if it has one, is in the dashboard.",
      ].join('\n'),
    );
  });

  it('says so when no job is on record, and when a success was never reported', () => {
    expect(stuckTagComment('Sigil Factory', repair({ latest: null }))).toContain('The factory has no job of its own on record for that tag.\n\nSigil Factory has removed the tag and marked the work item `factory:failed`. To run the stage again, add the `factory:implement` tag.');
    expect(stuckTagComment('Sigil Factory', repair({ latest: job({ status: 'succeeded' }) }))).toContain('succeeded, but the work item was not updated afterwards.\n\nSigil Factory has removed the tag and marked the work item `factory:awaiting-review`.');
    expect(stuckTagComment('Sigil Factory', repair({ latest: job({ status: 'cancelled' }) }))).toContain('was cancelled, but the work item was not updated afterwards.\n\nSigil Factory has removed the tag. To run');
    expect(stuckTagComment('Sigil Factory', repair({ latest: job({ status: 'odd' }) }))).toContain('ended as odd');
  });

  it('names no stage for the old running tag, and writes the deployment’s name as plain text', () => {
    const comment = stuckTagComment('Acme_Forge', repair({ tags: ['factory:running'], latest: null }));
    expect(comment).toContain('Acme\\_Forge found this work item marked `factory:running`');
    expect(comment).toContain('To run a stage again, add its tag, such as `factory:implement`.');
  });
});
