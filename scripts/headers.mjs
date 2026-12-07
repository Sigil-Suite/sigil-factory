// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
//
// Checks that every source file and script the repository tracks starts with its copyright
// and licence lines, and writes them where they are missing.
//
//   npm run headers                 adds the lines to every file that lacks them
//   node scripts/headers.mjs --check   fails, naming the files, when one lacks them
//
// The lines go after the lines a tool reads at the top of a file: a `#!` line, the
// `// @coverage pure` mark (scripts/pure-modules.mjs reads the first line), Vitest's
// `// @vitest-environment` and a `/// <reference` line.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COPYRIGHT = 'Copyright 2026 Michael Liang';
const LICENCE = 'SPDX-License-Identifier: Apache-2.0';

/** Source files by name, and the scripts in deploy/ that have no extension but start with `#!`. */
const SOURCE = /\.(ts|tsx|mts|cts|js|mjs|cjs|sh|ps1)$/;
const HASH_COMMENTS = /\.(sh|ps1)$/;
const KEPT_FIRST = [/^#!/, /^\/\/ @coverage pure\b/, /^\/\/ @vitest-environment\b/, /^\/\/\/ <reference\b/];

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);

function sourceFile(file) {
  if (SOURCE.test(file)) {
    return true;
  }
  if (!file.startsWith('deploy/') || path.extname(file) !== '') {
    return false;
  }
  return fs.readFileSync(path.join(root, file), 'utf8').startsWith('#!');
}

const prefixFor = (file) => (HASH_COMMENTS.test(file) || path.extname(file) === '' ? '#' : '//');

/** The file with its header in place, or null when it already has it. */
function withHeader(file, text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const prefix = prefixFor(file);
  const header = [`${prefix} ${COPYRIGHT}`, `${prefix} ${LICENCE}`];
  let at = 0;
  while (at < lines.length && KEPT_FIRST.some((pattern) => pattern.test(lines[at]))) {
    at += 1;
  }
  if (lines[at] === header[0] && lines[at + 1] === header[1]) {
    return null;
  }
  return [...lines.slice(0, at), ...header, ...lines.slice(at)].join(eol);
}

const files = tracked.filter(sourceFile);
const missing = [];
for (const file of files) {
  const full = path.join(root, file);
  const updated = withHeader(file, fs.readFileSync(full, 'utf8'));
  if (updated !== null) {
    missing.push(file);
    if (!process.argv.includes('--check')) {
      fs.writeFileSync(full, updated);
    }
  }
}

if (process.argv.includes('--check')) {
  if (missing.length > 0) {
    console.error(`${missing.length} file(s) lack the copyright and licence lines at the top:\n${missing.map((file) => `  ${file}`).join('\n')}\nRun \`npm run headers\` and commit the files.`);
    process.exit(1);
  }
} else {
  console.log(`Headers: ${files.length} source files, ${missing.length} given the copyright and licence lines.`);
}
