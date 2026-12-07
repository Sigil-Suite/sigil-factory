// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process';
import type { CommandRunner } from '../stages/verify.js';

/** Output beyond this is dropped from the front while a command runs, to bound memory. */
const MAX_BUFFER_CHARS = 400_000;

/**
 * Runs one shell command to completion in a folder, with only the environment it is
 * handed, and stops its whole process tree on a timeout or a cancel. This is the edge
 * where setup and verification commands touch the machine; what to run, and what a
 * result means, is decided in `stages/verify.ts`.
 */
export const runShellCommand: CommandRunner = (command, options) =>
  new Promise((resolve) => {
    let output = '';
    let timedOut = false;
    let settled = false;
    const windows = process.platform === 'win32';
    // Off Windows the command gets its own process group, so the whole group can be stopped.
    const child = spawn(command, { cwd: options.cwd, env: options.env, shell: true, windowsHide: true, detached: !windows });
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
