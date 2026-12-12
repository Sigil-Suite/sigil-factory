// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../logger.js';
import { SIMPLE_SETTINGS } from '@sigil-factory/shared';
import { FakeBuildGateway, FakeDiscoveryGateway, FakeWorkItemGateway } from '../orchestrator/fakes.js';
import { DISCOVERY_LIMITS, NO_SEARCH_SERVICE } from './rules.js';
import { mcpClientOf } from './testing.js';
import { DiscoveryTools, jobDiscovery, type DiscoveryToolsDependencies } from './tools.js';

const PROJECT = 'Contoso Labs';
const JOB = { jobId: 'job-1', project: PROJECT };

describe('the discovery tools of a job', () => {
  let gateway: FakeDiscoveryGateway;
  let workItems: FakeWorkItemGateway;
  let builds: FakeBuildGateway;
  let recorded: { jobId: string; payload: unknown }[];
  let warnings: Record<string, unknown>[];
  let deps: Omit<DiscoveryToolsDependencies, 'readerCredential'>;

  const text = (answer: { content: { text: string }[] }) => answer.content.map((part) => part.text).join('');

  beforeEach(() => {
    workItems = new FakeWorkItemGateway();
    builds = new FakeBuildGateway();
    gateway = new FakeDiscoveryGateway(workItems, [{ project: PROJECT, name: 'Contoso Web' }], builds);
    recorded = [];
    warnings = [];
    deps = {
      gateway,
      record: async (jobId, payload) => recorded.push({ jobId, payload }),
      logger: createLogger('warn', { write: (line: string) => warnings.push(JSON.parse(line) as Record<string, unknown>) }),
    };
  });

  describe('given to a job', () => {
    it('only while a reader credential is stored, as the server and the permission rules for its tools', async () => {
      const tools = (credential: () => Promise<{ kind: 'pat'; token: string } | null>) => new DiscoveryTools({ ...deps, readerCredential: credential });

      expect(await tools(async () => null).forJob(JOB)).toBeNull();
      const given = await tools(async () => ({ kind: 'pat', token: 'reader-test' })).forJob(JOB);
      expect(given?.server).toMatchObject({ type: 'sdk', name: 'discovery' });
      expect(given?.allowedTools).toEqual(['mcp__discovery__search_code', 'mcp__discovery__search_work_items', 'mcp__discovery__get_work_item', 'mcp__discovery__list_repos', 'mcp__discovery__read_file', 'mcp__discovery__list_folder', 'mcp__discovery__search_wiki', 'mcp__discovery__read_wiki_page', 'mcp__discovery__list_pipeline_runs', 'mcp__discovery__get_pipeline_run', 'mcp__discovery__list_pull_requests', 'mcp__discovery__get_pull_request', 'mcp__discovery__get_work_item_comments']);
    });

    it('not when the reader credential cannot be read, saying so in the log, without the job failing', async () => {
      const tools = new DiscoveryTools({ ...deps, readerCredential: async () => Promise.reject(new Error('the master key is wrong')) });

      expect(await tools.forJob(JOB)).toBeNull();
      expect(warnings).toEqual([expect.objectContaining({ jobId: 'job-1', msg: 'the reader credential could not be read; the job runs without the discovery tools' })]);
    });
  });

  describe('a call', () => {
    it("reads a repo of the job's project when no project is given, and of another when one is", async () => {
      const commit = gateway.commitFiles(PROJECT, 'Contoso Docs', 'main', { 'docs/format.md': 'Rows are comma separated.\n' });
      gateway.commitFiles('Elsewhere', 'Other', 'main', { 'a.md': 'Other\n' });
      const tools = jobDiscovery(deps, JOB);

      const answer = await tools.call('read_file', { repo: 'Contoso Docs', path: 'docs/format.md' });
      const other = await tools.call('read_file', { repo: 'Other', path: 'a.md', project: 'Elsewhere' });

      expect(text(answer)).toBe(`read_file /docs/format.md in the repo "Contoso Docs" of "${PROJECT}" at commit ${commit} (branch main): 26 bytes, 2 lines.\n<discovery_result>\nRows are comma separated.\n\n</discovery_result>`);
      expect(answer.isError).toBeUndefined();
      expect(text(other)).toContain('read_file /a.md in the repo "Other" of "Elsewhere"');
      expect(gateway.calls.map((call) => call.args)).toEqual([
        { project: PROJECT, repo: 'Contoso Docs', path: 'docs/format.md', ref: null, maxBytes: DISCOVERY_LIMITS.fileBytes },
        { project: 'Elsewhere', repo: 'Other', path: 'a.md', ref: null, maxBytes: DISCOVERY_LIMITS.fileBytes },
      ]);
    });

    it("searches a repo of the job's project when only a repo is given, the whole organization when nothing is, at most the limit's results", async () => {
      const tools = jobDiscovery(deps, JOB);

      await tools.call('search_code', { query: 'widget', repo: 'Contoso Docs' });
      await tools.call('search_code', { query: 'widget' });
      await tools.call('search_work_items', { query: 'gizmo' });
      await tools.call('search_work_items', { query: 'gizmo', project: 'Elsewhere' });

      expect(gateway.calls.map((call) => call.args)).toEqual([
        { text: 'widget', project: PROJECT, repo: 'Contoso Docs', top: DISCOVERY_LIMITS.searchResults },
        { text: 'widget', top: DISCOVERY_LIMITS.searchResults },
        { text: 'gizmo', top: DISCOVERY_LIMITS.searchResults },
        { text: 'gizmo', project: 'Elsewhere', top: DISCOVERY_LIMITS.searchResults },
      ]);
    });

    it('lists repos and folders, and reads a work item, each through the gateway', async () => {
      gateway.commitFiles(PROJECT, 'Contoso Docs', 'main', { 'docs/a.md': 'A\n' });
      const id = 31;
      workItems.add({ project: PROJECT, id, tags: [], type: 'Feature', title: 'Gizmo export', description: '<div>Export every gizmo</div>' });
      const tools = jobDiscovery(deps, JOB);

      expect(text(await tools.call('list_repos', {}))).toContain('- "Contoso Docs" of "Contoso Labs", default branch main');
      expect(text(await tools.call('list_folder', { repo: 'Contoso Docs', path: '/' }))).toContain('- /docs/');
      expect(text(await tools.call('get_work_item', { id }))).toContain(`get_work_item #${id}: a Feature of the project "${PROJECT}"`);
      expect(text(await tools.call('search_work_items', { query: 'gizmo' }))).toContain(`- #${id} [Feature, New] Gizmo export`);
      expect(gateway.calls.map((call) => call.method)).toEqual(['listRepos', 'listFolder', 'readWorkItem', 'searchWorkItems']);
      expect(gateway.calls[0]!.args).toEqual({ project: null });
    });

    it("reads a wiki, pipeline runs and pull requests of the job's project when none is given, and of another when one is, at most the limit's results (story 994)", async () => {
      const tools = jobDiscovery(deps, JOB);

      await tools.call('search_wiki', { query: 'gizmo' });
      await tools.call('read_wiki_page', { path: 'Design' });
      await tools.call('read_wiki_page', { path: '/API', wiki: 'Contoso API', project: 'Elsewhere' });
      await tools.call('list_pipeline_runs', {});
      await tools.call('list_pipeline_runs', { pipeline: 3, branch: 'main', result: 'failed', project: 'Elsewhere' });
      await tools.call('list_pipeline_runs', { branch: 'refs/pull/7/merge' });
      await tools.call('list_pull_requests', { repo: 'Contoso Web' });
      await tools.call('list_pull_requests', { repo: 'Contoso Web', status: 'active', title: 'export' });
      await tools.call('get_pull_request', { repo: 'Contoso Web', id: 1 });
      await tools.call('get_work_item_comments', { id: 31 });

      expect(gateway.calls.map((call) => [call.method, call.args])).toEqual([
        ['searchWiki', { text: 'gizmo', top: DISCOVERY_LIMITS.searchResults }],
        ['readWikiPage', { project: PROJECT, wiki: null, path: 'Design' }],
        ['readWikiPage', { project: 'Elsewhere', wiki: 'Contoso API', path: '/API' }],
        ['listPipelineRuns', { project: PROJECT, pipeline: null, branch: null, result: null, top: DISCOVERY_LIMITS.searchResults }],
        // A branch's name alone is the branch's full ref, which Azure DevOps filters runs by.
        ['listPipelineRuns', { project: 'Elsewhere', pipeline: 3, branch: 'refs/heads/main', result: 'failed', top: DISCOVERY_LIMITS.searchResults }],
        ['listPipelineRuns', { project: PROJECT, pipeline: null, branch: 'refs/pull/7/merge', result: null, top: DISCOVERY_LIMITS.searchResults }],
        // Every status when none is given: Azure DevOps would list only the active ones.
        ['listPullRequests', { project: PROJECT, repo: 'Contoso Web', status: 'all', title: null, top: DISCOVERY_LIMITS.searchResults }],
        ['listPullRequests', { project: PROJECT, repo: 'Contoso Web', status: 'active', title: 'export', top: DISCOVERY_LIMITS.searchResults }],
        ['readPullRequest', { project: PROJECT, repo: 'Contoso Web', id: 1 }],
        ['readWorkItemComments', { id: 31, top: DISCOVERY_LIMITS.searchResults }],
      ]);
    });

    it("gives each failed step of a run as many of the last lines of its log as the job's setting says, and none for 0 (story 994)", async () => {
      const log = Array.from({ length: 60 }, (_, index) => `line ${index + 1}`);
      const run = builds.addRun([{ name: 'Build', steps: [{ name: 'Unit tests', result: 'failed', errors: ['Bash exited with code 1.'], log }] }]);
      const read = async (logLines?: number) => text(await jobDiscovery(deps, { ...JOB, ...(logLines === undefined ? {} : { logLines }) }).call('get_pipeline_run', { run }));

      const two = await read(2);
      expect(two).toContain('Log, the last 2 lines of 60:\nline 59\nline 60');
      expect(two).not.toContain('line 58');
      const none = await read(0);
      expect(none).toContain('Errors:\n- Bash exited with code 1.\n(No log text: the factory is set to give none.)');
      expect(none).not.toMatch(/line \d/);
      // Without the setting, its default.
      expect(await read()).toContain(`Log, the last ${SIMPLE_SETTINGS.discoveryLogLines.default} lines of 60:`);
      expect(gateway.calls.map((call) => call.args)).toEqual([2, 0, SIMPLE_SETTINGS.discoveryLogLines.default].map((lines) => ({ project: PROJECT, run, steps: DISCOVERY_LIMITS.runSteps, lines })));
    });

    it("answers a wiki or a pipeline refused for want of a scope as a refusal naming the scope (story 994)", async () => {
      gateway.refuse = { status: 401, message: 'TF400813: The user is not authorized to access this resource.' };
      const tools = jobDiscovery(deps, JOB);

      const answer = await tools.call('list_pipeline_runs', {});

      expect(text(answer)).toMatch(/^list_pipeline_runs: Azure DevOps refused the call \(401\)\. .*a token of it needs the scope Build \(Read\)\./);
      expect(answer.isError).toBeUndefined();
      expect(recorded.map((each) => (each.payload as { outcome: string }).outcome)).toEqual(['refused']);
    });

    it('records each call with the job: the tool, its arguments, what became of it and how much it gave', async () => {
      gateway.commitFiles(PROJECT, 'Contoso Docs', 'main', { 'a.md': 'A\n' });
      const tools = jobDiscovery(deps, JOB);

      await tools.call('read_file', { repo: 'Contoso Docs', path: 'a.md' });
      await tools.call('read_file', { repo: 'Contoso Docs', path: 'nope.md' });

      expect(recorded).toEqual([
        { jobId: 'job-1', payload: { tool: 'read_file', arguments: { repo: 'Contoso Docs', path: 'a.md' }, outcome: 'answered', characters: 2, cut: false } },
        { jobId: 'job-1', payload: { tool: 'read_file', arguments: { repo: 'Contoso Docs', path: 'nope.md' }, outcome: 'not-found', characters: 0, cut: false } },
      ]);
    });

    it('records a call as the tool took its arguments, and one whose arguments it did not take cut to the bounds of the record', async () => {
      gateway.commitFiles(PROJECT, 'Contoso Docs', 'main', { 'a.md': 'A\n' });
      const tools = jobDiscovery(deps, JOB);

      await tools.call('read_file', { repo: '  Contoso Docs ', path: 'a.md\t' });
      await tools.call('list_repos', { project: PROJECT, note: 'x'.repeat(50_000) });

      expect(recorded[0]!.payload).toMatchObject({ arguments: { repo: 'Contoso Docs', path: 'a.md' }, outcome: 'answered' });
      expect(recorded[1]!.payload).toMatchObject({ arguments: { project: PROJECT, note: `${'x'.repeat(299)}…` }, outcome: 'invalid' });
    });

    it("records a search the factory asked nothing for, knowing no address of the organization's search service, as that and not as Azure DevOps's refusal", async () => {
      const noService = Object.assign(Object.create(gateway) as FakeDiscoveryGateway, {
        searchCode: () => Promise.reject(Object.assign(new Error('no address of the search service'), { status: 404, typeKey: NO_SEARCH_SERVICE })),
      });

      const answer = await jobDiscovery({ ...deps, gateway: noService }, JOB).call('search_code', { query: 'widget' });

      expect(text(answer)).toMatch(/^search_code: nothing was searched, because the factory knows no address/);
      expect(recorded.map((each) => (each.payload as { outcome: string }).outcome)).toEqual(['no-search']);
    });

    it('answers arguments it does not take as an error, asking nothing of Azure DevOps', async () => {
      const tools = jobDiscovery(deps, JOB);

      const answer = await tools.call('read_file', { repo: 'Contoso Docs', path: '../secrets' });

      expect(answer.isError).toBe(true);
      expect(text(answer)).toBe('read_file was not called: path: path must not hold "..".');
      expect(gateway.calls).toEqual([]);
      expect(recorded[0]!.payload).toMatchObject({ outcome: 'invalid', characters: 0 });
    });

    it("answers Azure DevOps's refusal as what it is, and a call it did not answer too, the job going on", async () => {
      const tools = jobDiscovery(deps, JOB);
      gateway.refuse = { status: 403, message: 'TF401027: You need the Git Read permission.' };

      const refused = await tools.call('list_folder', { repo: 'Contoso Docs', path: '/' });
      gateway.refuse = null;
      gateway.readWorkItem = () => Promise.reject(new Error('The operation was aborted due to timeout'));
      const unanswered = await tools.call('get_work_item', { id: 5 });

      expect(refused.isError).toBeUndefined();
      expect(text(refused)).toBe('list_folder: Azure DevOps refused the call (403). The reader identity the factory searches and reads as may not read it.\n<discovery_result>\nTF401027: You need the Git Read permission.\n</discovery_result>');
      expect(text(unanswered)).toMatch(/^get_work_item: Azure DevOps did not answer\. It may work if asked again later\./);
      expect(recorded.map((each) => (each.payload as { outcome: string }).outcome)).toEqual(['refused', 'failed']);
      // Only the call with no answer is a warning: a refusal is Azure DevOps's answer.
      expect(warnings).toEqual([expect.objectContaining({ jobId: 'job-1', tool: 'get_work_item', msg: 'a discovery call got no answer from Azure DevOps' })]);
    });

    it("answers an organization's missing search as a way to carry on without it", async () => {
      const tools = jobDiscovery(deps, JOB);
      gateway.refuse = { status: 404, message: 'The Code Search extension is not installed in this organization.' };

      const answer = await tools.call('search_code', { query: 'widget' });

      expect(text(answer)).toContain('Search does not appear to be available in this organization: find what you need with list_repos, list_folder, read_file and get_work_item instead.');
    });

    it("shares the job's limit among all its calls, then gives no more", async () => {
      gateway.commitFiles(PROJECT, 'Contoso Docs', 'main', { 'a.md': '0123456789' });
      const tools = jobDiscovery({ ...deps, limits: { ...DISCOVERY_LIMITS, callChars: 8, jobChars: 12 } }, JOB);
      const read = () => tools.call('read_file', { repo: 'Contoso Docs', path: 'a.md' });

      const first = await read();
      const second = await read();
      const third = await read();

      expect(text(first)).toContain('(Cut: this answer is 10 characters, and it is cut to 8, 8 characters, the most one answer gives. Line 1 alone is longer than one answer gives, so read_file cannot read on in it: find what you need in it with search_code.)');
      expect(text(second)).toContain('cut to 4, what is left of the 12 characters a job is given.');
      expect(text(third)).toBe('No answer: this job has been given 12 characters by the discovery tools, the most a job is given. Carry on with what you have read.');
      expect(recorded.map((each) => (each.payload as { characters: number }).characters)).toEqual([8, 4, 0]);
      // Another job starts with all of its own.
      expect(text(await jobDiscovery({ ...deps, limits: { ...DISCOVERY_LIMITS, callChars: 8, jobChars: 12 } }, { jobId: 'job-2', project: PROJECT }).call('read_file', { repo: 'Contoso Docs', path: 'a.md' }))).toContain('cut to 8,');
    });

    it('gives up a call that outlasts its time, all its requests together, and says so', async () => {
      const seen: AbortSignal[] = [];
      // Azure DevOps answers each request, but slowly: only the call's own deadline ends it.
      const slow = Object.assign(Object.create(gateway) as FakeDiscoveryGateway, {
        readFile: (_at: unknown, signal?: AbortSignal) =>
          new Promise<never>((_resolve, reject) => {
            seen.push(signal!);
            signal!.addEventListener('abort', () => reject(signal!.reason as Error), { once: true });
          }),
      });
      const tools = jobDiscovery({ ...deps, gateway: slow, limits: { ...DISCOVERY_LIMITS, callMs: 20 } }, JOB);

      const answer = await tools.call('read_file', { repo: 'Contoso Docs', path: 'a.md' });

      expect(text(answer)).toBe('read_file: Azure DevOps did not answer within 0 seconds, the most one call may take, so it was given up. It may work if asked again later, or if it asks for less.');
      expect(seen.map((signal) => signal.aborted)).toEqual([true]);
      expect(recorded.map((each) => each.payload)).toEqual([{ tool: 'read_file', arguments: { repo: 'Contoso Docs', path: 'a.md' }, outcome: 'timed-out', characters: 0, cut: false }]);
    });

    it("leaves a call ended by the job's own end a failure, not a time-out", async () => {
      const job = new AbortController();
      const slow = Object.assign(Object.create(gateway) as FakeDiscoveryGateway, {
        listRepos: (_project: unknown, signal?: AbortSignal) =>
          new Promise<never>((_resolve, reject) => {
            signal!.addEventListener('abort', () => reject(signal!.reason as Error), { once: true });
            job.abort(new Error('the job was cancelled'));
          }),
      });

      const answer = await jobDiscovery({ ...deps, gateway: slow }, JOB, job.signal).call('list_repos', {});

      expect(text(answer)).toMatch(/^list_repos: Azure DevOps did not answer\./);
      expect(recorded.map((each) => (each.payload as { outcome: string }).outcome)).toEqual(['failed']);
    });

    it('asks Azure DevOps nothing once the job has been given all it may', async () => {
      gateway.commitFiles(PROJECT, 'Contoso Docs', 'main', { 'a.md': '0123456789' });
      const tools = jobDiscovery({ ...deps, limits: { ...DISCOVERY_LIMITS, callChars: 10, jobChars: 10 } }, JOB);

      await tools.call('read_file', { repo: 'Contoso Docs', path: 'a.md' });
      const asked = gateway.calls.length;
      const after = await tools.call('list_repos', {});

      expect(text(after)).toBe('No answer: this job has been given 10 characters by the discovery tools, the most a job is given. Carry on with what you have read.');
      expect(gateway.calls).toHaveLength(asked);
    });

    it('asks Azure DevOps at most as often as a job may, answers that give no characters included', async () => {
      gateway.commitFiles(PROJECT, 'Contoso Docs', 'main', { 'a.md': 'A' });
      const tools = jobDiscovery({ ...deps, limits: { ...DISCOVERY_LIMITS, calls: 2 } }, JOB);
      const missing = () => tools.call('read_file', { repo: 'Contoso Docs', path: 'none.md' });

      // Two at once, then a third: the third is not asked.
      await Promise.all([missing(), missing()]);
      const asked = gateway.calls.length;
      const third = await missing();

      expect(text(third)).toBe('No answer: this job has called the discovery tools 2 times, the most a job may. Carry on with what you have read.');
      expect(gateway.calls).toHaveLength(asked);
      expect(recorded.map((each) => (each.payload as { outcome: string }).outcome)).toEqual(['not-found', 'not-found', 'limit']);
      // A call refused for its arguments asks nothing, and is not counted.
      expect(text(await jobDiscovery({ ...deps, limits: { ...DISCOVERY_LIMITS, calls: 1 } }, JOB).call('read_file', { path: 'a.md' }))).toMatch(/^read_file was not called/);
    });

    it('answers the agent when the call cannot be recorded, saying so in the log', async () => {
      gateway.commitFiles(PROJECT, 'Contoso Docs', 'main', { 'a.md': 'A\n' });
      const tools = jobDiscovery({ ...deps, record: () => Promise.reject(new Error('database is locked')) }, JOB);

      const answer = await tools.call('read_file', { repo: 'Contoso Docs', path: 'a.md' });

      expect(text(answer)).toContain('<discovery_result>\nA\n');
      expect(warnings).toEqual([expect.objectContaining({ tool: 'read_file', msg: 'could not record a discovery call with the job' })]);
    });
  });

  describe('through its MCP server, as the agent calls it', () => {
    it("shows the agent each tool's fields, the required ones and their types, and that it only reads", async () => {
      const client = await mcpClientOf(jobDiscovery(deps, JOB).server);

      const tools = await client.listTools();
      const readFile = tools.find((each) => each.name === 'read_file')!;

      expect(tools.map((each) => each.name)).toEqual(['search_code', 'search_work_items', 'get_work_item', 'list_repos', 'read_file', 'list_folder', 'search_wiki', 'read_wiki_page', 'list_pipeline_runs', 'get_pipeline_run', 'list_pull_requests', 'get_pull_request', 'get_work_item_comments']);
      expect(readFile.inputSchema).toMatchObject({ type: 'object', required: ['repo', 'path'], additionalProperties: false, properties: { path: { type: 'string', maxLength: 1000 }, from_line: { type: 'integer', minimum: 1 } } });
      expect(readFile.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(readFile._meta).toMatchObject({ 'anthropic/alwaysLoad': true });
      await client.close();
    });

    it('answers and records a call whose arguments it does not take, and one with a field it does not take, itself', async () => {
      const client = await mcpClientOf(jobDiscovery(deps, JOB).server);

      const outside = await client.callTool('read_file', { repo: 'Contoso Docs', path: '../secrets' });
      const extra = await client.callTool('list_repos', { project: PROJECT, token: 'x' });

      expect(outside).toEqual({ content: [{ type: 'text', text: 'read_file was not called: path: path must not hold "..".' }], isError: true });
      expect(extra.isError).toBe(true);
      expect(extra.content[0]!.text).toMatch(/^list_repos was not called: .*token/);
      expect(gateway.calls).toEqual([]);
      expect(recorded.map((each) => each.payload)).toEqual([
        { tool: 'read_file', arguments: { repo: 'Contoso Docs', path: '../secrets' }, outcome: 'invalid', characters: 0, cut: false },
        { tool: 'list_repos', arguments: { project: PROJECT, token: 'x' }, outcome: 'invalid', characters: 0, cut: false },
      ]);
      await client.close();
    });

    it('answers a call it takes through the gateway', async () => {
      gateway.commitFiles(PROJECT, 'Contoso Docs', 'main', { 'a.md': 'A\n' });
      const client = await mcpClientOf(jobDiscovery(deps, JOB).server);

      const answer = await client.callTool('read_file', { repo: 'Contoso Docs', path: 'a.md' });

      expect(answer.isError).toBeUndefined();
      expect(answer.content[0]!.text).toContain('<discovery_result>\nA\n');
      await client.close();
    });
  });
});
