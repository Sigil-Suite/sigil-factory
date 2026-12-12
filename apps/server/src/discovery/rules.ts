// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Stage } from '@sigil-factory/shared';
import { z } from 'zod';
import type {
  CodeSearchAnswer,
  DiscoveredComments,
  DiscoveredFile,
  DiscoveredFolder,
  DiscoveredPullRequest,
  DiscoveredPullRequestDetail,
  DiscoveredRepo,
  DiscoveredRun,
  DiscoveredRunDetail,
  DiscoveredWikiPage,
  DiscoveredWorkItem,
  NoRef,
  PullRequestStatusFilter,
  ReadAt,
  WikiSearchAnswer,
  WorkItemSearchAnswer,
} from '../orchestrator/ports.js';
import { defuseBlocks, type UntrustedBlock } from '../stages/blocks.js';
import { withFactorySection } from '../stages/prompt-sections.js';
import type { StagePrompt } from '../stages/prompts.js';
import { itemBody } from '../stages/related-section.js';

/**
 * The decisions of the discovery tools (story 897), with no I/O: which stages are given them,
 * what each tool takes, how much of an answer is given in one call and in one job, and what
 * every answer says. `tools.ts` makes the calls, through the gateway, and puts these together.
 *
 * Every answer is a line the factory writes, saying what was read and how much, then what Azure
 * DevOps gave inside a `<discovery_result>` block, which is other people's text to read as data
 * (defused like every untrusted block, `blocks.ts`), then, when it was cut, a line saying so.
 */

/** The name the factory's own MCP server has: the agent's tools are `mcp__discovery__search_code` and so on. */
export const DISCOVERY_SERVER = 'discovery';

/** The tools, each only reading. There is no tool that writes. */
export const DISCOVERY_TOOLS = [
  'search_code',
  'search_work_items',
  'get_work_item',
  'list_repos',
  'read_file',
  'list_folder',
  // Story 994: wikis, pipeline runs, pull requests and a work item's comments.
  'search_wiki',
  'read_wiki_page',
  'list_pipeline_runs',
  'get_pipeline_run',
  'list_pull_requests',
  'get_pull_request',
  'get_work_item_comments',
] as const;
export type DiscoveryTool = (typeof DISCOVERY_TOOLS)[number];

/** A tool's name as the agent's permission rules name it. */
export const discoveryToolName = (tool: DiscoveryTool) => `mcp__${DISCOVERY_SERVER}__${tool}`;

/** The stages given the tools while the setting is on: plan finds the sources, implement and review read them. */
export const DISCOVERY_STAGES: readonly Stage[] = ['plan', 'implement', 'review'];

/** Whether a job of this stage is offered the tools, by the job's setting; it is given them only if a reader credential is stored too. */
export const offersDiscovery = (stage: Stage, on: boolean) => on && DISCOVERY_STAGES.includes(stage);

/** Adds the factory's instructions for the tools, `text`, to the stage's prompt when the job was given them (`on`). Its version gains `+discovery-`. */
export function withDiscovery(prompt: StagePrompt, on: boolean, text: string | null): StagePrompt {
  return on ? withFactorySection(prompt, 'discovery', text) : prompt;
}

/**
 * How much the tools give. One answer is cut to `callChars` characters of what Azure DevOps
 * gave, and all of a job's answers together to `jobChars`; a job asks Azure DevOps at most
 * `calls` times. After either, each call is told there is no more, and asks nothing. A search
 * gives at most `searchResults` hits, a file is read only up to `fileBytes`, and a work item's
 * text is cut to `workItemChars`, as related items' are, and so is a pull request's description; a
 * comment, of a work item or of a pull request's thread, is cut to `commentChars`, and a pipeline
 * run gives at most `runSteps` failed steps. A list gives at most `searchResults`, as a search
 * does. How much of each failed step's log is given is the job's setting `discoveryLogLines`
 * (`DiscoveryJob`). A call is given up after `callMs`, all
 * its requests together, well before the MCP server's own `SERVER_TIMEOUT_MS`, so that the
 * agent is always given the factory's answer.
 */
export interface DiscoveryLimits {
  callChars: number;
  jobChars: number;
  calls: number;
  callMs: number;
  searchResults: number;
  fileBytes: number;
  workItemChars: number;
  commentChars: number;
  runSteps: number;
}
export const DISCOVERY_LIMITS: Readonly<DiscoveryLimits> = { callChars: 16_000, jobChars: 160_000, calls: 100, callMs: 120_000, searchResults: 25, fileBytes: 1024 * 1024, workItemChars: 12_000, commentChars: 2_000, runSteps: 5 };

const MAX_QUERY = 500;
const MAX_NAME = 256;
const MAX_REF = 250;
const MAX_PATH = 1_000;

/** No control characters: a name, a path or a ref is one line of plain text. */
// eslint-disable-next-line no-control-regex
const oneLine = (text: string) => !/[\u0000-\u001f\u007f]/.test(text);
// A name of dots alone would be a step up the address it goes in (`.` or `..`, which a URL resolves however it is encoded), outside the organization's path.
const name = (what: string) =>
  z
    .string()
    .trim()
    .min(1)
    .max(MAX_NAME)
    .refine(oneLine, `${what} must be one line`)
    .refine((text) => !/^\.+$/.test(text), `${what} must not be dots alone`);
const project = name('project').optional().describe("A project's name. Left out, the job's own project for a repo, and every project the reader identity may read for a search.");
const repo = name('repo').describe("A repo's name, as list_repos gives it.");
const path = z
  .string()
  .trim()
  .min(1)
  .max(MAX_PATH)
  .refine(oneLine, 'path must be one line')
  .refine((value) => !value.replace(/\\/g, '/').split('/').includes('..'), 'path must not hold ".."')
  .describe('A path from the root of the repo, such as /src/index.ts or src/index.ts.');
const ref = z
  .string()
  .trim()
  .min(1)
  .max(MAX_REF)
  .refine((value) => oneLine(value) && !/[\s~^:?*[\\]/.test(value), 'ref must be a branch, a tag or a commit ID')
  .optional()
  .describe("A branch, a tag (refs/heads/... or refs/tags/... when a name is both) or a full commit ID. Left out, the repo's default branch.");
const query = z.string().trim().min(1).max(MAX_QUERY).refine(oneLine, 'query must be one line');
/** The project of a wiki, a pipeline or a repo's pull requests: the job's own when left out. */
const inProject = name('project').optional().describe("A project's name. Left out, the job's own project.");
const fromLine = (what: string) => z.number().int().min(1).optional().describe(`The first line to give, to read on in ${what} whose answer was cut. Left out, line 1.`);

/** What each tool takes, which the agent is shown and every call is checked against. */
export const DISCOVERY_INPUTS = {
  search_code: { query: query.describe('Words or code to find, with Code Search syntax: "exact phrase", file:name.ts, ext:md, path:/src.'), project, repo: name('repo').optional().describe('Only this repo (in `project`, or the job\'s project when left out).') },
  search_work_items: { query: query.describe('Words to find in work items, with work item search syntax: "exact phrase", t:Bug, s:Active.'), project },
  get_work_item: { id: z.number().int().positive().describe("The work item's ID.") },
  list_repos: { project },
  read_file: { repo, path, ref, project, from_line: fromLine('a file') },
  list_folder: { repo, path: path.describe('A folder from the root of the repo; / for the root.'), ref, project },
  search_wiki: { query: query.describe('Words to find in wiki pages, with wiki search syntax: "exact phrase".'), project },
  read_wiki_page: {
    path: path.describe('A page path, as search_wiki gives it, such as /Design/Export format; / for the top pages of the wiki.'),
    wiki: name('wiki').optional().describe("A wiki's name, as search_wiki gives it: a project wiki or a code wiki. Left out, the project's own wiki."),
    project: inProject,
    from_line: fromLine('a page'),
  },
  list_pipeline_runs: {
    project: inProject,
    pipeline: z.number().int().positive().optional().describe("A pipeline's ID, as a run listed names it. Left out, every pipeline of the project."),
    branch: ref.describe('Only runs on this branch: a name such as main, or a full ref such as refs/heads/main or refs/pull/7/merge. Left out, any branch.'),
    result: z.enum(['succeeded', 'partiallySucceeded', 'failed', 'canceled']).optional().describe('Only runs that finished so. Left out, any, and runs not finished.'),
  },
  get_pipeline_run: { run: z.number().int().positive().describe("The run's ID, as list_pipeline_runs gives it (not its number, such as 20261212.3)."), project: inProject },
  list_pull_requests: {
    repo,
    project: inProject,
    status: z.enum(['active', 'completed', 'abandoned', 'all']).optional().describe('Only pull requests of this status. Left out, all.'),
    title: query.optional().describe('Only pull requests whose title holds any one of these words, whole and in any case: a part of a word finds nothing.'),
  },
  get_pull_request: { repo, id: z.number().int().positive().describe("The pull request's ID."), project: inProject },
  get_work_item_comments: { id: z.number().int().positive().describe("The work item's ID.") },
} satisfies Record<DiscoveryTool, z.ZodRawShape>;

/** What each tool does, as the agent is told. */
export const DISCOVERY_DESCRIPTIONS: Record<DiscoveryTool, string> = {
  search_code: 'Search the code of the repos the factory may read, with Azure DevOps Code Search, on their default branches. Gives each matching file with its repo, branch and commit; read one with read_file.',
  search_work_items: 'Search the work items the factory may read, with Azure DevOps work item search. Gives each match with its ID, type, state, title and the passages that matched; read one with get_work_item.',
  get_work_item: "Read a work item whole by its ID, in any project the factory may read: its fields and text, and its links.",
  list_repos: 'List the repos of a project, or of every project the factory may read, with their default branches.',
  read_file: "Read a file of a repo at a branch, a tag or a commit (the default branch when no ref is given). The answer names the commit it read.",
  list_folder: 'List the files and folders in a folder of a repo, one level down, at a branch, a tag or a commit. The answer names the commit it read.',
  search_wiki: "Search the wiki pages the factory may read, with Azure DevOps wiki search: project wikis and code wikis. Use it for a project's written decisions, designs and how-tos that no work item links to. Gives each page with its wiki and its page path; read one with read_wiki_page.",
  read_wiki_page: "Read a wiki page by its page path, with the pages under it; / lists a wiki's top pages. Left without a wiki, it reads the project's own.",
  list_pipeline_runs: "List a project's recent pipeline runs, newest first, with each run's pipeline, result, branch and times. Use it to find whether and where a build or a test fails; read a failed run's steps with get_pipeline_run.",
  get_pipeline_run: 'Read a pipeline run by its ID: its result, branch and commit, and for a run that failed, its failed steps, each with its errors and the last lines of its log.',
  list_pull_requests: "List a repo's pull requests, newest first, by status and by words in the title. Use it to find the change that made something so, or one under way; read one with get_pull_request.",
  get_pull_request: 'Read a pull request by its ID: its description, its reviewers and their votes, and its review threads, each with its status, its file and line, and its comments.',
  get_work_item_comments: "Read a work item's comments by its ID, newest first: the discussion, which get_work_item does not give.",
};

/** A field's JSON Schema, as the agent is shown it, without the `$schema` line of a whole document. */
function shownAs(field: z.ZodType): Record<string, unknown> {
  const shown = { ...(z.toJSONSchema(field, { io: 'input' }) as Record<string, unknown>) };
  delete shown.$schema;
  return shown;
}

/**
 * A tool's input as its server registers it. The agent is shown each field as `DISCOVERY_INPUTS`
 * checks it, the required ones and no others; but the server enforces none of it, so that every
 * call reaches the tool's handler whole, extra fields included, to be checked by
 * `checkArguments`, answered by the factory and recorded with the job. A schema the server
 * enforced would refuse a call itself, before the factory saw it.
 */
export function registeredInput(tool: DiscoveryTool): z.ZodType {
  const fields = Object.entries(DISCOVERY_INPUTS[tool] as Record<string, z.ZodType>);
  const required = fields.filter(([, field]) => !field.safeParse(undefined).success).map(([key]) => key);
  return z.looseObject(Object.fromEntries(fields.map(([key, field]) => [key, z.unknown().optional().meta(shownAs(field))]))).meta({ required, additionalProperties: false });
}

/** A tool's arguments as checked, with any problem. Each tool reads its own from `value`, as `DISCOVERY_INPUTS` gives them. */
export type Checked = { ok: true; value: Record<string, unknown> } | { ok: false; problem: string };

/** The arguments of a call, checked against what the tool takes: nothing missing, nothing else, each within its bounds. */
export function checkArguments(tool: DiscoveryTool, args: unknown): Checked {
  const parsed = z.strictObject(DISCOVERY_INPUTS[tool] as z.ZodRawShape).safeParse(args ?? {});
  if (parsed.success) {
    return { ok: true, value: parsed.data };
  }
  return { ok: false, problem: parsed.error.issues.map((issue) => `${issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''}${issue.message}`).join('; ') };
}

/** A path from the root of a repo as Azure DevOps takes it: forward slashes, one at its start, none at its end but the root's. */
export function repoPath(given: string): string {
  const parts = given.replace(/\\/g, '/').split('/').filter((part) => part !== '' && part !== '.');
  return `/${parts.join('/')}`;
}

/**
 * What became of a call, as the job's record keeps it. `refused` is Azure DevOps's refusal;
 * `no-search` is a search the factory asked nothing for, knowing no address of the
 * organization's search service.
 */
export type DiscoveryOutcome = 'answered' | 'not-found' | 'refused' | 'no-search' | 'failed' | 'timed-out' | 'invalid' | 'limit';

/** How long the discovery server waits for a tool's answer before it gives up on it itself: longer than `DISCOVERY_LIMITS.callMs`. */
export const SERVER_TIMEOUT_MS = 180_000;

/** One call's answer to the agent, and what the job's record keeps of it. */
export interface DiscoveryAnswer {
  /** All the agent is given. */
  text: string;
  outcome: DiscoveryOutcome;
  /** The characters of what Azure DevOps gave that went into the answer, which count toward the job's limit. */
  characters: number;
  /** Whether that was cut to the limits. */
  cut: boolean;
  /** True for a call whose arguments were not taken: the agent is told it called the tool wrongly. */
  isError?: true;
}

/** What an answer is, before the limits: the factory's line, and what Azure DevOps gave, or nothing for an answer that is the line alone. */
export interface Draft {
  outcome: DiscoveryOutcome;
  headline: string;
  body: string | null;
  /** For a file, the sentence saying how to read on when the body is cut after `shown`, with `next` the first character left out. */
  readOn?: (shown: string, next: string) => string;
}

const BLOCK: UntrustedBlock = 'discovery_result';
/** Text made safe to put in a `<discovery_result>` block, or beside one: no block's tag, that one's among them, opens or closes anything. */
export const defuse = defuseBlocks;

const count = (value: number) => value.toLocaleString('en-US');
const plural = (value: number, one: string, many: string) => `${count(value)} ${value === 1 ? one : many}`;

/**
 * A draft held to the limits: its body cut to what one call may give and what the job has left
 * (`used` is what earlier calls gave), wrapped as data, with a line saying where it was cut. A
 * job that has had all it may is told so, and given nothing more.
 */
export function limitAnswer(draft: Draft, used: number, limits: Pick<DiscoveryLimits, 'callChars' | 'jobChars'> = DISCOVERY_LIMITS): DiscoveryAnswer {
  const headline = defuse(draft.headline);
  if (draft.body === null) {
    return { text: headline, outcome: draft.outcome, characters: 0, cut: false };
  }
  const left = limits.jobChars - used;
  if (left <= 0) {
    return noMore(`been given ${count(limits.jobChars)} characters by the discovery tools, the most a job is given`);
  }
  const body = defuse(draft.body);
  const room = Math.min(limits.callChars, left);
  const cut = body.length > room;
  const shown = cut ? body.slice(0, room) : body;
  const why = room < limits.callChars ? `what is left of the ${count(limits.jobChars)} characters a job is given` : `${count(limits.callChars)} characters, the most one answer gives`;
  const readOn = cut && draft.readOn ? ` ${draft.readOn(shown, body.charAt(room))}` : '';
  return {
    text: [headline, `<${BLOCK}>`, shown, `</${BLOCK}>`, ...(cut ? [`(Cut: this answer is ${count(body.length)} characters, and it is cut to ${count(room)}, ${why}.${readOn})`] : [])].join('\n'),
    outcome: draft.outcome,
    characters: shown.length,
    cut,
  };
}

const noMore = (why: string): DiscoveryAnswer => ({ text: `No answer: this job has ${why}. Carry on with what you have read.`, outcome: 'limit', characters: 0, cut: false });

/**
 * The answer to a call made once the job has had all it may, which asks nothing of Azure DevOps:
 * `used` characters given and `calls` calls that asked it so far. Null while the job may ask.
 */
export function spentAnswer(used: number, calls: number, limits: Pick<DiscoveryLimits, 'jobChars' | 'calls'> = DISCOVERY_LIMITS): DiscoveryAnswer | null {
  if (used >= limits.jobChars) {
    return noMore(`been given ${count(limits.jobChars)} characters by the discovery tools, the most a job is given`);
  }
  return calls >= limits.calls ? noMore(`called the discovery tools ${count(limits.calls)} times, the most a job may`) : null;
}

/** The answer to a call whose arguments were not taken. Nothing was asked of Azure DevOps. */
export const invalidAnswer = (tool: DiscoveryTool, problem: string): DiscoveryAnswer => ({ text: defuse(`${tool} was not called: ${problem}.`), outcome: 'invalid', characters: 0, cut: false, isError: true });

/** What a search may say when the organization cannot search: Azure DevOps names the missing extension or a feature that is off. */
const SEARCH_UNAVAILABLE = /extension|not (?:been )?(?:installed|enabled)|disabled/i;

/**
 * The error type of a search the factory refuses itself, asking nothing, because it knows no
 * address of the organization's search service (an Azure DevOps Server at its own host).
 */
export const NO_SEARCH_SERVICE = 'NoSearchServiceAddress';

/**
 * A call Azure DevOps refused or could not answer, as an answer: the job goes on. `status` is
 * the HTTP status of a refusal, and null for a call that got no answer (a time-out); `typeKey`
 * is the error's type, Azure DevOps's own or `NO_SEARCH_SERVICE`.
 */
export function refusalDraft(tool: DiscoveryTool, status: number | null, message: string, typeKey: string | null = null): Draft {
  const searching = tool === 'search_code' || tool === 'search_work_items' || tool === 'search_wiki';
  const noService = searching && typeKey === NO_SEARCH_SERVICE;
  const scope = SCOPES[tool];
  const hint =
    noService || (searching && SEARCH_UNAVAILABLE.test(message))
      ? tool === 'search_wiki'
        ? "Search does not appear to be available in this organization: read a wiki's pages with read_wiki_page instead, from / down."
        : 'Search does not appear to be available in this organization: find what you need with list_repos, list_folder, read_file and get_work_item instead.'
      : status === 404
        ? 'It does not exist, or the reader identity the factory searches and reads as may not see it.'
        : status === 401 || status === 403
          ? `The reader identity the factory searches and reads as may not read it${scope ? `: a token of it needs the scope ${scope}` : ''}.`
          : status === 400
            ? 'Azure DevOps did not take the request as it was made: check the arguments.'
            : 'It may work if asked again later.';
  if (noService) {
    return { outcome: 'no-search', headline: `${tool}: nothing was searched, because the factory knows no address of this organization's search service. ${hint}`, body: null };
  }
  return {
    outcome: status === null || status >= 500 ? 'failed' : 'refused',
    headline: status === null ? `${tool}: Azure DevOps did not answer. ${hint}` : `${tool}: Azure DevOps refused the call (${status}). ${hint}`,
    body: message,
  };
}

/** The scope of a personal access token a tool reads with, beyond Code (Read) and Work Items (Read): named when a call is refused for want of it. */
const SCOPES: Partial<Record<DiscoveryTool, string>> = { search_wiki: 'Wiki (Read)', read_wiki_page: 'Wiki (Read)', list_pipeline_runs: 'Build (Read)', get_pipeline_run: 'Build (Read)' };

/** A call given up after `ms`, the most one call may take: nothing it was given is shown, and nothing counted. */
export const timedOutDraft = (tool: DiscoveryTool, ms: number): Draft => ({
  outcome: 'timed-out',
  headline: `${tool}: Azure DevOps did not answer within ${count(Math.round(ms / 1000))} seconds, the most one call may take, so it was given up. It may work if asked again later, or if it asks for less.`,
  body: null,
});

/** Where a search looked, in words: in a repo of a project, in a project, or in the whole organization. */
const scope = (search: { project?: string; repo?: string }) =>
  search.repo ? ` in the repo "${search.repo}" of "${search.project ?? ''}"` : search.project ? ` in the project "${search.project}"` : ' in every project the reader identity may read';

/** What the search service's information code says, when it is not a full answer. */
const infoNote = (code: number) => (code === 0 ? '' : ` The search service gave information code ${code} (0 is a full answer), so this may not be all there is.`);

const given = (total: number, shown: number) => (shown < total ? `, the first ${count(shown)} given` : '');

/** A Code Search answer. */
export function codeSearchDraft(search: { query: string; project?: string; repo?: string }, answer: CodeSearchAnswer): Draft {
  return {
    outcome: 'answered',
    headline: `search_code for "${search.query}"${scope(search)}: ${plural(answer.total, 'file matches', 'files match')}${given(answer.total, answer.hits.length)}.${infoNote(answer.infoCode)}`,
    body:
      answer.hits.length === 0
        ? 'No file matched.'
        : answer.hits
            .map((hit) => `- ${hit.path} in the repo "${hit.repo}" of "${hit.project}"${hit.branch ? `, branch ${hit.branch}` : ''}${hit.commit ? ` at commit ${hit.commit}` : ''}: ${plural(hit.matches, 'match', 'matches')}`)
            .join('\n'),
  };
}

/** The most of a passage that matched a work item search, and how many are given of each item. */
const HIGHLIGHT_CHARS = 300;
const HIGHLIGHTS = 3;

/** A work item search answer. */
export function workItemSearchDraft(search: { query: string; project?: string }, answer: WorkItemSearchAnswer): Draft {
  return {
    outcome: 'answered',
    headline: `search_work_items for "${search.query}"${scope(search)}: ${plural(answer.total, 'work item matches', 'work items match')}${given(answer.total, answer.hits.length)}.${infoNote(answer.infoCode)}`,
    body:
      answer.hits.length === 0
        ? 'No work item matched.'
        : answer.hits
            .map((hit) =>
              [
                `- #${hit.id} [${hit.type}, ${hit.state}] ${hit.title} (project "${hit.project}")`,
                ...hit.highlights.slice(0, HIGHLIGHTS).map((passage) => `  > ${shorten(passage.replace(/\s+/g, ' ').trim(), HIGHLIGHT_CHARS)}`),
              ].join('\n'),
            )
            .join('\n'),
  };
}

/** A work item read whole: as a stage is given a related item, its text cut to `workItemChars`, then its links. */
export function workItemDraft(item: DiscoveredWorkItem, textChars: number = DISCOVERY_LIMITS.workItemChars): Draft {
  const { body } = itemBody({ ...item, relation: '' }, textChars);
  const links = item.links.map((link) => (link.id === null ? `- ${link.relation}: ${link.url}` : `- ${link.relation}: #${link.id}${link.type ? ` [${link.type}, ${link.state ?? ''}]` : ''}${link.title ? ` ${link.title}` : ''}`));
  return {
    outcome: 'answered',
    headline: `get_work_item #${item.id}: a ${item.type} of the project "${item.project}", at revision ${item.rev}, with ${plural(item.links.length, 'link', 'links')}.`,
    body: [body, '', '#### Links', ...(links.length > 0 ? links : ['(None.)'])].join('\n'),
  };
}

/** A list of repos. */
export function reposDraft(project: string | null, repos: readonly DiscoveredRepo[]): Draft {
  return {
    outcome: 'answered',
    headline: `list_repos${project ? ` in the project "${project}"` : ' in every project the reader identity may read'}: ${plural(repos.length, 'repo', 'repos')}.`,
    body: repos.length === 0 ? 'No repo.' : repos.map((each) => `- "${each.name}" of "${each.project}"${each.defaultBranch ? `, default branch ${each.defaultBranch}` : ', empty'}`).join('\n'),
  };
}

/** Where a read was made, in words: the path, the repo and the commit, and the branch or tag the commit was found from. */
const readAt = (at: ReadAt) => `${at.path} in the repo "${at.repo}" of "${at.project}" at commit ${at.ref.commit}${at.ref.kind === 'commit' ? '' : ` (${at.ref.kind} ${at.ref.name})`}`;

const noRef = (tool: DiscoveryTool, read: NoRef): Draft => ({
  outcome: 'not-found',
  headline:
    read.ref === null
      ? `${tool}: the repo "${read.repo}" of "${read.project}" has no default branch, so it is empty or has no commits.`
      : `${tool}: "${read.ref}" is no branch, tag or commit of the repo "${read.repo}" of "${read.project}". Give a branch, a tag or a full commit ID.`,
  body: null,
});

/** A file read at a commit, from `fromLine`; or why it was not. */
export function fileDraft(read: DiscoveredFile, fromLine = 1): Draft {
  switch (read.kind) {
    case 'no-ref':
      return noRef('read_file', read);
    case 'missing':
      return { outcome: 'not-found', headline: `read_file: there is no ${readAt(read)}.`, body: null };
    case 'folder':
      return { outcome: 'not-found', headline: `read_file: ${readAt(read)} is a folder. List it with list_folder.`, body: null };
    case 'too-large':
      return { outcome: 'not-found', headline: `read_file: ${readAt(read)} is larger than ${count(read.maxBytes)} bytes, so it was not read. Find the part you need with search_code.`, body: null };
    case 'file': {
      if (read.text === null) {
        return { outcome: 'answered', headline: `read_file ${readAt(read)}: ${plural(read.bytes, 'byte', 'bytes')}, not text, so not shown.`, body: null };
      }
      const lines = read.text.split('\n');
      const from = Math.min(fromLine, lines.length + 1);
      const shown = lines.slice(from - 1).join('\n');
      return {
        outcome: 'answered',
        headline: `read_file ${readAt(read)}: ${plural(read.bytes, 'byte', 'bytes')}, ${plural(lines.length, 'line', 'lines')}${from > 1 ? `, given from line ${count(from)}` : ''}.`,
        body: shown === '' && from > lines.length ? `(The file has ${plural(lines.length, 'line', 'lines')}: there is none from line ${count(fromLine)}.)` : shown,
        readOn: readOnLines('read_file', 'search_code', from, lines.length, 0),
      };
    }
  }
}

/**
 * How to read on in a text given from line `from` of its `total`, when its answer is cut: from the
 * line that was cut, given again whole, or the next one when the cut fell at the end of a line,
 * which was given whole. A cut inside the first line shown would give the same answer again, so
 * the agent is told to find what it needs with `finder`. `before` is how many lines of the body
 * come before the text.
 */
function readOnLines(tool: 'read_file' | 'read_wiki_page', finder: string, from: number, total: number, before: number): NonNullable<Draft['readOn']> {
  return (part, next) => {
    const cutLine = from + part.split('\n').length - before - (next === '\n' ? 0 : 1);
    return cutLine > from
      ? `To read on, call ${tool} again with from_line ${count(cutLine)}.`
      : `Line ${count(from)} alone is longer than one answer gives, so ${tool} cannot read on in it: find what you need in it with ${finder}${from < total ? `, or read on from the next line with from_line ${count(from + 1)}` : ''}.`;
  };
}

/** A folder listed at a commit; or why it was not. */
export function folderDraft(read: DiscoveredFolder): Draft {
  switch (read.kind) {
    case 'no-ref':
      return noRef('list_folder', read);
    case 'missing':
      return { outcome: 'not-found', headline: `list_folder: there is no ${readAt(read)}.`, body: null };
    case 'file':
      return { outcome: 'not-found', headline: `list_folder: ${readAt(read)} is a file. Read it with read_file.`, body: null };
    case 'folder':
      return {
        outcome: 'answered',
        headline: `list_folder ${readAt(read)}: ${plural(read.entries.length, 'entry', 'entries')}.`,
        body: read.entries.length === 0 ? '(Empty.)' : read.entries.map((entry) => `- ${entry.path}${entry.folder ? '/' : ''}`).join('\n'),
      };
  }
}

// Story 994: wikis, pipeline runs, pull requests and a work item's comments.

/** A wiki search answer. */
export function wikiSearchDraft(search: { query: string; project?: string }, answer: WikiSearchAnswer): Draft {
  return {
    outcome: 'answered',
    headline: `search_wiki for "${search.query}"${scope(search)}: ${plural(answer.total, 'page matches', 'pages match')}${given(answer.total, answer.hits.length)}.${infoNote(answer.infoCode)}`,
    body:
      answer.hits.length === 0
        ? 'No page matched.'
        : answer.hits
            .map((hit) => [`- ${hit.path} in the wiki "${hit.wiki}" of "${hit.project}"`, ...hit.highlights.slice(0, HIGHLIGHTS).map((passage) => `  > ${shorten(passage.replace(/\s+/g, ' ').trim(), HIGHLIGHT_CHARS)}`)].join('\n'))
            .join('\n'),
  };
}

/** The most of a page's sub-pages listed before its text. */
export const SUB_PAGES = 50;

/** A wiki page read, from `fromLine`, with the pages under it before its text on the first; or why it was not. */
export function wikiPageDraft(read: DiscoveredWikiPage, fromLine = 1): Draft {
  switch (read.kind) {
    case 'no-wiki':
      return {
        outcome: 'not-found',
        headline: `read_wiki_page: the project "${read.project}" has no wiki of its own.${read.wikis.length > 0 ? ` Name one of its wikis: ${read.wikis.map((wiki) => `"${wiki}"`).join(', ')}.` : ' It has no wiki the reader identity may read.'}`,
        body: null,
      };
    case 'missing':
      return { outcome: 'not-found', headline: `read_wiki_page: there is no page ${read.path} in the wiki "${read.wiki}" of "${read.project}". Find it with search_wiki, or list the wiki's top pages with the path /.`, body: null };
    case 'page': {
      const lines = read.content === '' ? [] : read.content.replace(/\r\n/g, '\n').split('\n');
      const from = Math.min(fromLine, lines.length + 1);
      const under = from > 1 || read.subPages.length === 0 ? [] : ['Pages under it:', ...read.subPages.slice(0, SUB_PAGES).map((sub) => `- ${sub}`), ...(read.subPages.length > SUB_PAGES ? [`(and ${count(read.subPages.length - SUB_PAGES)} more)`] : []), ''];
      const text = lines.slice(from - 1).join('\n');
      return {
        outcome: 'answered',
        headline: `read_wiki_page ${read.path} in the wiki "${read.wiki}" of "${read.project}": ${plural(lines.length, 'line', 'lines')}${from > 1 ? `, given from line ${count(from)}` : ''}, ${plural(read.subPages.length, 'page', 'pages')} under it.`,
        body: [...under, lines.length === 0 ? '(The page has no text of its own.)' : text === '' ? `(The page has ${plural(lines.length, 'line', 'lines')}: there is none from line ${count(fromLine)}.)` : text].join('\n'),
        readOn: readOnLines('read_wiki_page', 'search_wiki', from, lines.length, under.length),
      };
    }
  }
}

/** A run in one line: its ID and number, its pipeline, how it ended or where it is, its branch and commit, and when. */
function runLine(run: DiscoveredRun): string {
  const when = [run.queued ? `queued ${run.queued}` : null, run.finished ? `finished ${run.finished}` : null].filter((each) => each !== null).join(', ');
  return `run ${run.id} (${run.number}) of the pipeline "${run.pipeline.name}" (ID ${run.pipeline.id}): ${run.result ?? run.status}${run.branch ? `, on ${run.branch}` : ''}${run.commit ? ` at commit ${run.commit}` : ''}${run.reason ? `, started for ${run.reason}` : ''}${when ? `, ${when}` : ''}`;
}

/** A list of pipeline runs. */
export function runsDraft(query: { project: string; pipeline: number | null; branch: string | null; result: string | null }, runs: readonly DiscoveredRun[]): Draft {
  const which = [query.pipeline !== null ? `of the pipeline with ID ${query.pipeline}` : null, query.branch ? `on ${query.branch}` : null, query.result ? `that ${query.result === 'canceled' ? 'were canceled' : `ended ${query.result}`}` : null].filter((each) => each !== null);
  return {
    outcome: 'answered',
    headline: `list_pipeline_runs in the project "${query.project}"${which.length > 0 ? `, ${which.join(', ')}` : ''}: ${plural(runs.length, 'run', 'runs')}, newest first.`,
    body: runs.length === 0 ? 'No run.' : runs.map((run) => `- ${runLine(run)}`).join('\n'),
  };
}

/** A pipeline run read by its ID: what it is, why it was refused, and each failed step given with its errors, its command and the end of its log, `lines` lines at most. */
export function runDraft(project: string, run: DiscoveredRunDetail, lines: number): Draft {
  const { failed } = run;
  const steps = failed.steps.map((step) => {
    const log =
      lines === 0
        ? ['(No log text: the factory is set to give none.)']
        : step.logLines === 0
          ? ['(No log.)']
          : [`Log, the last ${plural(step.logTail.length, 'line', 'lines')} of ${count(step.logLines)}:`, ...step.logTail];
    return [`### Failed step: ${step.step}${step.job ? ` (job ${step.job})` : ''}`, ...(step.errors.length > 0 ? ['Errors:', ...step.errors.map((error) => `- ${error}`)] : []), ...(step.command ? ['Command, as its log shows it:', step.command] : []), ...log].join('\n');
  });
  const refused = run.refused.length > 0 ? ['Azure DevOps refused to start it:', ...run.refused.map((issue) => `- ${issue.type}: ${issue.message}`)] : [];
  const none = failed.total === 0 && run.refused.length === 0 ? [run.result === 'failed' ? 'Azure DevOps names no failed step.' : 'No step failed.'] : [];
  return {
    outcome: 'answered',
    headline: `get_pipeline_run ${run.id} of the project "${project}": ${run.result ?? run.status}, with ${plural(failed.total, 'failed step', 'failed steps')}${failed.steps.length < failed.total ? `, the first ${count(failed.steps.length)} given` : ''}.`,
    body: [`- ${runLine(run)}`, '', ...refused, ...none, ...(steps.length > 0 ? [steps.join('\n\n')] : [])].join('\n'),
  };
}

/** A list of a repo's pull requests. */
export function pullRequestsDraft(query: { project: string; repo: string; status: PullRequestStatusFilter; title: string | null }, pulls: readonly DiscoveredPullRequest[]): Draft {
  const which = [query.status === 'all' ? null : query.status, query.title ? `with any of the words "${query.title}" in the title` : null].filter((each) => each !== null);
  return {
    outcome: 'answered',
    headline: `list_pull_requests in the repo "${query.repo}" of "${query.project}"${which.length > 0 ? `, ${which.join(', ')}` : ''}: ${plural(pulls.length, 'pull request', 'pull requests')}, newest first.`,
    body:
      pulls.length === 0
        ? 'No pull request.'
        : pulls.map((pull) => `- ${pull.id} [${pull.status}${pull.isDraft ? ', draft' : ''}] ${pull.title}: ${pull.source} into ${pull.target}, by ${pull.author || 'nobody named'}${pull.created ? `, created ${pull.created}` : ''}${pull.closed ? `, closed ${pull.closed}` : ''}`).join('\n'),
  };
}

/** What a reviewer's vote means, as Azure DevOps shows it. */
const VOTES: Record<number, string> = { 10: 'approved', 5: 'approved with suggestions', 0: 'no vote', [-5]: 'waiting for the author', [-10]: 'rejected' };

/** A comment's text as an answer lists it: cut to `chars`, every line after its first indented under it. */
const quoted = (text: string, chars: number) => shorten(text.replace(/\r\n/g, '\n').trim(), chars).replace(/\n/g, '\n    ');

/** A pull request read by its ID: its description cut to `descriptionChars`, its reviewers, and its threads, each comment cut to `commentChars`. */
export function pullRequestDraft(pull: DiscoveredPullRequestDetail, limits: Pick<DiscoveryLimits, 'workItemChars' | 'commentChars'> = DISCOVERY_LIMITS): Draft {
  const threads = pull.threads.map((thread) =>
    [`- Thread ${thread.id} [${thread.status ?? 'no status'}]${thread.filePath ? ` on ${thread.filePath}${thread.line !== null ? `, line ${thread.line}` : ''}` : ''}:`, ...thread.comments.map((comment) => `  > ${comment.author || 'nobody named'}: ${quoted(comment.text, limits.commentChars)}`)].join('\n'),
  );
  return {
    outcome: 'answered',
    headline: `get_pull_request ${pull.id} in the repo "${pull.repo}" of "${pull.project}": ${pull.status}${pull.isDraft ? ', a draft' : ''}, with ${plural(pull.threads.length, 'thread', 'threads')} people wrote.`,
    body: [
      `Title: ${pull.title}`,
      `${pull.source} into ${pull.target}, by ${pull.author || 'nobody named'}${pull.created ? `, created ${pull.created}` : ''}${pull.closed ? `, closed ${pull.closed}` : ''}`,
      `Reviewers: ${pull.reviewers.length === 0 ? 'none' : pull.reviewers.map((reviewer) => `${reviewer.name} (${VOTES[reviewer.vote] ?? `vote ${reviewer.vote}`})`).join(', ')}`,
      '',
      '#### Description',
      pull.description.trim() === '' ? '(None.)' : shorten(pull.description.trim(), limits.workItemChars),
      '',
      '#### Threads',
      ...(threads.length > 0 ? threads : ['(None.)']),
    ].join('\n'),
  };
}

/** A work item's comments, newest first, each cut to `commentChars`. */
export function commentsDraft(read: DiscoveredComments, commentChars: number = DISCOVERY_LIMITS.commentChars): Draft {
  return {
    outcome: 'answered',
    headline: `get_work_item_comments #${read.id} of the project "${read.project}": ${plural(read.total, 'comment', 'comments')}${read.comments.length < read.total ? `, the newest ${count(read.comments.length)} given` : ''}, newest first.`,
    body: read.comments.length === 0 ? 'No comment.' : read.comments.map((comment) => `- ${comment.author || 'nobody named'}, ${comment.created}:\n    ${quoted(comment.text, commentChars)}`).join('\n'),
  };
}

/** The most of a call's arguments the job's record keeps when they were not taken: how many, and how long a name and a value may be. */
export const RECORDED_ARGUMENTS = { fields: 8, nameChars: 64, valueChars: 300 } as const;

/**
 * What the job's record keeps of a call's arguments: for a call whose arguments were taken, the
 * arguments as checked (trimmed, as the tool used them); for one whose were not, at most
 * `RECORDED_ARGUMENTS.fields` of them, each name and value cut short and a value that is not
 * text, a number, a boolean or null kept as its JSON, so that a call the factory refused can put
 * no more in the record than one it made. Arguments that are not an object are one value.
 */
export function recordedArguments(checked: Checked, args: unknown): Record<string, unknown> {
  if (checked.ok) {
    return checked.value;
  }
  if (args === undefined || args === null) {
    return {};
  }
  const entries: [string, unknown][] = typeof args === 'object' && !Array.isArray(args) ? Object.entries(args) : [['(arguments)', args]];
  const kept: Record<string, unknown> = {};
  for (const [key, value] of entries.slice(0, RECORDED_ARGUMENTS.fields)) {
    const plain = value === null || typeof value === 'number' || typeof value === 'boolean';
    kept[shorten(key, RECORDED_ARGUMENTS.nameChars)] = plain ? value : shorten(typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value)), RECORDED_ARGUMENTS.valueChars);
  }
  if (entries.length > RECORDED_ARGUMENTS.fields) {
    kept['(more)'] = `${count(entries.length - RECORDED_ARGUMENTS.fields)} more not kept`;
  }
  return kept;
}

/** What the job's record keeps of one call: the tool, what it was asked (`recordedArguments`), what became of it and how much it gave. */
export const discoveryEvent = (tool: DiscoveryTool, args: Record<string, unknown>, answer: DiscoveryAnswer) => ({ tool, arguments: args, outcome: answer.outcome, characters: answer.characters, cut: answer.cut });

/** The text cut to `length` characters, marked with an ellipsis where it was cut. */
function shorten(text: string, length: number): string {
  return length >= text.length ? text : `${text.slice(0, length - 1).trimEnd()}…`;
}
