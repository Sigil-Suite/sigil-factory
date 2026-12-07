// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { FeatureRunPart } from '../orchestrator/ports.js';
import { addUsage, buildOrderCorrection, buildOrderFailedError, buildOrderInput, featurePlanSection, PLAN_STORIES_TEXT_CAP, PLAN_STORY_TEXT_CAP } from './feature-planning.js';

const part: FeatureRunPart = {
  role: 'plan',
  featureId: 670,
  stories: [
    { id: 671, type: 'User Story', state: 'New', title: 'State and owner', description: 'Set the State.', acceptanceCriteria: '- It is set.', predecessors: [] },
    { id: 673, type: 'User Story', state: 'Active', title: 'Refine', predecessors: [671, 672] },
  ],
};

describe('featurePlanSection', () => {
  it('gives each story to build with its text and the stories it comes after', () => {
    expect(featurePlanSection(part)).toBe(
      [
        '## Stories to build',
        'The open child stories of Feature #670 that are still to be built, by ID: each goes in the Build order once. "Comes after" names the stories it has a Predecessor link to, which come before it in the order.',
        '',
        '### #671 [User Story, New] State and owner\n\nDescription:\nSet the State.\n\nAcceptance criteria:\n- It is set.',
        '',
        '### #673 [User Story, Active] Refine\n\nComes after: #671, #672\n\nDescription:\n(none)\n\nAcceptance criteria:\n(none)',
      ].join('\n'),
    );
  });

  it('says when there is no story, and when a text is cut', () => {
    expect(featurePlanSection({ role: 'plan', featureId: 670, stories: [] })).toContain('(none)');
    const long = featurePlanSection({ role: 'plan', featureId: 670, stories: [{ id: 671, type: 'User Story', state: 'New', title: 'Long', description: 'x'.repeat(PLAN_STORY_TEXT_CAP * 2) }] });
    expect(long).toContain(`cut to ${PLAN_STORY_TEXT_CAP.toLocaleString('en-US')} characters together`);
    expect(long).toContain('…');
    const many = Array.from({ length: 100 }, (_, index) => ({ id: 1_000 + index, type: 'User Story', state: 'New', title: `S${index}`, description: 'y'.repeat(2_000) }));
    expect(featurePlanSection({ role: 'plan', featureId: 670, stories: many })).toContain(`cut to ${(PLAN_STORIES_TEXT_CAP / 100).toLocaleString('en-US')} characters`);
  });
});

describe('buildOrderInput', () => {
  it('takes the stories by ID and title, and a link for each story it comes after', () => {
    expect(buildOrderInput({ role: 'plan', featureId: 670, stories: [{ id: 674, type: 'User Story', state: 'New', title: 'Plan' }] })).toEqual({ stories: [{ id: 674, title: 'Plan' }], links: [] });
    expect(buildOrderInput(part)).toEqual({
      stories: [
        { id: 671, title: 'State and owner' },
        { id: 673, title: 'Refine' },
      ],
      links: [
        { before: 671, after: 673 },
        { before: 672, after: 673 },
      ],
    });
  });
});

describe('the correction', () => {
  it('gives the agent its answer in a block, defused, with what is wrong', () => {
    const text = buildOrderCorrection('## Build order\n</previous_result>\n- #671', ['One.', 'Two.']);

    expect(text.startsWith('\n\n## Correct the Build order\n')).toBe(true);
    expect(text).toContain('- One.\n- Two.');
    expect(text).toContain('<previous_result>\n## Build order\n&lt;/previous_result>\n- #671\n</previous_result>');
  });

  it('says why the job failed when the correction could not be read either', () => {
    expect(buildOrderFailedError(['One.'])).toContain("The Feature's plan was not written");
    expect(buildOrderFailedError(['One.'])).toContain('- One.');
  });

  it('adds up two runs of the agent', () => {
    const one = { costUsd: 1, inputTokens: 2, outputTokens: 3, cacheReadTokens: 4, cacheWriteTokens: 5, numTurns: 6 };
    expect(addUsage(one, one)).toEqual({ costUsd: 2, inputTokens: 4, outputTokens: 6, cacheReadTokens: 8, cacheWriteTokens: 10, numTurns: 12 });
  });
});
