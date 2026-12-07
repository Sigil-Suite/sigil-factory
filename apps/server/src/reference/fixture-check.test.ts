// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { markerVersion, repoVerdict, type FileTree } from './fixture-check.js';

const fixture: FileTree = new Map([
  ['.sigil-reference', 'sigil-factory-reference-fixture 1\n'],
  ['package.json', '{\n  "name": "fixture"\n}\n'],
  ['lib/tasks.js', 'export class TaskList {}\n'],
]);

const found = (files: [string, string][]) => ({ empty: false as const, branch: 'main', files: new Map(files) });

describe('markerVersion', () => {
  it('reads the version from the marker file, whatever its line ending', () => {
    expect(markerVersion('sigil-factory-reference-fixture 1\n')).toBe('1');
    expect(markerVersion('sigil-factory-reference-fixture 2.1\r\n')).toBe('2.1');
    expect(markerVersion('something else 1\n')).toBeNull();
  });
});

describe('repoVerdict', () => {
  it('seeds an empty repo', () => {
    expect(repoVerdict('Reference', fixture, '1', { empty: true })).toEqual({ use: 'seed' });
  });

  it('uses a repo that holds the fixture exactly, line endings aside', () => {
    const same = [...fixture.entries()].map(([file, text]): [string, string] => [file, text.replace(/\n/g, '\r\n')]);
    expect(repoVerdict('Reference', fixture, '1', found(same))).toEqual({ use: 'as-it-is', branch: 'main' });
  });

  it('refuses a repo without the marker file, which the suite did not seed', () => {
    const verdict = repoVerdict('Reference', fixture, '1', found([['README.md', '# App']]));
    expect(verdict).toEqual({ use: 'refused', why: expect.stringContaining('has no .sigil-reference file') });
    expect(verdict).toMatchObject({ why: expect.stringContaining('Nothing was changed. Give the suite a fresh, empty repo of its own') });
  });

  it('refuses the fixture of another version, and a marker that cannot be read', () => {
    expect(repoVerdict('Reference', fixture, '2', found([...fixture.entries()]))).toMatchObject({ use: 'refused', why: expect.stringContaining("holds version 1 of the fixture, and this factory's fixture is version 2") });
    expect(repoVerdict('Reference', fixture, '1', found([['.sigil-reference', 'mine\n']]))).toMatchObject({ use: 'refused', why: expect.stringContaining('a fixture whose version cannot be read') });
  });

  it('refuses a fixture that was changed, naming what is missing, added and changed', () => {
    const verdict = repoVerdict('Reference', fixture, '1', found([['.sigil-reference', 'sigil-factory-reference-fixture 1\n'], ['lib/tasks.js', 'changed\n'], ['lib/extra.js', '']]));
    expect(verdict).toMatchObject({ use: 'refused', why: expect.stringContaining('it is missing package.json; has lib/extra.js as well; has changed lib/tasks.js') });
  });

  it('names a changed file alone when nothing is missing or added', () => {
    const verdict = repoVerdict('Reference', fixture, '1', found([...fixture.entries()].map(([file, text]): [string, string] => [file, file === 'package.json' ? '{}' : text])));
    expect(verdict).toMatchObject({ why: expect.stringContaining('it has changed package.json.') });
  });

  it('lists at most five files of each kind', () => {
    const extra = Array.from({ length: 7 }, (_, index): [string, string] => [`extra-${index}.js`, '']);
    const verdict = repoVerdict('Reference', fixture, '1', found([...fixture.entries(), ...extra]));
    expect(verdict).toMatchObject({ why: expect.stringContaining('has extra-0.js, extra-1.js, extra-2.js, extra-3.js, extra-4.js and 2 more as well') });
  });
});
