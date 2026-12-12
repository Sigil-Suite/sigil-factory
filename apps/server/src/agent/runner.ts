// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { query, type McpSdkServerConfigWithInstance, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { turnLimitSetting, type Stage } from '@sigil-factory/shared';
import type { JobRepository } from '../db/jobs.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import type { Usage } from '../orchestrator/ports.js';
import { keepStderrTail, lowersPriority, withStderrTail, type PriorityTools } from '../workspace/priority.js';
import { lowPriorityClaudeProcess } from './claude-process.js';
import { holdoutPathRules, protectedPathRules, readOnlyFolderRules, referenceFolderRules } from './denied-paths.js';
import { buildAgentEnvironment, type ClaudeCredential, type JobVariables } from './environment.js';
import { DEFAULT_MODEL } from './models.js';
import { STAGE_POLICIES } from './policy.js';
import { agentSettings, refusedHosts, sandboxFailureMessage, type AgentSettings, sandboxPlan, sandboxRefusedCommand, sandboxStartFailure, type SandboxPlan, type ServiceFolders } from './sandbox.js';
import { shellTimeEnvironment, shellTimeLimits } from './shell-time.js';
import { AGENT_THINKING, transcriptContent } from './thinking.js';

export { DEFAULT_MODEL };

export interface AgentRunRequest {
  jobId: string;
  stage: Stage;
  /** The job's workspace. The agent starts here and reads the repo's own `CLAUDE.md`. */
  cwd: string;
  /** The repo's bare clone, of which the workspace is a worktree: the agent's sandbox lets its commands read it. */
  clone: string;
  /** The job's own home folder: the agent's `HOME` where its sandbox runs, and the one other folder its commands may write. */
  home: string;
  /**
   * The job's reference folder, the files fetched for it from Azure DevOps: the agent's file
   * tools may read it and are denied changing it (`referenceFolderRules`), and its sandboxed
   * commands may read it and not write it (`sandboxRules`). None for a job with no workspace.
   */
  reference?: string;
  /**
   * The plugins the job's repo turns on, as the factory copied them (`plugins/fetcher.ts`): the
   * job's plugins folder, which the agent's file tools and sandboxed commands may read and not
   * change, and the folder of each plugin in it, which Claude Code loads. None without it.
   */
  plugins?: { folder: string; paths: readonly string[] };
  /** The hosts the agent's sandboxed commands may reach (the job's `allowedHosts`). */
  allowedHosts: readonly string[];
  /**
   * The job's protected paths (`protectedPaths`), patterns from the root of the repo: the
   * agent's file tools are denied writing them (`protectedPathRules`), and its sandboxed
   * commands as far as the sandbox can name them (`protectedWriteDenies`). None without it.
   */
  protectedPaths?: readonly string[];
  /**
   * Every repo's holdout folder (`JobSettings.holdoutFolders`): the agent's file tools are
   * denied reading and editing them (`holdoutPathRules`), and its sandboxed commands reading
   * them (`sandboxRules`), for every stage. None without it.
   */
  holdoutFolders?: readonly string[];
  /** The paths of the repo's warm cache the job reads where they are (`JobCache.reads`): readable, never writable, in its sandbox. None without it. */
  cacheReads?: readonly string[];
  /**
   * The factory's setting for a machine with no sandbox (`allowUnsandboxedAgents`): with it,
   * a stage that runs any command it chooses runs there unconfined; without it, it is refused.
   */
  allowUnsandboxed?: boolean;
  /** The task for this stage. */
  prompt: string;
  /** Stage instructions added after Claude Code's own system prompt. */
  instructions?: string;
  model?: string;
  /** The job's turn limit (`turnLimitOf` its settings); without it, the stage's built-in default. */
  maxTurns?: number;
  /** Stops the run when its estimated cost passes this many US dollars. */
  maxCostUsd?: number;
  /**
   * The most one of the agent's shell commands may run, in minutes (`agentCommandMinutes`), for
   * a stage that runs any command it chooses (`shellTimeLimits`). Without it, Claude Code's own
   * limits apply.
   */
  commandMinutes?: number;
  /** The repo's environment variables for its jobs and the job's places (`withJobVariables`), given to Claude Code and so to the commands it runs. */
  environment?: JobVariables;
  /**
   * The job's discovery tools (`discovery/tools.ts`, story 897): the factory's own MCP server, run
   * in its process, and the permission rules that let the agent call its tools. The only MCP
   * server the agent has: `strictMcpConfig` keeps every other out. None without discovery.
   */
  discovery?: { server: McpSdkServerConfigWithInstance; allowedTools: readonly string[] };
}

export type AgentRunResult = {
  sessionId?: string;
  model?: string;
  usage: Usage;
  durationMs: number;
  /**
   * The hosts the sandbox refused the agent's commands, as it said in their results
   * (`refusedHosts`), each once, in the order refused. Left out when it refused none.
   */
  refusedHosts?: string[];
} & (
  | { status: 'succeeded'; text: string }
  | {
      status: 'failed';
      error: string;
      /**
       * Why it failed, when known: the SDK's result subtype (`error_max_turns`,
       * `error_max_budget_usd`, ...) or API error kind (`rate_limit`, `overloaded`,
       * `authentication_failed`, ...). The orchestrator uses it to decide on a retry.
       */
      reason?: string;
    }
);

/** The part of the Agent SDK the runner uses; tests substitute a scripted stream. */
export type QueryFunction = (params: { prompt: string; options?: Options }) => AsyncIterable<SDKMessage>;

export interface AgentRunnerDependencies {
  /** Where the transcript goes, and what the agent is told, which is stored with the job as the run starts. */
  jobs: Pick<JobRepository, 'appendEvent' | 'recordInstructions'>;
  /** Called at the start of every run, so a replaced credential is used straight away. */
  credential: () => Promise<ClaudeCredential>;
  logger: Logger;
  query?: QueryFunction;
  /** The service's own environment; only an allowlist of it reaches the agent. */
  env?: Record<string, string | undefined>;
  /**
   * Permission rules that deny the agent's file tools the data folder and the master key
   * (`deniedPathRules`), given to every stage as `disallowedTools`. None without it.
   */
  deniedPaths?: string[];
  /**
   * What the agent's sandbox needs from the service: the platform it runs on, which decides
   * whether there is a sandbox at all, and the service's folders, which it keeps from the
   * agent's commands (`agent/sandbox.ts`).
   */
  sandbox: { platform: NodeJS.Platform; service: ServiceFolders };
  /**
   * What the machine has to start the agent's Claude Code process at a job's priority with
   * (`jobPriorityTools`), so the agent and every command it runs start there (`priority.ts`).
   * Without it, or where it lowers nothing, the SDK starts the process itself.
   */
  priority?: PriorityTools;
  now?: () => number;
}

const NO_USAGE: Usage = { costUsd: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, numTurns: 0 };
const REDACTED = '[redacted]';

/**
 * Runs one Claude agent for one job: in the job's workspace, with the stage's tool
 * limits, with no one to answer permission prompts, and with an environment that holds
 * the Claude credential and nothing else of the service's. Every message, tool call and
 * tool result is stored as a job event for the transcript, and so is the summary of the
 * agent's thinking, which every stage asks for (`AGENT_THINKING`).
 */
export class AgentRunner {
  private readonly query: QueryFunction;
  private readonly env: Record<string, string | undefined>;
  private readonly deniedPaths: string[];
  private readonly now: () => number;

  constructor(private readonly deps: AgentRunnerDependencies) {
    this.query = deps.query ?? query;
    this.env = deps.env ?? process.env;
    this.deniedPaths = deps.deniedPaths ?? [];
    this.now = deps.now ?? Date.now;
  }

  async run(request: AgentRunRequest, signal: AbortSignal): Promise<AgentRunResult> {
    const startedAt = this.now();
    const log = this.deps.logger.child({ jobId: request.jobId, stage: request.stage });
    const result: { sessionId?: string; model?: string; usage: Usage } = { usage: { ...NO_USAGE } };
    const refused: string[] = [];
    const finish = (outcome: { status: 'succeeded'; text: string } | { status: 'failed'; error: string; reason?: string }) => ({
      ...result,
      durationMs: this.now() - startedAt,
      ...(refused.length > 0 ? { refusedHosts: [...refused] } : {}),
      ...outcome,
    });

    let credential: ClaudeCredential;
    try {
      credential = await this.deps.credential();
    } catch (error) {
      return finish({ status: 'failed', error: messageOf(error), reason: 'missing_credential' });
    }
    const record = (type: string, payload: unknown) =>
      this.deps.jobs.appendEvent(request.jobId, type, redact(payload, credential.value));

    const policy = STAGE_POLICIES[request.stage];
    const { platform, service } = this.deps.sandbox;
    const plan = sandboxPlan(request.stage, platform, request.allowUnsandboxed ?? false);
    if (plan === 'refused') {
      // The stage runner refuses such a job before it prepares anything; this holds if it is ever asked anyway.
      return finish({ status: 'failed', error: `The ${request.stage} stage was not started: it runs any shell command it chooses, and there is no sandbox for it on ${platform}.`, reason: 'sandbox_unavailable' });
    }
    const protectedPaths = request.protectedPaths ?? [];
    const holdoutFolders = request.holdoutFolders ?? [];
    let settings: AgentSettings;
    let protectedRules: string[];
    let holdoutRules: string[];
    let referenceRules: string[];
    try {
      settings = agentSettings(plan, { platform, service, job: { workspace: request.cwd, clone: request.clone, home: request.home, ...(request.reference ? { reference: request.reference } : {}), ...(request.plugins ? { plugins: request.plugins.folder } : {}) }, allowedHosts: request.allowedHosts, protectedPaths, holdoutFolders, cacheReads: request.cacheReads ?? [] }, credential.kind);
      // How long a shell command may run, set in the layer above the repo's own settings, so the repo cannot change it.
      if (request.commandMinutes !== undefined) {
        settings = { ...settings, env: { ...settings.env, ...shellTimeEnvironment(shellTimeLimits(request.stage, request.commandMinutes)) } };
      }
    } catch (error) {
      return finish({ status: 'failed', error: messageOf(error), reason: 'sandbox_unavailable' });
    }
    try {
      protectedRules = protectedPathRules(request.cwd, protectedPaths, platform);
    } catch (error) {
      return finish({ status: 'failed', error: messageOf(error), reason: 'protected_paths' });
    }
    try {
      holdoutRules = holdoutPathRules(holdoutFolders, platform);
    } catch (error) {
      return finish({ status: 'failed', error: messageOf(error), reason: 'holdout_unusable' });
    }
    try {
      referenceRules = [
        ...(request.reference ? referenceFolderRules(request.reference, platform) : []),
        ...(request.plugins ? readOnlyFolderRules(request.plugins.folder, platform, "The job's plugins folder") : []),
      ];
    } catch (error) {
      // The folder is the factory's own, under the work folder, whose path the sandbox has already accepted.
      return finish({ status: 'failed', error: messageOf(error), reason: 'sandbox_unavailable' });
    }
    // Exactly what the agent is told, kept with the job for its record, before it is told anything.
    await this.deps.jobs.recordInstructions(request.jobId, { instructions: request.instructions ?? null, task: request.prompt });
    await recordSandbox(record, plan, request.allowedHosts);
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) {
      abort();
    }

    let outcome: { status: 'succeeded'; text: string } | { status: 'failed'; error: string; reason?: string } | null = null;
    let apiErrorKind: string | undefined;
    /** Set when Claude Code refused a command because the sandbox it requires stopped working; the run is stopped then. */
    let sandboxRefusal: string | null = null;
    // The agent's Bash calls, by ID: only their results are read for what the sandbox said.
    const commandCalls = new Set<string>();
    // Claude Code's error output: logged as it comes, and the end of it kept, for an exit the SDK reports without it.
    let stderrTail = '';
    const onStderr = (data: string) => {
      stderrTail = keepStderrTail(stderrTail, data);
      log.debug({ stderr: redact(data, credential.value) }, 'agent stderr');
    };
    const lowPriority = this.deps.priority && lowersPriority(this.deps.priority) ? this.deps.priority : null;
    const maxTurns = request.maxTurns ?? turnLimitSetting(request.stage).default;
    try {
      const stream = this.query({
        prompt: request.prompt,
        options: {
          cwd: request.cwd,
          model: request.model ?? DEFAULT_MODEL,
          tools: policy.tools,
          allowedTools: request.discovery ? [...policy.allowedTools, ...request.discovery.allowedTools] : policy.allowedTools,
          // A deny rule wins over every allow rule, the target repo's .claude/settings.json included.
          // The job's protected paths are added to the service's: neither may be written by the file tools.
          // Nor may any holdout folder be read or written, whatever the stage.
          disallowedTools: [...this.deniedPaths, ...protectedRules, ...holdoutRules, ...referenceRules],
          // Nobody is there to approve anything: what the policy does not allow is denied.
          permissionMode: 'dontAsk',
          // The "flag" layer, above the target repo's .claude/settings.json: no hooks, and the sandbox where it runs.
          settings,
          maxTurns,
          maxBudgetUsd: request.maxCostUsd,
          systemPrompt: { type: 'preset', preset: 'claude_code', append: request.instructions },
          // A readable summary in each thinking block, kept in the transcript as why the agent did what it did.
          thinking: AGENT_THINKING,
          // Load the target repo's CLAUDE.md, but not the settings of whoever runs the service.
          settingSources: ['project'],
          // Ignore MCP servers declared by the target repo, and by any plugin.
          strictMcpConfig: true,
          // The factory's own read-only server, with the discovery tools, is the one MCP server a job may be given.
          ...(request.discovery ? { mcpServers: { [request.discovery.server.name]: request.discovery.server } } : {}),
          // The plugins the repo turns on, as the factory fetched them: no hooks, MCP servers, LSP servers or monitors are in the copies,
          // and Claude Code is told not to look for MCP servers in them either.
          ...(request.plugins && request.plugins.paths.length > 0 ? { plugins: request.plugins.paths.map((path) => ({ type: 'local' as const, path, skipMcpDiscovery: true })) } : {}),
          env: buildAgentEnvironment(this.env, credential, { ...(plan === 'sandboxed' ? { home: request.home } : {}), ...(request.environment ? { job: request.environment } : {}) }),
          abortController,
          stderr: onStderr,
          // At a job's priority, started by the factory: the SDK then hands it nothing of the process's error output.
          ...(lowPriority ? { spawnClaudeCodeProcess: lowPriorityClaudeProcess(lowPriority, onStderr) } : {}),
        },
      });

      for await (const message of stream) {
        switch (message.type) {
          case 'system':
            if (message.subtype === 'init') {
              result.sessionId = message.session_id;
              result.model = message.model;
              await record('init', {
                sessionId: message.session_id,
                model: message.model,
                tools: message.tools,
                permissionMode: message.permissionMode,
                claudeCodeVersion: message.claude_code_version,
                // What Claude Code loaded: the plugins and skills the session has, and any plugin that did not load.
                plugins: message.plugins?.map((plugin) => ({ name: plugin.name, path: plugin.path, ...(plugin.version ? { version: plugin.version } : {}) })) ?? [],
                skills: message.skills ?? [],
                ...(message.plugin_errors && message.plugin_errors.length > 0 ? { pluginErrors: message.plugin_errors.map((error) => ({ plugin: error.plugin, type: error.type, message: error.message })) } : {}),
              });
            }
            break;
          case 'assistant':
            apiErrorKind = message.error ?? apiErrorKind;
            for (const id of commandCallIds(message.message.content)) {
              commandCalls.add(id);
            }
            await record('assistant', {
              // Thinking blocks keep their summary, not their signature (`transcriptContent`).
              content: transcriptContent(message.message.content),
              parentToolUseId: message.parent_tool_use_id,
              error: message.error,
            });
            break;
          case 'user':
            // Tool results come back as user messages.
            await record('user', { content: message.message.content, parentToolUseId: message.parent_tool_use_id });
            sandboxRefusal ??= plan === 'sandboxed' ? refusedBySandbox(message.message.content, commandCalls) : null;
            if (sandboxRefusal) {
              abortController.abort();
            }
            if (plan === 'sandboxed') {
              // A host the sandbox refused a command is named in the stage's result, with the setting that lets it through.
              const fresh = [...new Set(commandResultTexts(message.message.content, commandCalls).flatMap((text) => refusedHosts(text)))].filter((host) => !refused.includes(host));
              if (fresh.length > 0) {
                refused.push(...fresh);
                log.warn({ hosts: fresh }, "the sandbox refused the agent's commands these hosts");
              }
            }
            break;
          case 'result': {
            result.sessionId = message.session_id;
            result.usage = {
              costUsd: message.total_cost_usd,
              inputTokens: message.usage.input_tokens,
              outputTokens: message.usage.output_tokens,
              cacheReadTokens: message.usage.cache_read_input_tokens,
              cacheWriteTokens: message.usage.cache_creation_input_tokens,
              numTurns: message.num_turns,
            };
            const failure = message.subtype === 'success' ? null : describeFailure(message.subtype, message.errors, { stage: request.stage, used: message.num_turns, limit: maxTurns });
            const sandboxFailure = message.subtype === 'success' ? null : sandboxStartFailure({ startupFailureReason: message.startup_failure_reason, errors: message.errors });
            await record('result', {
              subtype: message.subtype,
              isError: message.is_error,
              usage: result.usage,
              text: message.subtype === 'success' ? message.result : undefined,
              errors: message.subtype === 'success' ? undefined : message.errors,
            });
            if (message.subtype === 'success' && !message.is_error) {
              outcome = { status: 'succeeded', text: message.result };
            } else if (message.subtype === 'success') {
              // The run ended on an API error; its text is the error message.
              outcome = { status: 'failed', error: message.result, reason: apiErrorKind };
            } else if (sandboxFailure && plan === 'sandboxed') {
              outcome = { status: 'failed', error: sandboxFailureMessage(sandboxFailure, platform), reason: 'sandbox_unavailable' };
            } else {
              outcome = { status: 'failed', error: failure!, reason: message.subtype };
            }
            break;
          }
          default:
            // Progress, status and partial messages are not part of the transcript.
            break;
        }
      }
    } catch (error) {
      if (sandboxRefusal && !signal.aborted) {
        const text = sandboxFailureMessage(sandboxRefusal, platform);
        await record('error', { message: text }).catch(() => undefined);
        log.warn({ reason: sandboxRefusal }, "the agent's sandbox stopped working; the run was stopped");
        return finish({ status: 'failed', error: redact(text, credential.value), reason: 'sandbox_unavailable' });
      }
      // After an error result the SDK throws too, when Claude Code exits on it ("Claude Code returned an error result: …"):
      // the result has already said why the run failed, as at its turn limit, and that is what the job says (bug 728).
      if (!signal.aborted && outcome?.status === 'failed') {
        log.debug({ err: error }, 'Claude Code ended with an error after its error result; the result says why');
        return finish(outcome);
      }
      // A turn limit the SDK reported only by throwing is still a turn limit.
      const limitSaid = signal.aborted ? null : turnLimitIn(messageOf(error));
      if (limitSaid !== null) {
        const text = describeFailure('error_max_turns', [], { stage: request.stage, used: result.usage.numTurns || limitSaid, limit: maxTurns });
        await record('error', { message: text }).catch(() => undefined);
        log.warn({ err: error, reason: 'error_max_turns' }, 'the agent reached its turn limit');
        return finish({ status: 'failed', error: text, reason: 'error_max_turns' });
      }
      const reason = signal.aborted ? 'cancelled' : apiErrorKind;
      const text = signal.aborted
        ? 'The job was cancelled'
        : reason === 'authentication_failed'
          ? `Claude did not accept the stored credential. Store a new one with the admin command, then retry. (${messageOf(error)})`
          : `The agent stopped unexpectedly: ${lowPriority ? withStderrTail(messageOf(error), stderrTail) : messageOf(error)}`;
      await record('error', { message: text }).catch(() => undefined);
      log.warn({ err: error, reason }, 'agent run ended with an error');
      return finish({ status: 'failed', error: redact(text, credential.value), reason });
    } finally {
      signal.removeEventListener('abort', abort);
    }

    if (sandboxRefusal) {
      return finish({ status: 'failed', error: sandboxFailureMessage(sandboxRefusal, platform), reason: 'sandbox_unavailable' });
    }
    return finish(outcome ?? { status: 'failed', error: 'The agent ended without reporting a result', reason: apiErrorKind });
  }
}

/**
 * Records on the job how its agent's commands ran, as the `sandbox` event the transcript
 * shows: in the sandbox, with the hosts they may reach, or without one because the factory's
 * setting accepts that. A stage that needs no sandbox records nothing. A stage that runs
 * unconfined is one that changes code, so the repo's setup and verification commands, which
 * the factory runs for it, ran unconfined too (`commandsPlan`).
 */
async function recordSandbox(record: (type: string, payload: unknown) => Promise<unknown>, plan: SandboxPlan, allowedHosts: readonly string[]): Promise<void> {
  if (plan === 'sandboxed') {
    await record('sandbox', { sandboxed: true, allowedHosts: [...allowedHosts] });
  } else if (plan === 'unsandboxed') {
    await record('sandbox', {
      sandboxed: false,
      commandsSandboxed: false,
      reason: "no sandbox runs on this machine, and the factory is set to run these stages without one (allow-unsandboxed-agents); the repo's setup and verification commands run without one too",
    });
  }
}

/** The IDs of the agent's Bash calls in an assistant message's content: the only tools whose results are a command's output. */
function commandCallIds(content: unknown): string[] {
  if (!Array.isArray(content)) {
    return [];
  }
  return (content as { type?: unknown; name?: unknown; id?: unknown }[]).filter((block) => block?.type === 'tool_use' && block.name === 'Bash' && typeof block.id === 'string').map((block) => block.id as string);
}

/**
 * The text of each tool result in a user message's content that answers one of `calls`, in
 * order. Only a command's output is read for what the sandbox said: another tool's result, such
 * as a discovery tool's answer, holds other people's text, which could say anything.
 */
function commandResultTexts(content: unknown, calls: ReadonlySet<string>): string[] {
  if (!Array.isArray(content)) {
    return [];
  }
  return (content as { type?: unknown; content?: unknown; tool_use_id?: unknown }[])
    .filter((block) => block?.type === 'tool_result' && typeof block.tool_use_id === 'string' && calls.has(block.tool_use_id))
    .map((block) =>
      typeof block.content === 'string' ? block.content : Array.isArray(block.content) ? (block.content as { text?: unknown }[]).map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n') : '',
    );
}

/** The reason in the first command's result Claude Code refused because the sandbox it requires stopped working, or null. */
function refusedBySandbox(content: unknown, calls: ReadonlySet<string>): string | null {
  for (const text of commandResultTexts(content, calls)) {
    const refused = sandboxRefusedCommand(text);
    if (refused) {
      return refused;
    }
  }
  return null;
}

/** How many turns Claude Code says it was limited to, in the error it throws at the limit ("Reached maximum number of turns (60)"), or null. */
function turnLimitIn(message: string): number | null {
  const match = /Reached maximum number of turns \((\d+)\)/.exec(message);
  return match ? Number(match[1]) : null;
}

/** How many turns a run took and its stage allows, for what a turn limit says. */
interface TurnsTaken {
  stage: Stage;
  used: number;
  limit: number;
}

/**
 * What a job says when its agent stopped short: at its turn limit, how many turns it took
 * against the limit the job ran with, and what a person can do: raise the setting that holds it,
 * or make the work smaller (bug 728).
 */
function describeFailure(subtype: string, errors: string[], turns: TurnsTaken): string {
  switch (subtype) {
    case 'error_max_turns': {
      const setting = turnLimitSetting(turns.stage);
      return [
        `The agent reached its turn limit before finishing: it took ${turns.used} turns, and the ${turns.stage} stage allows ${turns.limit}.`,
        `To allow more, raise "${setting.label}" (\`${setting.command}\`) under Turn limits in Settings, for the repo, its project or the factory.`,
        'Or, before you retry, split the work item into smaller ones, or say more narrowly what it asks for, so the agent can finish within it.',
      ].join(' ');
    }
    case 'error_max_budget_usd':
      return 'The agent reached its cost limit before finishing';
    default:
      return errors.length > 0 ? errors.join('\n') : 'The agent failed while running';
  }
}

/** Replaces every occurrence of `secret` in a string or JSON-like value. */
function redact<T>(value: T, secret: string): T {
  if (typeof value === 'string') {
    return value.split(secret).join(REDACTED) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact(item, secret)) as T;
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redact(item, secret)])) as T;
  }
  return value;
}
