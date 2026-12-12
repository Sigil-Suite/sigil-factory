// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { searchOrganizationUrl } from '../ado/addresses.js';
import { AdoBuilds } from '../ado/builds.js';
import { AdoClient, AdoFileTooLargeError, AdoHttpError, type AdoCredential } from '../ado/client.js';
import { fieldInfoOf, typeInfoOf, type FieldInfo, type TypeInfo } from '../ado/related-items.js';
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
  DiscoveryGateway,
  NoRef,
  PullRequestStatusFilter,
  ReadAt,
  ResolvedRef,
  WikiSearchAnswer,
  WorkItemSearchAnswer,
} from '../orchestrator/ports.js';
import { NO_SEARCH_SERVICE, repoPath } from './rules.js';
import {
  branchName,
  codeSearchAnswerOf,
  commentsOf,
  discoveredWorkItem,
  folderOf,
  isFolderAnswer,
  itemDetailsOf,
  pullRequestDetailOf,
  pullRequestsOf,
  refCommit,
  refLookups,
  refusedToStart,
  reposOf,
  runOf,
  runsOf,
  textOf,
  wikiPageOf,
  wikiSearchAnswerOf,
  wikisOf,
  workItemSearchAnswerOf,
  type RawDiscoveredItem,
} from './shapes.js';

const API_VERSION = '7.1';
/** The version a work item's comments are read with: Azure DevOps has them only in preview, and refuses `7.1` (seen live). */
const COMMENTS_API_VERSION = '7.1-preview.4';
/** Azure DevOps reads at most 200 work items in one batch. */
const BATCH = 200;

/** The two clients discovery reads with: the organization's, and its search service's (`searchOrganizationUrl`). */
export interface DiscoveryClients {
  organization: AdoClient;
  /** Null where the search service's address is not known: a search is then refused, as by Azure DevOps. */
  search: AdoClient | null;
}

/** The clients for an organization, each signing in with `credential` on every request. */
export function discoveryClients(organizationUrl: string, credential: () => Promise<AdoCredential>, fetchImpl?: typeof fetch): DiscoveryClients {
  const searchUrl = searchOrganizationUrl(organizationUrl);
  return {
    organization: new AdoClient({ organizationUrl, credential, ...(fetchImpl ? { fetch: fetchImpl } : {}) }),
    search: searchUrl ? new AdoClient({ organizationUrl: searchUrl, credential, ...(fetchImpl ? { fetch: fetchImpl } : {}) }) : null,
  };
}

/**
 * What the discovery tools read of Azure DevOps, through the reader identity's clients. Only
 * GETs, and the POSTs that search and read a batch of work items: nothing here changes anything.
 * Each answer is read by `shapes.ts`. A path not found once the commit is known is an answer;
 * every other refusal is thrown, as `AdoHttpError`, for the tool to tell the agent.
 */
export class AdoDiscovery implements DiscoveryGateway {
  constructor(private readonly clients: DiscoveryClients) {}

  async searchCode(search: { text: string; project?: string; repo?: string; top: number }, signal?: AbortSignal): Promise<CodeSearchAnswer> {
    const filters = { ...(search.project ? { Project: [search.project] } : {}), ...(search.repo ? { Repository: [search.repo] } : {}) };
    const raw = await this.searchClient('search/codesearchresults').post<unknown>('search/codesearchresults', {
      query: { 'api-version': API_VERSION },
      body: { searchText: search.text, $top: search.top, $skip: 0, ...(Object.keys(filters).length > 0 ? { filters } : {}) },
      ...(signal ? { signal } : {}),
    });
    return codeSearchAnswerOf(raw);
  }

  async searchWorkItems(search: { text: string; project?: string; top: number }, signal?: AbortSignal): Promise<WorkItemSearchAnswer> {
    const raw = await this.searchClient('search/workitemsearchresults').post<unknown>('search/workitemsearchresults', {
      query: { 'api-version': API_VERSION },
      body: { searchText: search.text, $top: search.top, $skip: 0, ...(search.project ? { filters: { 'System.TeamProject': [search.project] } } : {}) },
      ...(signal ? { signal } : {}),
    });
    return workItemSearchAnswerOf(raw);
  }

  async readWorkItem(id: number, signal?: AbortSignal): Promise<DiscoveredWorkItem> {
    const raw = await this.clients.organization.get<RawDiscoveredItem>(`wit/workitems/${id}`, { query: { $expand: 'relations', 'api-version': API_VERSION }, ...(signal ? { signal } : {}) });
    return this.wholeItem(id, raw, signal);
  }

  async readWorkItemAt(id: number, rev: number, signal?: AbortSignal): Promise<DiscoveredWorkItem> {
    const raw = await this.clients.organization.get<RawDiscoveredItem>(`wit/workitems/${id}/revisions/${rev}`, { query: { $expand: 'relations', 'api-version': API_VERSION }, ...(signal ? { signal } : {}) });
    return this.wholeItem(id, raw, signal);
  }

  /** A work item read whole from its answer: what its fields are, where its state falls, and what its links lead to. */
  private async wholeItem(id: number, raw: RawDiscoveredItem, signal: AbortSignal | undefined): Promise<DiscoveredWorkItem> {
    const client = this.clients.organization;
    const fields = raw.fields ?? {};
    const project = typeof fields['System.TeamProject'] === 'string' ? fields['System.TeamProject'] : '';
    const type = typeof fields['System.WorkItemType'] === 'string' ? fields['System.WorkItemType'] : '';
    const linked = [...new Set((raw.relations ?? []).map((relation) => /\/workitems\/(\d+)$/i.exec(relation.url ?? '')?.[1]).filter((each) => each !== undefined).map(Number))].slice(0, BATCH);
    // What the item's text is in and where its state falls, and what its links lead to: each can fail, and then the item is read without it.
    const [fieldInfo, typeInfo, details] = await Promise.all([
      optional(client.get<unknown>('wit/fields', { query: { 'api-version': API_VERSION }, ...(signal ? { signal } : {}) }).then((answer): Map<string, FieldInfo> | null => {
        const info = fieldInfoOf(answer);
        return info.size > 0 ? info : null;
      }), null),
      project && type ? optional(client.get<unknown>(`wit/workitemtypes/${encodeURIComponent(type)}`, { project, query: { 'api-version': API_VERSION }, ...(signal ? { signal } : {}) }).then((answer): TypeInfo | null => typeInfoOf(answer)), null) : Promise.resolve(null),
      linked.length > 0
        ? optional(client.post<unknown>('wit/workitemsbatch', { query: { 'api-version': API_VERSION }, body: { ids: linked, fields: ['System.Title', 'System.WorkItemType', 'System.State'], errorPolicy: 'omit' }, ...(signal ? { signal } : {}) }).then(itemDetailsOf), new Map())
        : Promise.resolve(new Map<number, { title: string; type: string; state: string }>()),
    ]);
    return discoveredWorkItem({ ...raw, id: raw.id ?? id }, fieldInfo, typeInfo, details);
  }

  async listRepos(project: string | null, signal?: AbortSignal): Promise<DiscoveredRepo[]> {
    const raw = await this.clients.organization.get<unknown>('git/repositories', { ...(project ? { project } : {}), query: { 'api-version': API_VERSION }, ...(signal ? { signal } : {}) });
    return reposOf(raw);
  }

  async readFile(at: { project: string; repo: string; path: string; ref: string | null; maxBytes: number }, signal?: AbortSignal): Promise<DiscoveredFile> {
    const resolved = await this.resolve(at.project, at.repo, at.ref, signal);
    if ('kind' in resolved && resolved.kind === 'no-ref') {
      return resolved;
    }
    const place = resolved as ReadAt;
    const read: ReadAt = { ...place, path: repoPath(at.path) };
    try {
      const file = await this.clients.organization.download(`git/repositories/${encodeURIComponent(at.repo)}/items`, {
        project: at.project,
        query: { path: read.path, 'versionDescriptor.versionType': 'commit', 'versionDescriptor.version': read.ref.commit, $format: 'octetStream', download: 'true', 'api-version': API_VERSION },
        maxBytes: at.maxBytes,
        ...(signal ? { signal } : {}),
      });
      if (isFolderAnswer(file.contentType, file.bytes)) {
        return { ...read, kind: 'folder' };
      }
      return { ...read, kind: 'file', bytes: file.bytes.byteLength, text: textOf(file.bytes) };
    } catch (error) {
      if (error instanceof AdoFileTooLargeError) {
        return { ...read, kind: 'too-large', maxBytes: at.maxBytes };
      }
      const missing = notThere(error, at);
      if (missing) {
        return missing === 'path' ? { ...read, kind: 'missing' } : missing;
      }
      throw error;
    }
  }

  async listFolder(at: { project: string; repo: string; path: string; ref: string | null }, signal?: AbortSignal): Promise<DiscoveredFolder> {
    const resolved = await this.resolve(at.project, at.repo, at.ref, signal);
    if ('kind' in resolved && resolved.kind === 'no-ref') {
      return resolved;
    }
    const read: ReadAt = { ...(resolved as ReadAt), path: repoPath(at.path) };
    try {
      const raw = await this.clients.organization.get<unknown>(`git/repositories/${encodeURIComponent(at.repo)}/items`, {
        project: at.project,
        query: { scopePath: read.path, recursionLevel: 'OneLevel', 'versionDescriptor.versionType': 'commit', 'versionDescriptor.version': read.ref.commit, 'api-version': API_VERSION },
        ...(signal ? { signal } : {}),
      });
      const folder = folderOf(raw, read.path);
      return folder.self === 'file' ? { ...read, kind: 'file' } : folder.self === null && folder.entries.length === 0 ? { ...read, kind: 'missing' } : { ...read, kind: 'folder', entries: folder.entries };
    } catch (error) {
      const missing = notThere(error, at);
      if (missing) {
        return missing === 'path' ? { ...read, kind: 'missing' } : missing;
      }
      throw error;
    }
  }

  /**
   * The commit a branch, a tag or a commit ID is, in a repo: the default branch's head when no
   * ref is given, a branch before a tag of the same name. A repo that is not there, or that the
   * identity may not read, is a refusal, thrown; a ref that is none of the repo's is an answer.
   */
  private async resolve(project: string, repo: string, ref: string | null, signal: AbortSignal | undefined): Promise<Omit<ReadAt, 'path'> | { kind: 'no-ref'; project: string; repo: string; ref: string | null }> {
    const client = this.clients.organization;
    const options = { project, ...(signal ? { signal } : {}) };
    const base = `git/repositories/${encodeURIComponent(repo)}`;
    let wanted = ref;
    if (wanted === null) {
      const found = await client.get<{ defaultBranch?: string }>(base, { ...options, query: { 'api-version': API_VERSION } });
      if (!found.defaultBranch) {
        return { kind: 'no-ref', project, repo, ref: null };
      }
      wanted = `refs/heads/${branchName(found.defaultBranch)}`;
    }
    for (const lookup of refLookups(wanted)) {
      if (lookup.kind === 'commit') {
        return { project, repo, ref: { kind: 'commit', name: lookup.commit, commit: lookup.commit } };
      }
      const raw = await client.get<unknown>(`${base}/refs`, { ...options, query: { filter: `${lookup.kind === 'branch' ? 'heads' : 'tags'}/${lookup.name}`, peelTags: 'true', 'api-version': API_VERSION } });
      const commit = refCommit(raw, lookup.kind, lookup.name);
      if (commit) {
        const resolved: ResolvedRef = { kind: lookup.kind, name: lookup.name, commit };
        return { project, repo, ref: resolved };
      }
    }
    return { kind: 'no-ref', project, repo, ref };
  }

  async searchWiki(search: { text: string; project?: string; top: number }, signal?: AbortSignal): Promise<WikiSearchAnswer> {
    const raw = await this.searchClient('search/wikisearchresults').post<unknown>('search/wikisearchresults', {
      query: { 'api-version': API_VERSION },
      body: { searchText: search.text, $top: search.top, $skip: 0, ...(search.project ? { filters: { Project: [search.project] } } : {}) },
      ...(signal ? { signal } : {}),
    });
    return wikiSearchAnswerOf(raw);
  }

  async readWikiPage(at: { project: string; wiki: string | null; path: string }, signal?: AbortSignal): Promise<DiscoveredWikiPage> {
    const client = this.clients.organization;
    let wiki = at.wiki;
    if (wiki === null) {
      // A project's own wiki is named for the project as it was when the wiki was made, so it is found by its type, never by its name (seen live).
      const wikis = wikisOf(await client.get<unknown>('wiki/wikis', { project: at.project, query: { 'api-version': API_VERSION }, ...(signal ? { signal } : {}) }));
      const own = wikis.find((each) => each.type === 'projectWiki');
      if (!own) {
        return { kind: 'no-wiki', project: at.project, wikis: wikis.map((each) => each.name) };
      }
      wiki = own.name;
    }
    const path = repoPath(at.path);
    try {
      const raw = await client.get<unknown>(`wiki/wikis/${encodeURIComponent(wiki)}/pages`, {
        project: at.project,
        query: { path, recursionLevel: 'oneLevel', includeContent: 'true', 'api-version': API_VERSION },
        ...(signal ? { signal } : {}),
      });
      return { kind: 'page', project: at.project, wiki, ...wikiPageOf(raw) };
    } catch (error) {
      if (error instanceof AdoHttpError && error.status === 404 && error.typeKey === 'WikiPageNotFoundException') {
        return { kind: 'missing', project: at.project, wiki, path };
      }
      throw error;
    }
  }

  async listPipelineRuns(query: { project: string; pipeline: number | null; branch: string | null; result: string | null; top: number }, signal?: AbortSignal): Promise<DiscoveredRun[]> {
    const raw = await this.clients.organization.get<unknown>('build/builds', {
      project: query.project,
      query: {
        $top: query.top,
        queryOrder: 'queueTimeDescending',
        ...(query.pipeline !== null ? { definitions: query.pipeline } : {}),
        ...(query.branch ? { branchName: query.branch } : {}),
        ...(query.result ? { resultFilter: query.result } : {}),
        'api-version': API_VERSION,
      },
      ...(signal ? { signal } : {}),
    });
    return runsOf(raw);
  }

  async readPipelineRun(at: { project: string; run: number; steps: number; lines: number }, signal?: AbortSignal): Promise<DiscoveredRunDetail> {
    const raw = await this.clients.organization.get<unknown>(`build/builds/${at.run}`, { project: at.project, query: { 'api-version': API_VERSION }, ...(signal ? { signal } : {}) });
    const run = runOf(raw);
    // The failed steps are read as the fix and review stages read them, with the reader's client; a run not finished has none yet.
    const failed = run.status === 'completed' ? await new AdoBuilds(this.clients.organization).failedSteps(at.project, at.run, { steps: at.steps, lines: at.lines }, signal) : { steps: [], total: 0 };
    return { ...run, failed, refused: refusedToStart(raw) };
  }

  async listPullRequests(query: { project: string; repo: string; status: PullRequestStatusFilter; title: string | null; top: number }, signal?: AbortSignal): Promise<DiscoveredPullRequest[]> {
    const raw = await this.clients.organization.get<unknown>(`git/repositories/${encodeURIComponent(query.repo)}/pullrequests`, {
      project: query.project,
      // Azure DevOps finds the title's words itself, any case (seen live); without a status it lists only active ones.
      query: { 'searchCriteria.status': query.status, ...(query.title ? { 'searchCriteria.title': query.title } : {}), $top: query.top, 'api-version': API_VERSION },
      ...(signal ? { signal } : {}),
    });
    return pullRequestsOf(raw);
  }

  async readPullRequest(at: { project: string; repo: string; id: number }, signal?: AbortSignal): Promise<DiscoveredPullRequestDetail> {
    const base = `git/repositories/${encodeURIComponent(at.repo)}/pullrequests/${at.id}`;
    const options = { project: at.project, query: { 'api-version': API_VERSION }, ...(signal ? { signal } : {}) };
    const [raw, threads] = await Promise.all([this.clients.organization.get<unknown>(base, options), this.clients.organization.get<unknown>(`${base}/threads`, options)]);
    return pullRequestDetailOf(raw, threads);
  }

  async readWorkItemComments(id: number, top: number, signal?: AbortSignal): Promise<DiscoveredComments> {
    const client = this.clients.organization;
    // Comments are read in the item's project, which Azure DevOps needs in the address: found from the item, read by its ID alone.
    const item = await client.get<RawDiscoveredItem>(`wit/workitems/${id}`, { query: { fields: 'System.TeamProject', 'api-version': API_VERSION }, ...(signal ? { signal } : {}) });
    const named = item.fields?.['System.TeamProject'];
    const project = typeof named === 'string' ? named : '';
    const raw = await client.get<unknown>(`wit/workItems/${id}/comments`, { project, query: { $top: top, order: 'desc', 'api-version': COMMENTS_API_VERSION }, ...(signal ? { signal } : {}) });
    return commentsOf(raw, id, project);
  }

  private searchClient(path: string): AdoClient {
    if (!this.clients.search) {
      throw new AdoHttpError(404, 'POST', path, "this organization's search service is not at a known address, so Code Search, work item search and wiki search are not available", NO_SEARCH_SERVICE);
    }
    return this.clients.search;
  }
}

/**
 * What a 404 for an item at a commit says is not there: the commit, when the repo has no such
 * commit (a commit ID is read as it is given, never looked up first), or the path, when Azure
 * DevOps says the item is not found; null for any other refusal, such as a project or a repo
 * that is not there, which the agent is to be told of as a refusal.
 */
function notThere(error: unknown, at: { project: string; repo: string; ref: string | null }): 'path' | NoRef | null {
  if (!(error instanceof AdoHttpError) || error.status !== 404) {
    return null;
  }
  switch (error.typeKey) {
    case 'GitItemNotFoundException':
      return 'path';
    case 'GitCommitDoesNotExistException':
      return { kind: 'no-ref', project: at.project, repo: at.repo, ref: at.ref };
    default:
      return null;
  }
}

/** The work's result, or `fallback` when Azure DevOps refused it: something the answer can do without. */
async function optional<T>(work: Promise<T>, fallback: T): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof AdoHttpError) {
      return fallback;
    }
    throw error;
  }
}
