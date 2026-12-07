// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { FeatureRunPart } from '../orchestrator/ports.js';
import { featurePullRequestSection, REVIEW_FINDINGS_CAP } from './feature-pull-request.js';
import { PLAN_TEXT_CAP } from './story-build.js';

const part = (fields: Partial<FeatureRunPart> = {}): FeatureRunPart => ({ role: 'pull-request', featureId: 70, stories: [], pullRequest: { branch: 'feature/70-export', pullRequestId: 7 }, ...fields });

describe('featurePullRequestSection', () => {
  it('names the pull request and the branch for address, fix and release notes, and nothing more', () => {
    const text = featurePullRequestSection(part())!;
    expect(text).toBe(
      "## The Feature's pull request\nThis work item is Feature #70. Its stories were built one at a time on the Feature branch `feature/70-export`, each merged into it after its own review. Pull request 7 merges the Feature branch into the default branch, and is the pull request this job works on.",
    );
    expect(featurePullRequestSection({ role: 'pull-request', featureId: 70, stories: [] })).toBeNull();
  });

  it("gives the review the Feature's Plan, the stories built with their text, and the lower-severity findings to judge", () => {
    const text = featurePullRequestSection(
      part({
        stories: [{ id: 72, type: 'User Story', state: 'Resolved', title: 'Export button', description: 'Add it.', acceptanceCriteria: 'It exports.' }],
        pullRequest: {
          branch: 'feature/70-export',
          pullRequestId: 7,
          featurePlan: { id: 90, type: 'Plan', text: '## Build order\n\n1. #72' },
          findings: [{ id: 72, title: 'Export button', findings: [{ severity: 'low', comment: 'Tidy\n the name.', file: 'a.ts', line: 2 }, { severity: 'medium', comment: 'Split it.' }] }],
        },
      }),
    )!;
    expect(text).toContain("## The Feature's Plan\nThe approved Plan (Plan #90) the stories were built by:\n\n## Build order\n\n1. #72");
    expect(text).toContain('### #72 [User Story, Resolved] Export button\n\nDescription:\nAdd it.\n\nAcceptance criteria:\nIt exports.');
    expect(text).toContain('- #72 Export button, low (a.ts:2): Tidy the name.\n- #72 Export button, medium: Split it.');
    expect(text).toContain('Say which still matter in the finished Feature');
  });

  it('says when there is no Plan, no story and no finding, and cuts a long Plan and many findings', () => {
    const empty = featurePullRequestSection(part({ pullRequest: { branch: 'b', pullRequestId: 7, featurePlan: null, findings: [] } }))!;
    expect(empty).toContain('has no approved Plan the factory could read');
    expect(empty).toContain('None is on record as merged into the Feature branch.');
    expect(empty).toContain("The stories' own reviews left none.");
    const many = Array.from({ length: REVIEW_FINDINGS_CAP + 5 }, (_, index) => ({ severity: 'low' as const, comment: `F${index}`, file: 'a.ts' }));
    const long = featurePullRequestSection(part({ stories: [{ id: 72, type: 'Bug', state: 'Resolved', title: 'T' }], pullRequest: { branch: 'b', pullRequestId: 7, featurePlan: { id: 90, type: 'Plan', text: 'x'.repeat(PLAN_TEXT_CAP + 10) }, findings: [{ id: 72, title: 'T', findings: many }] } }))!;
    expect(long).toContain('(Cut to 16,000 characters; the rest is on its work item.)');
    expect(long).toContain('- … and 5 more, not shown.');
    expect(long).toContain('- #72 T, low (a.ts): F0');
    expect(long).toContain('Description:\n(none)');
    expect(featurePullRequestSection(part({ pullRequest: { branch: 'b', pullRequestId: 7, featurePlan: { id: 90, type: 'Plan', text: '  ' } } }))).toContain('(empty)');
  });
});
