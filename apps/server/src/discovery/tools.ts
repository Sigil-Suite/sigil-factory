// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createSdkMcpServer, type McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { SIMPLE_SETTINGS } from '@sigil-factory/shared';
import type { z } from 'zod';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import type { DiscoveryGateway } from '../orchestrator/ports.js';
import type { ReaderCredentialSource } from '../ado/reader-credential.js';
import {
  checkArguments,
  codeSearchDraft,
  commentsDraft,
  DISCOVERY_DESCRIPTIONS,
  DISCOVERY_INPUTS,
  DISCOVERY_LIMITS,
  DISCOVERY_SERVER,
  DISCOVERY_TOOLS,
  discoveryEvent,
  discoveryToolName,
  fileDraft,
  folderDraft,
  invalidAnswer,
  limitAnswer,
  pullRequestDraft,
  pullRequestsDraft,
  recordedArguments,
  refusalDraft,
  registeredInput,
  SERVER_TIMEOUT_MS,
  spentAnswer,
  timedOutDraft,
  reposDraft,
  runDraft,
  runsDraft,
  wikiPageDraft,
  wikiSearchDraft,
  workItemDraft,
  workItemSearchDraft,
  type DiscoveryAnswer,
  type DiscoveryLimits,
  type DiscoveryTool,
  type Draft,
} from './rules.js';

/** A tool's answer as the MCP server gives it to the agent. */
export type ToolAnswer = {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
};

/**
 * The discovery tools of one job: the factory's own MCP server, run in its process outside the
 * agent's sandbox, the permission rules that let the agent call its tools, and each tool's call
 * as the server makes it, which a test can make too. The calls share the job's limits.
 */
export interface JobDiscovery {
  server: McpSdkServerConfigWithInstance;
  allowedTools: string[];
  call(tool: DiscoveryTool, args: unknown): Promise<ToolAnswer>;
}

export interface DiscoveryToolsDependencies {
  /** Azure DevOps as the reader identity reads it (`AdoDiscovery`). */
  gateway: DiscoveryGateway;
  /** The reader credential, or null when none is stored: a job is given the tools only with one. */
  readerCredential: ReaderCredentialSource;
  /** Keeps a record of one call with the job, as the `discovery` event of its transcript. */
  record: (jobId: string, payload: ReturnType<typeof discoveryEvent>) => Promise<unknown>;
  logger: Logger;
  limits?: DiscoveryLimits;
}

/** Where a job is: what a repo, a wiki or a pipeline with no project given is taken to be in; and its settings the tools read by. */
export interface DiscoveryJob {
  jobId: string;
  project: string;
  /** The job's setting `discoveryLogLines`: how many lines of each failed step's log `get_pipeline_run` gives, none for 0. Its default when left out. */
  logLines?: number;
}

/**
 * Gives a job the discovery tools when a reader credential is stored (story 897). Which stages
 * are offered them, by the setting, is the stage runner's to decide (`offersDiscovery`).
 */
export class DiscoveryTools {
  constructor(private readonly deps: DiscoveryToolsDependencies) {}

  /** The job's tools, or null when no reader credential is stored, or it cannot be read: the job then runs as it would without discovery. */
  async forJob(job: DiscoveryJob, signal?: AbortSignal): Promise<JobDiscovery | null> {
    let stored: unknown;
    try {
      stored = await this.deps.readerCredential();
    } catch (error) {
      this.deps.logger.warn({ err: error, jobId: job.jobId }, 'the reader credential could not be read; the job runs without the discovery tools');
      return null;
    }
    return stored ? jobDiscovery(this.deps, job, signal) : null;
  }
}

/** The tools of one job, sharing its limits from the first call to the last. */
export function jobDiscovery(deps: Omit<DiscoveryToolsDependencies, 'readerCredential'>, job: DiscoveryJob, signal?: AbortSignal): JobDiscovery {
  const limits = deps.limits ?? DISCOVERY_LIMITS;
  const log = deps.logger.child({ jobId: job.jobId });
  const logLines = job.logLines ?? SIMPLE_SETTINGS.discoveryLogLines.default;
  // What the job has been given, and how many calls have asked Azure DevOps, to hold it to its limits.
  let used = 0;
  let calls = 0;

  const draftFor = async (name: DiscoveryTool, args: Record<string, unknown>, signal: AbortSignal): Promise<Draft> => {
    const { gateway } = deps;
    switch (name) {
      case 'search_code': {
        const search = args as z.infer<z.ZodObject<(typeof DISCOVERY_INPUTS)['search_code']>>;
        // Code Search filters a repo only within a project: a repo alone is one of the job's project.
        const project = search.project ?? (search.repo ? job.project : undefined);
        const scoped = { query: search.query, ...(project ? { project } : {}), ...(search.repo ? { repo: search.repo } : {}) };
        return codeSearchDraft(scoped, await gateway.searchCode({ text: search.query, ...(project ? { project } : {}), ...(search.repo ? { repo: search.repo } : {}), top: limits.searchResults }, signal));
      }
      case 'search_work_items': {
        const search = args as z.infer<z.ZodObject<(typeof DISCOVERY_INPUTS)['search_work_items']>>;
        return workItemSearchDraft(search, await gateway.searchWorkItems({ text: search.query, ...(search.project ? { project: search.project } : {}), top: limits.searchResults }, signal));
      }
      case 'get_work_item':
        return workItemDraft(await gateway.readWorkItem((args as { id: number }).id, signal), limits.workItemChars);
      case 'list_repos': {
        const project = (args as { project?: string }).project ?? null;
        return reposDraft(project, await gateway.listRepos(project, signal));
      }
      case 'read_file': {
        const read = args as z.infer<z.ZodObject<(typeof DISCOVERY_INPUTS)['read_file']>>;
        return fileDraft(await gateway.readFile({ project: read.project ?? job.project, repo: read.repo, path: read.path, ref: read.ref ?? null, maxBytes: limits.fileBytes }, signal), read.from_line ?? 1);
      }
      case 'list_folder': {
        const read = args as z.infer<z.ZodObject<(typeof DISCOVERY_INPUTS)['list_folder']>>;
        return folderDraft(await gateway.listFolder({ project: read.project ?? job.project, repo: read.repo, path: read.path, ref: read.ref ?? null }, signal));
      }
      case 'search_wiki': {
        const search = args as z.infer<z.ZodObject<(typeof DISCOVERY_INPUTS)['search_wiki']>>;
        return wikiSearchDraft(search, await gateway.searchWiki({ text: search.query, ...(search.project ? { project: search.project } : {}), top: limits.searchResults }, signal));
      }
      case 'read_wiki_page': {
        const read = args as z.infer<z.ZodObject<(typeof DISCOVERY_INPUTS)['read_wiki_page']>>;
        return wikiPageDraft(await gateway.readWikiPage({ project: read.project ?? job.project, wiki: read.wiki ?? null, path: read.path }, signal), read.from_line ?? 1);
      }
      case 'list_pipeline_runs': {
        const list = args as z.infer<z.ZodObject<(typeof DISCOVERY_INPUTS)['list_pipeline_runs']>>;
        // A branch's name alone is the branch: Azure DevOps filters runs by the full ref.
        const query = { project: list.project ?? job.project, pipeline: list.pipeline ?? null, branch: list.branch ? (list.branch.startsWith('refs/') ? list.branch : `refs/heads/${list.branch}`) : null, result: list.result ?? null };
        return runsDraft(query, await gateway.listPipelineRuns({ ...query, top: limits.searchResults }, signal));
      }
      case 'get_pipeline_run': {
        const read = args as z.infer<z.ZodObject<(typeof DISCOVERY_INPUTS)['get_pipeline_run']>>;
        const project = read.project ?? job.project;
        return runDraft(project, await gateway.readPipelineRun({ project, run: read.run, steps: limits.runSteps, lines: logLines }, signal), logLines);
      }
      case 'list_pull_requests': {
        const list = args as z.infer<z.ZodObject<(typeof DISCOVERY_INPUTS)['list_pull_requests']>>;
        const query = { project: list.project ?? job.project, repo: list.repo, status: list.status ?? 'all', title: list.title ?? null };
        return pullRequestsDraft(query, await gateway.listPullRequests({ ...query, top: limits.searchResults }, signal));
      }
      case 'get_pull_request': {
        const read = args as z.infer<z.ZodObject<(typeof DISCOVERY_INPUTS)['get_pull_request']>>;
        return pullRequestDraft(await gateway.readPullRequest({ project: read.project ?? job.project, repo: read.repo, id: read.id }, signal), limits);
      }
      case 'get_work_item_comments':
        return commentsDraft(await gateway.readWorkItemComments((args as { id: number }).id, limits.searchResults, signal), limits.commentChars);
    }
  };

  const call = async (name: DiscoveryTool, args: unknown): Promise<ToolAnswer> => {
    const checked = checkArguments(name, args);
    const spent = checked.ok ? spentAnswer(used, calls, limits) : null;
    let answer: DiscoveryAnswer;
    if (!checked.ok) {
      answer = invalidAnswer(name, checked.problem);
    } else if (spent) {
      answer = spent;
    } else {
      // Counted before the call, so that calls made at the same time are held to the limit too.
      calls += 1;
      // All of the call's requests are given up together, before the server would give up on the call and leave the agent without the factory's answer.
      const deadline = AbortSignal.timeout(limits.callMs);
      let draft: Draft;
      try {
        draft = await draftFor(name, checked.value, signal ? AbortSignal.any([signal, deadline]) : deadline);
      } catch (error) {
        if (deadline.aborted && !signal?.aborted) {
          draft = timedOutDraft(name, limits.callMs);
        } else {
          // A refusal is an answer to the agent, never a failure of the job: Azure DevOps's status, or none for a call it did not answer.
          const { status, typeKey } = (error ?? {}) as { status?: unknown; typeKey?: unknown };
          if (typeof status !== 'number') {
            log.warn({ err: error, tool: name }, 'a discovery call got no answer from Azure DevOps');
          }
          draft = refusalDraft(name, typeof status === 'number' ? status : null, messageOf(error), typeof typeKey === 'string' ? typeKey : null);
        }
      }
      // Counted at once, with no wait between: two calls at the same time cannot both spend what is left.
      answer = limitAnswer(draft, used, limits);
      used += answer.characters;
    }
    await deps.record(job.jobId, discoveryEvent(name, recordedArguments(checked, args), answer)).catch((error: unknown) => log.warn({ err: error, tool: name }, 'could not record a discovery call with the job'));
    return { content: [{ type: 'text', text: answer.text }], ...(answer.isError ? { isError: true } : {}) };
  };

  // Its tools are always in the agent's context, never deferred behind a tool search the stages are not given.
  const server = createSdkMcpServer({ name: DISCOVERY_SERVER, version: '1.0.0', alwaysLoad: true, timeout: SERVER_TIMEOUT_MS, tools: [] });
  // Registered on the server itself, not with the SDK's `tool()`, whose input the server would enforce: a call it refused
  // would never reach `call`, to be answered by the factory and recorded with the job (`registeredInput`).
  for (const name of DISCOVERY_TOOLS) {
    server.instance.registerTool(
      name,
      { description: DISCOVERY_DESCRIPTIONS[name], inputSchema: registeredInput(name) as z.ZodObject, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true }, _meta: { 'anthropic/alwaysLoad': true } },
      (args: unknown) => call(name, args),
    );
  }
  return { server, allowedTools: DISCOVERY_TOOLS.map(discoveryToolName), call };
}
