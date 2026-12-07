// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { AdoDirectory } from '../../ado/directory.js';
import type { Check } from '../runner.js';
import { API, service, type AdoLiveContext } from './context.js';

/** What Azure DevOps gives as a project's or a repo's ID: a GUID. */
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Discovery's listing of projects and repos, which knows each by its ID so that a rename in
 * Azure DevOps is followed (`orchestrator/discovery.ts`): every project and repo is listed with
 * an ID, each ID once, and the repo's ID is the one Azure DevOps gives when the repo is read by
 * its name.
 */
export const directory = ({ client, project, repo }: AdoLiveContext): Check => ({
  id: 'directory',
  service,
  title: 'Discovery lists every project and repo with its ID, and the repo read by its name has the same ID',
  run: async () => {
    const listing = new AdoDirectory(client);
    const projects = await listing.listProjects();
    const repos = await listing.listRepos(project);
    const ids = [...projects, ...repos].map((each) => each.id);
    const notGuid = ids.find((id) => !GUID.test(id));
    if (notGuid !== undefined) {
      throw new Error(`an ID is not a GUID: "${notGuid}"`);
    }
    if (new Set(ids).size !== ids.length) {
      throw new Error('an ID was listed twice');
    }
    if (!projects.some((each) => each.name === project)) {
      throw new Error(`the project "${project}" is not among the ${projects.length} listed`);
    }
    const listed = repos.find((each) => each.name === repo);
    if (!listed) {
      throw new Error(`the repo "${repo}" is not among the ${repos.length} listed in "${project}"`);
    }
    const read = await client.get<{ id?: string }>(`git/repositories/${encodeURIComponent(repo)}`, { project, query: { 'api-version': API } });
    if (read.id !== listed.id) {
      throw new Error(`the repo read by its name has the ID "${String(read.id)}", not the "${listed.id}" it was listed with`);
    }
    const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
    return `${count(projects.length, 'project')} and ${count(repos.length, 'repo')} in "${project}", each with its own ID`;
  },
});
