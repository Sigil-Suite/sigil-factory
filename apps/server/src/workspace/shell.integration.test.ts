// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { runCommand } from './sandboxed-shell.js';
import { jobPriorityTools, runShellCommand } from './shell.js';

/** Why the priority of a command cannot be checked here, or null where it can: only Linux lowers it, with ionice there. */
const NO_PRIORITY = process.platform !== 'linux' ? `only Linux lowers a job's priority, and this is ${process.platform}` : jobPriorityTools().ionice === null ? 'ionice is not on the PATH' : null;

const options = { cwd: os.tmpdir(), env: { ...process.env } as Record<string, string>, timeoutMs: 30_000 };

describe('runShellCommand', () => {
  it('captures output and the exit code of a real command', async () => {
    const result = await runShellCommand('node -e "console.log(\'out\'); console.error(\'err\'); process.exit(3)"', options);

    expect(result.exitCode).toBe(3);
    expect(result.timedOut).toBe(false);
    expect(result.output).toContain('out');
    expect(result.output).toContain('err');
  });

  it('gives the command only the environment it is handed', async () => {
    const result = await runShellCommand('node -e "console.log(process.env.FACTORY_SECRET ?? \'absent\', process.env.VISIBLE)"', {
      ...options,
      env: { PATH: process.env.PATH ?? process.env.Path ?? '', SystemRoot: process.env.SystemRoot ?? '', VISIBLE: 'yes' },
    });

    expect(result.output.trim()).toBe('absent yes');
  });

  it('stops a command that runs past its time limit', async () => {
    const result = await runShellCommand('node -e "setTimeout(() => {}, 60000)"', { ...options, timeoutMs: 500 });

    expect(result.timedOut).toBe(true);
    expect(result.exitCode).not.toBe(0);
  }, 20_000);

  it('stops a command when the job is cancelled', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 300);

    const startedAt = Date.now();
    const result = await runShellCommand('node -e "setTimeout(() => {}, 60000)"', { ...options, signal: controller.signal });

    expect(result.exitCode).not.toBe(0);
    expect(Date.now() - startedAt).toBeLessThan(15_000);
  }, 20_000);

  it('reports a command that does not exist as failed', async () => {
    const result = await runShellCommand('definitely-not-a-real-command-xyz', options);

    expect(result.exitCode).not.toBe(0);
  });

  // Skipped on Windows and macOS, and where ionice is missing: NO_PRIORITY says which. On Linux the other cases here run
  // their commands through nice and ionice too, so they show the time limit and the cancel still stop the whole tree.
  it.skipIf(NO_PRIORITY !== null)(`starts the command, and what it starts, at niceness 10 in the idle I/O class${NO_PRIORITY ? ` (skipped: ${NO_PRIORITY})` : ''}`, async () => {
    // The shell's I/O class, then the niceness of a process it starts: field 19 of its stat.
    const result = await runShellCommand(`ionice -p $$; cut -d ' ' -f 19 /proc/self/stat`, options);

    expect(result.exitCode).toBe(0);
    expect(result.output.trim().split('\n')).toEqual(['idle', '10']);
  });

  it('is what runs a command given no sandbox, unconfined, as on a machine with none', async () => {
    const result = await runCommand('node -e "console.log(\'unconfined\')"', options);

    expect(result).toEqual({ exitCode: 0, output: expect.stringContaining('unconfined'), timedOut: false });
  });
});
