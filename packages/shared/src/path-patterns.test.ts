// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { DEFAULT_WATCHED_PATHS, matchingPatterns, pathMatches, pathPatternProblem, plainPathOf, tidyPathPattern, WATCHED_REASONS, watchedReason } from './path-patterns.js';

describe('pathMatches', () => {
  it.each([
    ['docs/legal', 'docs/legal', true],
    ['docs/legal', 'docs/legal/terms.md', true],
    ['docs/legal', 'docs/legal/2026/terms.md', true],
    ['docs/legal', 'docs/legalese.md', false],
    ['docs/legal', 'src/docs/legal/terms.md', false],
    ['docs/legal/**', 'docs/legal/terms.md', true],
    ['docs/legal/**', 'docs/other.md', false],
    ['*.md', 'README.md', true],
    ['*.md', 'docs/README.md', false],
    ['**/*.md', 'docs/README.md', true],
    ['**/*.md', 'README.md', true],
    ['**/*.test.*', 'src/app.test.ts', true],
    ['**/*.test.*', 'app.test.ts', true],
    ['**/*.test.*', 'src/app.ts', false],
    ['**/test/**', 'test/a.ts', true],
    ['**/test/**', 'packages/x/test/unit/a.ts', true],
    ['**/test/**', 'src/latest/a.ts', false],
    ['src/**/gen', 'src/gen/a.ts', true],
    ['src/**/gen', 'src/a/b/gen/c.ts', true],
    ['src/**/gen', 'lib/gen/c.ts', false],
    ['**', 'anything/at/all.txt', true],
    ['file?.txt', 'file1.txt', true],
    ['file?.txt', 'file10.txt', false],
    ['file?.txt', 'file/.txt', false],
    ['file[0-9].txt', 'file3.txt', true],
    ['file[0-9].txt', 'filex.txt', false],
    ['file[!0-9].txt', 'filex.txt', true],
    ['file[^0-9].txt', 'file3.txt', false],
    ['[]]x', ']x', true],
    ['a+b(c).txt', 'a+b(c).txt', true],
    ['a.txt', 'abtxt', false],
  ])('%s against %s is %s', (pattern, path, expected) => {
    expect(pathMatches(pattern, path)).toBe(expected);
  });

  it('matches names that begin with a dot like any other name', () => {
    expect(pathMatches('secrets/**', 'secrets/.env')).toBe(true);
    expect(pathMatches('.claude/**', '.claude/settings.json')).toBe(true);
    expect(pathMatches('**/CLAUDE.md', '.claude/CLAUDE.md')).toBe(true);
    expect(pathMatches('*', '.env')).toBe(true);
  });

  it('counts letter case, on every platform', () => {
    expect(pathMatches('**/CLAUDE.md', 'docs/claude.md')).toBe(false);
    expect(pathMatches('**/*.test.*', 'src/App.Test.ts')).toBe(false);
  });

  it('reads a pattern as the setting keeps it, and one it would not take matches nothing', () => {
    expect(pathMatches(' ./docs/legal ', 'docs/legal/terms.md')).toBe(true);
    expect(pathMatches('/docs/**', 'docs/a.md')).toBe(false);
    expect(pathMatches('', 'docs/a.md')).toBe(false);
  });

  it('gives the patterns of a list that match, in its order', () => {
    expect(matchingPatterns(['**/*.pem', 'docs/**', 'secrets'], 'secrets/key.pem')).toEqual(['**/*.pem', 'secrets']);
    expect(matchingPatterns([], 'a')).toEqual([]);
  });
});

describe('pathPatternProblem', () => {
  it('takes paths and patterns from the root of the repo', () => {
    for (const pattern of ['docs/legal', 'docs/legal/**', '**/*.pem', '.github/workflows/**', 'a/[abc]/b', 'Finance (2024)/report.xlsx', ' ./docs ', '**']) {
      expect(pathPatternProblem(pattern), pattern).toBeNull();
    }
    expect(tidyPathPattern(' ././docs/legal ')).toBe('docs/legal');
  });

  it.each([
    ['', 'A path pattern cannot be empty.'],
    ['   ', 'A path pattern cannot be empty.'],
    ['a'.repeat(301), 'is longer than 300 characters.'],
    ['docs\u0007', 'holds a control character.'],
    ['docs\\legal', 'has a backslash'],
    ['/etc/passwd', 'is an absolute path'],
    ['C:/repo/x', 'is an absolute path'],
    ['!docs/keep.md', 'starts with "!"'],
    ['{a,b}.md', 'has a comma'],
    ['docs//legal', 'has an empty folder name'],
    ['docs/', 'has an empty folder name'],
    ['docs/../secrets', 'has a "." or ".." folder'],
    ['docs/./x', 'has a "." or ".." folder'],
    ['src/**.ts', 'has "**" inside a name'],
    ['a/[abc', 'has a "[" without its "]"'],
    ['a/[]', 'has a "[" without its "]"'],
    ['Finance (2024/x', 'has a parenthesis without its pair'],
    ['x)(', 'has a parenthesis without its pair'],
    ['file[z-a].txt', 'has a set in "[ ]" that is not one'],
  ])('says what is wrong with %j', (pattern, said) => {
    expect(pathPatternProblem(pattern)).toContain(said);
  });

  it('quotes what was typed', () => {
    expect(pathPatternProblem('/etc')).toBe('"/etc" is an absolute path: give a path from the root of the repo, such as `docs/legal/**` or `**/*.pem`.');
  });
});

describe('plainPathOf', () => {
  it('gives the path a pattern names when it has no wildcard, a trailing /** aside', () => {
    expect(plainPathOf('docs/legal')).toBe('docs/legal');
    expect(plainPathOf(' docs/legal/** ')).toBe('docs/legal');
    expect(plainPathOf('.claude/**')).toBe('.claude');
  });

  it('gives none for a pattern with a wildcard, or for everything', () => {
    for (const pattern of ['**/*.pem', 'docs/*.md', 'file?.txt', 'a/[ab]', '**', 'src/**/gen', '/abs']) {
      expect(plainPathOf(pattern), pattern).toBeNull();
    }
  });
});

describe('the default watched paths', () => {
  it('are paths the setting takes, each once, with a reason the factory gives', () => {
    const patterns = DEFAULT_WATCHED_PATHS.map((entry) => entry.pattern);
    expect(new Set(patterns).size).toBe(patterns.length);
    for (const { pattern, why } of DEFAULT_WATCHED_PATHS) {
      expect(pathPatternProblem(pattern), pattern).toBeNull();
      expect(Object.values(WATCHED_REASONS)).toContain(why);
    }
  });

  it.each([
    ['src/app.test.ts', 'test'],
    ['web/e2e/login.spec.js', 'test'],
    ['packages/x/__tests__/a.js', 'test'],
    ['azure-pipelines.yml', 'pipeline'],
    ['build/azure-pipelines.release.yml', 'pipeline'],
    ['.github/workflows/ci.yml', 'pipeline'],
    ['.gitlab-ci.yml', 'pipeline'],
    ['apps/web/tsconfig.app.json', 'build configuration'],
    ['.eslintrc.cjs', 'build configuration'],
    ['src/Api/Api.csproj', 'build configuration'],
    ['Directory.Build.props', 'build configuration'],
    ['Makefile', 'build configuration'],
    ['.claude/settings.json', 'agent instructions'],
    ['docs/CLAUDE.md', 'agent instructions'],
    ['apps/web/package.json', 'package scripts'],
  ])('watch %s as %s', (path, why) => {
    const matched = matchingPatterns(
      DEFAULT_WATCHED_PATHS.map((entry) => entry.pattern),
      path,
    );
    expect(matched.map(watchedReason)).toContain(why);
  });

  it('leave alone what is none of those', () => {
    for (const path of ['src/app.ts', 'README.md', 'docs/testing.md', 'src/latest/x.ts', 'package-lock.json']) {
      expect(matchingPatterns(DEFAULT_WATCHED_PATHS.map((entry) => entry.pattern), path), path).toEqual([]);
    }
  });

  it('give no reason for a pattern a person listed', () => {
    expect(watchedReason('infra/**')).toBeNull();
    expect(watchedReason(' **/CLAUDE.md ')).toBe('agent instructions');
  });
});
