// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { parseNameStatus, touchedPaths } from './changes.js';

describe('parseNameStatus', () => {
  it('reads each status, and a rename or a copy with the path it came from', () => {
    const output = ['M', 'src/app.ts', 'A', 'docs/new file.md', 'D', 'old.txt', 'R087', 'secrets/key.pem', 'keys/key.pem', 'C100', 'a.txt', 'b.txt', 'T', 'link', 'U', 'conflict.ts', ''].join('\0');

    expect(parseNameStatus(output)).toEqual([
      { status: 'modified', path: 'src/app.ts' },
      { status: 'added', path: 'docs/new file.md' },
      { status: 'deleted', path: 'old.txt' },
      { status: 'renamed', path: 'keys/key.pem', from: 'secrets/key.pem', similarity: 87 },
      { status: 'copied', path: 'b.txt', from: 'a.txt', similarity: 100 },
      { status: 'type-changed', path: 'link' },
      { status: 'unmerged', path: 'conflict.ts' },
    ]);
  });

  it('reads a rename or a copy with no score as one with no similarity', () => {
    expect(parseNameStatus(['R', 'a.md', 'b.md', ''].join('\0'))).toEqual([{ status: 'renamed', path: 'b.md', from: 'a.md' }]);
  });

  it('keeps a path as git wrote it, with spaces, quotes and line breaks', () => {
    expect(parseNameStatus(['M', ' lead and trail ', 'A', 'say "hi"\nthere', ''].join('\0'))).toEqual([
      { status: 'modified', path: ' lead and trail ' },
      { status: 'added', path: 'say "hi"\nthere' },
    ]);
  });

  it('reads a status it does not know as a change to the path, so nothing listed is left out', () => {
    expect(parseNameStatus(['X', 'odd.bin', ''].join('\0'))).toEqual([{ status: 'modified', path: 'odd.bin' }]);
  });

  it('gives nothing for no change, and drops an entry cut short', () => {
    expect(parseNameStatus('')).toEqual([]);
    expect(parseNameStatus('M')).toEqual([]);
    expect(parseNameStatus(['R100', 'only-one'].join('\0'))).toEqual([]);
  });
});

describe('touchedPaths', () => {
  it('is the path, and for a rename or a copy the one it came from too', () => {
    expect(touchedPaths({ status: 'modified', path: 'a' })).toEqual(['a']);
    expect(touchedPaths({ status: 'renamed', path: 'b', from: 'a' })).toEqual(['a', 'b']);
  });
});
