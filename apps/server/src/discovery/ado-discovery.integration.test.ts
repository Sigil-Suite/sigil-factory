// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { fakeAzureDevOps } from '../../../../e2e/harness/fake-azure-devops.js';
import { createLogger } from '../logger.js';
import { AdoDiscovery, discoveryClients } from './ado-discovery.js';
import { jobDiscovery } from './tools.js';

const PROJECT = 'Contoso Labs';
const READER = { kind: 'pat', token: 'reader-test-token' } as const;

/** The fake Azure DevOps, the requests made of it, and discovery reading it as the reader identity. */
function world(refuse?: (address: string) => boolean) {
  const ado = fakeAzureDevOps({ project: PROJECT, repos: ['Contoso Web'] });
  const requests: { method: string; address: string; body: unknown }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const address = String(input);
    requests.push({ method: init?.method ?? 'GET', address, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    if (refuse?.(address)) {
      return new Response(JSON.stringify({ message: 'TF400813: The user is not authorized to access this resource.' }), { status: 401, headers: { 'content-type': 'application/json' } });
    }
    return ado.fetch(input, init);
  }) as typeof fetch;
  const discovery = new AdoDiscovery(discoveryClients(ado.organizationUrl, () => Promise.resolve(READER), fetchImpl));
  return { ado, requests, discovery };
}

describe('discovery over HTTP, as the reader identity', () => {
  it("searches at the organization's search service, with the project and repo as its filters, signed in as the reader", async () => {
    const { ado, requests, discovery } = world();
    ado.commitFiles('Contoso Web', 'main', { 'src/widget.ts': 'export const widget = 1;\n' });

    await discovery.searchCode({ text: 'widget', project: PROJECT, repo: 'Contoso Web', top: 25 });
    await discovery.searchWorkItems({ text: 'gizmo', project: PROJECT, top: 25 });
    await discovery.searchCode({ text: 'widget', top: 25 });

    expect(requests.map((request) => [request.method, request.address.replace(/\?.*$/, ''), request.body])).toEqual([
      ['POST', 'https://almsearch.dev.azure.com/example/_apis/search/codesearchresults', { searchText: 'widget', $top: 25, $skip: 0, filters: { Project: [PROJECT], Repository: ['Contoso Web'] } }],
      ['POST', 'https://almsearch.dev.azure.com/example/_apis/search/workitemsearchresults', { searchText: 'gizmo', $top: 25, $skip: 0, filters: { 'System.TeamProject': [PROJECT] } }],
      ['POST', 'https://almsearch.dev.azure.com/example/_apis/search/codesearchresults', { searchText: 'widget', $top: 25, $skip: 0 }],
    ]);
    expect([...ado.authorizations]).toEqual([`Basic ${Buffer.from(`:${READER.token}`).toString('base64')}`]);
  });

  it('refuses a search, as Azure DevOps would, where the search service is not at a known address, asking nothing', async () => {
    const requests: string[] = [];
    const discovery = new AdoDiscovery(
      discoveryClients('https://devops.example.com/tfs/DefaultCollection', () => Promise.resolve(READER), (async (input: string | URL | Request) => {
        requests.push(String(input));
        return new Response('{}');
      }) as typeof fetch),
    );

    await expect(discovery.searchCode({ text: 'widget', top: 25 })).rejects.toMatchObject({ status: 404 });
    await expect(discovery.searchWorkItems({ text: 'widget', top: 25 })).rejects.toMatchObject({ status: 404 });
    const answer = await jobDiscovery({ gateway: discovery, record: () => Promise.resolve(), logger: createLogger('silent') }, { jobId: 'job-1', project: PROJECT }).call('search_work_items', { query: 'widget' });
    expect(answer.content[0]!.text).toBe(
      "search_work_items: nothing was searched, because the factory knows no address of this organization's search service. Search does not appear to be available in this organization: find what you need with list_repos, list_folder, read_file and get_work_item instead.",
    );
    expect(requests).toEqual([]);
  });

  it('is refused, not told the path is missing, by a 404 for anything but the item, such as a project that is not there', async () => {
    const answers: { status: number; typeKey: string; message: string }[] = [
      { status: 404, typeKey: 'ProjectDoesNotExistWithNameException', message: 'TF200016: The following project does not exist: No Such Project.' },
      { status: 404, typeKey: 'GitItemNotFoundException', message: "TF401174: The item 'a.md' could not be found." },
    ];
    let answer = answers[0]!;
    const discovery = new AdoDiscovery(
      discoveryClients('https://dev.azure.com/example', () => Promise.resolve(READER), (async () =>
        new Response(JSON.stringify({ message: answer.message, typeKey: answer.typeKey }), { status: answer.status, headers: { 'content-type': 'application/json' } })) as typeof fetch),
    );
    const at = { project: 'No Such Project', repo: 'Contoso Web', path: '/a.md', ref: 'a'.repeat(40) };

    await expect(discovery.readFile({ ...at, maxBytes: 1_000 })).rejects.toMatchObject({ status: 404, typeKey: 'ProjectDoesNotExistWithNameException' });
    await expect(discovery.listFolder(at)).rejects.toMatchObject({ status: 404, typeKey: 'ProjectDoesNotExistWithNameException' });
    answer = answers[1]!;
    expect(await discovery.readFile({ ...at, maxBytes: 1_000 })).toMatchObject({ kind: 'missing', path: '/a.md' });
    expect(await discovery.listFolder(at)).toMatchObject({ kind: 'missing', path: '/a.md' });
  });

  it("reads a work item without its fields' formats, its type or its links' titles when those are refused", async () => {
    const { ado, discovery } = world((address) => /_apis\/wit\/(fields|workitemtypes|workitemsbatch)/i.test(address));
    const item = ado.addWorkItem({ title: 'Export format' });
    const other = ado.addWorkItem({ title: 'Write the exporter' });
    ado.link(item.id, other.id);

    const read = await discovery.readWorkItem(item.id);

    expect(read).toMatchObject({ id: item.id, project: PROJECT, title: 'Export format', stateCategory: '' });
    expect(read.links).toEqual([{ relation: 'Related', id: other.id, url: expect.stringMatching(new RegExp(`/${other.id}$`)) }]);
  });

  it('answers the tools from the fake through the gateway, each answer naming the commit it read', async () => {
    const { ado, discovery } = world();
    const head = ado.commitFiles('Contoso Web', 'main', { 'docs/format.md': 'Rows are comma separated.\n' });
    const recorded: unknown[] = [];
    const tools = jobDiscovery({ gateway: discovery, record: async (_jobId, payload) => recorded.push(payload), logger: createLogger('silent') }, { jobId: 'job-1', project: PROJECT });

    const found = await tools.call('search_code', { query: 'comma' });
    const read = await tools.call('read_file', { repo: 'Contoso Web', path: '/docs/format.md' });
    const refused = await tools.call('list_folder', { repo: 'No Such Repo', path: '/' });

    expect(found.content[0]!.text).toContain(`- /docs/format.md in the repo "Contoso Web" of "${PROJECT}", branch main at commit ${head}: 1 match`);
    expect(read.content[0]!.text).toContain(`at commit ${head} (branch main): 26 bytes, 2 lines.\n<discovery_result>\nRows are comma separated.\n`);
    expect(refused.content[0]!.text).toMatch(/^list_folder: Azure DevOps refused the call \(404\)\. It does not exist, or the reader identity/);
    expect(recorded).toEqual([
      expect.objectContaining({ tool: 'search_code', outcome: 'answered' }),
      expect.objectContaining({ tool: 'read_file', outcome: 'answered', characters: 26 }),
      expect.objectContaining({ tool: 'list_folder', outcome: 'refused' }),
    ]);
  });
});
