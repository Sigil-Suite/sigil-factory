// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { FeatureRunPart, FeatureStory } from '../orchestrator/ports.js';
import { featureRunSection, LISTED_STORIES_CAP, NO_CHANGES_ANSWER, proposalNote, STORIES_TEXT_CAP, STORY_TEXT_CAP, storyRefinement } from './feature-refinement.js';

const story = (id: number, over: Partial<FeatureStory> = {}): FeatureStory => ({ id, type: 'User Story', state: 'New', title: `Story ${id}`, ...over });

describe('featureRunSection', () => {
  it("gives a story's job the other stories and bugs by title, and says whose they are", () => {
    const section = featureRunSection({ role: 'story', featureId: 70, stories: [story(71), story(72, { type: 'Bug', state: 'Active', title: 'A bug' })] });

    expect(section.split('\n')).toEqual([
      '## Sibling stories',
      "The other stories and bugs under Feature #70, by title. What one of them covers is not this work item's to cover.",
      '',
      '- #71 [User Story, New] Story 71',
      '- #72 [Bug, Active] A bug',
    ]);
  });

  it('says so when a story has no sibling, and counts the siblings it does not list', () => {
    expect(featureRunSection({ role: 'story', featureId: 70, stories: [] })).toMatch(/\n\(none\)$/);

    const many = Array.from({ length: LISTED_STORIES_CAP + 2 }, (_, index) => story(100 + index));
    const lines = featureRunSection({ role: 'story', featureId: 70, stories: many }).split('\n');
    expect(lines).toHaveLength(3 + LISTED_STORIES_CAP + 1);
    expect(lines.at(-1)).toBe('(2 more are not listed: they are children of work item #70.)');
    expect(featureRunSection({ role: 'story', featureId: 70, stories: many.slice(1) }).split('\n').at(-1)).toBe('(1 more is not listed: they are children of work item #70.)');
  });

  it("gives the Feature's job each story still to be built with its Description and Acceptance criteria, and any other child by its title alone", () => {
    const part: FeatureRunPart = {
      role: 'feature',
      featureId: 70,
      stories: [story(71, { description: 'Build the list.\nRepo: Contoso Web', acceptanceCriteria: '- It lists.' }), story(72, { description: '', acceptanceCriteria: '' }), story(73, { state: 'Closed' }), story(74, { type: 'Bug', state: 'Active', title: 'A bug' })],
    };

    expect(featureRunSection(part)).toBe(
      [
        '## Stories under this Feature',
        'The stories and bugs that are children of Feature #70, by ID. One with its Description and Acceptance criteria is still to be built; one given by its title alone is built, closed or removed, or is a bug.',
        '',
        '### #71 [User Story, New] Story 71',
        '',
        'Description:\nBuild the list.\nRepo: Contoso Web',
        '',
        'Acceptance criteria:\n- It lists.',
        '',
        '### #72 [User Story, New] Story 72',
        '',
        'Description:\n(none)',
        '',
        'Acceptance criteria:\n(none)',
        '',
        '### #73 [User Story, Closed] Story 73',
        '',
        '### #74 [Bug, Active] A bug',
      ].join('\n'),
    );
  });

  it("cuts a story's text to the cap, sharing it between the two fields, and says so", () => {
    const section = featureRunSection({ role: 'feature', featureId: 70, stories: [story(71, { description: 'd'.repeat(STORY_TEXT_CAP), acceptanceCriteria: 'c'.repeat(STORY_TEXT_CAP) }), story(72, { description: 'Short.' })] });

    expect(section).toContain(`Description:\n${'d'.repeat(STORY_TEXT_CAP / 2)}…`);
    expect(section).toContain(`Acceptance criteria:\n${'c'.repeat(STORY_TEXT_CAP / 2)}…`);
    expect(section).toContain('Description:\nShort.\n\nAcceptance criteria:\n(none)');
    expect(section.split('\n').at(-1)).toBe("(A story's Description and Acceptance criteria are cut to 3,000 characters together; the rest is on the story.)");
  });

  it('gives each story less with many stories, and counts the stories it does not list', () => {
    const stories = (count: number) => Array.from({ length: count }, (_, index) => story(100 + index, { description: 'd'.repeat(5_000), acceptanceCriteria: '' }));
    expect(featureRunSection({ role: 'feature', featureId: 70, stories: stories(STORIES_TEXT_CAP / 1_000) })).toContain('cut to 1,000 characters together');

    const section = featureRunSection({ role: 'feature', featureId: 70, stories: stories(LISTED_STORIES_CAP + 1) });
    expect(section).toContain(`cut to ${Math.floor(STORIES_TEXT_CAP / LISTED_STORIES_CAP)} characters together`);
    expect(section.split('\n').at(-1)).toBe('(1 more is not listed: they are children of work item #70.)');
    expect(section).not.toContain(`#${100 + LISTED_STORIES_CAP} [`);
  });

  it('says so when the Feature has no story or bug', () => {
    expect(featureRunSection({ role: 'feature', featureId: 70, stories: [] }).split('\n').at(-1)).toBe('(none)');
  });
});

describe('storyRefinement', () => {
  it('reads the whole new Description and Acceptance Criteria from their blocks, and shows each as a quote in the comment', () => {
    const answer = [
      '**Verdict.** The criteria cannot be checked.',
      '',
      '**Changes to the acceptance criteria**',
      '- Reworded the first.',
      '',
      '~~~~description',
      '## Goal',
      '',
      'Export the plan as a PDF.',
      '',
      'Repo: Contoso Web',
      '~~~~',
      '',
      '~~~~acceptance-criteria',
      '- [ ] A PDF is downloaded.',
      '~~~~',
    ].join('\n');

    expect(storyRefinement(answer)).toEqual({
      kind: 'proposal',
      text: { description: '## Goal\n\nExport the plan as a PDF.\n\nRepo: Contoso Web', acceptanceCriteria: '- [ ] A PDF is downloaded.' },
      comment: ['**Verdict.** The criteria cannot be checked.', '', '**Changes to the acceptance criteria**', '- Reworded the first.', '', '> ## Goal', '>', '> Export the plan as a PDF.', '>', '> Repo: Contoso Web', '', '> - [ ] A PDF is downloaded.'].join('\n'),
    });
  });

  it('leaves the field of a block that is not given as it is', () => {
    expect(storyRefinement('Tighter criteria.\n\n```acceptance-criteria\n- It exports.\n```')).toEqual({ kind: 'proposal', text: { description: null, acceptanceCriteria: '- It exports.' }, comment: 'Tighter criteria.\n\n> - It exports.' });
    expect(storyRefinement('~~~ Description \nNew.\n~~~~~').kind === 'proposal' && storyRefinement('~~~ Description \nNew.\n~~~~~')).toMatchObject({ text: { description: 'New.', acceptanceCriteria: null }, comment: '> New.' });
  });

  it('keeps code fences inside a proposed text, since a block ends only at a fence as long as its own', () => {
    const answer = ['~~~~description', 'Run it:', '', '```sh', 'npm test', '```', '', '~~~', 'not the end', '~~~', '~~~~'].join('\n');

    expect(storyRefinement(answer)).toMatchObject({ kind: 'proposal', text: { description: 'Run it:\n\n```sh\nnpm test\n```\n\n~~~\nnot the end\n~~~' } });
  });

  it('takes the last of two blocks with one label, and never an empty one', () => {
    const twice = storyRefinement('```description\nFirst.\n```\n\n```description\nSecond.\n```\n\n```acceptance-criteria\n\n```');

    expect(twice).toEqual({ kind: 'proposal', text: { description: 'Second.', acceptanceCriteria: null }, comment: '> First.\n\n> Second.\n\n> (nothing)' });
  });

  it('reads no block from inside another fence, from a fence that is never closed, or from code in a line', () => {
    const quoted = '```md\n~~~~description\nAn example.\n~~~~\n```\n\nSee above.';
    expect(storyRefinement(quoted)).toEqual({ kind: 'comment', comment: quoted });

    const open = 'A question.\n\n~~~~description\nNever closed.';
    expect(storyRefinement(open)).toEqual({ kind: 'comment', comment: open });

    const inline = '```description``` is the label.\n\nAnd a question.';
    expect(storyRefinement(inline)).toEqual({ kind: 'comment', comment: inline });
  });

  it('has a comment and no proposal for an answer with no block, or with empty blocks alone', () => {
    expect(storyRefinement('**Open questions.**\r\n\r\n\r\n\r\n1. Which format?\n')).toEqual({ kind: 'comment', comment: '**Open questions.**\n\n1. Which format?' });
    expect(storyRefinement('```description\n```')).toEqual({ kind: 'comment', comment: '> (nothing)' });
  });

  it('has nothing to say when the answer is the one line that says so, however it is dressed', () => {
    expect(storyRefinement(NO_CHANGES_ANSWER)).toEqual({ kind: 'nothing' });
    expect(storyRefinement('  **No changes proposed**\n')).toEqual({ kind: 'nothing' });
    expect(storyRefinement('`No changes proposed.`')).toEqual({ kind: 'nothing' });
    expect(storyRefinement('No changes proposed. But one question.').kind).toBe('comment');
    expect(storyRefinement('No changes proposed.\n\n```description\nNew.\n```').kind).toBe('proposal');
  });
});

describe('proposalNote', () => {
  it('says which fields the quoted text is for, what writes it, and how to keep the story as it is', () => {
    expect(proposalNote('Sigil Factory', 70, { description: 'd', acceptanceCriteria: 'c' })).toBe(
      "**What happens to this proposal.** Sigil Factory keeps the quoted text for this story's Description and Acceptance Criteria. Adding `factory:plan` to Feature #70 writes it to this story before planning. To keep this story as it is, edit it or comment on it first: a story that someone edited or commented on after its proposal is left alone.",
    );
    expect(proposalNote('Sigil Factory', 70, { description: null, acceptanceCriteria: 'c' })).toContain("this story's Acceptance Criteria.");
    expect(proposalNote('Sigil Factory', 70, { description: 'd', acceptanceCriteria: null })).toContain("this story's Description.");
  });
});
