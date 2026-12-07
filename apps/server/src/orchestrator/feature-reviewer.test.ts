// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { FakePullRequestGateway } from './fakes.js';
import { guardCompletions } from './feature-reviewer.js';

const LOCATION = { project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 };
const COMPLETION = { sourceCommit: 'abc', transitionWorkItems: false as const, deleteSourceBranch: true };

describe('guardCompletions', () => {
  const into = (targetBranch: string) => {
    const gateway = new FakePullRequestGateway();
    gateway.open = { id: 7, url: 'u', created: false, targetBranch };
    return gateway;
  };

  it('completes a pull request into a Feature branch', async () => {
    const gateway = into('feature/70-export');
    await guardCompletions(gateway, async () => 'main').complete(LOCATION, COMPLETION);
    expect(gateway.completions).toEqual([COMPLETION]);
  });

  it('never completes one into the default branch, nor any when the default branch cannot be read: nothing is sent', async () => {
    const main = into('main');
    await expect(guardCompletions(main, async () => 'main').complete(LOCATION, COMPLETION)).rejects.toThrow('never completes a pull request into the default branch `main`');
    expect(main.completions).toEqual([]);
    expect(main.status).toBe('active');

    const unknown = into('feature/70-export');
    await expect(
      guardCompletions(unknown, async () => {
        throw new Error('offline');
      }).complete(LOCATION, COMPLETION),
    ).rejects.toThrow('could not be read');
    await expect(guardCompletions(unknown, async () => null).complete(LOCATION, COMPLETION)).rejects.toThrow('could not be read');
    expect(unknown.completions).toEqual([]);
  });
});
