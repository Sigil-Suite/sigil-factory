// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  closingMove,
  completionRefusal,
  featureAbandonedComment,
  featureCompletedComment,
  featurePullRequestDescription,
  featurePullRequestOutcome,
  featurePullRequestTitle,
  featureReviewIsAutomatic,
  lateBug,
  lateBugComment,
  noFeatureBranchError,
  noFeaturePullRequestError,
  pullRequestOpenedComment,
  undecidedBugs,
  type BuiltItem,
  type CategorisedChild,
} from './feature-review.js';
import { PROCESS_TYPES, typeAnswer } from '../ado/process-shapes.js';
import { typeStatesOf } from '../ado/type-states.js';
import type { FeatureRunChild } from './feature-runs.js';
import { MAX_PULL_REQUEST_DESCRIPTION_CHARS } from './ports.js';

const child = (id: number, fields: Partial<FeatureRunChild> = {}): FeatureRunChild => ({ id, type: 'Bug', kind: 'bug', title: `Bug ${id}`, state: 'New', open: true, repo: null, assignedTo: null, ...fields });
const categorised = (id: number, category: string | null, fields: Partial<FeatureRunChild> = {}): CategorisedChild => ({ child: child(id, fields), category });

describe('undecidedBugs and lateBug', () => {
  const children = [
    categorised(80, 'Proposed'),
    categorised(81, 'InProgress', { state: 'Active' }),
    categorised(82, 'InProgress', { state: 'Active' }),
    categorised(83, 'Resolved', { state: 'Resolved', resolved: true }),
    categorised(84, 'Completed', { state: 'Closed', open: false }),
    categorised(71, 'Proposed', { type: 'User Story', kind: 'story', title: 'Story 71' }),
    categorised(85, null, { state: 'Odd' }),
  ];

  it('lists the open bugs still in a proposed State, and no story', () => {
    expect(undecidedBugs(children)).toEqual([{ id: 80, title: 'Bug 80', state: 'New' }]);
  });

  it('finds the lowest open bug set to a State in progress that the run has not built', () => {
    expect(lateBug(children, [])?.id).toBe(81);
    expect(lateBug(children, [81])?.id).toBe(82);
    expect(lateBug(children, [81, 82])).toBeNull();
    // A story in progress is not a late bug: stories are built by the Build order.
    expect(lateBug([categorised(71, 'InProgress', { kind: 'story' })], [])).toBeNull();
  });
});

describe('featurePullRequestOutcome', () => {
  it('reads an active pull request as open, and a finished one as what it became', () => {
    expect(featurePullRequestOutcome({ status: 'active' })).toBe('open');
    expect(featurePullRequestOutcome({ status: 'completed' })).toBe('completed');
    expect(featurePullRequestOutcome({ status: 'abandoned' })).toBe('abandoned');
  });
});

describe('featurePullRequestTitle', () => {
  it("is the Feature's title, or its number when it has none", () => {
    expect(featurePullRequestTitle(70, ' Export ')).toBe('Export');
    expect(featurePullRequestTitle(70, '  ')).toBe('Feature #70');
  });
});

describe('featureReviewIsAutomatic', () => {
  it('is automatic when implement asks for it, and posts every finding when a person does (bug 702)', () => {
    expect(featureReviewIsAutomatic('implement')).toBe(true);
    expect(featureReviewIsAutomatic('person')).toBe(false);
  });
});

describe('featurePullRequestDescription', () => {
  const built: BuiltItem[] = [
    { id: 72, title: 'Export button', kind: 'story', pullRequestId: 172 },
    { id: 71, title: 'Export format', kind: 'story', pullRequestId: 171 },
    { id: 80, title: 'Crash on empty', kind: 'bug', pullRequestId: null },
  ];

  it('lists the undecided bugs at the top, then what was built with each pull request', () => {
    const text = featurePullRequestDescription({ name: 'Sigil Factory', featureId: 70, title: 'Export', branch: 'feature/70-export', built, undecided: [{ id: 90, title: 'Slow', state: 'New' }] });
    expect(text).toBe(
      [
        'Feature #70 Export, built by Sigil Factory on the Feature branch `feature/70-export`, one story at a time, each merged into it after its own review.',
        '',
        "Completing this pull request is a person's: Sigil Factory never completes it. Once it is completed, the Feature, its stories and its fixed bugs are Closed.",
        '',
        '**Bugs not decided yet** (1): still New, so not built. Set one to Active to have it fixed on the Feature branch before this pull request is completed.',
        '- #90 Slow (New)',
        '',
        '**Built** (2 stories, 1 bug), each merged into the Feature branch:',
        '- Story #72 Export button (pull request 172)',
        '- Story #71 Export format (pull request 171)',
        '- Bug #80 Crash on empty',
      ].join('\n'),
    );
  });

  it('names the parked stories first, with the story each depends on, next to the undecided bugs', () => {
    const text = featurePullRequestDescription({
      name: 'Sigil Factory',
      featureId: 70,
      title: 'Export',
      branch: 'feature/70-export',
      built,
      undecided: [{ id: 90, title: 'Slow', state: 'New' }],
      parked: [{ id: 73, title: 'Import' }, { id: 74, title: 'Import all', dependsOn: 73 }],
    });
    const lines = text.split('\n');
    const at = lines.findIndex((line) => line.startsWith('**Stories parked** (2)'));
    expect(lines[at]).toContain('so not merged into the Feature branch. Put `factory:implement` back on the Feature to build them');
    expect(lines.slice(at + 1, at + 4)).toEqual(['- Story #73 Import', '- Story #74 Import all (depends on #73)', '']);
    expect(lines[at + 4]).toMatch(/^\*\*Bugs not decided yet\*\* \(1\)/);
  });

  it('cuts a long list of parked stories to fit, with or without undecided bugs beside it', () => {
    const parked = Array.from({ length: 300 }, (_, index) => ({ id: 2000 + index, title: `A parked story with a long title ${index}` }));
    for (const undecided of [[], [{ id: 90, title: 'Slow', state: 'New' }]]) {
      const text = featurePullRequestDescription({ name: 'Sigil Factory', featureId: 70, title: 'Export', branch: 'feature/70-export', built, undecided, parked });
      expect(text.length).toBeLessThanOrEqual(MAX_PULL_REQUEST_DESCRIPTION_CHARS);
      const shown = text.split('\n').filter((line) => line.startsWith('- Story #2'));
      const cut = text.split('\n').find((line) => line.startsWith('- … and '))!;
      expect(shown.length + Number(/and (\d+) more/.exec(cut)![1])).toBe(300);
      expect(text).toContain('- Story #72 Export button (pull request 172)');
    }
  });

  it('says when nothing is built, and leaves out the bugs when none is undecided', () => {
    const text = featurePullRequestDescription({ name: 'Sigil Factory', featureId: 70, title: 'Export', branch: 'feature/70-export', built: [], undecided: [] });
    expect(text).toContain('**Built**: nothing is merged into the Feature branch yet.');
    expect(text).not.toContain('Bugs not decided');
    expect(text).not.toContain('Stories parked');
  });

  it("stays within Azure DevOps' limit, cutting each list with how many more and a pointer to the Feature", () => {
    const many = Array.from({ length: 300 }, (_, index): BuiltItem => ({ id: 1000 + index, title: `A story with a fairly long title number ${index}`, kind: 'story', pullRequestId: 5000 + index }));
    const bugs = Array.from({ length: 200 }, (_, index) => ({ id: 3000 + index, title: `An undecided bug with a long title ${index}`, state: 'New' }));
    const text = featurePullRequestDescription({ name: 'Sigil Factory', featureId: 70, title: 'Export', branch: 'feature/70-export', built: many, undecided: bugs });
    expect(text.length).toBeLessThanOrEqual(MAX_PULL_REQUEST_DESCRIPTION_CHARS);
    const cuts = text.split('\n').filter((line) => line.startsWith('- … and '));
    expect(cuts).toHaveLength(2);
    expect(cuts[0]).toMatch(/^- … and \d+ more: see Feature #70\.$/);
    // The first and the counted ones add up to the whole list.
    const bugLines = text.split('\n').filter((line) => line.startsWith('- #3'));
    expect(bugLines.length + Number(/and (\d+) more/.exec(cuts[0]!)![1])).toBe(200);
    const storyLines = text.split('\n').filter((line) => line.startsWith('- Story #'));
    expect(storyLines.length + Number(/and (\d+) more/.exec(cuts[1]!)![1])).toBe(300);
  });
});

describe('the comments on the Feature', () => {
  it('says the pull request is open, the Feature Resolved, the bugs undecided, and that a person completes it', () => {
    const text = pullRequestOpenedComment('Sigil Factory', {
      pullRequestId: 7,
      url: 'https://example/pr/7',
      created: true,
      branch: 'feature/70-export',
      defaultBranch: 'main',
      resolved: { state: 'Resolved' },
      undecided: [{ id: 90, title: 'Slow', state: 'New' }],
    });
    expect(text).toBe(
      [
        'Sigil Factory opened [pull request 7](https://example/pr/7) from the Feature branch `feature/70-export` into `main`.',
        '',
        '1 bug under this Feature is still New, and not built. Set one to Active to have it fixed on the Feature branch before the pull request is completed:',
        '',
        '- #90 Slow',
        '',
        "This Feature is now **Resolved**. The review of the whole Feature follows, and is posted on the pull request. Completing the pull request is a person's: Sigil Factory never completes it.",
      ].join('\n'),
    );
  });

  it('says a pull request found open is updated, and what became of the State otherwise', () => {
    const base = { pullRequestId: 7, url: 'u', created: false, branch: 'b', defaultBranch: 'main', undecided: [] };
    expect(pullRequestOpenedComment('F', { ...base, resolved: { left: 'Epic' } })).toContain('updated [pull request 7](u)');
    expect(pullRequestOpenedComment('F', { ...base, resolved: { left: 'Epic' } })).toContain('keeps its State: its type, Epic, has no Resolved State.');
    expect(pullRequestOpenedComment('F', { ...base, resolved: { failed: 'no' } })).toContain('could not be set to Resolved; set it by hand.');
    expect(pullRequestOpenedComment('F', { ...base, resolved: { failed: 'no' } })).not.toContain('still New');
  });

  it('says a late bug sends the run back to implement', () => {
    expect(lateBugComment('F', { id: 81, title: 'Crash' }, 7, 'Active')).toContain('This Feature is **Active** again until then.');
    expect(lateBugComment('F', { id: 81, title: 'Crash' }, 7, null)).toContain('This Feature keeps its State until then.');
    expect(lateBugComment('F', { id: 81, title: 'Crash' }, 7, null)).toContain('Bug #81 Crash was set to Active while pull request 7 is open');
  });

  it('says what was closed and what became of the branch once the pull request is completed', () => {
    const text = featureCompletedComment('F', {
      pullRequestId: 7,
      by: 'Ana',
      items: [
        { id: 70, outcome: { state: 'Closed' } },
        { id: 72, outcome: { state: 'Closed' } },
        { id: 73, outcome: { failed: 'A rule refused it.' } },
        { id: 74, outcome: { left: 'Issue' } },
      ],
      branch: 'feature/70-export',
      branchAfter: 'deleted',
    });
    expect(text).toBe(
      [
        "Pull request 7 was completed by Ana: this Feature is merged into the default branch, and F's run of it is finished.",
        '',
        'Set to their Completed State: #70, #72.',
        '#73 could not be closed (A rule refused it.); close it by hand.',
        '#74 keeps its State: its type, Issue, has no Completed State.',
        'The Feature branch `feature/70-export` is deleted.',
      ].join('\n'),
    );
    const others = (branchAfter: 'gone' | 'moved' | 'unknown') => featureCompletedComment('F', { pullRequestId: 7, by: null, items: [], branch: 'b', branchAfter });
    expect(others('gone')).toContain('Azure DevOps deleted the Feature branch `b`.');
    expect(others('moved')).toContain('was left');
    expect(others('unknown')).toContain('delete it by hand');
    expect(others('gone')).toMatch(/^Pull request 7 was completed: /);
  });

  it('says an abandoned pull request stops the run, and how to carry on', () => {
    expect(featureAbandonedComment('F', 7, 'Ana')).toContain('Pull request 7 was abandoned by Ana: F stopped');
    expect(featureAbandonedComment('F', 7, null)).toContain('`factory:review`');
  });

  it('says why address, fix and review start nothing without a pull request or a branch', () => {
    expect(noFeaturePullRequestError(70, 'factory:fix')).toContain('`factory:fix` on a Feature works on its pull request');
    expect(noFeatureBranchError(70)).toContain('Add `factory:implement` first.');
  });
});

describe('completionRefusal', () => {
  it('lets the run complete a pull request into a Feature branch only', () => {
    expect(completionRefusal({ targetBranch: 'feature/70-export', defaultBranch: 'main' })).toBeNull();
  });

  it('compares branch names without regard to case, as Azure Repos does (review B4)', () => {
    expect(completionRefusal({ targetBranch: 'Feature/70-Export', defaultBranch: 'main' })).toBeNull();
    expect(completionRefusal({ targetBranch: 'Main', defaultBranch: 'main' })).toContain('never completes a pull request into the default branch `main`');
    expect(completionRefusal({ targetBranch: 'FEATURE/x', defaultBranch: 'feature/X' })).toContain('never completes');
  });

  it('never lets it complete one into the default branch, into another branch, or when the default branch is not known', () => {
    expect(completionRefusal({ targetBranch: 'main', defaultBranch: 'main' })).toContain('never completes a pull request into the default branch `main`');
    expect(completionRefusal({ targetBranch: 'feature/x', defaultBranch: 'feature/x' })).toContain('never completes');
    expect(completionRefusal({ targetBranch: 'release/1', defaultBranch: 'main' })).toContain('is not one');
    expect(completionRefusal({ targetBranch: 'feature/70-export', defaultBranch: null })).toContain('could not be read');
  });
});

describe('closingMove (review A9, bug 690)', () => {
  const agile = (type: string) => typeStatesOf(typeAnswer(PROCESS_TYPES.agile, type));
  const scrum = typeStatesOf(typeAnswer(PROCESS_TYPES.scrum, 'Product Backlog Item'));

  it("closes what is still in its type's Resolved State, whatever category the process gives it", () => {
    // An Agile User Story's and Feature's Resolved is in the InProgress category; a Bug's is in Resolved.
    expect(closingMove({ states: agile('User Story'), state: 'Resolved', recorded: 'Resolved' })).toBe('close');
    expect(closingMove({ states: agile('Feature'), state: 'resolved', recorded: null })).toBe('close');
    expect(closingMove({ states: agile('Bug'), state: 'Resolved', recorded: 'Resolved' })).toBe('close');
  });

  it('closes an item in any State of the Resolved category, not only the one the factory sets', () => {
    const states = [
      { name: 'Active', category: 'InProgress' },
      { name: 'Fixed', category: 'Resolved' },
      { name: 'Verified', category: 'Resolved' },
      { name: 'Closed', category: 'Completed' },
    ];
    expect(closingMove({ states, state: 'Verified', recorded: 'Fixed' })).toBe('close');
    expect(closingMove({ states, state: 'Verified', recorded: null })).toBe('close');
    expect(closingMove({ states, state: 'Active', recorded: 'Fixed' })).toBe('kept');
  });

  it('leaves Closed what is Completed already', () => {
    expect(closingMove({ states: agile('User Story'), state: 'Closed', recorded: 'Resolved' })).toBe('closed');
    expect(closingMove({ states: scrum, state: 'Done', recorded: null })).toBe('closed');
  });

  it('keeps what a person moved after the factory set it to Resolved, and only that', () => {
    expect(['Active', 'Removed', 'New'].map((state) => closingMove({ states: agile('User Story'), state, recorded: 'Resolved' }))).toEqual(['kept', 'kept', 'kept']);
  });

  it('keeps, saying why, what the factory did not leave Resolved, and an item whose type has no Resolved State', () => {
    expect(closingMove({ states: agile('User Story'), state: 'Active', recorded: null })).toBe('not-resolved');
    expect(closingMove({ states: scrum, state: 'Committed', recorded: null })).toBe('no-resolved');
    expect(closingMove({ states: scrum, state: 'Removed', recorded: null })).toBe('no-resolved');
  });

  it('says on the Feature why each item kept its State, and nothing it does not know', () => {
    const text = featureCompletedComment('F', {
      pullRequestId: 7,
      by: null,
      items: [
        { id: 70, outcome: { state: 'Closed' } },
        { id: 72, outcome: { kept: 'Removed', after: 'Resolved' } },
        { id: 73, outcome: { kept: 'Committed', type: 'Product Backlog Item' } },
        { id: 74, outcome: { kept: 'Active', notLeft: 'Resolved' } },
      ],
      branch: 'b',
      branchAfter: 'deleted',
    });
    expect(text).toContain(
      [
        'Set to their Completed State: #70.',
        '#72 keeps its State, Removed, which was set after F set it to Resolved.',
        '#73 keeps its State, Committed: its type, Product Backlog Item, has no Resolved State.',
        '#74 keeps its State, Active: F did not leave it Resolved, so it is not closed. Close it by hand if it is done.',
      ].join('\n'),
    );
    expect(text).not.toContain('set after it was built');
  });
});
