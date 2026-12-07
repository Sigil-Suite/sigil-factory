// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from './client.js';
import { FeatureProposalRepository, type NewFeatureProposal } from './feature-proposals.js';
import { openTestDatabase } from './testing.js';

const proposal = (over: Partial<NewFeatureProposal> = {}): NewFeatureProposal => ({ runId: 'run-1', project: 'Contoso Labs', storyId: 71, jobId: 'job-71', description: '## Goal\n\nExport the plan.', acceptanceCriteria: '- [ ] A PDF is downloaded.', rev: 5, ...over });

describe('FeatureProposalRepository', () => {
  let handle: DbHandle;
  let now: number;
  let proposals: FeatureProposalRepository;

  beforeEach(async () => {
    handle = await openTestDatabase();
    now = 1_000;
    proposals = new FeatureProposalRepository(handle.db, () => now);
  });

  afterEach(() => handle.close());

  it("keeps a story's proposal as pending: the text as Markdown, the job that made it and the revision it was written against", async () => {
    const kept = await proposals.propose(proposal());

    expect(kept).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      runId: 'run-1',
      project: 'Contoso Labs',
      storyId: 71,
      jobId: 'job-71',
      description: '## Goal\n\nExport the plan.',
      acceptanceCriteria: '- [ ] A PDF is downloaded.',
      rev: 5,
      proposedAt: 1_000,
      status: 'pending',
      reason: null,
      decidedAt: null,
      appliedRev: null,
    });
    expect(await proposals.pending('run-1')).toEqual([kept]);
    expect(await proposals.forRun('run-1')).toEqual([kept]);
  });

  it("keeps one proposal for each story of a run: a later one takes the earlier one's place, pending again, whatever had become of it", async () => {
    const first = await proposals.propose(proposal());
    await proposals.decide(first.id, { status: 'skipped', reason: 'edited' });
    now = 2_000;

    const second = await proposals.propose(proposal({ jobId: 'job-71-again', description: null, acceptanceCriteria: '- [ ] Revised.', rev: 9 }));

    expect(second).toEqual({ ...first, jobId: 'job-71-again', description: null, acceptanceCriteria: '- [ ] Revised.', rev: 9, proposedAt: 2_000 });
    expect(await proposals.forRun('run-1')).toEqual([second]);
  });

  it('lists the pending proposals of a run by story, and every proposal of it whatever became of it, apart from another run\'s', async () => {
    const third = await proposals.propose(proposal({ storyId: 73, jobId: 'job-73' }));
    const first = await proposals.propose(proposal());
    const second = await proposals.propose(proposal({ storyId: 72, jobId: 'job-72' }));
    await proposals.propose(proposal({ runId: 'run-2' }));
    await proposals.decide(second.id, { status: 'applied', appliedRev: 6 });

    expect((await proposals.pending('run-1')).map((each) => each.id)).toEqual([first.id, third.id]);
    expect((await proposals.forRun('run-1')).map((each) => [each.storyId, each.status])).toEqual([
      [71, 'pending'],
      [72, 'applied'],
      [73, 'pending'],
    ]);
    expect(await proposals.pending('no-such-run')).toEqual([]);
  });

  it('records what became of a pending proposal once: written to its story at a revision, or left out and why', async () => {
    const applied = await proposals.propose(proposal());
    const skipped = await proposals.propose(proposal({ storyId: 72, jobId: 'job-72' }));
    now = 3_000;

    expect(await proposals.decide(applied.id, { status: 'applied', appliedRev: 8 })).toBe(true);
    expect(await proposals.decide(skipped.id, { status: 'skipped', reason: 'commented' })).toBe(true);
    // Decided once: a second decision changes nothing.
    expect(await proposals.decide(applied.id, { status: 'skipped', reason: 'edited' })).toBe(false);
    expect(await proposals.decide('no-such-proposal', { status: 'applied', appliedRev: 1 })).toBe(false);

    expect(await proposals.forRun('run-1')).toEqual([
      { ...applied, status: 'applied', appliedRev: 8, reason: null, decidedAt: 3_000 },
      { ...skipped, status: 'skipped', appliedRev: null, reason: 'commented', decidedAt: 3_000 },
    ]);
    expect(await proposals.pending('run-1')).toEqual([]);
  });

  it("takes back a story's pending proposal, and leaves one that was applied or skipped, and another story's, as it is", async () => {
    const pending = await proposals.propose(proposal());
    const applied = await proposals.propose(proposal({ storyId: 72, jobId: 'job-72' }));
    const other = await proposals.propose(proposal({ storyId: 73, jobId: 'job-73' }));
    await proposals.decide(applied.id, { status: 'applied', appliedRev: 6 });
    now = 4_000;

    await proposals.withdraw('run-1', 71);
    await proposals.withdraw('run-1', 72);
    await proposals.withdraw('run-1', 99);

    expect((await proposals.forRun('run-1')).map((each) => [each.storyId, each.status, each.decidedAt])).toEqual([
      [71, 'withdrawn', 4_000],
      [72, 'applied', 1_000],
      [73, 'pending', null],
    ]);
    expect(await proposals.pending('run-1')).toEqual([other]);
    expect((await proposals.forRun('run-1'))[0]).toMatchObject({ id: pending.id });
  });
});
