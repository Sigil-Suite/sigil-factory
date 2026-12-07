// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { EmptyRepoError, type WorkspaceManager } from '../workspace/workspaces.js';
import { readTree } from './fixture.js';
import type { SuiteGit } from './suite.js';

/**
 * What the reference suite does with git, through the factory's own workspaces: each look at
 * the repo is a checkout of its own, removed again at once, in a work folder of the suite's
 * own so that nothing the running service holds is touched.
 */
export function workspaceGit(workspaces: Pick<WorkspaceManager, 'prepare' | 'remove' | 'mergeBase' | 'changedFiles' | 'seed'>, prefix: string, authorName?: string): SuiteGit {
  let count = 0;
  const target = (project: string, repo: string) => ({ jobId: `${prefix}-${(count += 1)}`, project, repo });
  const using = async <T>(project: string, repo: string, work: (at: ReturnType<typeof target>) => Promise<T>): Promise<T> => {
    const at = target(project, repo);
    try {
      return await work(at);
    } finally {
      await workspaces.remove(at);
    }
  };
  return {
    inspect: (project, repo) =>
      using(project, repo, async (at) => {
        try {
          const workspace = await workspaces.prepare(at);
          return { empty: false, branch: workspace.baseBranch, files: readTree(workspace.path) };
        } catch (error) {
          if (error instanceof EmptyRepoError) {
            return { empty: true };
          }
          throw error;
        }
      }),
    seed: async (project, repo, branch, files, message) => {
      await workspaces.seed(target(project, repo), branch, files, message, authorName);
    },
    branchHead: (project, repo, branch) =>
      using(project, repo, async (at) => {
        const workspace = await workspaces.prepare(at, { branch });
        return workspace.resumed ? { head: workspace.commit, mergeBase: await workspaces.mergeBase(at, workspace.baseBranch) } : null;
      }),
    changedFiles: (project, repo, branch, from) =>
      using(project, repo, async (at) => {
        await workspaces.prepare(at, { branch });
        return (await workspaces.changedFiles(at, from)).map((change) => change.path);
      }),
  };
}
