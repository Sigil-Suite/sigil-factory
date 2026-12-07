// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { clonePath, legacyClonePath, pathsFor, repoCachesPath, repoHash, safeName } from './folders.js';

const WORK = path.join('data-work');

describe('clone folders', () => {
  it('keeps a readable name and adds a hash of the names as given', () => {
    expect(clonePath(WORK, 'Contoso Labs', 'Contoso Web')).toBe(path.join(WORK, 'repos', 'Contoso_Labs', `Contoso_Web-${repoHash('Contoso Labs', 'Contoso Web')}.git`));
    expect(repoHash('Contoso Labs', 'Contoso Web')).toMatch(/^[0-9a-f]{10}$/);
    // The same names give the same folder every time.
    expect(clonePath(WORK, 'Contoso Labs', 'Contoso Web')).toBe(clonePath(WORK, 'Contoso Labs', 'Contoso Web'));
  });

  it('gives repos whose safe names are the same folders of their own', () => {
    const folders = [
      clonePath(WORK, 'Contoso Labs', 'Contoso Web'),
      clonePath(WORK, 'Contoso Labs', 'Contoso_Web'),
      clonePath(WORK, 'Contoso Labs', 'Contoso+Web'),
      // Folder names are not told apart by case on Windows and macOS.
      clonePath(WORK, 'Contoso Labs', 'contoso web').toLowerCase(),
      clonePath(WORK, 'Contoso_Labs', 'Contoso Web'),
    ];
    expect(new Set(folders.map((folder) => folder.toLowerCase())).size).toBe(folders.length);
  });

  it('does not let the project and the repo run into each other', () => {
    expect(repoHash('ab', 'c')).not.toBe(repoHash('a', 'bc'));
  });

  it('knows where an older version kept the clone', () => {
    expect(legacyClonePath(WORK, 'Contoso Labs', 'Contoso Web')).toBe(path.join(WORK, 'repos', 'Contoso_Labs', 'Contoso_Web.git'));
    expect(legacyClonePath(WORK, 'Contoso Labs', 'Contoso Web')).not.toBe(clonePath(WORK, 'Contoso Labs', 'Contoso Web'));
  });
});

describe("a repo's caches folder", () => {
  it('is named as its clone is, under caches, without .git', () => {
    expect(repoCachesPath(WORK, 'Contoso Labs', 'Contoso Web')).toBe(path.join(WORK, 'caches', 'Contoso_Labs', `Contoso_Web-${repoHash('Contoso Labs', 'Contoso Web')}`));
    expect(repoCachesPath(WORK, 'Contoso Labs', 'Contoso_Web')).not.toBe(repoCachesPath(WORK, 'Contoso Labs', 'Contoso Web'));
  });
});

describe("a platform's path functions (bug 706)", () => {
  it("are Windows' for win32 and POSIX's for every other, and name a platform's folders on any machine", () => {
    expect(pathsFor('win32')).toBe(path.win32);
    expect(pathsFor('linux')).toBe(path.posix);
    expect(pathsFor('darwin')).toBe(path.posix);
    const hash = repoHash('Contoso Labs', 'Contoso Web');
    expect(repoCachesPath('/work', 'Contoso Labs', 'Contoso Web', pathsFor('linux'))).toBe(`/work/caches/Contoso_Labs/Contoso_Web-${hash}`);
    expect(clonePath('C:\\work', 'Contoso Labs', 'Contoso Web', pathsFor('win32'))).toBe(`C:\\work\\repos\\Contoso_Labs\\Contoso_Web-${hash}.git`);
  });
});

describe('safeName', () => {
  it('turns anything unusual into an underscore, and never gives a hidden or empty name', () => {
    expect(safeName('Contoso Web')).toBe('Contoso_Web');
    expect(safeName('a/b\\c')).toBe('a_b_c');
    expect(safeName('..secret')).toBe('_secret');
    expect(safeName('')).toBe('_');
    expect(safeName('job-1.2_x')).toBe('job-1.2_x');
  });
});
