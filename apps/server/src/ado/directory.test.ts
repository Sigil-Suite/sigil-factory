// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AdoDirectory } from './directory.js';
import { fakeAdo } from './testing.js';

describe('AdoDirectory', () => {
  it('lists every page of projects, with their IDs', async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => ({ id: `id-${index}`, name: `Project ${index}` }));
    const { client, requests } = fakeAdo((_request, index) => ({ json: { value: index === 0 ? firstPage : [{ id: 'id-last', name: 'Last' }] } }));

    const projects = await new AdoDirectory(client).listProjects();

    expect(projects).toHaveLength(101);
    expect(projects.at(-1)).toEqual({ id: 'id-last', name: 'Last' });
    expect(requests.map((request) => request.url.searchParams.get('$skip'))).toEqual(['0', '100']);
    expect(requests[0]!.url.pathname).toBe('/example/_apis/projects');
  });

  it('lists the repos of a project with their IDs and disabled state', async () => {
    const { client, requests } = fakeAdo(() => ({
      json: { value: [{ id: 'r1', name: 'Sigil Factory' }, { id: 'r2', name: 'Old Repo', isDisabled: true }] },
    }));

    expect(await new AdoDirectory(client).listRepos('Contoso Labs')).toEqual([
      { id: 'r1', name: 'Sigil Factory', disabled: false },
      { id: 'r2', name: 'Old Repo', disabled: true },
    ]);
    expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/git/repositories');
  });

  it.each([
    ['a project', (directory: AdoDirectory) => directory.listProjects(), 'Azure DevOps listed the project "Nameless" without its ID'],
    ['a repo', (directory: AdoDirectory) => directory.listRepos('Contoso Labs'), 'Azure DevOps listed the repo "Nameless" without its ID'],
  ])('refuses %s listed without its ID', async (_what, list, message) => {
    const { client } = fakeAdo(() => ({ json: { value: [{ name: 'Nameless', id: '' }] } }));

    await expect(list(new AdoDirectory(client))).rejects.toThrow(message);
  });
});
