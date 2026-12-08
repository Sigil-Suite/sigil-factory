// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  afterStoryJob,
  allStoriesMergedComment,
  completionState,
  decideMerge,
  featureStoryMergedComment,
  featureStuckComment,
  implementPausedComment,
  NEW_STORY,
  nextStory,
  noApprovedPlanError,
  resumeStep,
  storyDropped,
  storyDroppedComment,
  storyBar,
  storyMergedComment,
  storyStuckComment,
  stuckReasonText,
  type NextStoryInput,
  type StoryJobOutcome,
  type StoryProgress,
  type StuckReason,
} from './feature-implement.js';
import type { FeatureRunChild } from './feature-runs.js';
import type { MergeStatus } from './ports.js';

const ROUNDS = 4;
const succeeded = (step: StoryJobOutcome['step'], fields: Partial<StoryJobOutcome> = {}): StoryJobOutcome => ({ step, status: 'succeeded', result: null, pullRequestId: null, commit: null, ...fields });
const reviewed = (fields: Partial<StoryProgress> = {}): StoryProgress => ({ ...NEW_STORY, step: 'review', pullRequestId: 7, reviewedCommit: 'abc', verification: 'passed', criteriaMet: true, highFindings: 0, ...fields });
const review = (findings: { severity: 'high' | 'medium' | 'low'; comment: string; file?: string; line?: number }[] | null, criteriaMet: boolean | null = true, conflict = false) =>
  succeeded('review', { result: { review: { findings, criteriaMet, conflict } }, pullRequestId: 7, commit: 'def' });

describe('afterStoryJob', () => {
  it('leaves a story stuck when its job failed or was cancelled, with what the job said and why', () => {
    expect(afterStoryJob(NEW_STORY, { ...succeeded('implement'), status: 'failed', error: 'It broke.', reason: 'new_dependencies' }, ROUNDS)).toEqual({
      progress: NEW_STORY,
      decision: { action: 'stuck', reason: { kind: 'stage-failed', step: 'implement', status: 'failed', error: 'It broke.', reason: 'new_dependencies' } },
    });
    expect(afterStoryJob(NEW_STORY, { ...succeeded('plan'), status: 'cancelled' }, ROUNDS).decision).toEqual({
      action: 'stuck',
      reason: { kind: 'stage-failed', step: 'plan', status: 'cancelled', error: 'The plan step did not succeed.' },
    });
  });

  it("checks a story's plan once it is written, and is stuck on a plan job that wrote none", () => {
    expect(afterStoryJob(NEW_STORY, succeeded('plan', { result: { plan: '1. Do it.' } }), ROUNDS).decision).toEqual({ action: 'queue', step: 'check', round: false });
    expect(afterStoryJob(NEW_STORY, succeeded('plan', { result: { plan: '  ' } }), ROUNDS).decision).toMatchObject({ action: 'stuck', reason: { kind: 'stage-failed', step: 'plan' } });
    expect(afterStoryJob(NEW_STORY, succeeded('plan'), ROUNDS).decision).toMatchObject({ action: 'stuck' });
  });

  it('implements a plan the check approved, and is stuck on one it did not, with its reasons', () => {
    const check = { ...NEW_STORY, step: 'check' as const };
    expect(afterStoryJob(check, succeeded('check', { result: { check: { approved: true, reasons: '' } } }), ROUNDS).decision).toEqual({ action: 'queue', step: 'implement', round: false });
    expect(afterStoryJob(check, succeeded('check', { result: { check: { approved: false, reasons: ' It skips a criterion. ' } } }), ROUNDS).decision).toEqual({
      action: 'stuck',
      reason: { kind: 'plan-rejected', reasons: 'It skips a criterion.' },
    });
    expect(afterStoryJob(check, succeeded('check'), ROUNDS).decision).toEqual({ action: 'stuck', reason: { kind: 'plan-rejected', reasons: 'The check gave no verdict that could be read.' } });
  });

  it('reviews a change once the story has a pull request, keeping its verification, and is stuck without one', () => {
    expect(afterStoryJob({ ...NEW_STORY, step: 'implement' }, succeeded('implement', { pullRequestId: 7, result: { verification: 'passed' } }), ROUNDS)).toEqual({
      progress: { ...NEW_STORY, step: 'implement', pullRequestId: 7, verification: 'passed' },
      decision: { action: 'queue', step: 'review', round: false },
    });
    // An address round keeps the pull request on record, and the verification it had when the round said nothing.
    expect(afterStoryJob(reviewed({ step: 'address' }), succeeded('address'), ROUNDS)).toMatchObject({ progress: { pullRequestId: 7, verification: 'passed' }, decision: { action: 'queue', step: 'review' } });
    expect(afterStoryJob({ ...NEW_STORY, step: 'fix' }, succeeded('fix'), ROUNDS).decision).toEqual({ action: 'stuck', reason: { kind: 'no-pull-request', step: 'fix' } });
  });

  it('merges a story whose review met every criterion and left no high-severity finding, keeping the lower findings and the commit reviewed', () => {
    const after = afterStoryJob(reviewed({ highFindings: 2, criteriaMet: false }), review([{ severity: 'low', comment: 'Rename it.', file: 'a.ts', line: 3 }, { severity: 'medium', comment: 'Split it.' }]), ROUNDS);
    expect(after).toEqual({
      progress: reviewed({ reviewedCommit: 'def', highFindings: 0, criteriaMet: true }),
      decision: { action: 'merge' },
      lowerFindings: [
        { severity: 'low', comment: 'Rename it.', file: 'a.ts', line: 3 },
        { severity: 'medium', comment: 'Split it.' },
      ],
    });
  });

  it('addresses high-severity findings or unmet criteria while rounds are left, then is stuck with what is left', () => {
    const high = review([{ severity: 'high', comment: 'It is wrong.' }]);
    expect(afterStoryJob(reviewed({ rounds: 3 }), high, ROUNDS)).toMatchObject({ progress: { highFindings: 1 }, decision: { action: 'queue', step: 'address', round: true }, lowerFindings: [] });
    expect(afterStoryJob(reviewed(), review([], false), ROUNDS).decision).toEqual({ action: 'queue', step: 'address', round: true });
    expect(afterStoryJob(reviewed({ rounds: 4 }), high, ROUNDS).decision).toEqual({ action: 'stuck', reason: { kind: 'findings-remain', rounds: 4, high: 1, criteriaMet: true, from: 'high' } });
    // With no rounds allowed, the first review that does not clear the bar stops the story.
    expect(afterStoryJob(reviewed(), review([], false), 0).decision).toEqual({ action: 'stuck', reason: { kind: 'findings-remain', rounds: 0, high: 0, criteriaMet: false, from: 'high' } });
  });

  it('is stuck at once when an address round changed no file while a high-severity finding or an unmet criterion is left, whatever rounds are left', () => {
    const unchanged = { pullRequestUrl: 'https://example/pullrequest/7', left: [{ threadId: 12, text: 'Add the font files by hand.' }] };
    expect(afterStoryJob(reviewed({ step: 'address', rounds: 1, highFindings: 2, criteriaMet: false }), succeeded('address', { pullRequestId: 7, result: { verification: 'passed', unchanged } }), ROUNDS)).toEqual({
      progress: reviewed({ step: 'address', rounds: 1, highFindings: 2, criteriaMet: false }),
      decision: { action: 'stuck', reason: { kind: 'left-for-person', high: 2, criteriaMet: false, pullRequestId: 7, pullRequestUrl: 'https://example/pullrequest/7', left: unchanged.left, from: 'high' } },
    });
    expect(afterStoryJob(reviewed({ step: 'address', criteriaMet: false }), succeeded('address', { result: { unchanged: { ...unchanged, left: [] } } }), ROUNDS).decision).toMatchObject({ action: 'stuck', reason: { kind: 'left-for-person', high: 0, left: [] } });
    // A round that pushed a change is reviewed again, as is one that changed nothing with nothing left to answer for.
    expect(afterStoryJob(reviewed({ step: 'address', highFindings: 1 }), succeeded('address', { pullRequestId: 7, result: { verification: 'passed' } }), ROUNDS).decision).toEqual({ action: 'queue', step: 'review', round: false });
    expect(afterStoryJob(reviewed({ step: 'address' }), succeeded('address', { result: { unchanged } }), ROUNDS).decision).toEqual({ action: 'queue', step: 'review', round: false });
  });

  it('fixes a conflict with the Feature branch before anything else, while rounds are left', () => {
    expect(afterStoryJob(reviewed(), review([{ severity: 'high', comment: 'x' }], true, true), ROUNDS).decision).toEqual({ action: 'queue', step: 'fix', round: true });
    expect(afterStoryJob(reviewed({ rounds: 4 }), review([], true, true), ROUNDS).decision).toEqual({ action: 'stuck', reason: { kind: 'conflict', rounds: 4 } });
  });

  it('sends the story back for the findings at or above the severity its review posted from, and keeps the rest (story 731)', () => {
    const findings = [{ severity: 'medium' as const, comment: 'Split it.' }, { severity: 'low' as const, comment: 'Rename it.' }];
    const fromMedium = succeeded('review', { result: { review: { findings, criteriaMet: true, conflict: false, postFrom: 'medium' } }, pullRequestId: 7, commit: 'def' });
    expect(afterStoryJob(reviewed(), fromMedium, ROUNDS)).toEqual({
      progress: reviewed({ reviewedCommit: 'def', highFindings: 1 }),
      decision: { action: 'queue', step: 'address', round: true },
      lowerFindings: [{ severity: 'low', comment: 'Rename it.' }],
    });
    expect(afterStoryJob(reviewed({ rounds: 4 }), fromMedium, ROUNDS).decision).toEqual({ action: 'stuck', reason: { kind: 'findings-remain', rounds: 4, high: 1, criteriaMet: true, from: 'medium' } });
    // A review that did not say what it posted from is held to the setting in force, High when none is given.
    expect(afterStoryJob(reviewed(), review(findings), ROUNDS, 'low')).toMatchObject({ progress: { highFindings: 2 }, decision: { action: 'queue', step: 'address' }, lowerFindings: [] });
    expect(afterStoryJob(reviewed(), review(findings), ROUNDS)).toMatchObject({ progress: { highFindings: 0 }, decision: { action: 'merge' } });
    // What the review said it posted from wins over the setting.
    expect(afterStoryJob(reviewed(), fromMedium, ROUNDS, 'high').decision).toEqual({ action: 'queue', step: 'address', round: true });
    // An address round that changed no file names the setting in force in what it left.
    const unchanged = { pullRequestUrl: 'u', left: [] };
    expect(afterStoryJob(reviewed({ step: 'address', highFindings: 1 }), succeeded('address', { result: { unchanged } }), ROUNDS, 'medium').decision).toMatchObject({ action: 'stuck', reason: { kind: 'left-for-person', from: 'medium' } });
  });

  it('is stuck on a review whose findings or criteria verdict could not be read', () => {
    expect(afterStoryJob(reviewed(), review(null), ROUNDS).decision).toEqual({ action: 'stuck', reason: { kind: 'review-unreadable', missing: 'findings' } });
    expect(afterStoryJob(reviewed(), succeeded('review'), ROUNDS).decision).toEqual({ action: 'stuck', reason: { kind: 'review-unreadable', missing: 'findings' } });
    expect(afterStoryJob(reviewed(), review([{ severity: 'low', comment: 'x' }], null), ROUNDS)).toMatchObject({
      decision: { action: 'stuck', reason: { kind: 'review-unreadable', missing: 'criteria' } },
      lowerFindings: [{ severity: 'low', comment: 'x' }],
    });
  });
});

describe('storyBar', () => {
  it('is cleared by passed or absent verification, every criterion met, no high-severity finding and no conflict', () => {
    expect(storyBar({ progress: reviewed(), state: { mergeStatus: 'succeeded' } })).toEqual([]);
    expect(storyBar({ progress: reviewed({ verification: 'none' }), state: { mergeStatus: 'queued' } })).toEqual([]);
  });

  it('names each thing the story does not meet', () => {
    expect(storyBar({ progress: reviewed({ verification: null, criteriaMet: null, highFindings: 1 }), state: { mergeStatus: 'conflicts' } })).toEqual(['verification', 'criteria', 'findings', 'conflict']);
    expect(storyBar({ progress: reviewed({ criteriaMet: false }), state: { mergeStatus: 'succeeded' } })).toEqual(['criteria']);
  });
});

describe('decideMerge', () => {
  const open = (fields: { mergeStatus?: MergeStatus; sourceCommit?: string | null } = {}) => ({ status: 'active' as const, mergeStatus: fields.mergeStatus ?? 'succeeded', sourceCommit: fields.sourceCommit === undefined ? 'abc' : fields.sourceCommit });

  it('completes the pull request at the commit that was reviewed', () => {
    expect(decideMerge(reviewed(), open(), ROUNDS)).toEqual({ action: 'complete', sourceCommit: 'abc' });
    expect(decideMerge(reviewed(), open({ sourceCommit: null }), ROUNDS)).toEqual({ action: 'complete', sourceCommit: 'abc' });
  });

  it('takes a pull request completed already as merged, and an abandoned one as stuck', () => {
    expect(decideMerge(reviewed(), { status: 'completed', mergeStatus: 'succeeded', sourceCommit: 'abc' }, ROUNDS)).toEqual({ action: 'merged' });
    expect(decideMerge(reviewed(), { status: 'abandoned', mergeStatus: 'succeeded', sourceCommit: 'abc' }, ROUNDS)).toEqual({ action: 'stuck', reason: { kind: 'abandoned', pullRequestId: 7 } });
    expect(decideMerge(reviewed({ pullRequestId: null }), { status: 'abandoned', mergeStatus: 'succeeded', sourceCommit: null }, ROUNDS)).toEqual({ action: 'stuck', reason: { kind: 'abandoned', pullRequestId: 0 } });
  });

  it('fixes a conflict that came up since the review, while rounds are left', () => {
    expect(decideMerge(reviewed(), open({ mergeStatus: 'conflicts' }), ROUNDS)).toEqual({ action: 'queue', step: 'fix', round: true });
    expect(decideMerge(reviewed({ rounds: 4 }), open({ mergeStatus: 'conflicts' }), ROUNDS)).toEqual({ action: 'stuck', reason: { kind: 'conflict', rounds: 4 } });
  });

  it('is stuck on the rest of the bar', () => {
    expect(decideMerge(reviewed({ verification: null }), open(), ROUNDS)).toEqual({ action: 'stuck', reason: { kind: 'bar', unmet: ['verification'] } });
  });

  it('reviews again a branch that moved since its review, or one with no review on record', () => {
    expect(decideMerge(reviewed(), open({ sourceCommit: 'later' }), ROUNDS)).toEqual({ action: 'queue', step: 'review', round: false });
    expect(decideMerge(reviewed({ reviewedCommit: null }), open(), ROUNDS)).toEqual({ action: 'queue', step: 'review', round: false });
  });
});

describe('completionState', () => {
  it('reads a completed pull request as merged, an abandoned one as abandoned, a refused merge as refused, and the rest as merging', () => {
    expect(completionState({ status: 'completed', mergeStatus: 'succeeded' })).toBe('merged');
    expect(completionState({ status: 'abandoned', mergeStatus: 'succeeded' })).toBe('abandoned');
    expect((['conflicts', 'failure', 'rejectedByPolicy'] as const).map((mergeStatus) => completionState({ status: 'active', mergeStatus }))).toEqual(['refused', 'refused', 'refused']);
    expect(completionState({ status: 'active', mergeStatus: 'queued' })).toBe('merging');
  });
});

describe('resumeStep', () => {
  it('plans again a story stopped before implement, implements one with no pull request, reviews one with a pull request, and merges one that was merging', () => {
    expect(resumeStep({ step: 'plan', pullRequestId: null })).toBe('plan');
    expect(resumeStep({ step: 'check', pullRequestId: null })).toBe('plan');
    expect(resumeStep({ step: 'implement', pullRequestId: 7 })).toBe('implement');
    expect(['review', 'address', 'fix'].map((step) => resumeStep({ step: step as 'review', pullRequestId: 7 }))).toEqual(['review', 'review', 'review']);
    expect(resumeStep({ step: 'address', pullRequestId: null })).toBe('implement');
    expect(resumeStep({ step: 'merge', pullRequestId: 7 })).toBe('merge');
    expect(resumeStep({ step: 'merged', pullRequestId: null })).toBe('implement');
    expect(resumeStep({ step: 'dropped', pullRequestId: 7 })).toBe('review');
    expect(resumeStep({ step: 'dropped', pullRequestId: null })).toBe('plan');
  });
});

describe('nextStory (the seam for FR-08)', () => {
  const child = (id: number, fields: Partial<FeatureRunChild> = {}): FeatureRunChild => ({ id, type: 'User Story', kind: 'story', title: `Story ${id}`, state: 'New', open: true, repo: null, assignedTo: null, ...fields });
  const input = (fields: Partial<NextStoryInput> = {}): NextStoryInput => ({
    order: [3, 1, 2],
    children: [child(1), child(2), child(3)],
    merged: [],
    inProgress: null,
    featureTags: ['factory:implementing'],
    ...fields,
  });

  it('builds the first story in the approved order that is not built yet', () => {
    expect(nextStory(input())).toEqual({ action: 'build', storyId: 3 });
    expect(nextStory(input({ merged: [3] }))).toEqual({ action: 'build', storyId: 1 });
    expect(nextStory(input({ featureTags: ['mvp', 'factory:implement'] }))).toEqual({ action: 'build', storyId: 3 });
  });

  it('skips stories that are Closed, Removed or Resolved, and those no longer under the Feature', () => {
    expect(nextStory(input({ children: [child(1, { state: 'Closed', open: false }), child(2), child(3, { state: 'Resolved', resolved: true })] }))).toEqual({ action: 'build', storyId: 2 });
    expect(nextStory(input({ children: [child(2, { state: 'Removed', open: false })] }))).toEqual({ action: 'none' });
  });

  it('carries on with the story it was on while that can be built', () => {
    expect(nextStory(input({ inProgress: 2 }))).toEqual({ action: 'build', storyId: 2 });
    expect(nextStory(input({ inProgress: 2, children: [child(1), child(2, { open: false }), child(3)] }))).toEqual({ action: 'build', storyId: 3 });
  });

  it('has none left once every story in the order is merged or skipped', () => {
    expect(nextStory(input({ merged: [1, 2, 3] }))).toEqual({ action: 'none' });
  });

  it('waits for a person once factory:implement is taken off the Feature', () => {
    expect(nextStory(input({ featureTags: ['mvp'] }))).toEqual({ action: 'wait', reason: 'implement-tag-removed' });
  });
});

describe('what the run says', () => {
  const reasons: [StuckReason, string][] = [
    [{ kind: 'stage-failed', step: 'implement', status: 'failed', error: 'It broke.' }, 'its implement step failed:\n\nIt broke.'],
    [{ kind: 'stage-failed', step: 'review', status: 'cancelled', error: 'Cancelled.' }, 'its review step was cancelled:\n\nCancelled.'],
    [{ kind: 'plan-rejected', reasons: 'It skips a criterion.' }, "the independent check did not approve the story's plan:\n\nIt skips a criterion."],
    [{ kind: 'findings-remain', rounds: 4, high: 2, criteriaMet: false }, 'after 4 rounds of address and review, 2 high-severity findings are left, and the review did not find every acceptance criterion met.'],
    [{ kind: 'findings-remain', rounds: 1, high: 1, criteriaMet: true }, 'after 1 round of address and review, 1 high-severity finding is left.'],
    [{ kind: 'findings-remain', rounds: 0, high: 0, criteriaMet: null }, 'after 0 rounds of address and review, the review still did not clear the bar.'],
    [{ kind: 'findings-remain', rounds: 2, high: 3, criteriaMet: true, from: 'medium' }, 'after 2 rounds of address and review, 3 findings of medium severity or higher are left.'],
    [{ kind: 'findings-remain', rounds: 2, high: 1, criteriaMet: true, from: 'low' }, 'after 2 rounds of address and review, 1 finding is left.'],
    [
      { kind: 'left-for-person', high: 2, criteriaMet: false, pullRequestId: 7, pullRequestUrl: 'https://example/pullrequest/7', left: [{ threadId: 12, text: 'The sandbox cannot reach github.com.\nAdd the font files by hand.' }, { threadId: 14, text: '' }] },
      "its address job changed no file and left the review's findings for a person: 2 high-severity findings are left, and the review did not find every acceptance criterion met.\n\nA review of the same commit would find the same, so no further review or address round was run. What the address job said a person has to do, in its replies on pull request [7](https://example/pullrequest/7):\n\n> **Thread 12.** The sandbox cannot reach github.com.\n> Add the font files by hand.\n\n> **Thread 14.** It gave no reason.",
    ],
    [
      { kind: 'left-for-person', high: 1, criteriaMet: true, pullRequestId: 7, pullRequestUrl: 'https://example/pullrequest/7', left: [] },
      "its address job changed no file and left the review's findings for a person: 1 high-severity finding is left.\n\nA review of the same commit would find the same, so no further review or address round was run. No reply of the address job named a thread left for a person: read its replies on pull request [7](https://example/pullrequest/7).",
    ],
    [{ kind: 'conflict', rounds: 2 }, 'after 2 rounds of fix and review, its pull request still conflicts with the Feature branch.'],
    [{ kind: 'review-unreadable', missing: 'findings' }, 'the review gave no list of findings that could be read, so the factory cannot tell whether a finding that holds the story back is left.'],
    [{ kind: 'review-unreadable', missing: 'criteria' }, 'the review gave no verdict on the acceptance criteria that could be read.'],
    [{ kind: 'no-pull-request', step: 'implement' }, 'its implement step ended with no pull request for the story.'],
    [{ kind: 'not-merged', pullRequestId: 7, error: 'Refused.' }, 'Azure DevOps did not merge pull request 7 into the Feature branch:\n\nRefused.'],
    [{ kind: 'abandoned', pullRequestId: 7 }, 'its pull request 7 was abandoned.'],
    [
      { kind: 'bar', unmet: ['verification', 'criteria', 'findings', 'conflict'] },
      "it did not clear the bar for merging: no verification result is on record for the story's last change; the review did not find every acceptance criterion met; a finding at or above the severity reviews post from is left; the pull request conflicts with the Feature branch.",
    ],
  ];

  it.each(reasons)('says why a story is stuck: %o', (reason, text) => {
    expect(stuckReasonText(reason)).toBe(text);
  });

  it('quotes at most five threads left for a person, each cut short when long, and says how many more there are', () => {
    const left = [1, 2, 3, 4, 5, 6, 7].map((threadId) => ({ threadId, text: threadId === 1 ? 'x'.repeat(700) : `Thread ${threadId} needs a person.` }));
    const text = stuckReasonText({ kind: 'left-for-person', high: 7, criteriaMet: true, pullRequestId: 7, pullRequestUrl: 'u', left });

    expect(text).toContain(`> **Thread 1.** ${'x'.repeat(600)}…\n\n> **Thread 2.**`);
    expect(text).toContain('> **Thread 5.** Thread 5 needs a person.\n\nAnd 2 more threads, on the pull request.');
    expect(text).not.toContain('Thread 6.');
  });

  it('tells a stuck story and its Feature that the run stopped, and how to carry on', () => {
    const reason: StuckReason = { kind: 'abandoned', pullRequestId: 7 };
    expect(storyStuckComment('Acme', 70, reason)).toBe(
      'Acme could not finish the build of this story in the run of Feature #70: its pull request 7 was abandoned.\n\nThe run stopped here, and nothing more of the Feature is built. Put `factory:implement` back on Feature #70 to carry on: the run resumes at this story, from where it stands.',
    );
    expect(featureStuckComment('Acme', { id: 72, title: 'Export <CSV>' }, reason, 70)).toBe(
      'Acme could not finish the **implement** phase of this Feature, at story #72 Export \\<CSV\\>: its pull request 7 was abandoned.\n\nThe stories merged so far stay in the Feature branch. Put `factory:implement` back on Feature #70 to carry on: the run resumes at this story, from where it stands.',
    );
  });

  it('tells a merged story its State, or why it was left', () => {
    const merged = { pullRequestId: 7, branch: 'feature/70-export' };
    const lead = 'Acme merged pull request 7 into the Feature branch `feature/70-export`: it cleared the bar (verification, acceptance criteria, no finding that holds it back, no conflict). ';
    expect(storyMergedComment('Acme', { ...merged, resolved: { state: 'Resolved' } })).toBe(`${lead}This story is now **Resolved**; it is Closed when the Feature's pull request into the default branch is completed.`);
    expect(storyMergedComment('Acme', { ...merged, resolved: { left: 'Product Backlog Item' } })).toBe(
      `${lead}Its type, Product Backlog Item, has no Resolved State, so its State is left as it is; the Feature's run records it as merged.`,
    );
    expect(storyMergedComment('Acme', { ...merged, resolved: { failed: 'Refused.' } })).toBe(`${lead}It could not be set to Resolved (Refused.); the Feature's run records it as merged.`);
    expect(storyMergedComment('Acme', { ...merged, resolved: { kept: 'Closed' } })).toBe(`${lead}Its State, Closed, was set while the run built it, so it is left as it is; the Feature's run records it as merged.`);
  });

  it('tells the Feature of each merge, and when every story is merged', () => {
    expect(featureStoryMergedComment('Acme', { id: 72, title: 'CSV', pullRequestId: 7, branch: 'b', done: 1, total: 3 })).toBe('Acme merged story #72 CSV into `b` (pull request 7): 1 of 3 stories in the Build order merged.');
    expect(featureStoryMergedComment('Acme', { id: 72, title: 'CSV', pullRequestId: 7, branch: 'b', done: 1, total: 1 })).toContain('1 of 1 story in the Build order merged.');
    expect(allStoriesMergedComment('Acme', 'b', [{ id: 72, title: 'CSV' }])).toBe(
      "Acme built every story of this Feature: each is merged into the Feature branch `b`.\n\n- #72 CSV\n\nOpening the Feature's pull request into the default branch is not built yet: open it from the Feature branch by hand. The run waits for a person.",
    );
    expect(allStoriesMergedComment('Acme', 'b', [])).toBe("Acme built every story of this Feature: each is merged into the Feature branch `b`.\n\nOpening the Feature's pull request into the default branch is not built yet: open it from the Feature branch by hand. The run waits for a person.");
  });

  it('says why implement waits or does not start', () => {
    expect(implementPausedComment('Acme')).toContain('`factory:implement` is no longer on this Feature');
    expect(noApprovedPlanError(70)).toContain('Feature #70 has none');
  });
});

describe('a story a person Closed or Removed while it was built (storyDropped)', () => {
  it('stops building a story in the Completed or Removed category, and nothing else', () => {
    expect(storyDropped({ open: false })).toBe(true);
    expect(storyDropped({ open: true })).toBe(false);
    expect(storyDropped(undefined)).toBe(false);
  });

  it('names the pull request it leaves open, or says there is none', () => {
    expect(storyDroppedComment('Acme', { id: 72, title: 'Export *now*', state: 'Removed' }, 172)).toBe(
      'Acme stopped building story #72 Export \\*now\\*: it was set to **Removed** while the run built it. Its pull request 172 into the Feature branch is left open: abandon it if the work is not wanted. The run goes on with the next story; set the story back to an open State, and put `factory:implement` back if the run has stopped, to have it built again.',
    );
    expect(storyDroppedComment('Acme', { id: 72, title: 'Export', state: 'Closed' }, null)).toContain('it was set to **Closed** while the run built it. It has no pull request yet.');
  });
});
