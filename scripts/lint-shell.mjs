// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
// Runs ShellCheck on every shell script in the repo: the files git does not ignore that end in
// .sh or begin with a sh or bash line. Where ShellCheck is not installed (a Windows machine, usually) it says
// so and checks nothing, except in the pipeline, where that is a failure.
//
//   node scripts/lint-shell.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The checkout's files less what git ignores, as they are in the working tree.
const listed = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
if (listed.status !== 0) {
  console.error(`lint:shell: git could not list the files: ${listed.stderr || listed.error?.message}`);
  process.exit(1);
}
const isShell = (file) => file.endsWith('.sh') || /^#!\s*\/(usr\/)?bin\/(env\s+)?(ba)?sh\b/.test(readFileSync(path.join(root, file), 'utf8').split('\n', 1)[0] ?? '');
const scripts = [...new Set(listed.stdout.split('\0'))].filter((file) => file && !file.endsWith('.ps1') && existsSync(path.join(root, file)) && isShell(file));

const version = spawnSync('shellcheck', ['--version'], { encoding: 'utf8' });
if (version.error || version.status !== 0) {
  if (process.env.TF_BUILD) {
    console.error('lint:shell: ShellCheck is not installed on this agent, and the pipeline must run it.');
    process.exit(1);
  }
  console.log(`lint:shell: ShellCheck is not installed, so the ${scripts.length} shell scripts were NOT checked. Install it (apt install shellcheck, brew install shellcheck) to check them here; the pipeline always does.`);
  process.exit(0);
}

console.log(`ShellCheck ${version.stdout.match(/version: (\S+)/)?.[1] ?? ''} on ${scripts.join(', ')}`);
const result = spawnSync('shellcheck', scripts, { cwd: root, stdio: 'inherit' });
process.exit(result.status ?? 1);
