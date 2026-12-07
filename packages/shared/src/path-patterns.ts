// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * Path patterns, as the protected and watched paths of a repo hold them: paths from the root
 * of the repo, with forward slashes, in which `*` stands for any part of a name, `?` for one
 * character of a name, `[abc]` for one of the characters listed, and `**`, as a folder of its
 * own, for any number of folders, none included. A pattern matches a file when it matches the
 * file's path or the path of a folder the file is in, so `docs/legal` covers everything in
 * that folder. Names that begin with a dot are matched like any other, and letter case counts,
 * as it does in git, on every platform.
 *
 * The matching is the factory's own and not Node's `path.matchesGlob`: that one does not
 * match a name that begins with a dot through `*` or `**` (so `secrets/**` would miss
 * `secrets/.env`), ignores letter case on Windows and macOS only, and was experimental before
 * Node.js 24.8.
 */

/** The most patterns one level may list. */
export const MAX_PATH_PATTERNS = 100;
const MAX_PATTERN_LENGTH = 300;

/** Why a path is watched, in the words the pull request, the comment and the review use. */
export const WATCHED_REASONS = {
  test: 'test',
  pipeline: 'pipeline',
  build: 'build configuration',
  agent: 'agent instructions',
  scripts: 'package scripts',
} as const;
export type WatchedReason = (typeof WATCHED_REASONS)[keyof typeof WATCHED_REASONS];

/**
 * The name of the file whose change is watched only when its `scripts` change: a change of its
 * dependencies alone is not flagged.
 */
export const PACKAGE_MANIFEST = 'package.json';

/** The watched paths a repo has by default, each with why it is watched. */
export const DEFAULT_WATCHED_PATHS: readonly { pattern: string; why: WatchedReason }[] = [
  ...['**/*.test.*', '**/*.spec.*', '**/test/**', '**/tests/**', '**/__tests__/**'].map((pattern) => ({ pattern, why: WATCHED_REASONS.test })),
  ...['azure-pipelines.yml', '**/azure-pipelines*.yml', '.azure-pipelines/**', '.github/workflows/**', '.gitlab-ci.yml'].map((pattern) => ({ pattern, why: WATCHED_REASONS.pipeline })),
  ...[
    '**/eslint.config.*',
    '**/.eslintrc*',
    '**/tsconfig*.json',
    '**/vite.config.*',
    '**/vitest.config.*',
    '**/jest.config.*',
    '**/playwright.config.*',
    '**/Makefile',
    '**/Directory.Build.props',
    '**/Directory.Build.targets',
    '**/*.csproj',
  ].map((pattern) => ({ pattern, why: WATCHED_REASONS.build })),
  ...['.claude/**', '**/CLAUDE.md'].map((pattern) => ({ pattern, why: WATCHED_REASONS.agent })),
  { pattern: `**/${PACKAGE_MANIFEST}`, why: WATCHED_REASONS.scripts },
];

/**
 * The dependency files a repo has by default besides `package.json` and `package-lock.json`,
 * which the factory always reads: the manifests and lockfiles of the other common ecosystems,
 * which it reports as changed files without reading them.
 */
export const DEFAULT_DEPENDENCY_FILES: readonly string[] = [
  '**/requirements*.txt',
  '**/pyproject.toml',
  '**/poetry.lock',
  '**/Pipfile',
  '**/Pipfile.lock',
  '**/*.csproj',
  '**/packages.lock.json',
  '**/Directory.Packages.props',
  '**/go.mod',
  '**/go.sum',
  '**/Cargo.toml',
  '**/Cargo.lock',
  '**/pom.xml',
  '**/build.gradle',
  '**/build.gradle.kts',
  '**/yarn.lock',
  '**/pnpm-lock.yaml',
  '**/Gemfile',
  '**/Gemfile.lock',
  '**/composer.json',
  '**/composer.lock',
];

/** A pattern as the setting keeps it: without the spaces around it, and without a leading `./`. */
export const tidyPathPattern = (text: string) => text.trim().replace(/^(\.\/)+/, '');

const isControl = (char: string) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f;

/** Each `)` closes a `(` before it. A permission rule ends at a `)` without its pair. */
function balanced(text: string): boolean {
  let depth = 0;
  for (const char of text) {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0;
    if (depth < 0) {
      return false;
    }
  }
  return depth === 0;
}

/** True when every `[` in a name has its `]`, with at least one character between them. */
function bracketsClosed(name: string): boolean {
  for (let at = 0; at < name.length; at += 1) {
    if (name[at] === '[') {
      const close = name.indexOf(']', at + 2);
      if (close < 0) {
        return false;
      }
      at = close;
    }
  }
  return true;
}

const EXAMPLE = 'such as `docs/legal/**` or `**/*.pem`';

/**
 * Why the text is not a pattern the setting takes, as a sentence, or null when it is one. It
 * is read as tidied (`tidyPathPattern`).
 */
export function pathPatternProblem(text: string): string | null {
  const pattern = tidyPathPattern(text);
  const quoted = `"${text.trim()}"`;
  if (pattern === '') {
    return 'A path pattern cannot be empty.';
  }
  if (pattern.length > MAX_PATTERN_LENGTH) {
    return `${quoted} is longer than ${MAX_PATTERN_LENGTH} characters.`;
  }
  if ([...pattern].some(isControl)) {
    return `${quoted} holds a control character.`;
  }
  if (pattern.includes('\\')) {
    return `${quoted} has a backslash: separate folders with "/", ${EXAMPLE}.`;
  }
  if (pattern.startsWith('/') || /^[A-Za-z]:/.test(pattern)) {
    return `${quoted} is an absolute path: give a path from the root of the repo, ${EXAMPLE}.`;
  }
  if (pattern.startsWith('!')) {
    return `${quoted} starts with "!": a pattern here cannot take files back out of the list.`;
  }
  if (pattern.includes(',')) {
    return `${quoted} has a comma, which the dashboard and the admin command read as the end of one pattern: give each pattern on its own.`;
  }
  const names = pattern.split('/');
  if (names.some((name) => name === '')) {
    return `${quoted} has an empty folder name ("//", or a "/" at the end): write \`docs\` or \`docs/**\` for a folder.`;
  }
  if (names.some((name) => name === '.' || name === '..')) {
    return `${quoted} has a "." or ".." folder: give the path from the root of the repo.`;
  }
  if (names.some((name) => name !== '**' && name.includes('**'))) {
    return `${quoted} has "**" inside a name: "**" stands for any number of folders only as a folder of its own, as in \`src/**/*.ts\`.`;
  }
  if (!names.every(bracketsClosed)) {
    return `${quoted} has a "[" without its "]".`;
  }
  if (!balanced(pattern)) {
    return `${quoted} has a parenthesis without its pair.`;
  }
  try {
    patternExpression(pattern);
  } catch {
    return `${quoted} has a set in "[ ]" that is not one, such as a range that runs backwards.`;
  }
  return null;
}

const SPECIAL = /[.*+?^${}()|[\]\\/]/g;

/** One name of a pattern as a regular expression that matches within one name. */
function nameSource(name: string): string {
  let source = '';
  for (let at = 0; at < name.length; at += 1) {
    const char = name[at]!;
    if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '[' && name.indexOf(']', at + 2) > 0) {
      const close = name.indexOf(']', at + 2);
      const inside = name.slice(at + 1, close);
      const negated = inside.startsWith('!') || inside.startsWith('^');
      const members = (negated ? inside.slice(1) : inside).replace(/[\\\]^]/g, '\\$&');
      // A name holds no "/", so a set can never match one; a negated set is kept from it.
      source += negated ? `[^/${members}]` : `[${members}]`;
      at = close;
    } else {
      source += char.replace(SPECIAL, '\\$&');
    }
  }
  return source;
}

/** A pattern as a regular expression that matches a whole path. */
function patternExpression(pattern: string): RegExp {
  const names = pattern.split('/');
  const source = names
    .map((name, at) => {
      const last = at === names.length - 1;
      if (name === '**') {
        return last ? '.*' : '(?:.*/)?';
      }
      return last ? nameSource(name) : `${nameSource(name)}/`;
    })
    .join('');
  return new RegExp(`^${source}$`, 's');
}

const expressions = new Map<string, RegExp>();
const expressionOf = (pattern: string) => {
  let found = expressions.get(pattern);
  if (!found) {
    found = patternExpression(pattern);
    expressions.set(pattern, found);
  }
  return found;
};

/**
 * True when the pattern matches the path, a path from the root of the repo with forward
 * slashes, or the path of a folder it is in. A pattern the setting would not take matches
 * nothing.
 */
export function pathMatches(pattern: string, path: string): boolean {
  if (pathPatternProblem(pattern) !== null) {
    return false;
  }
  const expression = expressionOf(tidyPathPattern(pattern));
  const names = path.split('/');
  for (let length = names.length; length > 0; length -= 1) {
    if (expression.test(names.slice(0, length).join('/'))) {
      return true;
    }
  }
  return false;
}

/** The patterns of the list that match the path, in the list's order. */
export const matchingPatterns = (patterns: readonly string[], path: string) => patterns.filter((pattern) => pathMatches(pattern, path));

/**
 * The path a pattern names when it has no wildcard, a trailing `/**` aside, or null when it has
 * one: what can be given to a sandbox that takes only plain paths.
 */
export function plainPathOf(pattern: string): string | null {
  const tidied = tidyPathPattern(pattern);
  const path = tidied.endsWith('/**') ? tidied.slice(0, -3) : tidied;
  return path !== '' && pathPatternProblem(path) === null && !/[*?[\]]/.test(path) ? path : null;
}

/** Why a path a watched pattern matches is watched: the default's reason for a default pattern, or null for one a person listed. */
export const watchedReason = (pattern: string): WatchedReason | null => DEFAULT_WATCHED_PATHS.find((entry) => entry.pattern === tidyPathPattern(pattern))?.why ?? null;
