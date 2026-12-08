// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { realpathSync } from 'node:fs';
import os from 'node:os';
import type { SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import { jobPriorityTools } from '../workspace/shell.js';
import { lowPriorityClaudeProcess } from './claude-process.js';

/** What the process wrote to its output, and how it ended, as the SDK sees them. */
function ended(child: SpawnedProcess): Promise<{ stdout: string; code: number | null; signal: NodeJS.Signals | null }> {
  let stdout = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ stdout, code, signal }));
  });
}

const tools = jobPriorityTools();
const LOWERED = tools.platform === 'linux' && tools.nice !== null;

describe('lowPriorityClaudeProcess', () => {
  it('runs the command with its arguments, folder and environment, reads what it is sent, and passes its exit on after its error output', async () => {
    const stderr: string[] = [];
    const spawnProcess = lowPriorityClaudeProcess(tools, (text) => stderr.push(text));
    const script = 'process.stdin.on("data", (d) => process.stdout.write(`${process.argv[1]} ${process.env.GREETING} ${d}|${process.cwd()}`)); process.stdin.on("end", () => { process.stderr.write("last words"); process.exitCode = 3; });';
    const child = spawnProcess({
      command: process.execPath,
      args: ['-e', script, 'first'],
      cwd: os.tmpdir(),
      env: { ...process.env, GREETING: 'hello' },
      signal: new AbortController().signal,
    });
    const result = ended(child);
    child.stdin.end('ping');

    const { stdout, ...exit } = await result;
    const [said, folder] = stdout.split('|');
    expect(said).toBe('first hello ping');
    expect(realpathSync.native(folder!)).toBe(realpathSync.native(os.tmpdir()));
    expect(exit).toEqual({ code: 3, signal: null });
    // Every word of the error output is in hand by the time the exit is passed on.
    expect(stderr.join('')).toBe('last words');
    expect(child.exitCode).toBe(3);
  });

  it('stops the process when it is killed', async () => {
    const child = lowPriorityClaudeProcess(tools, () => undefined)({ command: process.execPath, args: ['-e', 'setTimeout(() => {}, 60000)'], env: { ...process.env }, signal: new AbortController().signal });
    const result = ended(child);

    expect(child.kill('SIGKILL')).toBe(true);
    const { code, signal } = await result;
    expect(child.killed).toBe(true);
    expect(code !== 0 || signal !== null).toBe(true);
  });

  // Skipped off Linux, and where nice is missing: only there is the priority lowered.
  it.skipIf(!LOWERED)(`starts the process at niceness 10${LOWERED ? '' : ` (skipped: nothing lowers the priority on ${tools.platform} here)`}`, async () => {
    const child = lowPriorityClaudeProcess(tools, () => undefined)({
      command: process.execPath,
      args: ['-e', 'process.stdout.write(require("fs").readFileSync("/proc/self/stat", "utf8").split(") ")[1].split(" ")[16])'],
      env: { ...process.env },
      signal: new AbortController().signal,
    });
    const result = ended(child);
    child.stdin.end();

    expect((await result).stdout).toBe('10');
  });
});
