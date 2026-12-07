// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { decideCatchUp, isCatchUpJob, type CatchUpFacts } from './feature-catch-up.js';

const facts = (set: Partial<CatchUpFacts> = {}): CatchUpFacts => ({ enabled: true, defaultHead: 'main2', featureHead: 'feat1', branchSeen: true, caughtUpTo: 'main1', ...set });

describe('decideCatchUp', () => {
  it('queues a catch-up when the default branch has moved on since the run last caught up', () => {
    expect(decideCatchUp(facts())).toEqual({ action: 'queue', commit: 'main2' });
  });

  it('queues one the first time the run looks at a Feature branch already on the remote', () => {
    expect(decideCatchUp(facts({ caughtUpTo: null }))).toEqual({ action: 'queue', commit: 'main2' });
  });

  it('does nothing when the run has caught up to the default branch as it is, or tried to', () => {
    expect(decideCatchUp(facts({ caughtUpTo: 'main2' }))).toEqual({ action: 'none' });
  });

  it('does nothing when the setting is off', () => {
    expect(decideCatchUp(facts({ enabled: false }))).toEqual({ action: 'none' });
  });

  it('does nothing when the default branch could not be read', () => {
    expect(decideCatchUp(facts({ defaultHead: null }))).toEqual({ action: 'none' });
  });

  it('notes the default branch as caught up to while the Feature branch is not made yet, which is made from it', () => {
    expect(decideCatchUp(facts({ branchSeen: false, featureHead: null, caughtUpTo: null }))).toEqual({ action: 'record', commit: 'main2' });
  });

  it('notes it with no job when the Feature branch is at the default branch itself', () => {
    expect(decideCatchUp(facts({ featureHead: 'main2' }))).toEqual({ action: 'record', commit: 'main2' });
  });

  it('leaves a Feature branch the remote has lost to the job that finds it so', () => {
    expect(decideCatchUp(facts({ featureHead: null }))).toEqual({ action: 'none' });
  });
});

describe('isCatchUpJob', () => {
  it("is a fix of a Feature queued by implement, and nothing else", () => {
    const job = { stage: 'fix', triggerTag: 'factory:implement', workItemType: 'Feature' };
    expect(isCatchUpJob(job)).toBe(true);
    expect(isCatchUpJob({ ...job, workItemType: 'User Story' })).toBe(false);
    expect(isCatchUpJob({ ...job, workItemType: null })).toBe(false);
    expect(isCatchUpJob({ ...job, triggerTag: 'factory:fix' })).toBe(false);
    expect(isCatchUpJob({ ...job, stage: 'review' })).toBe(false);
  });
});
