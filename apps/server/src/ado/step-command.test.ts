// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { MAX_COMMAND_CHARS, stepCommand } from './step-command.js';

const HEADER = ['##[section]Starting: Tests', '==============================================================================', 'Task         : Command line', '=============================================================================='];

describe('stepCommand (bug 738)', () => {
  it("gives the script the Command line task shows, as build 551's log showed it", () => {
    const lines = [
      ...HEADER,
      'Generating script.',
      'Script contents:',
      'node scripts/coverage.mjs --junit /home/runner/work/1/a/test-results',
      '========================== Starting Command Output ===========================',
      '[command]/usr/bin/bash --noprofile --norc /home/runner/work/_temp/a2541fef-060c-449d-b430-6325ba8dfaa7.sh',
      'FAIL apps/server/src/x.test.ts',
    ];

    expect(stepCommand(lines)).toBe('node scripts/coverage.mjs --junit /home/runner/work/1/a/test-results');
  });

  it('keeps every line of a script of several lines', () => {
    const lines = ['Script contents:', 'npm ci', 'npm run build', 'npx playwright test', '========================== Starting Command Output ==========================='];

    expect(stepCommand(lines)).toBe('npm ci\nnpm run build\nnpx playwright test');
  });

  it("gives none for the Bash task, whose log runs only the script it generated, as build 614's log showed it", () => {
    const lines = [
      'Generating script.',
      '[command]"C:\\Program Files\\Git\\bin\\bash.exe" -c pwd',
      '/d/a/_temp',
      '========================== Starting Command Output ===========================',
      '[command]"C:\\Program Files\\Git\\bin\\bash.exe" /d/a/_temp/a12dcf5a-2e95-41a0-80f6-d1d5bdbb60d5.sh',
      'running 4 tests',
    ];

    expect(stepCommand(lines)).toBeNull();
  });

  it('gives the last program another task started: the one that failed, not the version checks before it', () => {
    const lines = ['[command]/usr/local/bin/npm --version', '10.9.0', '[command]/usr/local/bin/npm config list', '[command]/usr/local/bin/npm run test:browser', 'Error: 1 failed'];

    expect(stepCommand(lines)).toBe('/usr/local/bin/npm run test:browser');
  });

  it('falls back to the programs started when the script contents end without the output line', () => {
    expect(stepCommand(['Script contents:', 'make test'])).toBeNull();
    expect(stepCommand(['Script contents:', '', '========================== Starting Command Output ===========================', '[command]/usr/bin/make test'])).toBe('/usr/bin/make test');
  });

  it('cuts a long script at its end, saying so', () => {
    const long = 'x'.repeat(MAX_COMMAND_CHARS + 10);

    expect(stepCommand(['Script contents:', long, '========================== Starting Command Output ==========================='])).toBe(`${'x'.repeat(MAX_COMMAND_CHARS)}\n(shortened)`);
  });

  it('gives none for a log with no command at all', () => {
    expect(stepCommand([])).toBeNull();
    expect(stepCommand(['Downloading task', 'Finishing: Checkout'])).toBeNull();
  });
});
