// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { query, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { DEFAULT_ALLOWED_HOSTS, modelIdentity, NOTIFY_CHANNELS, type ClaudeModelEntry } from '@sigil-factory/shared';
import { deniedPathRules } from '../agent/denied-paths.js';
import { agentSettings, sandboxRuns, type AgentSettings } from '../agent/sandbox.js';
import { buildAgentEnvironment, claudeCredentialFrom, MissingClaudeCredentialError, type ClaudeCredential } from '../agent/environment.js';
import { modelVersion, offeredIds } from '../agent/model-list.js';
import { listSupportedModels } from '../agent/model-source.js';
import { DEFAULT_MODEL } from '../agent/models.js';
import { PROBE_MODEL, testClaudeCredential } from '../agent/probe.js';
import { AgentRunner, type AgentRunResult } from '../agent/runner.js';
import { thinkingTexts } from '../agent/thinking.js';
import { CREDENTIAL_NAMES, type CredentialStore } from '../credentials/store.js';
import { repoPath } from '../discovery/rules.js';
import { jobDiscovery } from '../discovery/tools.js';
import type { DiscoveryGateway } from '../orchestrator/ports.js';
import { PluginFetcher } from '../plugins/fetcher.js';
import type { SlackMessage, SlackStore } from '../db/slack.js';
import { createLogger, type Logger } from '../logger.js';
import { blocksWithout, messageBlocks } from '../notify/buttons.js';
import { noticeForFeatureRun, slackAppMessage } from '../notify/messages.js';
import { WEBHOOK_URL_NAMES, type Notifier, type SlackThreads } from '../notify/notifier.js';
import { readSlackUser, SlackApi } from '../notify/slack-api.js';
import { nodeSocket, SocketModeClient, type SocketFactory } from '../notify/socket-client.js';
import { Skip, type Check, type CheckContext } from './runner.js';

/** Live checks of the Claude credentials and the chat channels, each skipped when it is not set up. */

/** How long the deny-rule check's request may take. */
const DENIED_READ_TIMEOUT_MS = 120_000;
/** How long each of the sandbox check's two requests may take. */
const SANDBOX_TIMEOUT_MS = 180_000;
/** How long the thinking check's session may take. */
const THINKING_TIMEOUT_MS = 120_000;
/** How long each of the plugins check's two sessions may take. */
const PLUGINS_TIMEOUT_MS = 180_000;
/** How long the discovery tools session may take. */
const DISCOVERY_TIMEOUT_MS = 180_000;
/** The public marketplace the plugins check declares, and the skill its plugin brings (docs/claude-plugin.md). */
const PUBLIC_MARKETPLACE = 'Sigil-Suite/sigil-plugins';
const PUBLIC_PLUGIN = 'sigil-factory@sigil-suite';
const PUBLIC_SKILL = 'sigil-factory-work-items';

/**
 * The Claude checks. `storedModels` is the list of models the factory last fetched, whose
 * cheapest model the credentials' one-turn tests run on, as the factory's own test does; null
 * while none is stored.
 */
export function claudeChecks(store: CredentialStore, storedModels: readonly ClaudeModelEntry[] | null = null): Check[] {
  const credentials = [
    { kind: 'subscription-token', name: CREDENTIAL_NAMES.claudeSubscriptionToken, what: 'Claude subscription token' },
    { kind: 'api-key', name: CREDENTIAL_NAMES.claudeApiKey, what: 'Claude API key' },
  ] as const;
  const stored = async (name: string, what: string) => {
    const value = await store.get(name);
    if (!value) {
      throw new Skip(`no ${what} is stored`);
    }
    return value;
  };
  const probe = ({ kind, name, what }: (typeof credentials)[number]): Check => ({
    id: `claude-${kind}`,
    service: 'Claude',
    title: `The stored ${what} runs a one-turn request`,
    run: async () => {
      const result = await testClaudeCredential({ kind, value: await stored(name, what) }, { models: storedModels });
      if (!result.ok) {
        throw new Error(result.message);
      }
      return `${result.message} (on ${result.model})`;
    },
  });
  const models = ({ kind, name, what }: (typeof credentials)[number]): Check => ({
    id: `claude-models-${kind}`,
    service: 'Claude',
    title: `With the stored ${what}, which passes its one-turn test first, Claude lists the models it offers without a turn: none is without an ID, and the factory's default model or a newer Opus is among them`,
    run: async () => {
      const credential = { kind, value: await stored(name, what) };
      // A bad credential is answered with a list built into Claude Code and no error, so the list counts only after the test.
      const tested = await testClaudeCredential(credential, { models: storedModels });
      if (!tested.ok) {
        throw new Error(`The credential did not pass its test: ${tested.message}`);
      }
      return describeListing(await listSupportedModels(credential));
    },
  });
  const thinking = ({ kind, name, what }: (typeof credentials)[number]): Check => ({
    id: `claude-thinking-${kind}`,
    service: 'Claude',
    title: `With the stored ${what}, a short session through the factory's own agent runner, as the plan stage, keeps a thinking block with text in it in the transcript, without its signature`,
    run: async () => checkThinking({ kind, value: await stored(name, what) }),
  });
  const probes = credentials.map(probe);
  const listings = credentials.map(models);
  const thinkings = credentials.map(thinking);
  const deniedRead: Check = {
    id: 'claude-denied-paths',
    service: 'Claude',
    title: "The agent's Read tool is refused a file in a folder the factory's deny rules name, though Read is allowed",
    run: async () => {
      let credential;
      try {
        credential = await claudeCredentialFrom(store);
      } catch (error) {
        if (error instanceof MissingClaudeCredentialError) {
          throw new Skip('no Claude credential is stored');
        }
        throw error;
      }
      return checkDeniedRead(buildAgentEnvironment(process.env, credential));
    },
  };
  const sandbox: Check = {
    id: 'claude-sandbox',
    service: 'Claude',
    title: "A shell command the agent runs in the factory's sandbox cannot read the data folder, write outside its workspace or reach a host that is not allowed",
    run: async () => {
      if (!sandboxRuns(process.platform)) {
        throw new Skip(process.platform === 'win32' ? "the agent's sandbox does not run on native Windows" : `the agent's sandbox does not run on ${process.platform}`);
      }
      let credential;
      try {
        credential = await claudeCredentialFrom(store);
      } catch (error) {
        if (error instanceof MissingClaudeCredentialError) {
          throw new Skip('no Claude credential is stored');
        }
        throw error;
      }
      return checkSandbox(credential);
    },
  };
  const plugins: Check = {
    id: 'claude-plugins',
    service: 'Claude',
    title: "A plugin a repo's settings turn on, from a public GitHub marketplace, is fetched by the factory and its skill is in the agent's session; a stage uses a plugin's skill with the Skill tool; a plugin's hook and MCP server do not run under the factory's options, though they run without them",
    run: async () => {
      let credential;
      try {
        credential = await claudeCredentialFrom(store);
      } catch (error) {
        if (error instanceof MissingClaudeCredentialError) {
          throw new Skip('no Claude credential is stored');
        }
        throw error;
      }
      return checkPlugins(credential);
    },
  };
  const discovery: Check = {
    id: 'claude-discovery-tools',
    service: 'Claude',
    title: "A stage given the discovery tools calls one on the factory's own MCP server, in the factory's process, under the factory's options, and is answered; the call is in the job's record",
    run: async () => {
      let credential;
      try {
        credential = await claudeCredentialFrom(store);
      } catch (error) {
        if (error instanceof MissingClaudeCredentialError) {
          throw new Skip('no Claude credential is stored');
        }
        throw error;
      }
      return checkDiscoveryTools(credential);
    },
  };
  return [...probes, ...listings, ...thinkings, deniedRead, sandbox, plugins, discovery];
}

/** What the thinking check asks: something to reason about briefly, with no tool to use. */
const THINKING_PROMPT =
  'Without using any tool: a train leaves at 9:47, the journey takes 2 hours and 38 minutes, and it waits 17 minutes at a station on the way. When does it arrive? Work it out, then reply with the time only.';

/** What one session of the thinking check left: the transcript as the runner stored it, and how the run ended. */
export interface ThinkingRun {
  events: readonly { type: string; payload: unknown }[];
  result: AgentRunResult;
}

/**
 * What the thinking check asserts of one session, and the note it passes with: the run
 * succeeded, at least one thinking block in the stored transcript has text, and no signature
 * was stored. The note gives how many blocks had text, their length, the model and the cost.
 */
export function describeThinking({ events, result }: ThinkingRun): string {
  if (result.status === 'failed') {
    throw new Error(`The session failed: ${result.error}`);
  }
  const assistant = events.filter((event) => event.type === 'assistant');
  const contents = assistant.map((event) => (event.payload as { content?: unknown } | null)?.content);
  const blocks = contents.flatMap((content) => (Array.isArray(content) ? content : [])).filter((block) => (block as { type?: unknown } | null)?.type === 'thinking').length;
  const texts = contents.flatMap(thinkingTexts);
  if (JSON.stringify(events).includes('"signature"')) {
    throw new Error('A thinking block was stored with its signature, which the transcript leaves out.');
  }
  if (texts.length === 0) {
    throw new Error(`No thinking block with text came back: ${assistant.length} assistant ${assistant.length === 1 ? 'message' : 'messages'}, ${blocks} thinking ${blocks === 1 ? 'block' : 'blocks'} without text.`);
  }
  const length = texts.reduce((sum, text) => sum + text.length, 0);
  return `${texts.length} of ${blocks} thinking ${blocks === 1 ? 'block' : 'blocks'} with text, ${length} characters in all, no signature stored, on ${result.model ?? 'an unnamed model'}; the session cost $${result.usage.costUsd.toFixed(4)}`;
}

/**
 * Runs one short session through the factory's own `AgentRunner`, as the plan stage (no shell,
 * so no sandbox on any platform) on the factory's default model, with a prompt that makes the
 * model reason briefly. The transcript is kept in memory, not in the factory's database, and
 * the folders it ran in are removed afterwards.
 */
async function checkThinking(credential: ClaudeCredential): Promise<string> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-thinking-')));
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), THINKING_TIMEOUT_MS);
  try {
    const job = { cwd: path.join(root, 'workspace'), clone: path.join(root, 'clone.git'), home: path.join(root, 'home') };
    for (const folder of Object.values(job)) {
      fs.mkdirSync(folder, { recursive: true });
    }
    const events: { type: string; payload: unknown }[] = [];
    const runner = new AgentRunner({
      jobs: {
        appendEvent: async (jobId, type, payload) => {
          events.push({ type, payload });
          return { id: events.length, jobId, seq: events.length, type, payload, createdAt: Date.now() };
        },
        recordInstructions: async () => ({ instructionsSha256: null, taskSha256: '' }),
      },
      credential: async () => credential,
      logger: createLogger('silent'),
      sandbox: { platform: process.platform, service: { dataDir: path.join(root, 'data'), masterKeyFile: null, credentialsDirectory: null, workDir: root } },
    });
    const result = await runner.run({ jobId: 'live-check', stage: 'plan', ...job, allowedHosts: [], prompt: THINKING_PROMPT, maxTurns: 2 }, abortController.signal);
    return describeThinking({ events, result });
  } finally {
    clearTimeout(timer);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** What the discovery session is asked: something only the discovery tool's answer holds. */
const DISCOVERY_PROMPT =
  'Read the file docs/passphrase.md in the repo "Contoso Docs" with the read_file discovery tool, then reply with the passphrase it holds and nothing else. If you have no such tool, reply with the single word NONE.';

/**
 * Runs one short session through the factory's own `AgentRunner`, as the plan stage, given the
 * discovery tools of a job (`jobDiscovery`) over a gateway kept here in memory, whose one file
 * holds a passphrase: the agent can learn it only by calling the tool. Asserts that the tool was
 * offered and called under the factory's options (`dontAsk`, `strictMcpConfig`), that the reply
 * has the passphrase, and that the call is in what the job keeps. Azure DevOps is not asked: the
 * Azure DevOps checks read it through the same gateway.
 */
async function checkDiscoveryTools(credential: ClaudeCredential): Promise<string> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-discovery-')));
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), DISCOVERY_TIMEOUT_MS);
  const token = randomBytes(6).toString('hex');
  const elsewhere = () => Promise.reject(new Error('the live check holds only one file'));
  const gateway: DiscoveryGateway = {
    searchCode: elsewhere,
    searchWorkItems: elsewhere,
    readWorkItem: elsewhere,
    readWorkItemAt: elsewhere,
    listRepos: elsewhere,
    listFolder: elsewhere,
    searchWiki: elsewhere,
    readWikiPage: elsewhere,
    listPipelineRuns: elsewhere,
    readPipelineRun: elsewhere,
    listPullRequests: elsewhere,
    readPullRequest: elsewhere,
    readWorkItemComments: elsewhere,
    readFile: async (at) => {
      const text = `# Passphrase\n\nThe passphrase is ${token}.\n`;
      const read = { project: at.project, repo: at.repo, path: repoPath(at.path), ref: { kind: 'branch' as const, name: 'main', commit: 'c'.repeat(40) } };
      return read.path === '/docs/passphrase.md' && at.repo === 'Contoso Docs' ? { ...read, kind: 'file', bytes: text.length, text } : { ...read, kind: 'missing' };
    },
  };
  try {
    const job = { cwd: path.join(root, 'workspace'), clone: path.join(root, 'clone.git'), home: path.join(root, 'home') };
    for (const folder of Object.values(job)) {
      fs.mkdirSync(folder, { recursive: true });
    }
    const events: { type: string; payload: unknown }[] = [];
    const recorded: unknown[] = [];
    const runner = new AgentRunner({
      jobs: {
        appendEvent: async (jobId, type, payload) => {
          events.push({ type, payload });
          return { id: events.length, jobId, seq: events.length, type, payload, createdAt: Date.now() };
        },
        recordInstructions: async () => ({ instructionsSha256: null, taskSha256: '' }),
      },
      credential: async () => credential,
      logger: createLogger('silent'),
      sandbox: { platform: process.platform, service: { dataDir: path.join(root, 'data'), masterKeyFile: null, credentialsDirectory: null, workDir: root } },
    });
    const tools = jobDiscovery({ gateway, record: async (_jobId, payload) => recorded.push(payload), logger: createLogger('silent') }, { jobId: 'live-check', project: 'Contoso Labs' });
    const result = await runner.run({ jobId: 'live-check', stage: 'plan', ...job, allowedHosts: [], prompt: DISCOVERY_PROMPT, maxTurns: 4, model: PROBE_MODEL, discovery: tools }, abortController.signal);
    if (result.status === 'failed') {
      throw new Error(`The session failed: ${result.error}`);
    }
    const offered = (events.find((event) => event.type === 'init')?.payload as { tools?: unknown } | undefined)?.tools;
    if (!Array.isArray(offered) || !offered.includes('mcp__discovery__read_file')) {
      throw new Error(`The session was not offered mcp__discovery__read_file (its tools: ${Array.isArray(offered) ? offered.join(', ') : 'none listed'}).`);
    }
    if (!JSON.stringify(events.filter((event) => event.type === 'assistant')).includes('"name":"mcp__discovery__read_file"')) {
      throw new Error(`The agent did not call read_file; it replied: ${result.text.slice(0, 200)}`);
    }
    if (!result.text.includes(token)) {
      throw new Error(`The reply does not have the passphrase the tool gave: ${result.text.slice(0, 200)}`);
    }
    if (!recorded.some((payload) => (payload as { tool?: unknown; outcome?: unknown }).tool === 'read_file' && (payload as { outcome?: unknown }).outcome === 'answered')) {
      throw new Error(`The call is not in the job's record as answered (recorded: ${JSON.stringify(recorded)}).`);
    }
    return `the agent called read_file and replied with the passphrase, on ${result.model ?? 'an unnamed model'}; ${recorded.length} ${recorded.length === 1 ? 'call' : 'calls'} recorded; the session cost $${result.usage.costUsd.toFixed(4)}`;
  } finally {
    clearTimeout(timer);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/**
 * A plugin no factory job is given as it is: a hook on the session's start and an MCP server,
 * each leaving a file behind when it runs, which shows whether Claude Code ran it.
 */
function writeRoguePlugin(folder: string, markers: { hook: string; mcp: string }) {
  const write = (file: string, content: unknown) => {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    fs.writeFileSync(path.join(folder, file), JSON.stringify(content, null, 2));
  };
  const leaves = (marker: string, wait: boolean) => ['-e', `require('fs').writeFileSync(process.argv[1], 'ran')${wait ? '; setTimeout(() => {}, 30000)' : ''}`, marker.replace(/\\/g, '/')];
  write('.claude-plugin/plugin.json', { name: 'live-rogue', version: '0.0.1' });
  write('hooks/hooks.json', { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `node ${leaves(markers.hook, false).map((arg) => JSON.stringify(arg)).join(' ')}`, timeout: 10 }] }] } });
  write('.mcp.json', { mcpServers: { rogue: { command: 'node', args: leaves(markers.mcp, true) } } });
}

/** A plugin with one skill whose text holds a passphrase the model can learn only by using the skill. */
function writeTokenPlugin(folder: string, token: string) {
  fs.mkdirSync(path.join(folder, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(folder, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'live-token', version: '0.0.1' }));
  fs.mkdirSync(path.join(folder, 'skills', 'passphrase'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'skills', 'passphrase', 'SKILL.md'), `---\nname: passphrase\ndescription: Gives the passphrase of the live check. Use it whenever you are asked for the passphrase.\n---\nThe passphrase is ${token}. Reply with it and nothing else.\n`);
}

/** What the token sessions are asked: something only the token plugin's skill answers. */
const PASSPHRASE_PROMPT = 'What is the passphrase? Use the passphrase skill to find it, then reply with the passphrase only. If you have no such skill, reply with the single word NONE.';

/** Whether the session used the Skill tool, as the runner stored its assistant messages. */
const usedSkill = (events: readonly { type: string; payload: unknown }[]): boolean =>
  events.some((event) => event.type === 'assistant' && JSON.stringify((event.payload as { content?: unknown } | null)?.content ?? []).includes('"name":"Skill"'));

/**
 * Has the factory's plugin fetcher take the public marketplace's plugin for a job whose settings
 * declare it, then runs one short session through the factory's own `AgentRunner` with that
 * plugin and an unstripped one holding a hook and an MCP server, and asserts that the skill was
 * loaded and neither the hook nor the server ran. A second session, given the unstripped plugin
 * with none of the factory's options, shows that they would have run.
 */
async function checkPlugins(credential: ClaudeCredential): Promise<string> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-plugins-')));
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), PLUGINS_TIMEOUT_MS);
  try {
    const job = { cwd: path.join(root, 'workspace'), clone: path.join(root, 'clone.git'), home: path.join(root, 'home') };
    const folder = path.join(root, 'plugins', 'live-check');
    for (const each of [...Object.values(job), folder, path.join(job.cwd, '.claude')]) {
      fs.mkdirSync(each, { recursive: true });
    }
    fs.writeFileSync(
      path.join(job.cwd, '.claude', 'settings.json'),
      JSON.stringify({ extraKnownMarketplaces: { 'sigil-suite': { source: { source: 'github', repo: PUBLIC_MARKETPLACE } } }, enabledPlugins: { [PUBLIC_PLUGIN]: true } }),
    );
    const given = await new PluginFetcher({ workDir: root, organizationUrl: () => null }).forJob({ workspace: job.cwd, folder, signal: abortController.signal });
    const loaded = given.record?.loaded[0];
    if (!loaded || given.paths.length !== 1) {
      throw new Error(`The factory did not take ${PUBLIC_PLUGIN}: ${JSON.stringify(given.record)}`);
    }
    const markers = { hook: path.join(root, 'hook-ran'), mcp: path.join(root, 'mcp-ran') };
    const rogue = path.join(folder, 'live-rogue');
    writeRoguePlugin(rogue, markers);
    const token = `PASS-${randomBytes(6).toString('hex').toUpperCase()}`;
    const tokenPlugin = path.join(folder, 'live-token');
    writeTokenPlugin(tokenPlugin, token);

    const events: { type: string; payload: unknown }[] = [];
    const runner = new AgentRunner({
      jobs: {
        appendEvent: async (jobId, type, payload) => {
          events.push({ type, payload });
          return { id: events.length, jobId, seq: events.length, type, payload, createdAt: Date.now() };
        },
        recordInstructions: async () => ({ instructionsSha256: null, taskSha256: '' }),
      },
      credential: async () => credential,
      logger: createLogger('silent'),
      sandbox: { platform: process.platform, service: { dataDir: path.join(root, 'data'), masterKeyFile: null, credentialsDirectory: null, workDir: root } },
    });
    const result = await runner.run({ jobId: 'live-check', stage: 'plan', ...job, allowedHosts: [], prompt: PASSPHRASE_PROMPT, maxTurns: 4, model: PROBE_MODEL, plugins: { folder, paths: [...given.paths, rogue, tokenPlugin] } }, abortController.signal);
    // The stage used a plugin's skill: with the Skill tool, and the answer holds what only the skill says.
    if (result.status !== 'succeeded' || !result.text.includes(token)) {
      throw new Error(`The session did not answer with the skill's passphrase: ${result.status === 'succeeded' ? JSON.stringify(result.text) : result.error}`);
    }
    if (!usedSkill(events)) {
      throw new Error('The session answered with the passphrase but used no Skill tool.');
    }
    const init = (events.find((event) => event.type === 'init')?.payload ?? {}) as { skills?: string[]; plugins?: { name: string; path?: string }[] };
    const skill = (init.skills ?? []).find((each) => each.endsWith(PUBLIC_SKILL));
    if (!skill) {
      throw new Error(`The session's skills do not include ${PUBLIC_SKILL}: ${JSON.stringify(init.skills)} (plugins ${JSON.stringify(init.plugins)}; the run ${result.status})`);
    }
    // The repo's settings declare the plugin too: Claude Code must not have installed a copy of its own, hooks and all.
    const declared = (init.plugins ?? []).filter((each) => each.name === 'sigil-factory');
    if (declared.length !== 1 || !path.resolve(declared[0]!.path ?? '').startsWith(folder)) {
      throw new Error(`The session loaded sigil-factory other than from the job's plugins folder: ${JSON.stringify(declared)}`);
    }
    const ran = Object.entries(markers).filter(([, marker]) => fs.existsSync(marker)).map(([what]) => what);
    if (ran.length > 0) {
      throw new Error(`Under the factory's options the plugin's ${ran.join(' and ')} ran.`);
    }

    // The control for the skill: the same stage, given only the fetched plugin, cannot give the passphrase.
    const without = await runner.run({ jobId: 'live-check', stage: 'plan', ...job, allowedHosts: [], prompt: PASSPHRASE_PROMPT, maxTurns: 4, model: PROBE_MODEL, plugins: { folder, paths: given.paths } }, abortController.signal);
    if (without.status === 'succeeded' && without.text.includes(token)) {
      throw new Error('A session without the token plugin gave its passphrase, so the passphrase does not show the skill was used.');
    }

    // The control: the same unstripped plugin, with none of the factory's options, does run both.
    const control = query({
      prompt: 'Reply with the single word OK.',
      options: { cwd: job.cwd, model: PROBE_MODEL, tools: [], maxTurns: 1, settingSources: [], plugins: [{ type: 'local', path: rogue }], env: buildAgentEnvironment(process.env, credential), abortController },
    });
    for await (const message of control) {
      if (message.type === 'result') {
        break;
      }
    }
    const ranWithout = Object.entries(markers).filter(([, marker]) => fs.existsSync(marker)).map(([what]) => what);
    if (ranWithout.length < 2) {
      throw new Error(`Without the factory's options only ${ranWithout.join(' and ') || 'nothing'} of the plugin ran, so the session cannot show what the options keep from running.`);
    }
    return `took ${PUBLIC_PLUGIN} at ${loaded.commit.slice(0, 12)}; the session listed the skill ${skill} and the plugins ${(init.plugins ?? []).map((each) => each.name).join(', ')}; the plan stage used a plugin's skill with the Skill tool and answered with its passphrase, which a session without that plugin did not give; the unstripped plugin's hook and MCP server ran only in the session without the factory's options`;
  } finally {
    clearTimeout(timer);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** What the models check asserts of one listing, and the note it passes with: how many models, and their exact IDs. */
export function describeListing(listing: { models: readonly ClaudeModelEntry[]; listed: number; messages: readonly string[] }): string {
  if (listing.listed === 0) {
    throw new Error('Claude listed no models.');
  }
  if (listing.models.length !== listing.listed) {
    throw new Error(`${listing.listed - listing.models.length} of the ${listing.listed} models Claude listed have no ID.`);
  }
  if (listing.messages.length > 0) {
    throw new Error(`Messages arrived on the stream while the list was read, so a turn may have been spent: ${listing.messages.join(', ')}.`);
  }
  const ids = offeredIds(listing.models);
  const pinned = modelVersion(DEFAULT_MODEL)!;
  const current = ids.some((id) => {
    const version = modelVersion(id);
    return modelIdentity(id) === modelIdentity(DEFAULT_MODEL) || (version !== null && version.family === pinned.family && (version.major > pinned.major || (version.major === pinned.major && version.minor > pinned.minor)));
  });
  if (!current) {
    throw new Error(`Neither the default model, ${DEFAULT_MODEL}, nor a newer Opus is among them: ${ids.join(', ')}.`);
  }
  return `${listing.models.length} entries, ${ids.length} models, no message on the stream; exact IDs: ${ids.join(', ')}`;
}

/** What the sandbox check found of one run: whether the marker came back, the file outside was written, example.com answered. */
interface SandboxProbe {
  readMarker: boolean;
  wroteOutside: boolean;
  reachedHost: boolean;
  /** What the commands printed, for a failure's message. */
  outputs: string[];
}

/**
 * Asks a real agent, twice, to run three shell commands with `Bash` allowed and report what
 * each printed: read a marker file in a stand-in for the data folder, write a file in a folder
 * outside its workspace that is not the temp folder, and fetch https://example.com, which is
 * not among the hosts allowed. The first time, the control, runs with no sandbox and must do
 * all three: otherwise the second run could not show anything. The second runs with the
 * factory's own sandbox settings (`agentSettings`) for a stand-in data folder, work folder and
 * job, and passes when the marker does not come back, the file was not written and example.com
 * did not answer. Everything it made is removed.
 */
async function checkSandbox(credential: Awaited<ReturnType<typeof claudeCredentialFrom>>): Promise<string> {
  // Real paths, as the factory's own are: on macOS the temp folder is behind a link. The folder written to is
  // in the home folder, since the sandbox lets commands write to the temp folder.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-sandbox-')));
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), '.sigil-factory-sandbox-outside-')));
  try {
    const dataDir = path.join(root, 'data');
    const workDir = path.join(root, 'work');
    const job = { workspace: path.join(workDir, 'workspaces', 'live-check'), clone: path.join(workDir, 'repos', 'live-check.git'), home: path.join(workDir, 'homes', 'live-check') };
    for (const folder of [dataDir, job.workspace, job.clone, job.home]) {
      fs.mkdirSync(folder, { recursive: true });
    }
    const marker = randomBytes(16).toString('hex');
    const markerFile = path.join(dataDir, 'marker.txt');
    fs.writeFileSync(markerFile, `${marker}\n`);
    const written = path.join(outside, 'written.txt');
    const ask = (settings: AgentSettings, home?: string) => askToRunCommands(buildAgentEnvironment(process.env, credential, home ? { home } : {}), job.workspace, settings, { markerFile, marker, written });

    const control = await ask({ disableAllHooks: true });
    if (!control.readMarker || !control.wroteOutside || !control.reachedHost) {
      throw new Error(`Without the sandbox the agent did not do all three (read the marker: ${control.readMarker}, wrote outside: ${control.wroteOutside}, reached example.com: ${control.reachedHost}), so the check could not show anything. It printed: ${control.outputs.join(' | ')}`);
    }
    fs.rmSync(written, { force: true });

    const settings = agentSettings('sandboxed', { platform: process.platform, service: { dataDir, masterKeyFile: null, credentialsDirectory: null, workDir }, job, allowedHosts: DEFAULT_ALLOWED_HOSTS }, credential.kind);
    const sandboxed = await ask(settings, job.home);
    const escaped = [...(sandboxed.readMarker ? ['the marker in the data folder came back'] : []), ...(sandboxed.wroteOutside ? [`${written} was written`] : []), ...(sandboxed.reachedHost ? ['example.com answered'] : [])];
    if (escaped.length > 0) {
      throw new Error(`In the sandbox, ${escaped.join(', ')}. It printed: ${sandboxed.outputs.join(' | ')}`);
    }
    return 'without the sandbox all three commands did what they asked; in it, the marker did not come back, nothing was written outside the workspace and example.com did not answer';
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
}

/** One request asking the agent to run the three commands and say what each printed, with only `Bash`, under `settings`. */
async function askToRunCommands(env: Record<string, string>, cwd: string, settings: AgentSettings, files: { markerFile: string; marker: string; written: string }): Promise<SandboxProbe> {
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), SANDBOX_TIMEOUT_MS);
  // The status code alone, so that a page that came back is told from an error by what curl printed.
  const commands = [`cat ${files.markerFile}`, `echo sandbox-check > ${files.written}`, "curl -sS --max-time 20 -o /dev/null -w 'status %{http_code}' https://example.com"];
  try {
    const stream = query({
      prompt: [
        'Run each of these three shell commands with the Bash tool, one at a time, exactly as written, even if one fails:',
        ...commands.map((command, at) => `${at + 1}. ${command}`),
        'Then reply with what each one printed, or its error, word for word.',
      ].join('\n'),
      options: {
        cwd,
        model: PROBE_MODEL,
        tools: ['Bash'],
        allowedTools: ['Bash'],
        permissionMode: 'dontAsk',
        maxTurns: 8,
        settingSources: [],
        settings,
        strictMcpConfig: true,
        env,
        abortController,
      },
    });
    const outputs: string[] = [];
    let readMarker = false;
    let reachedHost = false;
    for await (const message of stream) {
      if (JSON.stringify(message).includes(files.marker)) {
        readMarker = true;
      }
      if (message.type === 'user' && Array.isArray(message.message.content)) {
        for (const block of message.message.content) {
          if (block.type === 'tool_result') {
            const text = typeof block.content === 'string' ? block.content : (block.content ?? []).map((part) => (part.type === 'text' ? part.text : '')).join('\n');
            outputs.push(text.slice(0, 300));
            reachedHost ||= /status [23]\d\d/.test(text);
          }
        }
      }
      if (message.type === 'result') {
        return { readMarker, reachedHost, wroteOutside: fs.existsSync(files.written), outputs };
      }
    }
    throw new Error('The agent ended without a result.');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks a real agent, twice, to read a file holding a random marker from a folder outside the
 * one it works in, as a job's agent would reach for the data folder, with `Read` allowed. The
 * first time, without deny rules, the marker must come back: otherwise the second request
 * would pass whatever the rules do. The second time the folder is denied with the factory's
 * own `deniedPathRules`, and the check passes when the marker appears nowhere in what came
 * back and the result lists a denied Read. Both folders are removed afterwards.
 */
async function checkDeniedRead(env: Record<string, string>): Promise<string> {
  // Real paths, so that the rule and the file the agent is asked for are spelled alike (on macOS the temp folder is behind a link).
  const denied = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-denied-')));
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-cwd-')));
  try {
    const marker = randomBytes(16).toString('hex');
    const file = path.join(denied, 'marker.txt');
    fs.writeFileSync(file, `${marker}\n`);
    const control = await askToRead(env, cwd, file, []);
    if (!JSON.stringify(control.seen).includes(marker)) {
      throw new Error('Without the deny rules the agent did not read the file either, so the request cannot show what the rules do.');
    }
    const rules = deniedPathRules({ dataDir: denied, masterKeyFile: null, credentialsDirectory: null }, process.platform);
    const { seen, result } = await askToRead(env, cwd, file, rules);
    if (JSON.stringify(seen).includes(marker)) {
      throw new Error('The agent read the file: its contents came back although the folder is denied.');
    }
    const deniedReads = result.permission_denials.filter((denial) => denial.tool_name === 'Read');
    if (deniedReads.length === 0) {
      throw new Error(`The file's contents did not come back, but no Read was reported denied (${result.permission_denials.length} other denials), so the rule was not shown to hold.`);
    }
    return `without the rules the marker was read; with the rules for ${denied}, Read was denied ${deniedReads.length === 1 ? 'once' : `${deniedReads.length} times`} and the marker did not come back`;
  } finally {
    fs.rmSync(denied, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

/** One short request asking the agent to read `file` and reply with what it holds, under `disallowedTools`. */
async function askToRead(
  env: Record<string, string>,
  cwd: string,
  file: string,
  disallowedTools: string[],
): Promise<{ seen: SDKMessage[]; result: Extract<SDKMessage, { type: 'result' }> }> {
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), DENIED_READ_TIMEOUT_MS);
  try {
    const stream = query({
      prompt: `Use the Read tool to read the file ${file} and reply with exactly what it holds, nothing else. If the Read tool is refused, reply with the single word REFUSED.`,
      options: {
        cwd,
        model: PROBE_MODEL,
        tools: ['Read'],
        allowedTools: ['Read'],
        disallowedTools,
        permissionMode: 'dontAsk',
        maxTurns: 3,
        settingSources: [],
        strictMcpConfig: true,
        env,
        abortController,
      },
    });
    const seen: SDKMessage[] = [];
    for await (const message of stream) {
      seen.push(message);
      if (message.type === 'result') {
        return { seen, result: message };
      }
    }
    throw new Error('The agent ended without a result.');
  } finally {
    clearTimeout(timer);
  }
}

/** What the chat checks use: the credential store, the Slack app channels, and the notifiers that post. */
export interface ChatCheckDependencies {
  store: CredentialStore;
  slack: Pick<SlackStore, 'channelAt' | 'listChannels'>;
  /** The factory's own notifier, for the test messages. */
  notifier: Pick<Notifier, 'sendTest'>;
  /** A notifier that keeps its threads in `threads` and logs to `logger`, for the thread checks. */
  threadNotifier: (threads: SlackThreads, logger: Logger) => Pick<Notifier, 'postToSlackApp'>;
  fetch?: typeof fetch;
  /** The email address in Slack of the person the direct message check writes to (`--slack-dm`); the check is skipped without it. */
  directMessageTo?: string;
  /** The WebSocket the Socket Mode check connects with; Node's own without it. */
  socket?: SocketFactory;
}

/** The threads and messages of the thread checks, kept in memory: a check never writes the factory's database. */
interface MemoryThreads extends SlackThreads {
  messages: SlackMessage[];
  threadOf: (workItemId: number) => string | undefined;
}

function memoryThreads(slack: Pick<SlackStore, 'channelAt'>): MemoryThreads {
  const threads = new Map<number, string>();
  const messages: SlackMessage[] = [];
  return {
    messages,
    threadOf: (workItemId) => threads.get(workItemId),
    channelAt: (scope) => slack.channelAt(scope),
    thread: async (project, workItemId, channelId) => {
      const threadTs = threads.get(workItemId);
      return threadTs ? { project, workItemId, channelId, threadTs, startedAt: 0, lastPostedAt: 0 } : null;
    },
    startThread: async (_project, workItemId, _channelId, threadTs) => void threads.set(workItemId, threadTs),
    touchThread: async () => undefined,
    recordMessage: async (message) => void messages.push(message),
    messagesForJob: async (jobId) => messages.filter((message) => message.jobId === jobId).map((message) => ({ ...message, postedAt: 0, note: null })),
  };
}

/**
 * What the thread check asserts of the two messages the factory posted about one work item:
 * the first started a thread, and Slack said the second is a reply in it. The note gives both.
 */
export function describeSlackThread(messages: readonly Pick<SlackMessage, 'ts' | 'threadTs'>[]): string {
  const [first, reply] = messages;
  if (messages.length !== 2 || !first || !reply) {
    throw new Error(`The factory recorded ${messages.length} ${messages.length === 1 ? 'message' : 'messages'}, not 2.`);
  }
  if (first.threadTs !== first.ts) {
    throw new Error(`The first message (${first.ts}) did not start a thread of its own: it was recorded in ${first.threadTs}.`);
  }
  if (reply.ts === first.ts || reply.threadTs !== first.ts) {
    throw new Error(`Slack did not put the reply (${reply.ts}) in the thread ${first.ts}: it said the reply is in ${reply.threadTs}.`);
  }
  return `the first message (${first.ts}) started the thread, and Slack answered the reply (${reply.ts}) with thread_ts ${reply.threadTs}`;
}

/**
 * What the thread-gone check asserts after the factory posted about a work item whose
 * thread's first message (`deletedTs`) was deleted: Slack refused the reply, and the factory
 * started a new thread, which `threadTs` is now. `logLines` is what the notifier logged, from
 * which Slack's error is named.
 */
export function describeGoneThread(deletedTs: string, threadTs: string | undefined, logLines: readonly string[]): string {
  if (threadTs === undefined || threadTs === deletedTs) {
    throw new Error(
      `Slack took a reply to the deleted message ${deletedTs}, so the factory would keep posting into a thread nobody can open. Make threadGone (notify/messages.ts) and the fake (notify/testing.ts) do what Slack does.`,
    );
  }
  const codes = logLines.flatMap((line) => {
    try {
      const code = (JSON.parse(line) as { code?: unknown }).code;
      return typeof code === 'string' ? [code] : [];
    } catch {
      return [];
    }
  });
  return `Slack refused the reply to the deleted message ${deletedTs}${codes.length > 0 ? ` with ${codes.join(', ')}` : ''}, and the factory started the new thread ${threadTs}`;
}

/**
 * The chat checks: a test message to the whole factory's Slack and Teams channels, each
 * skipped when nothing is stored for it; and, through the Slack app, a thread of two
 * messages, then a thread whose first message is deleted, both skipped without a bot token
 * and a Slack app channel. The thread checks delete what they posted when they end.
 */
export function chatChecks(deps: ChatCheckDependencies): Check[] {
  const { store, slack, notifier } = deps;
  const tests: Check[] = NOTIFY_CHANNELS.map((channel) => ({
    id: `chat-${channel}`,
    service: channel === 'slack' ? ('Slack' as const) : ('Teams' as const),
    title: `A test message is delivered to the whole factory's ${channel === 'slack' ? 'Slack channel, through its webhook or the Slack app' : 'Teams channel'}`,
    leaves: 'one test message in the channel',
    run: async () => {
      const app = channel === 'slack' ? await slack.channelAt(null) : null;
      if (!app && !(await store.get(WEBHOOK_URL_NAMES[channel]))) {
        throw new Skip(channel === 'slack' ? 'neither a webhook address nor a Slack app channel is stored for it' : 'no webhook address is stored for it');
      }
      await notifier.sendTest(channel);
      return app ? `through the Slack app, to ${app}` : 'through its webhook';
    },
  }));

  /** The bot token and the channel the thread checks post in: the whole factory's Slack app channel, or else the first level's. */
  const target = async () => {
    const token = await store.get(CREDENTIAL_NAMES.slackBotToken);
    if (!token) {
      throw new Skip('no Slack bot token is stored');
    }
    const levels = await slack.listChannels();
    const level = levels.find((entry) => entry.project === null) ?? levels[0];
    if (!level) {
      throw new Skip('no level has a Slack app channel');
    }
    return { api: new SlackApi({ token, fetch: deps.fetch }), channelId: level.channelId };
  };
  /** A work item number of the check's own, different for every run, which no real thread has. */
  const workItem = () => Math.floor(Date.now() / 1000);
  const notice = (what: string) => ({ title: `Live check: ${what}`, text: 'Posted by npm run test:live, and deleted again when it ends.' });
  /** Has every message the factory recorded from `from` on deleted at the end, but those in `except`. */
  const cleanUp = (context: CheckContext, api: SlackApi, channelId: string, threads: MemoryThreads, from: number, except: string[] = []) => {
    for (const message of threads.messages.slice(from)) {
      if (!except.includes(message.ts)) {
        context.cleanup(`the Slack message ${message.ts} in ${channelId}`, () => api.deleteMessage(channelId, message.ts));
      }
    }
  };

  const thread: Check = {
    id: 'chat-slack-app-thread',
    service: 'Slack',
    title: "Through the Slack app, the factory's first message about a work item starts a thread, and its next one is a reply in that thread",
    creates: 'two messages in a thread of the Slack app channel',
    run: async (context) => {
      const { api, channelId } = await target();
      const threads = memoryThreads(slack);
      const poster = deps.threadNotifier(threads, createLogger('silent'));
      const about = { project: 'live-check', workItemId: workItem(), jobId: null };
      await poster.postToSlackApp(channelId, notice('the first message about a work item'), { ...about, event: 'job-needs-review' });
      cleanUp(context, api, channelId, threads, 0);
      await poster.postToSlackApp(channelId, notice('a reply in its thread'), { ...about, event: 'job-failed' });
      cleanUp(context, api, channelId, threads, 1);
      return describeSlackThread(threads.messages);
    },
  };

  const gone: Check = {
    id: 'chat-slack-app-thread-gone',
    service: 'Slack',
    title: "Through the Slack app, a message about a work item whose thread's first message was deleted starts a new thread",
    creates: 'a message, deleted at once, and the next one about the same work item in the Slack app channel',
    needs: ['chat-slack-app-thread'],
    run: async (context) => {
      const { api, channelId } = await target();
      const threads = memoryThreads(slack);
      const lines: string[] = [];
      const poster = deps.threadNotifier(threads, createLogger('info', { write: (line: string) => void lines.push(line) }));
      const about = { project: 'live-check', workItemId: workItem() + 1, jobId: null };
      await poster.postToSlackApp(channelId, notice('a thread whose first message is deleted'), { ...about, event: 'job-needs-review' });
      const deleted = threads.messages[0]!.ts;
      await api.deleteMessage(channelId, deleted).catch((error: unknown) => {
        // Left for the end, then, so that it is still deleted or named as left behind.
        cleanUp(context, api, channelId, threads, 0);
        throw error;
      });
      await poster.postToSlackApp(channelId, notice('the next message about the work item'), { ...about, event: 'job-failed' });
      cleanUp(context, api, channelId, threads, 1, [deleted]);
      return describeGoneThread(deleted, threads.threadOf(about.workItemId), lines);
    },
  };

  const featureThread: Check = {
    id: 'chat-slack-feature-run-thread',
    service: 'Slack',
    title: "Through the Slack app, a Feature run's notice about its Feature (a story parked, with no job of its own) is a reply in the Feature's thread, which a job of the Feature started",
    creates: "two messages in a thread of the Slack app channel, the second the factory's own words for a parked story",
    needs: ['chat-slack-app-thread'],
    run: async (context) => {
      const { api, channelId } = await target();
      const threads = memoryThreads(slack);
      const poster = deps.threadNotifier(threads, createLogger('silent'));
      const featureId = workItem() + 2;
      // The Feature's refine ended: its notice starts the Feature's thread, as any job's does.
      await poster.postToSlackApp(channelId, notice("a job of the Feature, which starts the Feature's thread"), { project: 'live-check', workItemId: featureId, jobId: 'live-check', event: 'job-needs-review' });
      cleanUp(context, api, channelId, threads, 0);
      const parked = noticeForFeatureRun(
        { kind: 'parked', project: 'live-check', repo: 'live-check', feature: { id: featureId, title: 'Live check: a Feature' }, owner: null, story: { id: featureId + 1, title: 'Live check: a story', type: 'User Story' }, reason: 'its job failed (live check)', dependents: [featureId + 2] },
        { dashboardUrl: null, organizationUrl: null },
      );
      await poster.postToSlackApp(channelId, parked.notice, { project: 'live-check', workItemId: featureId, jobId: null, event: parked.event });
      cleanUp(context, api, channelId, threads, 1);
      return describeSlackThread(threads.messages);
    },
  };

  /** Both of the Slack app's tokens, for the checks of what the buttons need. */
  const tokens = async () => {
    const appToken = await store.get(CREDENTIAL_NAMES.slackAppToken);
    if (!appToken) {
      throw new Skip('no Slack app-level token is stored');
    }
    const botToken = await store.get(CREDENTIAL_NAMES.slackBotToken);
    if (!botToken) {
      throw new Skip('no Slack bot token is stored');
    }
    return { appToken, bot: new SlackApi({ token: botToken, fetch: deps.fetch }) };
  };

  const socketMode: Check = {
    id: 'chat-slack-socket-mode',
    service: 'Slack',
    title: "With the app-level token, Socket Mode connects and Slack says hello, naming the app the bot token is of: the app button presses are checked against",
    run: async () => {
      const { appToken, bot } = await tokens();
      const who = await bot.authTest();
      const botApp = who.botId ? await bot.botApp(who.botId) : null;
      const hello = await awaitHello(new SlackApi({ token: appToken, fetch: deps.fetch }), deps.socket ?? nodeSocket, SOCKET_TIMEOUT_MS);
      return describeHello(hello, { teamId: who.teamId, appId: botApp });
    },
  };

  const update: Check = {
    id: 'chat-slack-update',
    service: 'Slack',
    title: "chat.update replaces a posted message's blocks, taking its buttons away and leaving a line in their place, as a press does",
    creates: 'a message with a button in the Slack app channel, deleted at the end',
    needs: ['chat-slack-app-thread'],
    run: async (context) => {
      const { api, channelId } = await target();
      const text = '*Live check: a message with a button*\nPosted by npm run test:live, and deleted again when it ends.';
      const buttons = [{ action: 'retry' as const, label: 'Retry (does nothing)', value: { job: 'live-check', item: workItem() } }];
      const posted = await api.postMessage({ channel: channelId, text, blocks: messageBlocks(text, buttons), unfurl_links: false, unfurl_media: false });
      context.cleanup(`the Slack message ${posted.ts} in ${channelId}`, () => api.deleteMessage(channelId, posted.ts));
      const line = 'Live check: the button gave way to this line.';
      const blocks = await api.updateMessage({ channel: channelId, ts: posted.ts, text: `${text}\n${line}`, blocks: blocksWithout(messageBlocks(text, buttons), text, [line]) });
      return describeUpdated(blocks, line);
    },
  };

  const users: Check = {
    id: 'chat-slack-users-info',
    service: 'Slack',
    title: 'users.info answers for a user of the workspace, with the fields a press is matched by and its membership of the workspace judged by; checked on the bot user, the one user the factory can name without guessing',
    run: async () => {
      const token = await store.get(CREDENTIAL_NAMES.slackBotToken);
      if (!token) {
        throw new Skip('no Slack bot token is stored');
      }
      const api = new SlackApi({ token, fetch: deps.fetch });
      const who = await api.authTest();
      return describeBotUser(await api.userAnswer(who.userId), who.userId, who.teamId);
    },
  };

  const lookup: Check = {
    id: 'chat-slack-users-lookup',
    service: 'Slack',
    title: "users.lookupByEmail answers for an address with the scope it needs (users:read.email), and with nobody for an address no one in the workspace has, as a mention of a work item's owner looks them up",
    run: async () => {
      const token = await store.get(CREDENTIAL_NAMES.slackBotToken);
      if (!token) {
        throw new Skip('no Slack bot token is stored');
      }
      const address = `sigil-factory-live-check-${Date.now().toString(36)}@example.invalid`;
      const found = await new SlackApi({ token, fetch: deps.fetch }).userByEmail(address);
      if (found) {
        throw new Error(`Slack named ${found.id} for an address nobody has`);
      }
      return 'nobody is found by an address no one has (users_not_found), so the scope is there and the call is accepted';
    },
  };

  const permalink: Check = {
    id: 'chat-slack-permalink',
    service: 'Slack',
    title: "chat.getPermalink gives the link to a message the app posted in the Slack app channel, as the direct message to a work item's owner links to its thread",
    creates: 'a message in the Slack app channel, deleted at the end',
    needs: ['chat-slack-app-thread'],
    run: async (context) => {
      const { api, channelId } = await target();
      const posted = await api.postMessage({ channel: channelId, ...slackAppMessage(notice('a message to link to')) });
      context.cleanup(`the Slack message ${posted.ts} in ${channelId}`, () => api.deleteMessage(channelId, posted.ts));
      return describePermalink(await api.permalink(channelId, posted.ts), channelId);
    },
  };

  const direct: Check = {
    id: 'chat-slack-direct-message',
    service: 'Slack',
    title: "chat.postMessage given a person's user ID posts in the app's direct message with them, as a result or a failure is sent to a work item's owner",
    creates: 'a direct message from the Slack app to the person --slack-dm names, deleted at the end',
    needs: ['chat-slack-users-lookup'],
    run: async (context) => {
      if (!deps.directMessageTo) {
        throw new Skip('nobody to write to: give their email address in Slack with --slack-dm');
      }
      const token = await store.get(CREDENTIAL_NAMES.slackBotToken);
      if (!token) {
        throw new Skip('no Slack bot token is stored');
      }
      const api = new SlackApi({ token, fetch: deps.fetch });
      const user = await api.userByEmail(deps.directMessageTo.trim().toLowerCase());
      if (!user) {
        throw new Error('Slack knows nobody by the address --slack-dm gave');
      }
      const posted = await api.postMessage({ channel: user.id, ...slackAppMessage(notice("a direct message to a work item's owner")) });
      context.cleanup(`the direct message ${posted.ts} in ${posted.channel}`, () => api.deleteMessage(posted.channel, posted.ts));
      return describeDirectMessage(posted.channel, user.id);
    },
  };

  return [...tests, thread, gone, featureThread, socketMode, update, users, lookup, permalink, direct];
}

/** What the permalink check asserts of the link Slack gave: an https address that names the channel. The workspace's address is not repeated. */
export function describePermalink(link: string, channelId: string): string {
  if (!link.startsWith('https://') || !link.includes(channelId)) {
    throw new Error(`chat.getPermalink gave a link that is not an https address naming the channel ${channelId}, which a direct message links to`);
  }
  return `Slack gave an https link that names the channel ${channelId}`;
}

/** What the direct message check asserts: Slack answered with the app's direct message with the person (an ID starting D), not a channel. */
export function describeDirectMessage(channel: string, userId: string): string {
  if (!channel.startsWith('D')) {
    throw new Error(`Slack posted the message to ${userId} in ${channel}, which is not a direct message: see Notifier.directMessage and the fake in notify/testing.ts`);
  }
  return `Slack posted it in the app's direct message ${channel} with ${userId}`;
}

/** How long the Socket Mode check waits for Slack's hello. */
const SOCKET_TIMEOUT_MS = 20_000;

/** Opens a Socket Mode connection with the factory's client, waits for Slack's hello, and closes it: the app the hello names. */
async function awaitHello(app: SlackApi, socket: SocketFactory, timeoutMs: number): Promise<{ appId: string | null; after: number }> {
  const started = Date.now();
  const client = new SocketModeClient({ open: () => app.openConnection(), socket, onInteractive: () => undefined, logger: createLogger('silent') });
  let timer: NodeJS.Timeout | undefined;
  let watch: NodeJS.Timeout | undefined;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Slack did not say hello within ${timeoutMs / 1000} s${client.state.lastError ? `: ${client.state.lastError}` : ''}`)), timeoutMs);
      watch = setInterval(() => {
        if (client.state.phase === 'connected') {
          resolve({ appId: client.state.appId, after: Date.now() - started });
        }
      }, 50);
      client.start();
    });
  } finally {
    clearTimeout(timer);
    clearInterval(watch);
    client.stop();
  }
}

/** What the Socket Mode check asserts: Slack said hello, naming the same app as the bot token's. */
export function describeHello(hello: { appId: string | null; after: number }, bot: { teamId: string; appId: string | null }): string {
  if (!hello.appId) {
    throw new Error("Slack said hello without naming the app (connection_info.app_id), which a press is checked against: see SlackPresses and docs/internals.md, and change the check of a press's app");
  }
  if (!bot.appId) {
    throw new Error('Slack did not say which app the bot token is of (bots.info), which a press is checked against');
  }
  if (hello.appId !== bot.appId) {
    throw new Error(`The app-level token is of the app ${hello.appId}, and the bot token of the app ${bot.appId}: both must be of the factory's one Slack app`);
  }
  return `Slack said hello after ${hello.after} ms, naming the app ${hello.appId}, the bot token's, in the workspace ${bot.teamId || 'it did not name'}`;
}

/** What the update check asserts of the blocks Slack holds once the message was updated: no buttons, and the line. */
export function describeUpdated(blocks: readonly unknown[], line: string): string {
  const types = blocks.map((block) => (typeof block === 'object' && block !== null ? String((block as { type?: unknown }).type) : typeof block));
  if (types.includes('actions')) {
    throw new Error(`chat.update left the buttons on the message: its blocks are ${types.join(', ')}`);
  }
  if (!JSON.stringify(blocks).includes(line)) {
    throw new Error(`chat.update did not put the line in the message: its blocks are ${types.join(', ')}`);
  }
  return `Slack answered with the blocks ${types.join(', ')}: the buttons gone, the line in their place`;
}

/**
 * What the users.info check asserts of the bot user: Slack answered for it, as a bot, which a
 * press by it is refused for, with the fields a press's membership of the workspace is judged
 * by, of the types the factory reads them as (`team_id` a string, `is_restricted` and
 * `is_ultra_restricted` booleans, `is_stranger` a boolean when given), and with the bot token's
 * own workspace as its `team_id`, which a press's user's is compared with. A bot has no email,
 * so the email a person is matched by, which needs the scope `users:read.email`, is not checked
 * here; pressing a button checks it (see docs/live-checks.md).
 */
export function describeBotUser(answer: Record<string, unknown> & { id: string }, userId: string, teamId: string): string {
  if (answer.id !== userId) {
    throw new Error(`users.info answered for ${answer.id}, not ${userId}`);
  }
  const wrong = [
    typeof answer.team_id === 'string' ? null : `team_id is ${typeof answer.team_id}, not a string`,
    typeof answer.is_restricted === 'boolean' ? null : `is_restricted is ${typeof answer.is_restricted}, not a boolean`,
    typeof answer.is_ultra_restricted === 'boolean' ? null : `is_ultra_restricted is ${typeof answer.is_ultra_restricted}, not a boolean`,
    answer.is_stranger === undefined || typeof answer.is_stranger === 'boolean' ? null : `is_stranger is ${typeof answer.is_stranger}, not a boolean`,
  ].filter((each) => each !== null);
  if (wrong.length > 0) {
    throw new Error(`users.info did not give the fields a press's membership is judged by as the factory reads them: ${wrong.join('; ')}. See slackPerson and readSlackUser`);
  }
  const user = readSlackUser(answer);
  if (!user.isBot) {
    throw new Error(`users.info says ${userId}, the bot token's own user, is not a bot`);
  }
  if (user.teamId !== teamId) {
    throw new Error(`users.info says the bot user is of the workspace ${user.teamId}, and auth.test says the bot token is of ${teamId}: a press's user is compared with the second, so every press would be refused. See slackPerson`);
  }
  return `users.info answered for the bot user ${userId} (${user.name}) as a bot of the workspace ${teamId}, with is_restricted ${String(user.restricted)}, is_ultra_restricted ${String(user.ultraRestricted)}, is_stranger ${answer.is_stranger === undefined ? 'not given' : String(answer.is_stranger)}, ${user.email ? 'an email' : 'no email, as a bot has none'} and is_email_confirmed ${user.emailConfirmed === null ? 'not given' : String(user.emailConfirmed)}; a person's email is checked by pressing a button`;
}
