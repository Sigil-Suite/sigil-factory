// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AdoClient } from './client.js';

const API_VERSION = '7.1';
const PAGE_SIZE = 100;

/** A project as Azure DevOps lists it: its ID, which a rename does not change, and its name. */
export interface AdoProject {
  id: string;
  name: string;
}

export interface AdoRepo {
  /** The repo's ID, which a rename does not change. */
  id: string;
  name: string;
  /** True when the repo has been disabled in Azure DevOps and cannot be cloned. */
  disabled: boolean;
}

/** Lists what exists in the organization: its projects and their Git repos. */
export class AdoDirectory {
  constructor(private readonly client: Pick<AdoClient, 'get'>) {}

  async listProjects(): Promise<AdoProject[]> {
    const found: AdoProject[] = [];
    for (let skip = 0; ; skip += PAGE_SIZE) {
      const page = await this.client.get<{ value: { id: string; name: string; state?: string }[] }>('projects', {
        query: { $top: PAGE_SIZE, $skip: skip, stateFilter: 'wellFormed', 'api-version': API_VERSION },
      });
      found.push(...page.value.map((project) => ({ id: requireId(project.id, `the project "${project.name}"`), name: project.name })));
      if (page.value.length < PAGE_SIZE) {
        return found;
      }
    }
  }

  async listRepos(project: string): Promise<AdoRepo[]> {
    const page = await this.client.get<{ value: { id: string; name: string; isDisabled?: boolean }[] }>('git/repositories', {
      project,
      query: { 'api-version': API_VERSION },
    });
    return page.value.map((repo) => ({ id: requireId(repo.id, `the repo "${repo.name}"`), name: repo.name, disabled: repo.isDisabled === true }));
  }
}

/**
 * The ID Azure DevOps gave, which discovery knows a project or repo by from then on: an answer
 * without one is refused, rather than recorded as a project or repo that could never be renamed.
 */
function requireId(id: unknown, what: string): string {
  if (typeof id !== 'string' || id.trim() === '') {
    throw new Error(`Azure DevOps listed ${what} without its ID`);
  }
  return id;
}
