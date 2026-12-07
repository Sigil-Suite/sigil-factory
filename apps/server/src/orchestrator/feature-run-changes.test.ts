// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { nextStory, type NextStoryInput } from './feature-implement.js';
import { readBuildOrder } from './feature-plan.js';
import { addedStories, bugStanding, bugsThatAre, bugsToTriage, buildOrder, featureBugMergedComment, namesOtherRepo, otherRepoBugComment, otherRepoBugs, planEdited, runsOwn, planStands, planWaitComment, storyAppendedComment } from './feature-run-changes.js';
import type { FeatureRunChild } from './feature-runs.js';
import type { WorkItemTypeState } from './ports.js';
import { AGILE_STATES } from './work-item-states.js';

const story = (id: number, fields: Partial<FeatureRunChild> = {}): FeatureRunChild => ({ id, type: 'User Story', kind: 'story', title: `Story ${id}`, state: 'New', open: true, repo: null, assignedTo: null, ...fields });
const bug = (id: number, state = 'New', fields: Partial<FeatureRunChild> = {}): FeatureRunChild => story(id, { type: 'Bug', kind: 'bug', title: `Bug ${id}`, state, ...fields });
/** Scrum's Bug: Approved is proposed, Committed in progress, Done completed. */
const SCRUM_BUG: WorkItemTypeState[] = [
  { name: 'New', category: 'Proposed' },
  { name: 'Approved', category: 'Proposed' },
  { name: 'Committed', category: 'InProgress' },
  { name: 'Done', category: 'Completed' },
  { name: 'Removed', category: 'Removed' },
];
const agile = () => AGILE_STATES;

describe('bugs under a running Feature', () => {
  it('tells a bug by the category of its State, not its name', () => {
    expect(bugStanding(bug(1), [])).toBe('proposed');
    expect(bugStanding(bug(1, 'Active'), AGILE_STATES)).toBe('in-progress');
    expect(bugStanding(bug(1, 'Approved'), SCRUM_BUG)).toBe('proposed');
    expect(bugStanding(bug(1, 'Committed'), SCRUM_BUG)).toBe('in-progress');
    // Resolved, Closed, Removed, and a State its type does not have, are none of those.
    expect(bugStanding(bug(1, 'Resolved', { resolved: true }), AGILE_STATES)).toBe('other');
    expect(bugStanding(bug(1, 'Closed', { open: false }), AGILE_STATES)).toBe('other');
    expect(bugStanding(bug(1, 'Triaged'), AGILE_STATES)).toBe('other');
  });

  it('triages each bug still New that the run has not had triaged, and builds those a person set to Active', () => {
    const children = [story(1), bug(5), bug(3), bug(4, 'Active'), bug(6, 'Committed', { type: 'Scrum Bug' }), bug(7, 'Closed', { open: false })];
    const statesOf = (type: string) => (type === 'Scrum Bug' ? SCRUM_BUG : AGILE_STATES);

    expect(bugsToTriage(children, statesOf, [])).toEqual([5, 3]);
    expect(bugsToTriage(children, statesOf, [3])).toEqual([5]);
    expect(bugsThatAre('in-progress', children, statesOf)).toEqual([4, 6]);
    expect(bugsThatAre('proposed', [story(2)], agile)).toEqual([]);
  });
});

describe('stories added after the Plan was approved', () => {
  it('appends each open story the order does not list, once, after the stories appended before', () => {
    const children = [story(1), story(2), story(3, { state: 'Resolved', resolved: true }), story(4, { open: false }), story(5), story(6), bug(7)];

    expect(addedStories({ order: [2, 1], appended: [], merged: [], children })).toEqual([5, 6]);
    expect(addedStories({ order: [2, 1], appended: [6], merged: [], children })).toEqual([5]);
    expect(addedStories({ order: [2, 1], appended: [], merged: [5], children })).toEqual([6]);
    expect(buildOrder([2, 1], [6, 5])).toEqual([2, 1, 6, 5]);
    // A Plan approved again with the story in its order puts it where the order says.
    expect(buildOrder([2, 6, 1], [6, 5])).toEqual([2, 6, 1, 5]);
  });
});

describe('the Plan the run builds by', () => {
  it('stands while it is Approved and the run has not found it taken back', () => {
    expect(planStands({ state: 'Approved' }, null)).toBe(true);
    expect(planStands({ state: 'approved' }, null)).toBe(true);
    expect(planStands({ state: 'Draft' }, null)).toBe(false);
    expect(planStands(undefined, null)).toBe(false);
    // Taken back and approved again: it stands once the factory has read it again.
    expect(planStands({ state: 'Approved' }, 1_000)).toBe(false);
  });

  it('may list the stories built already when it is approved again during implement, and need not', () => {
    const stories = [{ id: 72, title: 'Story 72' }, { id: 75, title: 'Story 75' }];
    expect(readBuildOrder('## Build order\n\n1. #71\n2. #75\n3. #72', { stories, links: [], built: [71] })).toEqual({ ok: true, order: [71, 75, 72], stuck: null });
    expect(readBuildOrder('## Build order\n\n1. #75\n2. #72', { stories, links: [], built: [71] })).toEqual({ ok: true, order: [75, 72], stuck: null });
    expect(readBuildOrder('## Build order\n\n1. #71\n2. #75\n3. #72', { stories, links: [] })).toMatchObject({ ok: false, problems: ['#71 is in the Build order, and is not one of this Feature\'s open child stories.'] });
  });
});

describe('nextStory with bugs and changes (FR-08)', () => {
  const input = (fields: Partial<NextStoryInput> = {}): NextStoryInput => ({
    order: [3, 1, 2],
    children: [story(1), story(2), story(3), bug(8, 'Active'), bug(9, 'Active'), bug(10)],
    merged: [],
    inProgress: null,
    featureTags: ['factory:implementing'],
    ...fields,
  });

  it('builds a bug a person set to Active before the next story of the order, after the story in progress', () => {
    expect(nextStory(input({ activeBugs: [9, 8] }))).toEqual({ action: 'build', storyId: 8 });
    expect(nextStory(input({ activeBugs: [9, 8], inProgress: 1 }))).toEqual({ action: 'build', storyId: 1 });
    expect(nextStory(input({ activeBugs: [9, 8], merged: [8] }))).toEqual({ action: 'build', storyId: 9 });
    // A bug left New is never built; nor is one that is not a bug, or no longer under the Feature.
    expect(nextStory(input({ activeBugs: [] }))).toEqual({ action: 'build', storyId: 3 });
    expect(nextStory(input({ activeBugs: [1, 11] }))).toEqual({ action: 'build', storyId: 3 });
    expect(nextStory(input({ activeBugs: [8], children: [story(3), bug(8, 'Resolved', { resolved: true })] }))).toEqual({ action: 'build', storyId: 3 });
  });

  it('builds a story appended to the order after the approved ones', () => {
    expect(nextStory(input({ order: buildOrder([3, 1, 2], [4]), children: [story(1), story(2), story(3), story(4)], merged: [1, 2, 3] }))).toEqual({ action: 'build', storyId: 4 });
  });

  it('starts no new story while the factory is paused, or while the Plan is not Approved, and carries on the one in progress', () => {
    expect(nextStory(input({ factoryHeld: true }))).toEqual({ action: 'hold', reason: 'factory-paused' });
    expect(nextStory(input({ planApproved: false }))).toEqual({ action: 'wait', reason: 'plan-not-approved' });
    expect(nextStory(input({ factoryHeld: true, planApproved: false }))).toEqual({ action: 'hold', reason: 'factory-paused' });
    expect(nextStory(input({ factoryHeld: true, planApproved: false, inProgress: 2 }))).toEqual({ action: 'build', storyId: 2 });
    expect(nextStory(input({ factoryHeld: false, planApproved: true }))).toEqual({ action: 'build', storyId: 3 });
    // With nothing left to start, nothing is left, whatever holds.
    expect(nextStory(input({ merged: [1, 2, 3], factoryHeld: true, planApproved: false }))).toEqual({ action: 'none' });
    // Taking factory:implement off comes first.
    expect(nextStory(input({ featureTags: [], factoryHeld: true }))).toEqual({ action: 'wait', reason: 'implement-tag-removed' });
  });

  it('skips a story set to Removed, or Closed by a person, while the run builds', () => {
    expect(nextStory(input({ children: [story(1, { state: 'Removed', open: false }), story(2), story(3, { state: 'Closed', open: false })] }))).toEqual({ action: 'build', storyId: 2 });
  });
});

describe('what the Feature is told', () => {
  it('says where an added story goes, and how to put it elsewhere', () => {
    expect(storyAppendedComment('Sigil Factory', { id: 75, title: 'Export *all*' }, 73, { id: 90, type: 'Plan' })).toBe(
      [
        'Sigil Factory found story #75 Export \\*all\\* under this Feature, added after its Plan was approved: it goes to the end of the Build order, after #73.',
        '',
        'To build it elsewhere in the order, edit the Build order of Plan #90 and approve it again: move it to Draft, edit it, then move it back to Approved. The run waits at the next story while it is not Approved.',
      ].join('\n'),
    );
    expect(storyAppendedComment('Sigil Factory', { id: 75, title: 'Export' }, null, { id: 90, type: 'Plan' })).toContain('it goes to the end of the Build order.\n');
  });

  it('says the run waits for its Plan, and how it carries on', () => {
    expect(planWaitComment('Sigil Factory', { id: 90, type: 'Plan' })).toBe(
      [
        'Sigil Factory started no further story: Plan #90, the Plan this Feature is built by, is no longer Approved as the run read it. The stories merged so far stay in the Feature branch.',
        '',
        'Move it to Approved to carry on. The factory reads its Build order again and goes on from where the run stands: merged stories are not built again. Put `factory:implement` back if you took it off meanwhile.',
      ].join('\n'),
    );
  });

  it('says a bug is merged', () => {
    expect(featureBugMergedComment('Sigil Factory', { id: 8, title: 'Crash', pullRequestId: 108, branch: 'feature/70-export' })).toBe(
      'Sigil Factory merged bug #8 Crash into `feature/70-export` (pull request 108). The Build order carries on where it was.',
    );
  });
});

describe('a Plan edited after its approval (review A6)', () => {
  it('is edited when its text now is not the text approved, unless it was taken as written or cannot be read', () => {
    const approved = { sha256: 'a'.repeat(64) };
    expect(planEdited(approved, 'a'.repeat(64))).toBe(false);
    expect(planEdited(approved, 'b'.repeat(64))).toBe(true);
    expect(planEdited(approved, null)).toBe(false);
    expect(planEdited({ ...approved, withoutApproval: true }, 'b'.repeat(64))).toBe(false);
  });

  it('says on the Feature that the Plan was edited, and how to approve it again', () => {
    const text = planWaitComment('Sigil Factory', { id: 90, type: 'Plan' }, true);
    expect(text).toContain('Plan #90, the Plan this Feature is built by, was edited after it was approved, and only the Plan as approved is built from.');
    expect(text).toContain('Approve it again as it is now to carry on: move it to Draft, then back to Approved.');
  });
});

describe('a bug that names another repo (review B2)', () => {
  const child = (id: number, kind: 'story' | 'bug', repo: string | null, open = true): FeatureRunChild => ({ id, type: kind === 'bug' ? 'Bug' : 'User Story', kind, title: `#${id}`, state: 'New', open, repo, assignedTo: null });
  const children = [child(71, 'story', 'Contoso Web'), child(80, 'bug', 'contoso web'), child(81, 'bug', 'Sigil Docs'), child(82, 'bug', null), child(83, 'bug', 'Sigil Docs', false)];

  it("is not the run's; a bug that names none, or the run's repo in any case, is", () => {
    expect(children.map((each) => namesOtherRepo(each, 'Contoso Web'))).toEqual([false, false, true, false, true]);
    expect(runsOwn(children, 'Contoso Web').map((each) => each.id)).toEqual([71, 80, 82]);
    expect(otherRepoBugs(children, 'Contoso Web', [])).toEqual([81]);
    expect(otherRepoBugs(children, 'Contoso Web', [81])).toEqual([]);
  });

  it('is told once that the run leaves it alone', () => {
    expect(otherRepoBugComment('Sigil Factory', { id: 81, repo: 'Sigil Docs' }, { featureId: 70, repo: 'Contoso Web' })).toBe(
      'Sigil Factory: Bug #81 names the repo Sigil Docs, and the run of Feature #70 builds in Contoso Web: the run leaves it alone. It is not triaged nor built by the run. Move it under a Feature of that repo, or tag it as any work item to have it worked on there. If it belongs to this Feature after all, change its `Repo:` line to Contoso Web and set it to Active: the run builds it then.',
    );
  });
});
