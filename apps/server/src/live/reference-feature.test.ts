// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { filedTitle, forRepo, namedRepo, readReferenceFeature, type ReferenceFeature } from './reference-feature.js';

const feature = (stories = ['1. Count words. Needs: nothing', '2. Top words. Needs: 1']) =>
  ['# Title', '', 'Text statistics', '', '# Description (Markdown)', '', 'What the stories share.', '', '# Acceptance Criteria (Markdown)', '', '- It works.', '', '# Stories (child work items, not a field)', '', ...stories, ''].join('\n');
const story = (title: string, repo = 'Repo: Contoso Web') => ['# Title', '', title, '', '# Description (Markdown)', '', repo, '', '## Why', '', 'Because.', '', '# Acceptance Criteria (Markdown)', '', '- It counts.', ''].join('\n');
const bug = (repo = 'Repo: Contoso Web') =>
  ['# Title', '', 'Counts a hyphen', '', '# Repro Steps (Markdown)', '', repo, '', '1. Call it.', '', '# System Info', '', 'Node.js', '', '# Severity', '', '3 - Medium', '', '# Acceptance Criteria (Markdown)', '', '- It is 2.', ''].join('\n');
const files = (changes: Record<string, string | undefined> = {}) => {
  const all: Record<string, string | undefined> = { 'feature.md': feature(), 'story-1.md': story('Count words'), 'story-2.md': story('Top words'), 'bug-1.md': bug(), ...changes };
  return Object.fromEntries(Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined));
};
const read = (changes?: Record<string, string | undefined>) => {
  const result = readReferenceFeature(files(changes));
  if ('problems' in result) {
    throw new Error(result.problems.join('\n'));
  }
  return result.feature;
};
const problems = (changes: Record<string, string | undefined>) => {
  const result = readReferenceFeature(files(changes));
  return 'problems' in result ? result.problems : [];
};

describe('readReferenceFeature', () => {
  it("reads each file's fields by the template's headings, and each story's needs from the Feature's list", () => {
    const reference = read();
    expect(reference.feature).toEqual({ file: 'feature.md', title: 'Text statistics', description: 'What the stories share.', acceptanceCriteria: '- It works.' });
    expect(reference.stories.map(({ file, title, position, needs }) => ({ file, title, position, needs }))).toEqual([
      { file: 'story-1.md', title: 'Count words', position: 1, needs: [] },
      { file: 'story-2.md', title: 'Top words', position: 2, needs: [1] },
    ]);
    expect(reference.stories[0]!.description).toBe('Repo: Contoso Web\n\n## Why\n\nBecause.');
    expect(reference.bug).toEqual({ file: 'bug-1.md', title: 'Counts a hyphen', description: '', acceptanceCriteria: '- It is 2.', reproSteps: 'Repo: Contoso Web\n\n1. Call it.', systemInfo: 'Node.js', severity: '3 - Medium' });
  });

  it('takes Windows line ends as Unix ones, and several needs', () => {
    const reference = read({ 'feature.md': feature(['1. A. Needs: nothing', '2. B. Needs: nothing', '3. C. Needs: 1, 2']).replace(/\n/g, '\r\n'), 'story-1.md': story('A'), 'story-2.md': story('B'), 'story-3.md': story('C') });
    expect(reference.stories.map((each) => each.needs)).toEqual([[], [], [1, 2]]);
  });

  it('says which file or field is missing', () => {
    expect(problems({ 'story-2.md': undefined, 'bug-1.md': undefined })).toEqual(['story-2.md is missing.', 'bug-1.md is missing.']);
    expect(problems({ 'feature.md': undefined })).toEqual(['feature.md is missing.']);
    expect(problems({ 'story-1.md': '# Title\n\nCount words\n' })).toEqual(['story-1.md has no Description.', 'story-1.md has no Acceptance Criteria.', 'story-1.md names no repo in its Description, where the factory reads a story\'s: a line such as "Repo: Contoso Web".']);
    expect(problems({ 'bug-1.md': '# Title\n\nX\n' })).toEqual(['bug-1.md has no Repro Steps.', 'bug-1.md has no Acceptance Criteria.', "bug-1.md names no repo in its Repro Steps, where the factory reads a bug's."]);
  });

  it("refuses a list of stories it cannot read, or a need that is not a story listed before", () => {
    expect(problems({ 'feature.md': feature(['1. Count words']) })).toEqual(['feature.md: "1. Count words" is not "1. Title. Needs: nothing" or "2. Title. Needs: 1".', 'feature.md lists no story under "Stories".']);
    expect(problems({ 'feature.md': feature(['1. Count words. Needs: 2', '3. Top words. Needs: 0']), 'story-3.md': story('Top words') })).toEqual([
      'feature.md: story 1 needs "2", which is not a story listed before it.',
      'feature.md: story 3 is listed where story 2 should be.',
      'feature.md: story 3 needs "0", which is not a story listed before it.',
    ]);
  });

  it('holds the titles to the list, and the repo to where the factory reads it', () => {
    expect(problems({ 'story-2.md': story('Most used words') })).toEqual(['story-2.md is titled "Most used words", and feature.md lists it as "Top words".']);
    expect(problems({ 'feature.md': feature().replace('What the stories share.', 'Repo: Contoso Web') })).toEqual(["feature.md names a repo: a Feature run reads the repo from the Feature's stories, not from the Feature."]);
    expect(problems({ 'bug-1.md': bug('Somewhere') })).toEqual(["bug-1.md names no repo in its Repro Steps, where the factory reads a bug's."]);
  });

  it('refuses a placeholder left in braces and text in angle brackets', () => {
    expect(problems({ 'story-1.md': story('Count words').replace('Because.', 'Because {why}. Returns <number>.') })).toEqual([
      'story-1.md still has the placeholder {why}: fill it in.',
      "story-1.md has `<number>`: Azure DevOps drops text in angle brackets from a work item's fields.",
    ]);
  });
});

describe('the repo of the reference Feature', () => {
  const reference: ReferenceFeature = read();

  it('is the one every story and the bug name, or none when they differ', () => {
    expect(namedRepo(reference)).toBe('Contoso Web');
    expect(namedRepo({ ...reference, bug: { ...reference.bug, reproSteps: 'Repo: Contoso App' } })).toBeNull();
    expect(namedRepo({ ...reference, bug: { ...reference.bug, reproSteps: 'No repo.' } })).toBeNull();
  });

  it('is renamed in every Repo line for another repo, and nothing else changes', () => {
    const moved = forRepo(reference, 'Sigil Try');
    expect(namedRepo(moved)).toBe('Sigil Try');
    expect(moved.stories[0]!.description).toBe('Repo: Sigil Try\n\n## Why\n\nBecause.');
    expect(moved.bug.reproSteps).toBe('Repo: Sigil Try\n\n1. Call it.');
    expect(moved.feature).toBe(reference.feature);
  });

  it('marks a filed title with the run', () => {
    expect(filedTitle('Count words', 'abc1')).toBe('Count words (live check abc1)');
  });
});
