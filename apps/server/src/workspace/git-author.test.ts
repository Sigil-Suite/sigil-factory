// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { gitAuthorName } from './git-author.js';

describe('the name as the author of a commit', () => {
  it('is the name as it is when git would take it whole', () => {
    expect(gitAuthorName('Acme Forge')).toBe('Acme Forge');
    expect(gitAuthorName('Acme & Co (R+D) 2 ' + String.fromCodePoint(0xe9, 0x4e2d))).toBe('Acme & Co (R+D) 2 ' + String.fromCodePoint(0xe9, 0x4e2d));
    expect(gitAuthorName('--author=evil -c core.editor=x')).toBe('--author=evil -c core.editor=x');
  });

  it('is Sigil Factory when there is no name', () => {
    expect(gitAuthorName(null)).toBe('Sigil Factory');
    expect(gitAuthorName(undefined)).toBe('Sigil Factory');
  });

  it('loses what git drops: angle brackets anywhere, and dots, commas, colons, semicolons, quotes, backslashes and spaces at either end', () => {
    expect(gitAuthorName('Acme <acme@example.com>')).toBe('Acme acme@example.com');
    expect(gitAuthorName('"Acme Forge".')).toBe('Acme Forge');
    expect(gitAuthorName(" .,:;'\\Acme, Inc.\\';:,. ")).toBe('Acme, Inc');
    expect(gitAuthorName('<Acme>')).toBe('Acme');
  });

  it('is Sigil Factory when nothing is left, because git refuses to commit under an empty name', () => {
    for (const name of ['...', '<>', '<<>>', '" "', '.,:;', "'\\'", '< . >']) {
      expect(gitAuthorName(name), name).toBe('Sigil Factory');
    }
  });

  it('holds no line break or control character, whatever it is given', () => {
    expect(gitAuthorName('Acme\nForge\r\0' + String.fromCodePoint(0x2028))).toBe('AcmeForge');
  });
});
