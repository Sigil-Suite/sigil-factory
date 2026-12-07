// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { execFile } from 'node:child_process';
import { GitError, stoppedBy } from './git-failure.js';

export { GitError } from './git-failure.js';

export interface GitOptions {
  cwd?: string;
  /** The complete environment of the git process. */
  env?: Record<string, string | undefined>;
  /** How long the command may run before it is killed, in milliseconds. No limit without it. */
  timeoutMs?: number;
  /** Kills the command when it aborts: the job it runs for was cancelled. */
  signal?: AbortSignal;
}

/** Runs git and returns its trimmed standard output. */
export type GitRunner = (args: string[], options?: GitOptions) => Promise<string>;

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export const runGit: GitRunner = (args, options = {}) =>
  new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd: options.cwd, env: options.env, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true, timeout: options.timeoutMs ?? 0, signal: options.signal },
      (error, stdout, stderr) => {
        if (error) {
          const stopped = stoppedBy(error, options.signal);
          const exitCode = !stopped && typeof error.code === 'number' ? error.code : null;
          reject(new GitError(args, exitCode, stderr || error.message, stopped, options.timeoutMs));
        } else {
          resolve(stdout.trim());
        }
      },
    );
  });
