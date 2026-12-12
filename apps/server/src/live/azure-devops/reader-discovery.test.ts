// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { AdoClient } from '../../ado/client.js';
import type { ReaderAccess } from '../../credentials/reader-access.js';
import { FakeBuildGateway, FakeDiscoveryGateway, FakeWorkItemGateway } from '../../orchestrator/fakes.js';
import type { DiscoveryGateway } from '../../orchestrator/ports.js';
import { Skip } from '../runner.js';
import { adoLiveContext, type AzureDevOpsTarget, type ReaderTarget } from './context.js';
import { readerMemberships, readerOtherReads, readerReadOnly, readerReads } from './reader-discovery.js';

const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';

/** Anything the checks must not touch, refusing to be touched. */
const untouchable = new Proxy(
  {},
  {
    get: (_target, name) => () => {
      throw new Error(`the check touched ${String(name)}`);
    },
  },
);

/** One organization's repos, as an identity sees them: the same commits, with `hidden` kept from it. */
function organization(hidden: string[] = []): FakeDiscoveryGateway {
  const gateway = new FakeDiscoveryGateway();
  gateway.commitFiles(PROJECT, REPO, 'main', { 'README.md': 'The storefront renders catalogues.\n' });
  gateway.commitFiles(PROJECT, 'Contoso Payroll', 'main', { 'README.md': 'Salaries.\n' });
  for (const repo of hidden) {
    gateway.hide(PROJECT, repo);
  }
  return gateway;
}

const context = (suite: DiscoveryGateway, reader: ReaderTarget | null) =>
  adoLiveContext({
    client: untouchable as AdoClient,
    organizationUrl: 'https://dev.azure.com/example',
    project: PROJECT,
    repo: REPO,
    workspaces: untouchable as AzureDevOpsTarget['workspaces'],
    runId: 'run1',
    credential: 'pat',
    servicePrincipal: null,
    discovery: suite,
    reader,
  });

const access = (state: ReaderAccess['state']): ReaderTarget['access'] => async () => ({ state, owner: 'Reader Account', checkedAt: 1, message: state === 'read-only' ? 'No write access found: …' : 'The token can write: …' });
const readerOver = (discovery: DiscoveryGateway, state: ReaderAccess['state'] = 'read-only'): ReaderTarget => ({ discovery, access: access(state) });

/** A gateway that answers as `base`, but for the calls given. */
const over = (base: DiscoveryGateway, calls: Partial<DiscoveryGateway>): DiscoveryGateway => ({
  searchCode: (search) => base.searchCode(search),
  searchWorkItems: (search) => base.searchWorkItems(search),
  readWorkItem: (id) => base.readWorkItem(id),
  readWorkItemAt: (id, rev) => base.readWorkItemAt(id, rev),
  listRepos: (project) => base.listRepos(project),
  readFile: (at) => base.readFile(at),
  listFolder: (at) => base.listFolder(at),
  searchWiki: (search) => base.searchWiki(search),
  readWikiPage: (at) => base.readWikiPage(at),
  listPipelineRuns: (query) => base.listPipelineRuns(query),
  readPipelineRun: (at) => base.readPipelineRun(at),
  listPullRequests: (query) => base.listPullRequests(query),
  readPullRequest: (at) => base.readPullRequest(at),
  readWorkItemComments: (id, top) => base.readWorkItemComments(id, top),
  ...calls,
});

describe("the reader credential's live checks", () => {
  it('are skipped, each saying why, when no reader credential is stored', async () => {
    for (const check of [readerReadOnly, readerReads, readerMemberships, readerOtherReads]) {
      await expect(check(context(organization(), null)).run(untouchable as never)).rejects.toEqual(new Skip('no reader credential is stored'));
    }
  });

  it('pass a reader found to have no write access, and fail one that can write', async () => {
    expect(await readerReadOnly(context(organization(), readerOver(organization()))).run(untouchable as never)).toBe('as Reader Account: No write access found: …');
    await expect(readerReadOnly(context(organization(), readerOver(organization(), 'can-write'))).run(untouchable as never)).rejects.toThrow('the reader was judged can-write: The token can write: …');
  });

  it('read, at the commit named, and search as the reader, and fail when its list leaves out the repo', async () => {
    const read = await organization().readFile({ project: PROJECT, repo: REPO, path: '/README.md', ref: null, maxBytes: 100 });
    expect(read.kind).toBe('file');
    expect(await readerReads(context(organization(), readerOver(organization()))).run(untouchable as never)).toBe(
      `/README.md read at ${read.kind === 'file' ? read.ref.commit.slice(0, 12) : ''}; "storefront" found 1 time(s) in the repo; 0 work item(s) for "the" in "${PROJECT}" (0 as the suite's identity), none for words in none`,
    );
    await expect(readerReads(context(organization(), readerOver(organization([REPO])))).run(untouchable as never)).rejects.toThrow(`the reader's list of "${PROJECT}" has no "${REPO}": Contoso Payroll`);
  });

  it("pass when the reader lists fewer repos than the suite and is refused the rest, read and listed, at the default branch and at a commit", async () => {
    expect(await readerMemberships(context(organization(), readerOver(organization(['Contoso Payroll'])))).run(untouchable as never)).toBe("1 of the suite's 2 repo(s) listed; a repo it does not list refused with 404 (read, list, and both at a commit); \"Salaries\" found in it as the suite's identity and not as the reader");
  });

  it('fail a reader refused a repo it does not list with a status that is not 403 or 404, or whose Code Search finds it (story 900, review)', async () => {
    const reads = organization(['Contoso Payroll']);
    const broken = over(reads, {
      readFile: () => Promise.reject(Object.assign(new Error('Internal error'), { status: 500 })),
      listFolder: (at) => (at.repo === 'Contoso Payroll' ? Promise.reject(Object.assign(new Error('Bad'), { status: 400 })) : reads.listFolder(at)),
    });
    await expect(readerMemberships(context(organization(), readerOver(broken))).run(untouchable as never)).rejects.toThrow("the reader's calls of a repo it does not list were refused with 500 (read), 400 (list), 500 (readAtCommit), 400 (listAtCommit), not 403 or 404");

    const finds = over(reads, { searchCode: (search) => organization().searchCode(search) });
    await expect(readerMemberships(context(organization(), readerOver(finds))).run(untouchable as never)).rejects.toThrow('Code Search as the reader found "Salaries" in 1 file(s) of "Contoso Payroll", a repo it does not list');
  });

  it("fail a reader whose work item search finds nothing where the suite's identity finds something, reaches outside the project, or finds words in none (story 900, review)", async () => {
    const found = (projects: string[]) => async () => ({ total: projects.length, infoCode: 0, hits: projects.map((project, index) => ({ id: index + 1, project, type: 'Task', state: 'New', title: 'the task', highlights: [] })) });
    const suite = over(organization(), { searchWorkItems: found([PROJECT]) });

    await expect(readerReads(context(suite, readerOver(organization()))).run(untouchable as never)).rejects.toThrow(`a work item search for "the" in "${PROJECT}" found nothing as the reader, and 1 as the suite's identity`);
    await expect(readerReads(context(suite, readerOver(over(organization(), { searchWorkItems: found([PROJECT, 'Contoso Secret']) })))).run(untouchable as never)).rejects.toThrow(`a work item search in "${PROJECT}" as the reader found items of Contoso Secret`);
    await expect(readerReads(context(suite, readerOver(over(organization(), { searchWorkItems: found([PROJECT]) })))).run(untouchable as never)).rejects.toThrow('a work item search for words in none found 1 as the reader');
  });

  it('fail when the reader lists a repo the suite cannot see, or is answered for one it does not list', async () => {
    const wider = organization();
    wider.commitFiles('Contoso Secret', 'Vault', 'main', { 'a.md': 'x' });
    await expect(readerMemberships(context(organization(), readerOver(wider))).run(untouchable as never)).rejects.toThrow("the reader lists 1 repo(s) the suite's credential does not: contoso secret/vault");

    // A reader whose list leaves a repo out, but whose reads of it are answered: Azure DevOps would not be keeping it out.
    const reads = organization();
    const listsLess = over(reads, { listRepos: async (project) => (await reads.listRepos(project)).filter((repo) => repo.name !== 'Contoso Payroll') });
    await expect(readerMemberships(context(organization(), readerOver(listsLess))).run(untouchable as never)).rejects.toThrow('the reader was answered, not refused, for read, list, readAtCommit, listAtCommit of a repo it does not list');
  });

  it('are skipped, saying how to see a refusal, when the reader sees every repo the suite does', async () => {
    await expect(readerMemberships(context(organization(), readerOver(organization()))).run(untouchable as never)).rejects.toBeInstanceOf(Skip);
  });

  describe("the reader's reads of wikis, pipeline runs, pull requests and comments (story 994)", () => {
    /** A project with a wiki of its own, a failed run, a pull request with a thread, and nothing else unless `bare`. */
    function project(bare = false): FakeDiscoveryGateway {
      const builds = new FakeBuildGateway();
      const gateway = new FakeDiscoveryGateway(new FakeWorkItemGateway(), [{ project: PROJECT, name: REPO }], builds);
      if (!bare) {
        gateway.writeWikiPage(PROJECT, { name: 'Contoso-Old.wiki', type: 'projectWiki' }, '/Design', 'Export as tab separated text.');
        builds.addRun([{ name: 'Build', steps: [{ name: 'Unit tests', result: 'failed', errors: ['exit 1'], log: ['one', 'two', 'three', 'four', 'five', 'six', 'seven'] }] }]);
        gateway.publishPullRequest(PROJECT, REPO, { title: 'Export', description: 'Rows.', status: 'active', author: 'Ana', source: 'feature/export', threads: [{ status: 'active', comments: [{ author: 'Ben', text: 'Why?' }] }] });
      }
      return gateway;
    }

    it("read each as the reader, giving a failed step five lines of its log, and say where a project has none of a kind", async () => {
      expect(await readerOtherReads(context(organization(), readerOver(project()))).run(untouchable as never)).toBe(
        'the wiki "Contoso-Old.wiki": 1 top page(s), /Design of 29 characters; 1 pipeline run(s); failed run 301 with 1 failed step(s), 5 log line(s) given; 1 pull request(s); 1 with 1 thread(s) people wrote; no work item found to read the comments of',
      );
      expect(await readerOtherReads(context(organization(), readerOver(project(true)))).run(untouchable as never)).toBe("no wiki of the project's own; 0 pipeline run(s), none failed among them; no pull request in the repo; no work item found to read the comments of");
    });

    it('fail a reader refused a wiki or a pipeline run, naming the scope its token lacks, and a pull request without naming one', async () => {
      const refused = (status: number) => () => Promise.reject(Object.assign(new Error('TF400813: not authorized.'), { status }));
      const reads = project();

      await expect(readerOtherReads(context(organization(), readerOver(over(reads, { readWikiPage: refused(401) })))).run(untouchable as never)).rejects.toThrow('the reader was refused (401): give its token the scope Wiki (Read)');
      await expect(readerOtherReads(context(organization(), readerOver(over(reads, { listPipelineRuns: refused(403) })))).run(untouchable as never)).rejects.toThrow('the reader was refused (403): give its token the scope Build (Read)');
      await expect(readerOtherReads(context(organization(), readerOver(over(reads, { listPullRequests: refused(403) })))).run(untouchable as never)).rejects.toThrow(/^the reader was refused \(403\)$/);
      // Any other refusal is not put down to a scope.
      await expect(readerOtherReads(context(organization(), readerOver(over(reads, { readWikiPage: refused(500) })))).run(untouchable as never)).rejects.toThrow('TF400813: not authorized.');
    });

    it("fail a failed run read with no log text of a step whose log has some", async () => {
      const reads = project();
      const noTail = over(reads, { readPipelineRun: async (at) => { const read = await reads.readPipelineRun(at); return { ...read, failed: { ...read.failed, steps: read.failed.steps.map((step) => ({ ...step, logTail: [] })) } }; } });

      await expect(readerOtherReads(context(organization(), readerOver(noTail))).run(untouchable as never)).rejects.toThrow('the failed run 301 was read with no log text of a step that has some');
    });
  });
});
