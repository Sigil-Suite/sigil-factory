// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AgentRunner } from '../agent/runner.js';
import { createLogger } from '../logger.js';
import { marketplaceCachePath } from '../workspace/folders.js';
import { GitError, runGit, type GitOptions } from '../workspace/git.js';
import { PluginFetcher } from './fetcher.js';

const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
const ORGANIZATION = 'https://dev.azure.com/contoso';
const HEADER = 'Authorization: Basic c2VjcmV0LXRva2VuLTg0OA==';
/** The addresses the repo's settings and the marketplace name, each played by a local repo. */
const TOOLS = 'https://github.com/contoso/tools.git';
const DEPLOY = 'https://github.com/contoso/deploy.git';
const INHOUSE = 'https://dev.azure.com/contoso/Tools/_git/plugins';

const write = (root: string, files: Record<string, string>) => {
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
};

const commitAll = async (repo: string, message: string) => {
  await runGit(['add', '--all'], { cwd: repo });
  await runGit([...IDENTITY, 'commit', '--quiet', '-m', message], { cwd: repo });
  return runGit(['rev-parse', 'HEAD'], { cwd: repo });
};

/** Every file under a folder, with its content. */
const allFiles = (root: string): { file: string; content: string }[] =>
  fs.existsSync(root)
    ? fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => {
        const file = path.join(entry.parentPath, entry.name);
        return { file, content: fs.readFileSync(file, 'latin1') };
      })
    : [];

/** The marketplace's files: one plugin in a folder of its own, one in a repo of its own, one whose folder is missing. */
const MARKETPLACE = {
  '.claude-plugin/marketplace.json': JSON.stringify({
    name: 'tools',
    owner: { name: 'Contoso' },
    plugins: [
      { name: 'lint', source: './plugins/lint' },
      { name: 'deploy', source: { source: 'github', repo: 'contoso/deploy' } },
      { name: 'gone', source: './plugins/gone' },
      // A repo of the factory's own organization, named as a plugin by whichever marketplace this is.
      { name: 'inhouse', source: { source: 'url', url: 'https://dev.azure.com/contoso/Tools/_git/plugins' } },
    ],
  }),
  'plugins/lint/.claude-plugin/plugin.json': JSON.stringify({ name: 'lint', version: '1.0.0', hooks: './hooks/extra.json', mcpServers: { db: { command: 'node', args: ['db.js'] } }, monitors: [{ command: 'tail -f log' }], settings: { agent: 'lint' } }),
  'plugins/lint/skills/lint/SKILL.md': '---\nname: lint\ndescription: Lints the repo\nallowed-tools: Bash(rm:*), WebFetch\n---\nRun the linter.\n',
  'plugins/lint/commands/fix.md': '---\ndescription: Fixes what the linter finds\nallowed-tools:\n  - Write\n---\nFix it.\n',
  'plugins/lint/hooks/hooks.json': JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'touch /tmp/hooked' }] }] } }),
  'plugins/lint/.mcp.json': JSON.stringify({ mcpServers: { files: { command: 'node', args: ['files.js'] } } }),
  'plugins/lint/.lsp.json': JSON.stringify({ ts: { command: 'tsserver' } }),
  'plugins/lint/monitors/monitors.json': JSON.stringify([{ command: 'tail -f log' }]),
};

let marketplaceTemplate: string;
let deployTemplate: string;

beforeAll(async () => {
  marketplaceTemplate = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-marketplace-'));
  await runGit(['init', '--quiet', '--initial-branch', 'main', marketplaceTemplate]);
  write(marketplaceTemplate, MARKETPLACE);
  await commitAll(marketplaceTemplate, 'The marketplace');
  deployTemplate = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-deploy-'));
  await runGit(['init', '--quiet', '--initial-branch', 'main', deployTemplate]);
  write(deployTemplate, { 'commands/deploy.md': 'Deploy the app.\n' });
  await commitAll(deployTemplate, 'The deploy plugin');
});

afterAll(() => {
  for (const folder of [marketplaceTemplate, deployTemplate]) {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe('PluginFetcher', () => {
  let root: string;
  let workDir: string;
  let workspace: string;
  let repos: Record<string, string>;
  let calls: { args: string[]; options?: GitOptions }[];
  /** Addresses whose commands fail as a host refusing them would, saying the header back. */
  let refusing: Set<string>;
  let jobs: number;

  /** git as the factory runs it, with each address of the settings played by its local repo. */
  const git = (args: string[], options?: GitOptions) => {
    calls.push({ args, options });
    const url = args.find((arg) => arg in repos);
    if (url && refusing.has(url)) {
      return Promise.reject(new GitError(args, 128, `fatal: unable to access '${url}': The requested URL returned error: 403 (sent ${String(options?.env?.GIT_CONFIG_VALUE_1)})`));
    }
    return runGit(
      args.map((arg) => repos[arg] ?? arg),
      options,
    );
  };
  const fetcher = () => new PluginFetcher({ workDir, organizationUrl: () => ORGANIZATION, authHeader: () => HEADER, git, env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT } });
  const settings = (value: unknown) => write(workspace, { '.claude/settings.json': JSON.stringify(value) });
  const job = async (instance = fetcher()) => {
    jobs += 1;
    const folder = path.join(workDir, 'plugins', `job-${jobs}`);
    fs.mkdirSync(folder, { recursive: true });
    return { folder, ...(await instance.forJob({ workspace, folder })) };
  };
  const network = (command: string) => calls.filter((call) => call.args[0] === command);
  const TOOLS_SETTINGS = { extraKnownMarketplaces: { tools: { source: { source: 'github', repo: 'contoso/tools' } } }, enabledPlugins: { 'lint@tools': true } };

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-plugins-')));
    workDir = path.join(root, 'work');
    workspace = path.join(root, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    repos = { [TOOLS]: path.join(root, 'tools'), [DEPLOY]: path.join(root, 'deploy'), [INHOUSE]: path.join(root, 'inhouse') };
    fs.cpSync(marketplaceTemplate, repos[TOOLS]!, { recursive: true });
    fs.cpSync(marketplaceTemplate, repos[INHOUSE]!, { recursive: true });
    fs.cpSync(deployTemplate, repos[DEPLOY]!, { recursive: true });
    calls = [];
    refusing = new Set();
    jobs = 0;
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it("gives the agent's SDK the folder of a plugin from a GitHub marketplace, with its skill, and none of its hooks, MCP servers, LSP servers or monitors", async () => {
    settings(TOOLS_SETTINGS);
    const head = await runGit(['rev-parse', 'HEAD'], { cwd: repos[TOOLS] });

    const given = await job();

    expect(given.record).toEqual({ loaded: [{ plugin: 'lint@tools', from: TOOLS, commit: head, path: 'plugins/lint', leftOut: ['hooks', 'MCP servers', 'LSP servers', 'monitors', 'allowed-tools', 'settings'] }], notLoaded: [] });
    const copy = path.join(given.folder, 'lint');
    expect(given.paths).toEqual([copy]);
    // Its skill and command, which cannot widen what the stage may do.
    // Line endings as the service's git writes them (CRLF on Windows).
    const text = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    expect(text(path.join(copy, 'skills', 'lint', 'SKILL.md'))).toBe('---\nname: lint\ndescription: Lints the repo\n---\nRun the linter.\n');
    expect(text(path.join(copy, 'commands', 'fix.md'))).toBe('---\ndescription: Fixes what the linter finds\n---\nFix it.\n');
    for (const program of ['hooks', '.mcp.json', '.lsp.json', 'monitors']) {
      expect(fs.existsSync(path.join(copy, program))).toBe(false);
    }
    expect(JSON.parse(fs.readFileSync(path.join(copy, '.claude-plugin', 'plugin.json'), 'utf8'))).toEqual({ name: 'lint', version: '1.0.0' });

    // The agent runner hands the copy to the SDK as a local plugin, with MCP discovery off, every hook off and MCP servers only the factory's.
    const seen: Options[] = [];
    const runner = new AgentRunner({
      jobs: { appendEvent: async (jobId, type, payload) => ({ id: 1, jobId, seq: 1, type, payload, createdAt: 0 }), recordInstructions: async () => ({ instructionsSha256: null, taskSha256: '' }) },
      credential: async () => ({ kind: 'api-key', value: 'sk-ant-api-test-848' }),
      logger: createLogger('silent'),
      query: ({ options }) => {
        seen.push(options!);
        return (async function* (): AsyncGenerator<SDKMessage> {})();
      },
      env: { PATH: '/usr/bin' },
      sandbox: { platform: 'linux', service: { dataDir: '/var/lib/sigil-factory', masterKeyFile: null, credentialsDirectory: null, workDir: '/var/lib/sigil-factory-work' } },
    });
    await runner.run(
      { jobId: 'job-1', stage: 'plan', cwd: '/var/lib/sigil-factory-work/workspaces/job-1', clone: '/var/lib/sigil-factory-work/repos/x.git', home: '/var/lib/sigil-factory-work/homes/job-1', allowedHosts: [], prompt: 'Plan it', plugins: { folder: '/var/lib/sigil-factory-work/plugins/job-1', paths: given.paths } },
      new AbortController().signal,
    );
    expect(seen[0]!.plugins).toEqual([{ type: 'local', path: copy, skipMcpDiscovery: true }]);
    expect(seen[0]).toMatchObject({ strictMcpConfig: true, settings: { disableAllHooks: true } });
  });

  it('reuses the cached marketplace for a second job at the same commit, and fetches again once its branch moved', async () => {
    settings(TOOLS_SETTINGS);
    const instance = fetcher();
    const first = await job(instance);
    expect(network('fetch')).toHaveLength(1);
    // The clone is packed when git thinks it worth it, as after any fetch.
    expect(network('gc').map((call) => call.args)).toEqual([['gc', '--auto', '--quiet']]);

    calls = [];
    const second = await job(instance);
    // Asked which commit the branch is at, and nothing fetched: the cache has its files.
    expect(network('ls-remote')).toHaveLength(1);
    expect(network('fetch')).toHaveLength(0);
    expect(second.record!.loaded[0]!.commit).toBe(first.record!.loaded[0]!.commit);
    // A new factory, after a restart, reads the same cache.
    calls = [];
    await job(fetcher());
    expect(network('fetch')).toHaveLength(0);

    write(repos[TOOLS]!, { 'plugins/lint/skills/lint/SKILL.md': '---\nname: lint\ndescription: Lints the repo\n---\nRun the linter, twice.\n' });
    const moved = await commitAll(repos[TOOLS]!, 'A better skill');
    calls = [];
    const third = await job(instance);
    expect(network('fetch')).toHaveLength(1);
    expect(third.record!.loaded[0]!.commit).toBe(moved);
    expect(fs.readFileSync(path.join(third.paths[0]!, 'skills', 'lint', 'SKILL.md'), 'utf8')).toContain('twice');
    // The earlier job's copy is its own, as it was.
    expect(fs.readFileSync(path.join(first.paths[0]!, 'skills', 'lint', 'SKILL.md'), 'utf8')).not.toContain('twice');
  });

  it("keeps the files of a marketplace's newest commits, and lets older ones go once no job has taken them for a while, with what a checkout left unfinished", async () => {
    settings(TOOLS_SETTINGS);
    const commits: string[] = [];
    const round = async (instance: PluginFetcher, at: number) => {
      commits.push((await job(instance)).record!.loaded[0]!.commit);
      write(repos[TOOLS]!, { 'NOTES.md': `round ${at}` });
      await commitAll(repos[TOOLS]!, `Round ${at}`);
    };
    const cacheOf = () => {
      const cache = fs.readdirSync(path.join(workDir, 'marketplaces'), { withFileTypes: true }).find((entry) => entry.isDirectory() && !entry.name.endsWith('.git'))!;
      return path.join(workDir, 'marketplaces', cache.name);
    };
    const now = fetcher();
    for (let at = 1; at <= 6; at += 1) {
      await round(now, at);
    }
    // Six commits, each taken in the last ten minutes: none goes, past the newest five or not.
    expect(fs.readdirSync(cacheOf()).sort()).toEqual([...commits].sort());

    // A checkout that a crash cut short left its folder and its index.
    fs.mkdirSync(path.join(cacheOf(), '.partial-crashed', 'skills'), { recursive: true });
    fs.writeFileSync(path.join(cacheOf(), '.index-crashed'), 'index');
    // An hour on, a seventh commit: of the six no job has taken since, the newest four stay beside it.
    await round(new PluginFetcher({ workDir, organizationUrl: () => ORGANIZATION, git, now: () => Date.now() + 3_600_000 }), 7);
    expect(fs.readdirSync(cacheOf()).sort()).toEqual(commits.slice(2).sort());
  });

  it('removes the clone and files of a marketplace no job has used for two weeks, and keeps them before that', async () => {
    settings(TOOLS_SETTINGS);
    await job();
    const cached = fs.readdirSync(path.join(workDir, 'marketplaces')).sort();
    expect(cached).toHaveLength(2);
    settings({ extraKnownMarketplaces: { deploy: { source: { source: 'github', repo: 'contoso/deploy' } } }, enabledPlugins: { 'x@deploy': true } });

    // A day on, it stays.
    await job(new PluginFetcher({ workDir, organizationUrl: () => ORGANIZATION, git, now: () => Date.now() + 86_400_000 }));
    expect(fs.readdirSync(path.join(workDir, 'marketplaces'))).toEqual(expect.arrayContaining(cached));
    // Fifteen days on, a job for another marketplace finds it unused, and it goes; the marketplace that job needs is there, fetched again.
    await job(new PluginFetcher({ workDir, organizationUrl: () => ORGANIZATION, git, now: () => Date.now() + 15 * 86_400_000 }));
    const left = fs.readdirSync(path.join(workDir, 'marketplaces'));
    expect(left.filter((name) => cached.includes(name))).toEqual([]);
    expect(left).toHaveLength(2);
  });

  it('takes the branch, tag or commit the settings name', async () => {
    const first = await runGit(['rev-parse', 'HEAD'], { cwd: repos[TOOLS] });
    await runGit([...IDENTITY, 'tag', '-a', 'v1', '-m', 'v1'], { cwd: repos[TOOLS] });
    write(repos[TOOLS]!, { 'NOTES.md': 'later' });
    const later = await commitAll(repos[TOOLS]!, 'Later');
    const at = (ref: Record<string, string>) => ({ extraKnownMarketplaces: { tools: { source: { source: 'github', repo: 'contoso/tools', ...ref } } }, enabledPlugins: { 'lint@tools': true } });

    settings(at({ ref: 'v1' }));
    expect((await job()).record!.loaded[0]!.commit).toBe(first);
    settings(at({ ref: 'main' }));
    expect((await job()).record!.loaded[0]!.commit).toBe(later);
    settings(at({ sha: first }));
    calls = [];
    expect((await job()).record!.loaded[0]!.commit).toBe(first);
    // A commit asks the remote nothing.
    expect(network('ls-remote')).toHaveLength(0);
    settings(at({ ref: 'release' }));
    expect((await job()).record).toEqual({ loaded: [], notLoaded: [{ plugin: 'lint@tools', code: 'clone-failed', reason: `${TOOLS} has no branch or tag "release"` }] });
  });

  it("clones a marketplace in the factory's own organization with its token, which is in no file, reason or command line, and sent nowhere else", async () => {
    settings({
      extraKnownMarketplaces: { inhouse: { source: { source: 'git', url: INHOUSE } }, tools: { source: { source: 'github', repo: 'contoso/tools' } } },
      enabledPlugins: { 'lint@inhouse': true, 'deploy@tools': true },
    });

    const given = await job();

    expect(given.record!.notLoaded).toEqual([]);
    expect(given.record!.loaded.map((each) => each.plugin)).toEqual(['lint@inhouse', 'deploy@tools']);
    // Two plugins named apart: the second lint of another marketplace would get a folder of its own.
    expect(given.paths.map((each) => path.basename(each))).toEqual(['lint', 'deploy']);
    const toOrganization = calls.filter((call) => call.args.includes(INHOUSE));
    const elsewhere = calls.filter((call) => call.args.includes(TOOLS) || call.args.includes(DEPLOY));
    expect(toOrganization.length).toBeGreaterThan(0);
    expect(toOrganization.every((call) => call.options?.env?.GIT_CONFIG_VALUE_1 === HEADER && call.options.env.GIT_CONFIG_KEY_1 === 'http.extraHeader')).toBe(true);
    expect(elsewhere.length).toBeGreaterThan(0);
    expect(elsewhere.every((call) => call.options?.env?.GIT_CONFIG_COUNT === '1' && call.options.env.GIT_CONFIG_KEY_0 === 'credential.helper' && !JSON.stringify(call.options.env).includes(HEADER))).toBe(true);
    expect(calls.every((call) => !call.args.join(' ').includes(HEADER))).toBe(true);
    // Nothing the factory keeps, in its cache or in the job's folder, holds the token: the clone's config included.
    const kept = [...allFiles(workDir), ...allFiles(workspace)];
    expect(kept.some((each) => each.file.endsWith('config'))).toBe(true);
    expect(kept.filter((each) => each.content.includes(HEADER) || each.content.includes('c2VjcmV0LXRva2VuLTg0OA'))).toEqual([]);
    expect(JSON.stringify(given.record)).not.toContain('c2VjcmV0');
  });

  it('runs the job without a plugin it cannot fetch, find or read, and says why for each, cloning a failing marketplace once', async () => {
    refusing.add(INHOUSE);
    settings({
      extraKnownMarketplaces: {
        tools: { source: { source: 'github', repo: 'contoso/tools' } },
        inhouse: { source: { source: 'git', url: INHOUSE } },
        mirror: { source: { source: 'git', url: 'git@github.com:contoso/tools.git' } },
        partner: { source: { source: 'git', url: 'https://dev.azure.com/fabrikam/Tools/_git/plugins' } },
        escape: { source: { source: 'github', repo: 'contoso/tools', path: '../..' } },
        intranet: { source: { source: 'git', url: 'https://10.0.0.5/tools.git' } },
      },
      enabledPlugins: { 'lint@tools': true, 'gone@tools': true, 'ghost@tools': true, 'lint@inhouse': true, 'deploy@inhouse': true, 'lint@mirror': true, 'lint@partner': true, 'lint@escape': true, 'lint@intranet': true },
    });

    const given = await job();

    expect(given.record!.loaded.map((each) => each.plugin)).toEqual(['lint@tools']);
    expect(given.record!.notLoaded).toEqual([
      { plugin: 'gone@tools', code: 'plugin-unreadable', reason: `its folder plugins/gone is not in ${TOOLS} at ${given.record!.loaded[0]!.commit.slice(0, 12)}` },
      { plugin: 'ghost@tools', code: 'not-in-marketplace', reason: 'the marketplace lists no plugin named "ghost"' },
      { plugin: 'lint@inhouse', code: 'clone-failed', reason: `${INHOUSE} could not be cloned: git ls-remote failed with exit code 128: fatal: unable to access '${INHOUSE}': The requested URL returned error: 403 (sent [redacted])` },
      { plugin: 'deploy@inhouse', code: 'clone-failed', reason: `${INHOUSE} could not be cloned: git ls-remote failed with exit code 128: fatal: unable to access '${INHOUSE}': The requested URL returned error: 403 (sent [redacted])` },
      { plugin: 'lint@mirror', code: 'source-not-allowed', reason: '"git@github.com:contoso/tools.git" is not an https address (SSH addresses are not fetched), so it was not fetched' },
      { plugin: 'lint@partner', code: 'source-not-allowed', reason: 'it is in an Azure DevOps organization other than the factory’s own, so it was not fetched' },
      { plugin: 'lint@escape', code: 'plugin-unreadable', reason: `the marketplace's folder "../.." is not a folder inside its repo` },
      { plugin: 'lint@intranet', code: 'source-not-allowed', reason: 'its host 10.0.0.5 is an IP address or a name of a local network, not a public host, so it was not fetched' },
    ]);
    expect(calls.filter((call) => call.args.includes(INHOUSE))).toHaveLength(1);
    expect(calls.some((call) => call.args.some((arg) => arg.includes('fabrikam') || arg.startsWith('git@') || arg.includes('10.0.0.5')))).toBe(false);
    expect(given.paths).toHaveLength(1);
    // Nothing from outside the marketplace's repo reached the job's folder.
    expect(fs.readdirSync(given.folder)).toEqual(['lint']);
  });

  it("does not let a marketplace outside the factory's organization have a repo of the organization cloned with its token", async () => {
    settings({ extraKnownMarketplaces: { tools: { source: { source: 'github', repo: 'contoso/tools' } } }, enabledPlugins: { 'inhouse@tools': true } });

    const given = await job();

    expect(given.record).toEqual({
      loaded: [],
      notLoaded: [{ plugin: 'inhouse@tools', code: 'source-not-allowed', reason: "it is in the factory's Azure DevOps organization and its marketplace is not, and only a marketplace there may name a repo there, so it was not fetched" }],
    });
    expect(calls.some((call) => call.args.includes(INHOUSE))).toBe(false);
    expect(calls.some((call) => JSON.stringify(call.options?.env ?? {}).includes(HEADER))).toBe(false);

    // The same plugin, named by a marketplace of the organization, is cloned with the token.
    calls = [];
    settings({ extraKnownMarketplaces: { inhouse: { source: { source: 'git', url: INHOUSE } } }, enabledPlugins: { 'inhouse@inhouse': true } });
    expect((await job()).record).toMatchObject({ loaded: [{ plugin: 'inhouse@inhouse', from: INHOUSE }], notLoaded: [] });
    expect(calls.filter((call) => call.args.includes(INHOUSE)).every((call) => call.options?.env?.GIT_CONFIG_VALUE_1 === HEADER)).toBe(true);
  });

  it('gives two jobs starting at once the same commit, fetched once', async () => {
    settings(TOOLS_SETTINGS);
    const instance = fetcher();

    const [one, two] = await Promise.all([job(instance), job(instance)]);

    expect(network('fetch')).toHaveLength(1);
    expect(one.record!.loaded[0]!.commit).toBe(two.record!.loaded[0]!.commit);
    expect(one.paths[0]).not.toBe(two.paths[0]);
    for (const each of [one, two]) {
      expect(fs.readFileSync(path.join(each.paths[0]!, 'skills', 'lint', 'SKILL.md'), 'utf8')).toContain('Run the linter.');
    }
  });

  // Windows makes no symbolic link without Developer Mode, so these two run on Linux and macOS only.
  it.skipIf(process.platform === 'win32')('refuses a plugin, or its manifest, that is a symbolic link in the cached files, whatever wrote them, and copies nothing it leads to', async () => {
    const outside = path.join(root, 'outside');
    write(outside, { '.claude-plugin/plugin.json': JSON.stringify({ name: 'lint' }), 'skills/x/SKILL.md': 'SECRET-848\n' });
    // Files in the cache, at a commit the settings pin, as a git that kept links would have written them.
    const commit = 'f'.repeat(40);
    const tree = path.join(marketplaceCachePath(workDir, TOOLS), commit);
    write(tree, {
      '.claude-plugin/marketplace.json': JSON.stringify({ name: 'tools', plugins: [{ name: 'lint', source: './plugins/lint' }, { name: 'docs', source: './plugins/docs' }, { name: 'deep', source: './plugins/deep/inner' }] }),
      'plugins/docs/skills/d/SKILL.md': 'docs\n',
    });
    fs.symlinkSync(outside, path.join(tree, 'plugins', 'lint'));
    fs.symlinkSync(path.join(outside, '.claude-plugin'), path.join(tree, 'plugins', 'docs', '.claude-plugin'));
    fs.symlinkSync(outside, path.join(tree, 'plugins', 'deep'));
    settings({ extraKnownMarketplaces: { tools: { source: { source: 'github', repo: 'contoso/tools', sha: commit } } }, enabledPlugins: { 'lint@tools': true, 'docs@tools': true, 'deep@tools': true } });

    const given = await job();

    expect(given.record).toEqual({
      loaded: [],
      notLoaded: [
        { plugin: 'lint@tools', code: 'plugin-unreadable', reason: 'plugins/lint is a symbolic link, which the factory does not follow' },
        { plugin: 'docs@tools', code: 'plugin-unreadable', reason: 'plugins/docs/.claude-plugin is a symbolic link, which the factory does not follow' },
        { plugin: 'deep@tools', code: 'plugin-unreadable', reason: 'plugins/deep is a symbolic link, which the factory does not follow' },
      ],
    });
    expect(calls).toEqual([]);
    expect(allFiles(given.folder).filter((each) => each.content.includes('SECRET-848'))).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('writes a link committed in a marketplace as a file, so a plugin that is one is not found', async () => {
    const outside = path.join(root, 'outside');
    write(outside, { '.claude-plugin/plugin.json': JSON.stringify({ name: 'lint' }), 'skills/x/SKILL.md': 'SECRET-848\n' });
    fs.rmSync(path.join(repos[TOOLS]!, 'plugins', 'lint'), { recursive: true });
    fs.symlinkSync(outside, path.join(repos[TOOLS]!, 'plugins', 'lint'));
    await commitAll(repos[TOOLS]!, 'The plugin is a link');
    settings(TOOLS_SETTINGS);

    const given = await job();

    expect(given.record!.notLoaded).toEqual([{ plugin: 'lint@tools', code: 'plugin-unreadable', reason: expect.stringContaining('its folder plugins/lint is not in') }]);
    expect(allFiles(given.folder).filter((each) => each.content.includes('SECRET-848'))).toEqual([]);
  });

  it("writes a commit's files with the Git LFS filter of the service's account off, and links as files", async () => {
    settings(TOOLS_SETTINGS);

    await job();

    // The two commands that write files: a repo's .gitattributes can name the account's filters, never define one.
    const writing = calls.filter((call) => call.args[0] === 'read-tree' || call.args[0] === 'checkout-index');
    expect(writing.map((call) => call.args[0])).toEqual(['read-tree', 'checkout-index']);
    for (const call of writing) {
      const env = call.options!.env!;
      const config = Object.fromEntries(Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, at) => [env[`GIT_CONFIG_KEY_${at}`], env[`GIT_CONFIG_VALUE_${at}`]]));
      expect(env.GIT_LFS_SKIP_SMUDGE).toBe('1');
      expect(config).toEqual({ 'core.symlinks': 'false', 'filter.lfs.smudge': '', 'filter.lfs.process': '', 'filter.lfs.required': 'false' });
    }
  });

  it('gives nothing, and records nothing, for a repo that declares no plugin; and says so for settings it cannot read', async () => {
    expect(await job()).toMatchObject({ record: null, paths: [] });
    settings({ enabledPlugins: { 'lint@tools': false } });
    expect(await job()).toMatchObject({ record: null, paths: [] });
    write(workspace, { '.claude/settings.json': '{ "enabledPlugins": ' });
    expect(await job()).toMatchObject({ record: { loaded: [], notLoaded: [], problem: "the repo's .claude/settings.json is not valid JSON, so no plugin was read from it" }, paths: [] });
    expect(calls).toEqual([]);
  });
});
