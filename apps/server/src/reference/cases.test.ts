// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { caseStages, casesProblems, fixtureMarkerText, NOT_COVERED, readsChangedFiles, REFERENCE_CASES, rootCase, type ReferenceCase } from './cases.js';

const story: ReferenceCase = {
  id: 'story',
  title: 'A story',
  workItem: { kind: 'requirement', title: 'Do it', description: 'Please.' },
  steps: [{ addTags: ['factory:plan'], stages: ['plan'] }],
  checks: { plan: [{ kind: 'succeeded' }] },
};

describe('the reference cases', () => {
  it('are few, and hold together: every stage is run by a case or said not to be covered, with why', () => {
    expect(REFERENCE_CASES.length).toBeGreaterThanOrEqual(3);
    expect(REFERENCE_CASES.length).toBeLessThanOrEqual(5);
    expect(casesProblems(REFERENCE_CASES, NOT_COVERED)).toEqual([]);
    const run = REFERENCE_CASES.flatMap(caseStages);
    for (const stage of STAGES) {
      expect(run.includes(stage) || NOT_COVERED.some((entry) => entry.stage === stage), stage).toBe(true);
    }
    expect(NOT_COVERED.every((entry) => entry.reason.length > 20)).toBe(true);
  });

  it('check every stage they run for more than success alone, by structure and never by wording', () => {
    for (const each of REFERENCE_CASES) {
      for (const stage of caseStages(each)) {
        const checks = each.checks[stage]!;
        expect(checks.length, `${each.id} ${stage}`).toBeGreaterThan(1);
        expect(checks.some((check) => check.kind === 'sections'), `${each.id} ${stage}`).toBe(true);
      }
    }
  });

  it('name the repo in a description of their own, and start the first case with factory:auto', () => {
    expect(REFERENCE_CASES[0]!.steps[0]!.addTags).toEqual(['factory:refine', 'factory:auto']);
    const own = REFERENCE_CASES.filter((each) => 'kind' in each.workItem);
    expect(own.map((each) => ('kind' in each.workItem ? each.workItem.kind : null))).toEqual(['requirement', 'bug']);
  });

  it('follow a case that carries on back to the one with the work item', () => {
    const chain = REFERENCE_CASES.find((each) => each.id === 'chain')!;
    expect(rootCase(REFERENCE_CASES, REFERENCE_CASES.find((each) => each.id === 'address')!)).toBe(chain);
    expect(rootCase(REFERENCE_CASES, chain)).toBe(chain);
    const orphan: ReferenceCase = { ...story, id: 'orphan', workItem: { from: 'nowhere' } };
    expect(rootCase([orphan], orphan)).toBe(orphan);
    const loop: ReferenceCase = { ...story, id: 'loop', workItem: { from: 'loop' } };
    expect(rootCase([loop], loop)).toBe(loop);
  });

  it('write the marker file the fixture carries', () => {
    expect(fixtureMarkerText('3')).toBe('sigil-factory-reference-fixture 3\n');
  });
});

describe('readsChangedFiles', () => {
  it('is true for the checks judged by the files a step changed, and false for the rest', () => {
    expect(readsChangedFiles({ kind: 'touches', files: ['a'] })).toBe(true);
    expect(readsChangedFiles({ kind: 'touches-matching', pattern: '*.js' })).toBe(true);
    expect(readsChangedFiles({ kind: 'tests-added-or-covered', pattern: '*.test.js' })).toBe(true);
    expect(readsChangedFiles({ kind: 'succeeded' })).toBe(false);
    expect(readsChangedFiles({ kind: 'verified' })).toBe(false);
    expect(readsChangedFiles({ kind: 'sections', names: ['Summary'] })).toBe(false);
  });
});

describe('casesProblems', () => {
  const everyOther = STAGES.filter((stage) => stage !== 'plan').map((stage) => ({ stage, reason: 'not here' }));

  it('finds nothing wrong with a case that runs one stage, when the others are listed', () => {
    expect(casesProblems([story], everyOther)).toEqual([]);
  });

  it('finds a stage neither run nor listed, and one both run and listed', () => {
    expect(casesProblems([story], everyOther.slice(1))).toEqual(['No case runs triage, and it is not listed as not covered.']);
    expect(casesProblems([story], [...everyOther, { stage: 'plan', reason: 'twice' }])).toEqual(['plan is run by a case and also listed as not covered.']);
  });

  it('finds two cases of one name, a case that carries on from none before it, and a case with no steps', () => {
    const problems = casesProblems(
      [story, { ...story, workItem: { from: 'later' } }, { ...story, id: 'empty', steps: [], checks: {} }],
      everyOther,
    );
    expect(problems).toEqual(['Two cases are called "story".', '"story" carries on from "later", which is not a case before it.', '"empty" has no steps.']);
  });

  it('finds a step that adds nothing or waits for nothing, and a tag the factory does not read', () => {
    const problems = casesProblems(
      [{ ...story, steps: [{ addTags: [], stages: ['plan'] }, { addTags: ['factory:planning-please'], stages: [] }] }],
      everyOther,
    );
    expect(problems).toEqual([
      'A step of "story" adds no tag or waits for no stage.',
      'A step of "story" adds no tag or waits for no stage.',
      'A step of "story" adds "factory:planning-please", which is not a tag the factory reads.',
    ]);
  });

  it('finds a stage run without the check that it succeeded, and checks of a stage the case does not run', () => {
    const problems = casesProblems([{ ...story, checks: { plan: [{ kind: 'pull-request' }], review: [{ kind: 'succeeded' }] } }], everyOther);
    expect(problems).toEqual(['"story" does not check that plan succeeded.', '"story" checks review, which it does not run.']);
    expect(casesProblems([{ ...story, checks: {} }], everyOther)).toEqual(['"story" does not check that plan succeeded.']);
  });
});
