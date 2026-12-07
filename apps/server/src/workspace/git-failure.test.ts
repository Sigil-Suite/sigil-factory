// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { GitError, gitErrorMessage, stoppedBy } from './git-failure.js';

describe('gitErrorMessage', () => {
  it('says plainly that a command timed out, and after how long', () => {
    expect(gitErrorMessage(['fetch', '--prune'], null, '', 'timeout', 600_000)).toBe('git fetch timed out after 10 minutes and was stopped');
    expect(gitErrorMessage(['push'], null, '', 'timeout', 60_000)).toBe('git push timed out after 1 minute and was stopped');
    expect(gitErrorMessage(['ls-remote'], null, '', 'timeout', 30_000)).toBe('git ls-remote timed out after 30 seconds and was stopped');
    expect(gitErrorMessage(['clone'], null, '', 'timeout', 250)).toBe('git clone timed out after 250 ms and was stopped');
  });

  it('says that a command was stopped because its job was cancelled', () => {
    expect(gitErrorMessage(['fetch'], null, 'partial output', 'aborted')).toBe('git fetch was stopped because its job was cancelled');
  });

  it('gives the exit code and what git printed for any other failure', () => {
    expect(gitErrorMessage(['fetch'], 128, '  fatal: repository not found \n', null)).toBe('git fetch failed with exit code 128: fatal: repository not found');
    expect(gitErrorMessage([], null, '', null)).toBe('git  failed: no output');
    const error = new GitError(['push'], 1, 'rejected');
    expect(error).toMatchObject({ name: 'GitError', message: 'git push failed with exit code 1: rejected', exitCode: 1, stopped: null });
  });
});

describe('stoppedBy', () => {
  it('tells a cancelled command, a timed-out one, and git failing by itself apart', () => {
    expect(stoppedBy({ name: 'AbortError' })).toBe('aborted');
    const aborted = new AbortController();
    aborted.abort();
    expect(stoppedBy({ name: 'Error', killed: true }, aborted.signal)).toBe('aborted');
    expect(stoppedBy({ name: 'Error', killed: true, code: null })).toBe('timeout');
    expect(stoppedBy({ name: 'Error', killed: false, code: 128 })).toBeNull();
    // Killed, but git had already exited with a code of its own.
    expect(stoppedBy({ name: 'Error', killed: true, code: 1 })).toBeNull();
  });
});
