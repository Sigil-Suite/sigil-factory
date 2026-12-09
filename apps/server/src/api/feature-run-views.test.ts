// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { FeatureRunRow, FeatureRunStoryRow, JobRow } from '../db/schema.js';
import { branchUrl, featureRunView, jobFeatureRun, storyProgress } from './feature-run-views.js';

const ORG = 'https://dev.azure.com/acme';

const run = (over: Partial<FeatureRunRow> = {}): FeatureRunRow =>
  ({
    id: 'run-1',
    project: 'Contoso Labs',
    featureId: 70,
    featureTitle: 'Export',
    repo: 'Contoso Web',
    phase: 'implement',
    state: 'running',
    startedBy: 'owner@example.com',
    phaseStartedBy: 'owner@example.com',
    phaseStartedAt: 1,
    createdAt: 1,
    updatedAt: 2,
    children: [
      { id: 71, type: 'User Story', kind: 'story', title: 'Columns', state: 'Active', open: true, repo: 'Contoso Web', assignedTo: null },
      { id: 72, type: 'User Story', kind: 'story', title: 'CSV', state: 'Resolved', open: true, resolved: true, repo: 'Contoso Web', assignedTo: null },
      { id: 73, type: 'User Story', kind: 'story', title: 'Excel', state: 'Active', open: true, repo: 'Contoso Web', assignedTo: null },
      { id: 74, type: 'User Story', kind: 'story', title: 'Styles', state: 'New', open: true, repo: 'Contoso Web', assignedTo: null },
      { id: 75, type: 'User Story', kind: 'story', title: 'Old', state: 'Removed', open: false, repo: 'Contoso Web', assignedTo: null },
      { id: 76, type: 'User Story', kind: 'story', title: 'Later', state: 'New', open: true, repo: 'Contoso Web', assignedTo: null },
      { id: 80, type: 'Bug', kind: 'bug', title: 'Crash', state: 'New', open: true, repo: 'Contoso Web', assignedTo: null },
    ],
    branch: 'feature/70-export',
    approvedPlan: { planId: 90, planType: 'Plan', approvedRev: 1, sha256: '', approvedBy: 'owner@example.com', approvedAt: '', order: [72, 71, 73, 74, 75], stuck: null },
    parked: [
      { storyId: 73, title: 'Excel', stuck: { kind: 'no-pull-request', step: 'implement' }, parkedAt: 3 },
      { storyId: 74, title: 'Styles', dependsOn: 73, parkedAt: 3 },
    ],
    triagedBugs: [],
    appendedStories: [],
    planWithdrawnAt: null,
    pullRequestId: null,
    pullRequestUrl: null,
    resolvedState: null,
    autoRounds: 0,
    ...over,
  }) as FeatureRunRow;

const row = (storyId: number, over: Partial<FeatureRunStoryRow> = {}): FeatureRunStoryRow => ({ storyId, step: 'plan', stuck: null, pullRequestId: null, ...over }) as FeatureRunStoryRow;
const job = (id: string, workItemId: number, over: Partial<JobRow> = {}): JobRow => ({ id, workItemId, startedAt: 1, costUsd: 1, featureRunId: 'run-1', project: 'Contoso Labs', stage: 'implement', status: 'succeeded', ...over }) as JobRow;

describe('storyProgress', () => {
  it('says where a story stands from its record', () => {
    expect(storyProgress(row(1, { step: 'merged' }), false, true)).toBe('merged');
    expect(storyProgress(row(1, { step: 'dropped' }), false, false)).toBe('left-out');
    expect(storyProgress(row(1, { step: 'review' }), true, true)).toBe('parked');
    expect(storyProgress(row(1, { step: 'review', stuck: { kind: 'abandoned', pullRequestId: 1 } }), false, true)).toBe('stopped');
    expect(storyProgress(row(1, { step: 'review' }), false, true)).toBe('building');
    expect(storyProgress(undefined, false, true)).toBe('not-started');
    expect(storyProgress(undefined, false, false)).toBe('left-out');
  });
});

describe('featureRunView', () => {
  it('lists the stories in the Build order, then the rest, with where each stands, its pull request and its jobs', () => {
    const rows = [row(72, { step: 'merged', pullRequestId: 172 }), row(71, { step: 'review', pullRequestId: 171 }), row(73, { step: 'implement', stuck: { kind: 'no-pull-request', step: 'implement' } })];
    const jobs = [job('f', 70, { stage: 'plan' }), job('a', 72, { costUsd: 0.5 }), job('b', 71, { startedAt: null, costUsd: 0, status: 'queued' })];
    const view = featureRunView(run(), rows, jobs, ORG);
    expect(view.stories.map((story) => [story.id, story.progress, story.step, story.stuck, story.dependsOn])).toEqual([
      [72, 'merged', null, null, null],
      [71, 'building', 'review', null, null],
      [73, 'parked', 'implement', 'its implement step ended with no pull request for the story.', null],
      [74, 'parked', null, null, 73],
      [75, 'left-out', null, null, null],
      [76, 'not-started', null, null, null],
    ]);
    expect(view.stories[0]).toMatchObject({ title: 'CSV', state: 'Resolved', url: `${ORG}/Contoso%20Labs/_workitems/edit/72`, pullRequestUrl: `${ORG}/Contoso%20Labs/_git/Contoso%20Web/pullrequest/172` });
    expect(view.stories[0]!.jobs.map((each) => [each.id, each.featureRun])).toEqual([['a', { id: 'run-1', featureId: 70, featureTitle: 'Export' }]]);
    expect(view.featureJobs.map((each) => each.id)).toEqual(['f']);
    expect(view.totals).toEqual({ jobs: 2, costUsd: 1.5 });
    expect(view).toMatchObject({ branch: 'feature/70-export', branchUrl: `${ORG}/Contoso%20Labs/_git/Contoso%20Web?version=GBfeature%2F70-export`, plan: { id: 90, type: 'Plan', approvedBy: 'owner@example.com', url: `${ORG}/Contoso%20Labs/_workitems/edit/90` }, featureUrl: `${ORG}/Contoso%20Labs/_workitems/edit/70` });
  });

  it('shows a run before implement: no branch, no Plan, its stories as the children give them, and no links without the organization', () => {
    const view = featureRunView(run({ phase: 'refine', state: 'waiting', branch: null, approvedPlan: null, parked: [] }), [], [], null);
    expect(view).toMatchObject({ branch: null, branchUrl: null, plan: null, featureUrl: null, totals: { jobs: 0, costUsd: 0 } });
    expect(view.stories.map((story) => story.id)).toEqual([71, 72, 73, 74, 75, 76]);
    expect(view.stories[0]!.url).toBeNull();
    expect(branchUrl(null, 'P', 'R', 'b')).toBeNull();
  });

  it('names a story it started that the children no longer show, by its parked title or by nothing', () => {
    const view = featureRunView(run({ children: [], approvedPlan: null, parked: [{ storyId: 77, title: 'Gone', dependsOn: 73, parkedAt: 1 }] }), [row(77), row(78)], [], ORG);
    expect(view.stories.map((story) => [story.id, story.title, story.type, story.state])).toEqual([
      [77, 'Gone', 'User Story', ''],
      [78, '', 'User Story', ''],
    ]);
    expect(jobFeatureRun(run())).toEqual({ id: 'run-1', featureId: 70, featureTitle: 'Export' });
  });

  it('puts the stories added since the Plan was approved at the end of the Build order', () => {
    const view = featureRunView(run({ appendedStories: [76] }), [], [], ORG);
    expect(view.stories.map((story) => story.id)).toEqual([72, 71, 73, 74, 75, 76]);
    const added = featureRunView(run({ approvedPlan: { ...run().approvedPlan!, order: [72] }, appendedStories: [76, 71] }), [], [], ORG);
    expect(added.stories.map((story) => story.id)).toEqual([72, 76, 71, 73, 74, 75]);
  });

  it('lists apart the bugs the run builds and those nobody has decided on, with whether each was triaged', () => {
    const bug = (id: number, state: string, over: object = {}) => ({ id, type: 'Bug', kind: 'bug' as const, title: `Bug ${id}`, state, open: true, repo: null, assignedTo: null, ...over });
    const children = [
      ...run().children.filter((child) => child.kind === 'story'),
      bug(80, 'New'),
      bug(81, 'New'),
      bug(82, 'Active'),
      bug(83, 'Active'),
      bug(84, 'Resolved', { resolved: true }),
      bug(85, 'Closed', { open: false }),
      bug(86, 'Committed'),
    ];
    const rows = [row(83, { step: 'review', pullRequestId: 183 }), row(84, { step: 'merged' })];
    const view = featureRunView(run({ children, triagedBugs: [80] }), rows, [job('c', 83)], ORG);
    expect(view.stories.map((story) => story.id)).toEqual([72, 71, 73, 74, 75, 76]);
    expect(view.bugs.map((each) => [each.id, each.type, each.progress, each.step, each.jobs.length])).toEqual([
      [82, 'Bug', 'not-started', null, 0],
      [83, 'Bug', 'building', 'review', 1],
      [84, 'Bug', 'merged', null, 0],
    ]);
    expect(view.undecidedBugs).toEqual([
      { id: 80, title: 'Bug 80', state: 'New', url: `${ORG}/Contoso%20Labs/_workitems/edit/80`, triaged: true },
      { id: 81, title: 'Bug 81', state: 'New', url: `${ORG}/Contoso%20Labs/_workitems/edit/81`, triaged: false },
    ]);
  });

  it("sorts the bugs by their States' categories, as Scrum's process gives them: Approved is undecided, Committed is being fixed", () => {
    const scrum = [
      { name: 'New', category: 'Proposed' },
      { name: 'Approved', category: 'Proposed' },
      { name: 'Committed', category: 'InProgress' },
      { name: 'Done', category: 'Completed' },
      { name: 'Removed', category: 'Removed' },
    ];
    const bug = (id: number, state: string, open = true) => ({ id, type: 'Bug', kind: 'bug' as const, title: `Bug ${id}`, state, open, repo: null, assignedTo: null });
    const children = [bug(80, 'New'), bug(81, 'Approved'), bug(82, 'Committed'), bug(83, 'Committed'), bug(84, 'Done', false), bug(85, 'Removed', false)];
    const statesOf = (type: string) => (type === 'Bug' ? scrum : []);
    const view = featureRunView(run({ children, triagedBugs: [81] }), [row(83, { step: 'implement' }), row(84, { step: 'merged' })], [], null, false, statesOf);
    expect(view.undecidedBugs.map((each) => [each.id, each.state, each.triaged])).toEqual([
      [80, 'New', false],
      [81, 'Approved', true],
    ]);
    expect(view.bugs.map((each) => [each.id, each.progress])).toEqual([
      [82, 'not-started'],
      [83, 'building'],
      [84, 'merged'],
    ]);
    // Without the States, Scrum's own names are not known: Approved and Committed fall in neither list, as the run judges them by Agile's.
    const unread = featureRunView(run({ children }), [], [], null);
    expect([unread.undecidedBugs.map((each) => each.id), unread.bugs.map((each) => each.id)]).toEqual([[80], []]);
  });

  it('leaves out a bug that names another repo, New or Active (review B2)', () => {
    const bug = (id: number, state: string, repo: string | null) => ({ id, type: 'Bug', kind: 'bug' as const, title: `Bug ${id}`, state, open: true, repo, assignedTo: null });
    const view = featureRunView(run({ children: [bug(80, 'New', 'contoso web'), bug(81, 'New', 'Sigil Docs'), bug(82, 'Active', 'Sigil Docs'), bug(83, 'Active', null)] }), [], [], null);
    expect([view.undecidedBugs.map((each) => each.id), view.bugs.map((each) => each.id)]).toEqual([[80], [83]]);
  });

  it('shows the pull request into the default branch once the run has opened it', () => {
    expect(featureRunView(run(), [], [], ORG).pullRequest).toBeNull();
    expect(featureRunView(run({ phase: 'review', pullRequestId: 300, pullRequestUrl: 'https://dev.azure.com/acme/pr/300' }), [], [], ORG).pullRequest).toEqual({ id: 300, url: 'https://dev.azure.com/acme/pr/300' });
    expect(featureRunView(run({ phase: 'review', pullRequestId: 300 }), [], [], ORG).pullRequest).toEqual({ id: 300, url: `${ORG}/Contoso%20Labs/_git/Contoso%20Web/pullrequest/300` });
  });

  it("says when factory:auto took the Plan as written, and the rounds it has started on the Feature's pull request (story 680)", () => {
    const written = { planId: 90, planType: 'Plan', approvedRev: 1, sha256: '', approvedBy: '', approvedAt: '', order: [72], stuck: null, withoutApproval: true };
    expect(featureRunView(run({ approvedPlan: written }), [], [], ORG).plan).toMatchObject({ id: 90, approvedBy: '', withoutApproval: true });
    expect(featureRunView(run(), [], [], ORG)).toMatchObject({ plan: { withoutApproval: false }, autoRounds: 0 });
    expect(featureRunView(run({ phase: 'review', pullRequestId: 300, autoRounds: 2 }), [], [], ORG).autoRounds).toBe(2);
  });

  it('says when the run waits for its Plan to be approved again, and when the factory holds its next story', () => {
    expect(featureRunView(run(), [], [], ORG)).toMatchObject({ planWithdrawn: false, held: false });
    expect(featureRunView(run({ planWithdrawnAt: 5 }), [], [], ORG, true)).toMatchObject({ planWithdrawn: true, held: true });
    expect(featureRunView(run({ state: 'waiting' }), [], [], ORG, true).held).toBe(false);
    expect(featureRunView(run({ phase: 'plan' }), [], [], ORG, true).held).toBe(false);
  });
});
