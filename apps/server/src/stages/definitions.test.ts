// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { AUTOMATIC_REVIEW_HEADING, blocksFor, branchFor, changesCode, isStage, KIND_RULES, needsPullRequest, RESULT_HEADINGS, STAGE_DEFINITIONS } from './definitions.js';

describe('stage definitions', () => {
  it('gives every stage a heading and a kind', () => {
    expect(Object.keys(STAGE_DEFINITIONS).sort()).toEqual([...STAGES].sort());
    expect(Object.fromEntries(STAGES.map((stage) => [stage, STAGE_DEFINITIONS[stage].kind]))).toEqual({
      triage: 'read',
      refine: 'read',
      plan: 'read',
      implement: 'write',
      review: 'review',
      fix: 'fix',
      address: 'address',
      test: 'test',
      'release-notes': 'notes',
    });
    expect(STAGE_DEFINITIONS.triage.heading).toBe('Triage');
    expect(STAGE_DEFINITIONS.refine.heading).toBe('Refinement');
    expect(STAGE_DEFINITIONS.fix.heading).toBe('Build fix');
    expect(STAGE_DEFINITIONS.test.heading).toBe('Tests added');
    expect(STAGE_DEFINITIONS['release-notes'].heading).toBe('Release notes');
  });

  it('knows which kinds change code and which need the pull request', () => {
    const kinds = ['read', 'write', 'review', 'fix', 'address', 'test', 'notes'] as const;
    expect(kinds.filter(changesCode)).toEqual(['write', 'fix', 'address', 'test']);
    // Release notes use an open pull request when there is one, and do without otherwise.
    expect(kinds.filter(needsPullRequest)).toEqual(['review', 'fix', 'address', 'test']);
  });

  it('knows which stages propose child tasks', () => {
    expect(STAGES.filter((stage) => STAGE_DEFINITIONS[stage].proposesTasks)).toEqual(['plan']);
  });

  it('knows that the plan writes the plan item, and implement alone builds from it, with the plan in a block of its own', () => {
    expect(STAGES.filter((stage) => STAGE_DEFINITIONS[stage].planItem !== null).map((stage) => [stage, STAGE_DEFINITIONS[stage].planItem])).toEqual([
      ['plan', 'writes'],
      ['implement', 'builds'],
    ]);
    expect(blocksFor('implement')).toEqual(['work_item', 'plan_item']);
    expect(blocksFor('plan')).toEqual(['work_item', 'previous_result', 'earlier_work_item', 'feedback_comments']);
  });

  it('knows that work on a work item starts at implement, and at no other stage', () => {
    expect(STAGES.filter((stage) => STAGE_DEFINITIONS[stage].startsWork)).toEqual(['implement']);
  });

  it('says what each kind does with the pull request on the work item branch, and what it checks out', () => {
    const kinds = Object.keys(KIND_RULES) as (keyof typeof KIND_RULES)[];
    expect(Object.fromEntries(kinds.map((kind) => [kind, [KIND_RULES[kind].pullRequest.use, KIND_RULES[kind].checksOut]]))).toEqual({
      read: ['none', 'default-branch'],
      write: ['checks', 'item-branch'],
      review: ['required', 'item-branch'],
      fix: ['required', 'item-branch'],
      address: ['required', 'item-branch'],
      test: ['required', 'item-branch'],
      notes: ['optional', 'pull-request-branch'],
    });
  });

  it("knows a result's comment by every stage's heading and the automatic review's", () => {
    expect(RESULT_HEADINGS).toEqual(['Triage', 'Refinement', 'Implementation plan', 'Implementation', 'Review', 'Build fix', 'Review comments addressed', 'Tests added', 'Release notes', AUTOMATIC_REVIEW_HEADING]);
    expect(AUTOMATIC_REVIEW_HEADING).toBe('Automatic review');
  });

  it('uses one branch per work item', () => {
    expect(branchFor(42)).toBe('factory/wi-42');
  });
});

describe('isStage', () => {
  it('recognises stage names only', () => {
    expect(STAGES).toEqual(['triage', 'refine', 'plan', 'implement', 'review', 'fix', 'address', 'test', 'release-notes']);
    expect(isStage('triage')).toBe(true);
    expect(isStage('review')).toBe(true);
    expect(isStage('test')).toBe(true);
    expect(isStage('release-notes')).toBe(true);
    expect(isStage('release notes')).toBe(false);
    expect(isStage('deploy')).toBe(false);
  });
});
