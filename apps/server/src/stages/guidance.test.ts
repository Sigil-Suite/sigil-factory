// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { MAX_GUIDANCE_CHARS } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { applicableGuidance, cleanGuidance, guidanceToStore, parseStoredGuidance, renderGuidance, withGuidance, type GuidanceLevels } from './guidance.js';
import type { StagePrompt } from './prompts.js';

const SENTENCE = 'The team that owns this repository wrote the following for you. Follow it where it does not conflict with the rules above; where it does, the rules above win.';
const prompt: StagePrompt = { stage: 'plan', version: 'abc123def456', instructions: 'Write a plan.' };
const levels = (over: Partial<GuidanceLevels> = {}): GuidanceLevels => ({ factory: {}, project: {}, repo: {}, ...over });

describe('cleanGuidance', () => {
  it('keeps the known pieces with something written under them, trimmed', () => {
    expect(cleanGuidance({ all: ' Use pnpm. ', review: 'Be strict.', plan: '   ', refine: '', nonsense: 'dropped', fix: 7 })).toEqual({ all: 'Use pnpm.', review: 'Be strict.' });
  });

  it('is empty for anything that is not an object of text', () => {
    for (const raw of [undefined, null, 'text', 7, [], ['Use pnpm.']]) {
      expect(cleanGuidance(raw), JSON.stringify(raw)).toEqual({});
    }
  });
});

describe('guidanceToStore', () => {
  it('cleans what is to be stored, and takes a piece of exactly the most it may hold', () => {
    const most = 'x'.repeat(MAX_GUIDANCE_CHARS);
    expect(guidanceToStore({ all: ` ${most} `, plan: '' })).toEqual({ all: most });
    expect(guidanceToStore({})).toEqual({});
  });

  it('refuses a piece over the cap, whichever piece it is', () => {
    expect(() => guidanceToStore({ all: 'Use pnpm.', review: 'x'.repeat(MAX_GUIDANCE_CHARS + 1) })).toThrow(`A piece of guidance may be at most ${MAX_GUIDANCE_CHARS} characters`);
  });
});

describe('parseStoredGuidance', () => {
  it('reads back guidance kept as JSON text', () => {
    expect(parseStoredGuidance(JSON.stringify({ all: 'Use pnpm.', plan: 'Keep plans short.' }))).toEqual({ all: 'Use pnpm.', plan: 'Keep plans short.' });
  });

  it('says nothing for text that is missing, damaged or not guidance', () => {
    expect(parseStoredGuidance(undefined)).toEqual({});
    expect(parseStoredGuidance('{"all": "Use pn')).toEqual({});
    expect(parseStoredGuidance('"text"')).toEqual({});
    expect(parseStoredGuidance('null')).toEqual({});
  });
});

describe('applicableGuidance', () => {
  it("gives a level's text for every stage, then its text for this stage, trimmed", () => {
    expect(applicableGuidance({ all: ' Use pnpm. ', plan: 'Keep plans short.\n', review: 'Be strict.' }, 'plan')).toEqual(['Use pnpm.', 'Keep plans short.']);
    expect(applicableGuidance({ all: 'Use pnpm.', review: 'Be strict.' }, 'plan')).toEqual(['Use pnpm.']);
    expect(applicableGuidance({ plan: 'Keep plans short.' }, 'plan')).toEqual(['Keep plans short.']);
  });

  it('gives nothing for a level with nothing written, or with only spaces', () => {
    expect(applicableGuidance(undefined, 'plan')).toEqual([]);
    expect(applicableGuidance({}, 'plan')).toEqual([]);
    expect(applicableGuidance({ all: '  \n ', plan: '' }, 'plan')).toEqual([]);
    expect(applicableGuidance({ review: 'Be strict.' }, 'plan')).toEqual([]);
  });
});

describe('renderGuidance', () => {
  it("puts the factory's guidance first, then the project's, then the repo's, each under its own heading", () => {
    const rendered = renderGuidance(
      {
        factory: { all: 'A story is ready when it has acceptance criteria.', plan: 'A plan names its risks.' },
        project: { all: 'This project ships on Thursdays.', plan: 'Plans name the service they change.' },
        repo: { all: 'Use pnpm, never npm.', plan: 'Plans list the files to change.', review: 'Only for review.' },
      },
      'plan',
    );

    expect(rendered).toBe(
      [
        '## Guidance from the team',
        SENTENCE,
        '### For every repository',
        'A story is ready when it has acceptance criteria.',
        'A plan names its risks.',
        '### For this project',
        'This project ships on Thursdays.',
        'Plans name the service they change.',
        '### For this repository',
        'Use pnpm, never npm.',
        'Plans list the files to change.',
      ].join('\n\n'),
    );
  });

  it('leaves out a level that has nothing for this stage', () => {
    expect(renderGuidance(levels({ repo: { all: 'Use pnpm.' } }), 'plan')).toBe(['## Guidance from the team', SENTENCE, '### For this repository', 'Use pnpm.'].join('\n\n'));
    expect(renderGuidance(levels({ factory: { plan: 'A plan names its risks.' }, project: { review: 'Be strict.' } }), 'plan')).toBe(
      ['## Guidance from the team', SENTENCE, '### For every repository', 'A plan names its risks.'].join('\n\n'),
    );
    expect(renderGuidance({ project: { all: 'This project ships on Thursdays.' } }, 'plan')).toBe(
      ['## Guidance from the team', SENTENCE, '### For this project', 'This project ships on Thursdays.'].join('\n\n'),
    );
  });

  it('is nothing when no level has anything for this stage', () => {
    expect(renderGuidance(undefined, 'plan')).toBeNull();
    expect(renderGuidance(levels(), 'plan')).toBeNull();
    expect(renderGuidance(levels({ factory: { review: 'Be strict.' }, repo: { all: '   ' } }), 'plan')).toBeNull();
  });
});

describe('withGuidance', () => {
  it('returns the prompt as it was when there is no guidance for the stage', () => {
    expect(withGuidance(prompt, undefined)).toBe(prompt);
    expect(withGuidance(prompt, levels({ repo: { review: 'Be strict.' } }))).toBe(prompt);
  });

  it('appends the guidance to the instructions and a hash of it to the version', () => {
    const guided = withGuidance(prompt, levels({ factory: { all: 'A story is ready when it has acceptance criteria.' }, repo: { plan: 'Plans list the files to change.' } }));

    expect(guided.stage).toBe('plan');
    expect(guided.instructions).toBe(`Write a plan.\n\n${renderGuidance(levels({ factory: { all: 'A story is ready when it has acceptance criteria.' }, repo: { plan: 'Plans list the files to change.' } }), 'plan')}`);
    expect(guided.version).toMatch(/^abc123def456\+[0-9a-f]{8}$/);
  });

  it("changes the version when any level's text for the stage changes, and only then", () => {
    const base = levels({ factory: { all: 'One.' }, project: { all: 'Two.' }, repo: { all: 'Three.' } });
    const version = (given: GuidanceLevels) => withGuidance(prompt, given).version;

    expect(version(levels({ ...base, factory: { all: 'One, changed.' } }))).not.toBe(version(base));
    expect(version(levels({ ...base, project: { all: 'Two, changed.' } }))).not.toBe(version(base));
    expect(version(levels({ ...base, repo: { all: 'Three, changed.' } }))).not.toBe(version(base));
    expect(version(levels({ ...base, project: { all: 'Two.', plan: 'For plans.' } }))).not.toBe(version(base));
    // The same text written one level up is different guidance: the agent is told where it came from.
    expect(version(levels({ factory: { all: 'One.' } }))).not.toBe(version(levels({ repo: { all: 'One.' } })));
    // Guidance for another stage is not part of what this stage is told.
    expect(version(levels({ ...base, repo: { all: 'Three.', review: 'Be strict.' } }))).toBe(version(base));
    expect(version({ ...base })).toBe(version(base));
  });
});
