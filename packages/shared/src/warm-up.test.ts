// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { BUILD_OUTPUT_FOLDER, buildCommandsOf, buildOutputsOf, buildsOutput, cachePathLine, cacheSizeText, hasWarmUp, MAX_WARM_UP_CHARS, MAX_WARM_UP_ENTRIES, NO_WARM_UP, parseCachePath, relativePathProblem, tidyWarmUp, type WarmUpLines } from './warm-up.js';

/** A Rust repo's warm-up, as the docs give it. */
const CARGO: WarmUpLines = {
  commands: ['cargo fetch --locked', 'cargo build --locked --tests'],
  keyFiles: ['Cargo.lock', 'rust-toolchain.toml'],
  probe: 'rustc -V',
  paths: ['copy cargo to home', 'read target'],
};

describe('relativePathProblem', () => {
  it('takes a path from a root, with / between its folders', () => {
    for (const path of ['Cargo.lock', 'apps/web/package-lock.json', '.cargo', 'ms-playwright']) {
      expect(relativePathProblem(path, 'The key file'), path).toBeNull();
    }
  });

  it('refuses what could leave the root or be read two ways', () => {
    expect(relativePathProblem('', 'The key file')).toBe('The key file is empty.');
    for (const path of ['/etc/passwd', '~/x', 'C:/x', 'a\\b']) {
      expect(relativePathProblem(path, 'The key file'), path).toBe(`The key file "${path}" is not a relative path with / between its folders.`);
    }
    for (const path of ['../x', 'a/../b', './a', 'a//b', 'a/']) {
      expect(relativePathProblem(path, 'The cache path'), path).toBe(`The cache path "${path}" may not hold "..", "." or an empty folder name.`);
    }
    expect(relativePathProblem('a\nb', 'The key file')).toMatch(/holds a line break/);
    expect(relativePathProblem('x'.repeat(MAX_WARM_UP_CHARS + 1), 'The key file')).toMatch(new RegExp(`longer than ${MAX_WARM_UP_CHARS} characters`));
  });
});

describe('parseCachePath', () => {
  it('reads a path to read, or to copy into the home folder or the workspace, and writes it back the same', () => {
    for (const [line, value] of [
      ['read ms-playwright', { path: 'ms-playwright', mode: 'read' }],
      ['  copy  cargo  to  home ', { path: 'cargo', mode: 'copy', to: 'home' }],
      ['copy node_modules to workspace', { path: 'node_modules', mode: 'copy', to: 'workspace' }],
    ] as const) {
      const parsed = parseCachePath(line);
      expect(parsed, line).toEqual({ ok: true, value });
      expect(parsed.ok && cachePathLine(parsed.value)).toBe(line.trim().replace(/\s+/g, ' '));
    }
  });

  it('refuses another form, and a path that is not one', () => {
    for (const line of ['ms-playwright', 'read', 'read a b', 'write a', 'copy cargo', 'copy cargo to tmp', 'copy cargo into home']) {
      expect(parseCachePath(line), line).toEqual({ ok: false, problem: `"${line}" is not "read <path>", "copy <path> to home" or "copy <path> to workspace".` });
    }
    expect(parseCachePath('read ../x')).toMatchObject({ ok: false, problem: expect.stringMatching(/^The cache path "\.\.\/x"/) });
    expect(parseCachePath('copy /x to home')).toMatchObject({ ok: false, problem: expect.stringMatching(/^The cache path "\/x"/) });
  });
});

describe('tidyWarmUp', () => {
  it('keeps a warm-up tidied: blank lines dropped, spaces around each line taken off', () => {
    const { value, problems } = tidyWarmUp({ ...CARGO, commands: [' cargo fetch --locked ', '', 'cargo build --locked --tests'], probe: ' rustc -V ', paths: ['copy cargo to home', '  ', 'read target'] });
    expect(problems).toEqual([]);
    expect(value).toEqual({ commands: ['cargo fetch --locked', 'cargo build --locked --tests'], keyFiles: ['Cargo.lock', 'rust-toolchain.toml'], probe: 'rustc -V', paths: [{ path: 'cargo', mode: 'copy', to: 'home' }, { path: 'target', mode: 'read' }] });
    expect(hasWarmUp(value)).toBe(true);
    expect(tidyWarmUp({ ...CARGO, probe: '  ' }).value.probe).toBeNull();
  });

  it('is none with no commands, and refuses the rest without them', () => {
    expect(tidyWarmUp({ commands: ['  '], keyFiles: [], probe: null, paths: [] })).toEqual({ value: NO_WARM_UP, problems: [] });
    expect(hasWarmUp(NO_WARM_UP)).toBe(false);
    for (const given of [{ keyFiles: ['Cargo.lock'] }, { probe: 'rustc -V' }, { paths: ['read target'] }, { build: ['cargo build'] }, { outputs: ['target'] }]) {
      expect(tidyWarmUp({ commands: [], keyFiles: [], probe: null, paths: [], ...given }).problems, JSON.stringify(given)).toEqual(['A warm-up needs its commands before its key files, probe, cache paths or build.']);
    }
  });

  it('needs a key file and a cache path, each once', () => {
    expect(tidyWarmUp({ ...CARGO, keyFiles: [], paths: [] }).problems).toEqual([
      'A warm-up needs at least one key file, such as a lockfile: without one its cache would never be refreshed.',
      'A warm-up needs at least one cache path for its jobs, such as "read ms-playwright" or "copy cargo to home".',
    ]);
    expect(tidyWarmUp({ ...CARGO, keyFiles: ['Cargo.lock', 'Cargo.lock'], paths: ['read target', 'copy target to home'] }).problems).toEqual(['A key file is given more than once.', 'The cache path target is given more than once.']);
  });

  it('gives every problem, in order', () => {
    expect(tidyWarmUp({ commands: ['cargo fetch', `echo ${'x'.repeat(MAX_WARM_UP_CHARS)}`], keyFiles: ['../Cargo.lock'], probe: 'a\0b', paths: ['write cargo'] }).problems).toEqual([
      `The command "echo ${'x'.repeat(35)}…" is longer than ${MAX_WARM_UP_CHARS} characters.`,
      'The command "a\0b" holds a line break or a NUL character.',
      'The key file "../Cargo.lock" may not hold "..", "." or an empty folder name.',
      '"write cargo" is not "read <path>", "copy <path> to home" or "copy <path> to workspace".',
    ]);
  });

  it('refuses more entries than a repo may set', () => {
    const many = (make: (index: number) => string) => Array.from({ length: MAX_WARM_UP_ENTRIES + 1 }, (_, index) => make(index));
    expect(tidyWarmUp({ commands: many((index) => `step ${index}`), keyFiles: many((index) => `f${index}`), probe: null, paths: many((index) => `read p${index}`) }).problems).toEqual([
      `A repo may set at most ${MAX_WARM_UP_ENTRIES} warm-up commands.`,
      `A repo may set at most ${MAX_WARM_UP_ENTRIES} key files.`,
      `A repo may set at most ${MAX_WARM_UP_ENTRIES} cache paths.`,
    ]);
    expect(tidyWarmUp({ ...CARGO, build: many((index) => `build ${index}`), outputs: many((index) => `out${index}`) }).problems).toEqual([
      `A repo may set at most ${MAX_WARM_UP_ENTRIES} build commands.`,
      `A repo may set at most ${MAX_WARM_UP_ENTRIES} build output folders.`,
    ]);
  });
});

describe("a warm-up's build (story 653)", () => {
  const BUILD = { ...CARGO, paths: ['copy cargo to home'], build: [' cargo build --locked --tests ', ''], outputs: ['target', ' '] };

  it('keeps the build commands and their output folders, tidied, and leaves both out of a warm-up that does not build', () => {
    const { value, problems } = tidyWarmUp(BUILD);
    expect(problems).toEqual([]);
    expect(value).toMatchObject({ build: ['cargo build --locked --tests'], outputs: ['target'] });
    expect([buildsOutput(value), buildCommandsOf(value), buildOutputsOf(value)]).toEqual([true, ['cargo build --locked --tests'], ['target']]);
    const plain = tidyWarmUp({ ...CARGO, build: [' '], outputs: [] }).value;
    expect(Object.keys(plain)).toEqual(['commands', 'keyFiles', 'probe', 'paths']);
    expect([buildsOutput(plain), buildCommandsOf(plain), buildOutputsOf(plain)]).toEqual([false, [], []]);
  });

  it('needs both the commands and the folders they make', () => {
    expect(tidyWarmUp({ ...BUILD, outputs: [] }).problems).toEqual(['A build needs at least one output folder to keep, such as "target".']);
    expect(tidyWarmUp({ ...BUILD, build: [] }).problems).toEqual(['Build output folders need the build commands that make them.']);
  });

  it('refuses an output folder that is not one of the workspace, is the checkout\'s own, is given twice or overlaps a copy into the workspace', () => {
    expect(tidyWarmUp({ ...BUILD, outputs: ['/target', '.git/x', 'target', 'target/debug', 'node_modules'], paths: ['copy node_modules to workspace'] }).problems).toEqual([
      'The build output folder "/target" is not a relative path with / between its folders.',
      'The build output folder .git/x is in .git, which is the checkout\'s own.',
      'The build output folder target/debug is given more than once, or inside another.',
      'The build output folder node_modules overlaps a cache path copied into the workspace.',
    ]);
  });

  it('keeps the cache paths out of the folder that holds the build output', () => {
    expect(tidyWarmUp({ ...BUILD, paths: [`read ${BUILD_OUTPUT_FOLDER}/target`] }).problems).toEqual([`The cache path ${BUILD_OUTPUT_FOLDER}/target is in ${BUILD_OUTPUT_FOLDER}, which holds the build output.`]);
  });

  it('checks the build commands as it checks the others', () => {
    expect(tidyWarmUp({ ...BUILD, build: ['make\nall'] }).problems).toEqual(['The command "make\nall" holds a line break or a NUL character.']);
  });
});

describe("a cache's size in words", () => {
  it('is in GB to one decimal place, and in MB under a tenth of a GB', () => {
    expect(cacheSizeText(4.25 * 1024 ** 3)).toBe('4.3 GB');
    expect(cacheSizeText(0.1 * 1024 ** 3)).toBe('0.1 GB');
    expect(cacheSizeText(50 * 1024 ** 2 + 1)).toBe('51 MB');
    expect(cacheSizeText(0)).toBe('0 MB');
  });
});

