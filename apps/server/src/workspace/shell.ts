// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import path from 'node:path';
import type { CommandRunner } from '../stages/verify.js';
import { lowersPriority, lowPriorityArgv, priorityTools, type PriorityTools } from './priority.js';

/** Output beyond this is dropped from the front while a command runs, to bound memory. */
const MAX_BUFFER_CHARS = 400_000;

let detected: PriorityTools | null = null;

/**
 * What this machine has to start a job's processes at a lower priority with (`priority.ts`):
 * on Linux, where `nice` and `ionice` are on the service's PATH. Looked for once, the first
 * time it is asked, which `startFactory` does as the factory starts.
 */
export function jobPriorityTools(): PriorityTools {
  detected ??= priorityTools(process.platform, (program) => onPath(program, process.env.PATH ?? ''));
  return detected;
}

/**
 * Has every job process started from now on move itself into the jobs' cgroup, through its
 * `cgroup.procs` (`setUpJobCgroup`); null for none. The service calls it once, as it starts,
 * before any job does.
 */
export function useJobCgroup(procs: string | null): void {
  detected = { ...jobPriorityTools(), cgroup: procs };
}

/** The path of an executable `program` in one of the PATH's folders, or null. */
function onPath(program: string, pathVariable: string): string | null {
  for (const folder of pathVariable.split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(folder, program);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not in this folder.
    }
  }
  return null;
}

/**
 * Runs one shell command to completion in a folder, with only the environment it is
 * handed, and stops its whole process tree on a timeout or a cancel. This is the edge
 * where setup and verification commands touch the machine; what to run, and what a
 * result means, is decided in `stages/verify.ts`. On Linux the shell starts at a job's
 * priority (`lowPriorityArgv`), and so does everything it starts, the sandbox included.
 */
export const runShellCommand: CommandRunner = (command, options) =>
  new Promise((resolve) => {
    let output = '';
    let timedOut = false;
    let settled = false;
    const windows = process.platform === 'win32';
    const tools = jobPriorityTools();
    // Off Windows the command gets its own process group, so the whole group can be stopped. At a job's priority the
    // shell is the one Node.js would start for `shell: true`, behind nice and ionice, which each exec the next.
    const low = lowersPriority(tools) ? lowPriorityArgv('/bin/sh', ['-c', command], tools) : null;
    const child = low
      ? spawn(low.command, low.args, { cwd: options.cwd, env: options.env, windowsHide: true, detached: true })
      : spawn(command, { cwd: options.cwd, env: options.env, shell: true, windowsHide: true, detached: !windows });
    const append = (chunk: Buffer) => {
      output += chunk.toString('utf8');
      if (output.length > MAX_BUFFER_CHARS) {
        output = output.slice(-MAX_BUFFER_CHARS);
      }
    };
    let stopped = false;
    const stop = () => {
      // The shell's children outlive it unless the whole tree is stopped, not just the shell.
      stopped = true;
      if (child.pid === undefined) {
        child.kill();
      } else if (windows) {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill());
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, options.timeoutMs);
    const onAbort = () => stop();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (exitCode: number | null) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({ exitCode, output, timedOut });
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.on('error', (error) => {
      output += `\n${error.message}`;
      finish(null);
    });
    child.on('close', (code) => finish(code));
    // After a stop, do not wait for output pipes that a surviving grandchild may still hold open.
    child.on('exit', (code) => {
      if (stopped) {
        finish(code);
      }
    });
  });
