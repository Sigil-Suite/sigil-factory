// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FeatureRunChild } from '../orchestrator/feature-runs.js';
import type { DbHandle } from './client.js';
import { FeatureRunRepository, type FeatureRunStart } from './feature-runs.js';
import { featureRuns } from './schema.js';
import { openTestDatabase } from './testing.js';

const PROJECT = 'Contoso Labs';
const story = (id: number, over: Partial<FeatureRunChild> = {}): FeatureRunChild => ({ id, type: 'User Story', kind: 'story', title: `Story ${id}`, state: 'New', open: true, repo: 'Contoso Web', assignedTo: null, ...over });
const start = (over: Partial<FeatureRunStart> = {}): FeatureRunStart => ({ project: PROJECT, featureId: 670, featureTitle: 'Feature runs', repo: 'Contoso Web', phase: 'refine', state: 'waiting', startedBy: 'ana@example.com', children: [story(671)], ...over });

describe('FeatureRunRepository', () => {
  let handle: DbHandle;
  let now: number;
  let runs: FeatureRunRepository;

  beforeEach(async () => {
    handle = await openTestDatabase();
    now = 1_000;
    runs = new FeatureRunRepository(handle.db, () => now);
  });

  afterEach(() => handle.close());

  it("creates a Feature's run with its repo, phase, state and children as read, and finds it by the Feature and by its ID", async () => {
    const run = await runs.start(start());

    expect(run).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      project: PROJECT,
      featureId: 670,
      featureTitle: 'Feature runs',
      repo: 'Contoso Web',
      phase: 'refine',
      state: 'waiting',
      startedBy: 'ana@example.com',
      phaseStartedBy: 'ana@example.com',
      phaseStartedAt: 1_000,
      phaseJobs: [],
      approvedPlan: null,
      children: [story(671)],
      childrenReadAt: 1_000,
      // Refine comes before there is a Feature branch.
      branch: null,
      branchSeenAt: null,
      // Nothing is noted of bugs and changes under the Feature until implement.
      triagedBugs: [],
      appendedStories: [],
      planWithdrawnAt: null,
      // No story is parked until implement skips one (story 677).
      parked: [],
      // No pull request into the default branch until the run reaches review (story 679).
      pullRequestId: null,
      pullRequestUrl: null,
      resolvedState: null,
      // factory:auto has started no fix or address round on that pull request (story 680).
      autoRounds: 0,
      // The Feature branch has not been brought up to date with the default branch.
      caughtUpTo: null,
      catchUpJobId: null,
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    expect(await runs.find(PROJECT, 670)).toEqual(run);
    expect(await runs.get(run.id)).toEqual(run);
    expect(await runs.find(PROJECT, 671)).toBeUndefined();
    expect(await runs.find('Another Project', 670)).toBeUndefined();
    expect(await runs.get('no-such-run')).toBeUndefined();
  });

  it("counts factory:auto's fix and address rounds on the run (story 680)", async () => {
    const run = await runs.start(start());
    now = 2_000;
    await runs.setAutoRounds(run.id, 2);
    expect(await runs.get(run.id)).toMatchObject({ autoRounds: 2, updatedAt: 2_000 });
    await runs.setAutoRounds(run.id, 0);
    expect((await runs.get(run.id))!.autoRounds).toBe(0);
  });

  it('continues the run a Feature has: the same run, with the phase, state, repo and children as read now, under who asked for the phase', async () => {
    const first = await runs.start(start());
    now = 2_000;

    const second = await runs.start(start({ featureTitle: 'Feature runs, renamed', repo: 'Other Repo', phase: 'plan', state: 'running', startedBy: 'ben@example.com', children: [story(671, { state: 'Active' }), story(672)] }));

    expect(second).toEqual({
      ...first,
      featureTitle: 'Feature runs, renamed',
      repo: 'Other Repo',
      phase: 'plan',
      state: 'running',
      phaseStartedBy: 'ben@example.com',
      phaseStartedAt: 2_000,
      children: [story(671, { state: 'Active' }), story(672)],
      childrenReadAt: 2_000,
      updatedAt: 2_000,
    });
    // Who started the run, and when, stay.
    expect(second).toMatchObject({ id: first.id, startedBy: 'ana@example.com', createdAt: 1_000 });
    expect(await handle.db.select().from(featureRuns)).toHaveLength(1);
  });

  it('keeps one run for each Feature, and the same Feature number in another project apart', async () => {
    const [one, two] = await Promise.all([runs.start(start()), runs.start(start({ phase: 'plan' }))]);
    const elsewhere = await runs.start(start({ project: 'Another Project' }));
    const other = await runs.start(start({ featureId: 700 }));

    expect(one.id).toBe(two.id);
    expect(new Set([one.id, elsewhere.id, other.id]).size).toBe(3);
    expect(await handle.db.select().from(featureRuns)).toHaveLength(3);
  });

  it("moves a run to a state, and leaves everything else of it and every other run as it was", async () => {
    const run = await runs.start(start({ state: 'running' }));
    const other = await runs.start(start({ featureId: 700, state: 'running' }));
    now = 3_000;

    await runs.setState(run.id, 'stopped');

    expect(await runs.get(run.id)).toEqual({ ...run, state: 'stopped', updatedAt: 3_000 });
    expect(await runs.get(other.id)).toEqual(other);
  });

  it("records the jobs a phase queued, and starts the next phase with none", async () => {
    const run = await runs.start(start({ state: 'running' }));
    now = 2_000;

    await runs.setPhaseJobs(run.id, [
      { workItemId: 670, jobId: 'job-own' },
      { workItemId: 671, jobId: 'job-story' },
    ]);

    expect(await runs.get(run.id)).toEqual({ ...run, phaseJobs: [{ workItemId: 670, jobId: 'job-own' }, { workItemId: 671, jobId: 'job-story' }], updatedAt: 2_000 });
    expect((await runs.start(start({ phase: 'plan', state: 'running' }))).phaseJobs).toEqual([]);
  });

  it('ends the phase a run is running once, and says whether it did: not for another phase, nor for a run that is not running', async () => {
    const run = await runs.start(start({ state: 'running' }));
    const other = await runs.start(start({ featureId: 700, state: 'running' }));
    now = 4_000;

    expect(await runs.endPhase(run.id, 'plan', 'waiting')).toBe(false);
    // Two jobs end at once: one of them ends the phase.
    expect((await Promise.all([runs.endPhase(run.id, 'refine', 'waiting'), runs.endPhase(run.id, 'refine', 'stopped')])).sort()).toEqual([false, true]);
    expect(await runs.endPhase(run.id, 'refine', 'stopped')).toBe(false);
    expect(await runs.endPhase('no-such-run', 'refine', 'waiting')).toBe(false);

    expect(await runs.get(run.id)).toEqual({ ...run, state: 'waiting', updatedAt: 4_000 });
    expect(await runs.get(other.id)).toEqual(other);
  });
  it('keeps the approved Plan only while the run waits in plan, keeps it into the next phase, and takes it back when plan starts anew', async () => {
    const plan = { planId: 901, planType: 'Plan', approvedRev: 4, sha256: 'ab'.repeat(32), approvedBy: 'Ana Lima', approvedAt: '2026-12-05T10:00:00.000Z', order: [672, 671], stuck: { action: 'skip' as const, retries: 1 } };
    const running = await runs.start(start({ phase: 'plan', state: 'running' }));
    expect(await runs.approvePlan(running.id, plan)).toBe(false);
    await runs.setState(running.id, 'waiting');
    now = 5_000;

    expect(await runs.approvePlan(running.id, plan)).toBe(true);

    expect(await runs.get(running.id)).toMatchObject({ approvedPlan: plan, updatedAt: 5_000 });
    // Implement keeps it; plan started anew takes it back.
    expect((await runs.start(start({ phase: 'implement', state: 'waiting' }))).approvedPlan).toEqual(plan);
    expect(await runs.approvePlan(running.id, plan)).toBe(false);
    expect((await runs.start(start({ phase: 'plan', state: 'running' }))).approvedPlan).toBeNull();
  });

  it("gives a run that reaches implement its Feature branch's name, from the title as it is then, and keeps that name whatever the title becomes", async () => {
    const refined = await runs.start(start({ phase: 'refine' }));
    const planned = await runs.start(start({ phase: 'plan' }));
    expect([refined.branch, planned.branch]).toEqual([null, null]);

    const implementing = await runs.start(start({ phase: 'implement', featureTitle: 'Feature runs: from tags' }));
    const reviewing = await runs.start(start({ phase: 'review', featureTitle: 'Renamed since' }));

    expect(implementing).toMatchObject({ id: refined.id, branch: 'feature/670-feature-runs-from-tags', branchSeenAt: null });
    expect(reviewing).toMatchObject({ featureTitle: 'Renamed since', branch: 'feature/670-feature-runs-from-tags' });
    // A run that starts at a later phase is given it at once.
    expect((await runs.start(start({ featureId: 700, phase: 'fix', featureTitle: 'Export' }))).branch).toBe('feature/700-export');
  });

  it('starts a finished run afresh on its Feature branch: the branch is made again, with no pull request and no rounds, and the approved Plan kept (review A8)', async () => {
    const planned = await runs.start(start({ phase: 'plan', state: 'waiting' }));
    const plan = { planId: 901, planType: 'Plan', approvedRev: 4, sha256: 'ab'.repeat(32), approvedBy: 'Ana Lima', approvedAt: '2026-12-05T10:00:00.000Z', order: [671], stuck: null };
    expect(await runs.approvePlan(planned.id, plan)).toBe(true);
    const run = await runs.start(start({ phase: 'implement', state: 'waiting' }));
    await runs.markBranchSeen(run.id);
    expect(await runs.enterPhase(run.id, { phase: 'implement', states: ['waiting'] }, 'review')).toBe(true);
    await runs.recordPullRequest(run.id, { id: 31, url: 'https://example/pr/31' });
    await runs.recordResolvedState(run.id, 'Resolved');
    await runs.setAutoRounds(run.id, 2);
    await runs.recordCaughtUp(run.id, 'main1');
    // Not finished: a later phase keeps all of it.
    expect(await runs.start(start({ phase: 'address', state: 'running' }))).toMatchObject({ branchSeenAt: 1_000, pullRequestId: 31, autoRounds: 2, caughtUpTo: 'main1' });
    await runs.setState(run.id, 'finished');

    now = 2_000;
    const again = await runs.start(start({ phase: 'implement', state: 'running', children: [story(671), story(672)] }));
    expect(again).toMatchObject({ id: run.id, state: 'running', branch: run.branch, branchSeenAt: null, pullRequestId: null, pullRequestUrl: null, resolvedState: null, autoRounds: 0, caughtUpTo: null, catchUpJobId: null, approvedPlan: plan });
  });

  it('notes the default branch the Feature branch caught up to, and claims and lets go of one catch-up job at a time', async () => {
    const run = await runs.start(start({ phase: 'implement', state: 'running' }));
    await runs.recordCaughtUp(run.id, 'main1');
    expect(await runs.get(run.id)).toMatchObject({ caughtUpTo: 'main1', catchUpJobId: null });

    now = 2_000;
    expect(await runs.claimCatchUp(run.id, 'job-1', 'main2')).toBe(true);
    expect(await runs.claimCatchUp(run.id, 'job-2', 'main3')).toBe(false);
    expect(await runs.get(run.id)).toMatchObject({ caughtUpTo: 'main2', catchUpJobId: 'job-1', updatedAt: 2_000 });
    // Only the job the run waits on lets it go, once.
    expect(await runs.endCatchUp(run.id, 'job-2')).toBe(false);
    expect(await runs.endCatchUp(run.id, 'job-1')).toBe(true);
    expect(await runs.endCatchUp(run.id, 'job-1')).toBe(false);
    expect(await runs.get(run.id)).toMatchObject({ caughtUpTo: 'main2', catchUpJobId: null });
    expect(await runs.claimCatchUp(run.id, 'job-2', 'main3')).toBe(true);
  });

  it('stores a branch for a run that has none, and gives back the one a run has', async () => {
    const run = await runs.start(start({ phase: 'plan' }));

    expect(await runs.ensureBranch(run.id, 'feature/670-feature-runs')).toBe('feature/670-feature-runs');
    expect(await runs.ensureBranch(run.id, 'feature/670-another-name')).toBe('feature/670-feature-runs');
    expect((await runs.get(run.id))!.branch).toBe('feature/670-feature-runs');
    // A run that is not there stores nothing, and the name asked for comes back.
    expect(await runs.ensureBranch('no-such-run', 'feature/1-x')).toBe('feature/1-x');
  });

  it('records when the remote first had the Feature branch, once, and a continued run keeps it', async () => {
    const run = await runs.start(start({ phase: 'implement', state: 'running' }));
    const other = await runs.start(start({ featureId: 700, phase: 'implement' }));
    now = 2_000;
    await runs.markBranchSeen(run.id);
    now = 3_000;
    await runs.markBranchSeen(run.id);

    expect((await runs.get(run.id))!.branchSeenAt).toBe(2_000);
    expect((await runs.get(other.id))!.branchSeenAt).toBeNull();
    expect(await runs.start(start({ phase: 'review' }))).toMatchObject({ id: run.id, branch: 'feature/670-feature-runs', branchSeenAt: 2_000 });
  });

  it('records each bug it has triaged and each story it appended once, even when two ask at once, and takes back a triage that was not queued', async () => {
    const run = await runs.start(start({ phase: 'implement', state: 'running' }));
    now = 2_000;

    expect((await Promise.all([runs.claimTriage(run.id, 81), runs.claimTriage(run.id, 81)])).sort()).toEqual([false, true]);
    expect(await runs.claimTriage(run.id, 82)).toBe(true);
    expect(await runs.appendStory(run.id, 75)).toBe(true);
    expect(await runs.appendStory(run.id, 75)).toBe(false);
    expect(await runs.appendStory(run.id, 74)).toBe(true);
    expect(await runs.get(run.id)).toMatchObject({ triagedBugs: [81, 82], appendedStories: [75, 74], updatedAt: 2_000 });

    await runs.releaseTriage(run.id, 81);
    expect((await runs.get(run.id))!.triagedBugs).toEqual([82]);
    expect(await runs.claimTriage(run.id, 81)).toBe(true);
    expect(await runs.claimTriage('no-such-run', 81)).toBe(false);
    expect((await runs.triagedBug(run.project, 82))?.id).toBe(run.id);
    expect(await runs.triagedBug(run.project, 83)).toBeUndefined();
    expect(await runs.triagedBug('Another project', 82)).toBeUndefined();
  });

  it('waits for a Plan taken back during implement to be approved again, keeps the new one, and forgets what it noted against the old one when plan starts anew', async () => {
    const plan = { planId: 901, planType: 'Plan', approvedRev: 4, sha256: 'ab'.repeat(32), approvedBy: 'Ana Lima', approvedAt: '2026-12-05T10:00:00.000Z', order: [672, 671], stuck: null };
    const refined = await runs.start(start());
    expect(await runs.withdrawPlan(refined.id)).toBe(false);
    const run = await runs.start(start({ phase: 'implement', state: 'running' }));
    await runs.appendStory(run.id, 675);
    now = 3_000;

    expect(await runs.withdrawPlan(run.id)).toBe(true);
    now = 4_000;
    expect(await runs.withdrawPlan(run.id)).toBe(false);
    expect((await runs.get(run.id))!.planWithdrawnAt).toBe(3_000);
    // Approved again: only once the run waits.
    expect(await runs.approvePlan(run.id, plan)).toBe(false);
    await runs.setState(run.id, 'waiting');
    expect(await runs.approvePlan(run.id, { ...plan, order: [671, 672, 675] })).toBe(true);
    expect(await runs.get(run.id)).toMatchObject({ approvedPlan: { order: [671, 672, 675] }, planWithdrawnAt: null, appendedStories: [675] });
    // Not taken back, it is not approved again.
    expect(await runs.approvePlan(run.id, plan)).toBe(false);

    await runs.withdrawPlan(run.id);
    expect(await runs.start(start({ phase: 'plan', state: 'running' }))).toMatchObject({ approvedPlan: null, appendedStories: [], planWithdrawnAt: null });
  });

  it('lists the runs whose Feature branch is in use: in implement or later, and not finished', async () => {
    await runs.start(start({ featureId: 1, phase: 'plan' }));
    const implementing = await runs.start(start({ featureId: 2, phase: 'implement', state: 'running' }));
    const reviewing = await runs.start(start({ featureId: 3, phase: 'review', state: 'stopped' }));
    const finished = await runs.start(start({ featureId: 4, phase: 'release-notes' }));
    await runs.setState(finished.id, 'finished');

    expect((await runs.withFeatureBranch()).map((run) => run.id).sort()).toEqual([implementing.id, reviewing.id].sort());
  });

  it('parks stories once each, keeping the order they were parked in, and un-parks them all at once', async () => {
    const run = await runs.start(start());
    const reason = { kind: 'stage-failed' as const, step: 'implement' as const, status: 'failed' as const, error: 'It failed.' };
    expect(await runs.park(run.id, [{ storyId: 72, title: 'Two', stuck: reason, parkedAt: 5 }, { storyId: 73, title: 'Three', dependsOn: 72, parkedAt: 5 }])).toHaveLength(2);
    const parked = await runs.park(run.id, [{ storyId: 73, title: 'Three', dependsOn: 71, parkedAt: 9 }, { storyId: 71, title: 'One', stuck: reason, parkedAt: 9 }]);
    expect(parked.map((story) => [story.storyId, story.dependsOn, story.parkedAt])).toEqual([[72, undefined, 5], [73, 72, 5], [71, undefined, 9]]);
    expect((await runs.get(run.id))!.parked).toEqual(parked);

    expect(await runs.unpark(run.id)).toEqual(parked);
    expect((await runs.get(run.id))!.parked).toEqual([]);
    expect(await runs.unpark('no-such-run')).toEqual([]);
  });

  it("moves a run to another phase only from the phase and states given, and records and finds the Feature's pull request", async () => {
    const run = await runs.start(start({ phase: 'implement', state: 'running' }));

    // Implement still waiting is not moved; implement running is, once.
    expect(await runs.enterPhase(run.id, { phase: 'implement', states: ['waiting'] }, 'review')).toBe(false);
    now = 2_000;
    expect(await runs.enterPhase(run.id, { phase: 'implement', states: ['running'] }, 'review')).toBe(true);
    expect(await runs.enterPhase(run.id, { phase: 'implement', states: ['running'] }, 'review')).toBe(false);
    expect(await runs.get(run.id)).toMatchObject({ phase: 'review', state: 'running', phaseJobs: [], phaseStartedAt: 2_000 });

    await runs.recordPullRequest(run.id, { id: 9, url: 'https://example/pr/9' });
    await runs.recordResolvedState(run.id, 'Resolved');
    expect(await runs.get(run.id)).toMatchObject({ pullRequestId: 9, pullRequestUrl: 'https://example/pr/9', resolvedState: 'Resolved' });
    expect((await runs.byPullRequest(PROJECT, 'Contoso Web', 9))?.id).toBe(run.id);
    expect(await runs.byPullRequest(PROJECT, 'Another Repo', 9)).toBeUndefined();
    expect(await runs.byPullRequest(PROJECT, 'Contoso Web', 10)).toBeUndefined();
  });
});
