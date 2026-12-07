// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * How a git command that did not succeed is reported. Nothing here runs git: `git.ts` does,
 * and hands what `execFile` said to these.
 */

/** Why git did not finish by itself: it ran past its time limit, or its job was cancelled. */
export type GitStop = 'timeout' | 'aborted';

export class GitError extends Error {
  constructor(
    readonly args: string[],
    readonly exitCode: number | null,
    readonly stderr: string,
    readonly stopped: GitStop | null = null,
    timeoutMs?: number,
  ) {
    super(gitErrorMessage(args, exitCode, stderr, stopped, timeoutMs));
    this.name = 'GitError';
  }
}

/** What a failed git command says: that it was stopped and why, or how it ended and what it printed. */
export function gitErrorMessage(args: string[], exitCode: number | null, stderr: string, stopped: GitStop | null, timeoutMs?: number): string {
  const command = `git ${args[0] ?? ''}`;
  if (stopped === 'timeout') {
    return `${command} timed out after ${duration(timeoutMs ?? 0)} and was stopped`;
  }
  if (stopped === 'aborted') {
    return `${command} was stopped because its job was cancelled`;
  }
  return `${command} failed${exitCode === null ? '' : ` with exit code ${exitCode}`}: ${stderr.trim() || 'no output'}`;
}

const duration = (ms: number) =>
  ms >= 60_000 && ms % 60_000 === 0 ? `${ms / 60_000} minute${ms === 60_000 ? '' : 's'}` : ms >= 1_000 && ms % 1_000 === 0 ? `${ms / 1_000} seconds` : `${ms} ms`;

/**
 * How `execFile` reports a command that it stopped: an `AbortError` after its signal, or
 * `killed` with no exit code after its timeout. Anything else is git's own failure.
 */
export function stoppedBy(error: { name?: string; killed?: boolean; code?: unknown }, signal?: AbortSignal): GitStop | null {
  if (error.name === 'AbortError' || signal?.aborted === true) {
    return 'aborted';
  }
  return error.killed === true && typeof error.code !== 'number' ? 'timeout' : null;
}
