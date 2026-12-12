// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createSdkMcpServer, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../logger.js';
import { AgentRunner, type AgentRunnerDependencies, type AgentRunRequest, type QueryFunction } from './runner.js';

// The SDK's message types carry many fields the runner never reads; tests supply only those it does.
const message = (value: Record<string, unknown>) => value as unknown as SDKMessage;
const init = message({ type: 'system', subtype: 'init', session_id: 'session-1', model: 'claude-opus-5-5', tools: ['Read'], permissionMode: 'dontAsk', claude_code_version: '2.1.330' });
const usage = { input_tokens: 1200, output_tokens: 340, cache_read_input_tokens: 9000, cache_creation_input_tokens: 500 };
const atTurnLimit = (turns: number) =>
  message({ type: 'result', subtype: 'error_max_turns', session_id: 'session-1', is_error: true, num_turns: turns, total_cost_usd: 1.5, usage, errors: [] });
/** What the SDK throws once Claude Code exits on an error result, as 0.3.330 words it. */
const thrownAtLimit = (turns: number) => new Error(`Claude Code returned an error result: Reached maximum number of turns (${turns})`);

const SERVICE = { dataDir: '/var/lib/sigil-factory', masterKeyFile: null, credentialsDirectory: null, workDir: '/var/lib/sigil-factory-work' };

/** The job's events as the runner records them, kept in memory. */
function fakeJobs(): AgentRunnerDependencies['jobs'] & { events: { type: string; payload: unknown }[] } {
  const events: { type: string; payload: unknown }[] = [];
  return {
    events,
    appendEvent: async (_jobId, type, payload) => {
      events.push({ type, payload });
      return { id: events.length, jobId: 'job-1', seq: events.length, type, payload, createdAt: 0 };
    },
    recordInstructions: async () => ({ instructionsSha256: null, taskSha256: 'task-sha' }),
  };
}

/** A runner whose agent yields `messages`, then throws `thrown` if given. */
function runnerOf(messages: SDKMessage[], thrown?: Error) {
  const jobs = fakeJobs();
  const query: QueryFunction = () =>
    (async function* () {
      for (const each of messages) {
        yield each;
      }
      if (thrown) {
        throw thrown;
      }
    })();
  const runner = new AgentRunner({ jobs, credential: async () => ({ kind: 'api-key', value: 'sk-ant-api-test' }), logger: createLogger('silent'), query, env: {}, sandbox: { platform: 'linux', service: SERVICE } });
  return { runner, jobs };
}

const request = (overrides: Partial<AgentRunRequest> = {}): AgentRunRequest => ({
  jobId: 'job-1',
  stage: 'plan',
  cwd: '/var/lib/sigil-factory-work/workspaces/job-1',
  clone: '/var/lib/sigil-factory-work/repos/clone.git',
  home: '/var/lib/sigil-factory-work/homes/job-1',
  allowedHosts: [],
  prompt: 'Plan work item 42',
  ...overrides,
});

describe('AgentRunner at its turn limit (bug 728)', () => {
  it('keeps the turn limit the result reported when the SDK throws after it', async () => {
    const { runner, jobs } = runnerOf([init, atTurnLimit(61)], thrownAtLimit(60));

    const result = await runner.run(request(), new AbortController().signal);

    expect(result).toMatchObject({ status: 'failed', reason: 'error_max_turns', usage: { numTurns: 61, costUsd: 1.5 } });
    const error = result.status === 'failed' ? result.error : '';
    expect(error).toContain('The agent reached its turn limit before finishing: it took 61 turns, and the plan stage allows 60.');
    // It names the setting that raises the limit, and the other way out.
    expect(error).toContain('To allow more, raise "Turn limit for Plan" (`turn-limit-plan`) under Turn limits in Settings, for the repo, its project or the factory.');
    expect(error).toContain('split the work item into smaller ones');
    expect(error).not.toContain('stopped unexpectedly');
    // The result is the record of why; no error event is added after it.
    expect(jobs.events.map((event) => event.type)).toEqual(['init', 'result']);
  });

  it("names the request's own limit when it has one", async () => {
    const { runner } = runnerOf([init, atTurnLimit(12)], thrownAtLimit(12));

    const result = await runner.run(request({ stage: 'implement', maxTurns: 12 }), new AbortController().signal);

    expect(result.status === 'failed' && result.error).toContain('it took 12 turns, and the implement stage allows 12.');
    expect(result.status === 'failed' && result.error).toContain('raise "Turn limit for Implement" (`turn-limit-implement`)');
  });

  it('reads a turn limit the SDK reported only by throwing, against the built-in limit of a request with none', async () => {
    const { runner, jobs } = runnerOf([init], thrownAtLimit(30));

    const result = await runner.run(request({ stage: 'release-notes' }), new AbortController().signal);

    expect(result).toMatchObject({ status: 'failed', reason: 'error_max_turns' });
    expect(result.status === 'failed' && result.error).toContain('it took 30 turns, and the release-notes stage allows 40.');
    expect(result.status === 'failed' && result.error).toContain('raise "Turn limit for Release notes" (`turn-limit-release-notes`)');
    expect(jobs.events.at(-1)).toMatchObject({ type: 'error' });
  });

  it('still says a run stopped unexpectedly when nothing said why', async () => {
    const { runner } = runnerOf([init], new Error('Claude Code process exited with code 1'));

    expect(await runner.run(request(), new AbortController().signal)).toMatchObject({ status: 'failed', error: 'The agent stopped unexpectedly: Claude Code process exited with code 1' });
  });

  it('says a cancelled run was cancelled, even after an error result', async () => {
    const controller = new AbortController();
    const jobs = fakeJobs();
    const query: QueryFunction = () =>
      (async function* () {
        yield init;
        yield atTurnLimit(61);
        controller.abort();
        throw thrownAtLimit(60);
      })();
    const runner = new AgentRunner({ jobs, credential: async () => ({ kind: 'api-key', value: 'sk-ant-api-test' }), logger: createLogger('silent'), query, env: {}, sandbox: { platform: 'linux', service: SERVICE } });

    expect(await runner.run(request(), controller.signal)).toMatchObject({ status: 'failed', reason: 'cancelled', error: 'The job was cancelled' });
  });
});

describe('AgentRunner and the discovery tools (story 897)', () => {
  const optionsOf = async (overrides: Partial<AgentRunRequest>) => {
    const seen: Options[] = [];
    const query: QueryFunction = ({ options }) => {
      seen.push(options!);
      return (async function* () {
        yield init;
      })();
    };
    await new AgentRunner({ jobs: fakeJobs(), credential: async () => ({ kind: 'api-key', value: 'sk-ant-api-test' }), logger: createLogger('silent'), query, env: {}, sandbox: { platform: 'linux', service: SERVICE } }).run(request(overrides), new AbortController().signal);
    return seen[0]!;
  };

  it("gives a job its discovery server as its one MCP server, and lets it call the server's tools beside the stage's own", async () => {
    const server = createSdkMcpServer({ name: 'discovery', tools: [] });

    const options = await optionsOf({ stage: 'review', discovery: { server, allowedTools: ['mcp__discovery__read_file', 'mcp__discovery__list_repos'] } });
    const without = await optionsOf({ stage: 'review' });

    expect(options.mcpServers).toEqual({ discovery: server });
    expect(options.strictMcpConfig).toBe(true);
    expect(options.allowedTools).toEqual([...(without.allowedTools ?? []), 'mcp__discovery__read_file', 'mcp__discovery__list_repos']);
    // Its tools are added to what the stage may call, not to the stage's set of built-in tools.
    expect(options.tools).toEqual(without.tools);
    expect(without.mcpServers).toBeUndefined();
  });
});

describe("AgentRunner and the repo's plugins (story 848)", () => {
  const PLUGINS = '/var/lib/sigil-factory-work/plugins/job-1';
  const optionsOf = async (overrides: Partial<AgentRunRequest>, messages: SDKMessage[] = [init]) => {
    const seen: Options[] = [];
    const jobs = fakeJobs();
    const query: QueryFunction = ({ options }) => {
      seen.push(options!);
      return (async function* () {
        yield* messages;
      })();
    };
    await new AgentRunner({ jobs, credential: async () => ({ kind: 'api-key', value: 'sk-ant-api-test' }), logger: createLogger('silent'), query, env: {}, sandbox: { platform: 'linux', service: SERVICE } }).run(request(overrides), new AbortController().signal);
    return { options: seen[0]!, jobs };
  };

  it("loads the factory's copy of each plugin, looks for no MCP server in it, and keeps every hook and other MCP server off", async () => {
    const { options } = await optionsOf({ stage: 'implement', plugins: { folder: PLUGINS, paths: [`${PLUGINS}/lint`, `${PLUGINS}/deploy`] } });

    expect(options.plugins).toEqual([
      { type: 'local', path: `${PLUGINS}/lint`, skipMcpDiscovery: true },
      { type: 'local', path: `${PLUGINS}/deploy`, skipMcpDiscovery: true },
    ]);
    expect(options.strictMcpConfig).toBe(true);
    expect(options.mcpServers).toBeUndefined();
    expect(options.settings).toMatchObject({ disableAllHooks: true });
  });

  it("lets the agent's file tools and its sandboxed commands read the plugins folder, never change it", async () => {
    const { options } = await optionsOf({ stage: 'implement', plugins: { folder: PLUGINS, paths: [`${PLUGINS}/lint`] } });

    expect(options.disallowedTools).toEqual(expect.arrayContaining([`Edit(/${PLUGINS})`, `Edit(/${PLUGINS}/**)`]));
    expect(options.disallowedTools).not.toEqual(expect.arrayContaining([expect.stringMatching(/^Read\(.*plugins/)]));
    const filesystem = (options.settings as { sandbox?: { filesystem?: { allowRead?: string[]; denyWrite?: string[] } } }).sandbox!.filesystem!;
    expect(filesystem.allowRead).toContain(PLUGINS);
    expect(filesystem.denyWrite).toContain(PLUGINS);
  });

  it('gives no plugin option to a job its repo gives none', async () => {
    expect((await optionsOf({})).options.plugins).toBeUndefined();
    expect((await optionsOf({ plugins: { folder: PLUGINS, paths: [] } })).options.plugins).toBeUndefined();
  });

  it('records the plugins and skills Claude Code loaded, and any plugin it could not, with the start of the transcript', async () => {
    const loaded = message({
      type: 'system',
      subtype: 'init',
      session_id: 'session-1',
      model: 'claude-opus-5-5',
      tools: ['Read'],
      permissionMode: 'dontAsk',
      claude_code_version: '2.1.330',
      skills: ['lint:lint', 'review'],
      plugins: [{ name: 'lint', path: `${PLUGINS}/lint`, version: '1.0.0' }, { name: 'deploy', path: `${PLUGINS}/deploy` }],
      plugin_errors: [{ plugin: 'inline[2]', type: 'manifest-validation-error', message: 'bad manifest', path: `${PLUGINS}/broken` }],
    });

    const { jobs } = await optionsOf({ plugins: { folder: PLUGINS, paths: [`${PLUGINS}/lint`] } }, [loaded]);

    expect(jobs.events[0]).toEqual({
      type: 'init',
      payload: {
        sessionId: 'session-1',
        model: 'claude-opus-5-5',
        tools: ['Read'],
        permissionMode: 'dontAsk',
        claudeCodeVersion: '2.1.330',
        plugins: [{ name: 'lint', path: `${PLUGINS}/lint`, version: '1.0.0' }, { name: 'deploy', path: `${PLUGINS}/deploy` }],
        skills: ['lint:lint', 'review'],
        pluginErrors: [{ plugin: 'inline[2]', type: 'manifest-validation-error', message: 'bad manifest' }],
      },
    });
    // A Claude Code that lists none says so as empty lists, and no errors.
    expect((await optionsOf({}, [init])).jobs.events[0]!.payload).toEqual(expect.objectContaining({ plugins: [], skills: [] }));
    expect((await optionsOf({}, [init])).jobs.events[0]!.payload).not.toHaveProperty('pluginErrors');
  });
});
