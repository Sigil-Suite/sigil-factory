// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import { markedPureModules, PURE_PACKAGE } from './scripts/pure-modules.mjs';

/** What a unit test and a pure module may not import: the file system, the network, a shell, the database. */
const NO_IO_MODULES = ['fs', 'os', 'child_process', 'http', 'https', 'net', 'node:fs', 'node:fs/promises', 'node:os', 'node:child_process', 'node:http', 'node:https', 'node:net', '@libsql/client'];
/** And the code that opens a database, starts the app or runs git. */
const NO_IO_FILES = '(^|/)(db/testing|db/client|app|factory|workspace/git|workspace/workspaces)[.]js$';

/** The rule that keeps I/O out of a file, with the message to fix it by. */
const noIo = (modules, files) => [
  'error',
  {
    paths: NO_IO_MODULES.map((name) => ({ name, message: modules })),
    // Case-sensitive, so that the server's `app.js` is caught and the dashboard's `App.tsx`, which touches nothing outside the page, is not.
    patterns: [{ regex: NO_IO_FILES, caseSensitive: true, message: files }],
  },
];

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'apps/server/drizzle/**', 'data/**', 'e2e/results/**', 'playwright-report/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    // The dashboard's hooks: called in the same order on every render, and an effect or a callback
    // given everything it reads. A missing dependency is an error, not a warning, because a warning
    // passes the build and is then easy to stop seeing.
    files: ['apps/web/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
  {
    // Node scripts run outside TypeScript, so the globals they use are named here.
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { console: 'readonly', process: 'readonly' } },
  },
  {
    // A unit test touches nothing outside the process. Anything that needs a database,
    // the file system, the HTTP app, git or a shell is an integration test: name the file
    // *.integration.test.ts (or *.e2e.test.ts). See docs/testing.md.
    files: ['**/*.test.ts', '**/*.test.tsx'],
    ignores: ['**/*.integration.test.ts', '**/*.e2e.test.ts', '**/*.integration.test.tsx', '**/*.e2e.test.tsx'],
    rules: {
      'no-restricted-imports': noIo(
        'A unit test may not touch the file system, network or shell. Name the file *.integration.test.ts.',
        'A unit test may not open a database, start the app or run git. Name the file *.integration.test.ts.',
      ),
    },
  },
  {
    // A pure module (the shared package, and a file whose first line is `// @coverage pure`) does no I/O
    // either, so that its unit tests can cover it. See scripts/pure-modules.mjs.
    files: [...markedPureModules(), PURE_PACKAGE],
    rules: {
      'no-restricted-imports': noIo(
        'A pure module may not touch the file system, network or shell. Pass in what it needs, or take off its `// @coverage pure` line.',
        'A pure module may not open a database, start the app or run git. Pass in what it needs, or take off its `// @coverage pure` line.',
      ),
    },
  },
);
