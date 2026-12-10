// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import {
  MAX_PULL_REQUEST_DESCRIPTION_CHARS,
  MERGE_STATUSES,
  SHORTENED_NOTE,
  type MergeStatus,
  type NewPullRequest,
  type OpenPullRequest,
  type OpenReviewThread,
  type PullRequestCompletion,
  type PullRequestGateway,
  type PullRequestLocation,
  type PullRequestRef,
  type PullRequestState,
  type ReviewThread,
  type ThreadReply,
  type ThreadStatus,
  type WorkItemLinkOutcome,
} from '../orchestrator/ports.js';
import type { AdoClient } from './client.js';

const API_VERSION = '7.1';
const REF_PREFIX = 'refs/heads/';
/** A thread's status as Azure DevOps takes it in a request: the numbers of its CommentThreadStatus. It answers with the names. */
const STATUS_NUMBER: Record<ThreadStatus, number> = { active: 1, fixed: 2, closed: 4 };
/** A comment of the type people write, as against the entries Azure DevOps adds itself. */
const TEXT_COMMENT = 1;
/** Comments are numbered within their thread, from 1: the number of a thread's first comment when it was not read. */
const FIRST_COMMENT_ID = 1;

interface RawPullRequest {
  pullRequestId: number;
  sourceRefName?: string;
  targetRefName?: string;
  isDraft?: boolean;
  status?: string;
  reviewers?: { id?: string; displayName?: string; uniqueName?: string; vote?: number; isContainer?: boolean }[];
  /** By its name, as the service answers; a number where it gives its enum's value. */
  mergeStatus?: string | number;
  lastMergeSourceCommit?: { commitId?: string } | null;
  lastMergeTargetCommit?: { commitId?: string } | null;
  lastMergeCommit?: { commitId?: string } | null;
  /** Who completed or abandoned it, and when; absent while it is open. */
  closedBy?: { id?: string; displayName?: string; uniqueName?: string } | null;
  closedDate?: string;
  /** The repo it is in, and the repo's project, by their IDs: what a link to it from a work item names. */
  repository?: { id?: string; project?: { id?: string } };
}

/** One file a pull request conflicts in, as the conflicts list gives it. */
interface RawConflict {
  conflictPath?: string;
}

interface RawThread {
  id: number;
  status?: string | number;
  isDeleted?: boolean;
  threadContext?: { filePath?: string; rightFileStart?: { line?: number }; leftFileStart?: { line?: number } } | null;
  comments?: { id?: number; content?: string; commentType?: string | number; isDeleted?: boolean; author?: { displayName?: string; uniqueName?: string } }[];
}

/** Pull requests in Azure DevOps, as the factory needs them. */
export class AdoPullRequests implements PullRequestGateway {
  constructor(
    private readonly client: AdoClient,
    private readonly organizationUrl: string,
  ) {}

  /** The open pull request whose source is `sourceBranch`, or null if there is none. */
  async findOpen(location: { project: string; repo: string; sourceBranch: string }): Promise<OpenPullRequest | null> {
    const found = await this.client.get<{ value: RawPullRequest[] }>(this.path(location.repo), {
      project: location.project,
      query: {
        'searchCriteria.sourceRefName': `${REF_PREFIX}${location.sourceBranch}`,
        'searchCriteria.status': 'active',
        $top: 1,
        'api-version': API_VERSION,
      },
    });
    const open = found.value[0];
    if (!open) {
      return null;
    }
    return {
      id: open.pullRequestId,
      url: this.webUrl(location, open.pullRequestId),
      created: false,
      targetBranch: stripRef(open.targetRefName ?? ''),
    };
  }

  /**
   * Opens a pull request for the branch, linked to the work item: a draft, or one that is
   * ready for review, as the request says. If the branch already has an open pull request,
   * that one is returned unchanged, draft or not, so running a stage again adds commits to
   * the same review.
   */
  async ensureOpen(request: NewPullRequest): Promise<PullRequestRef> {
    const existing = await this.findOpen(request);
    if (existing) {
      return { id: existing.id, url: existing.url, created: false };
    }
    const created = await this.client.post<RawPullRequest>(this.path(request.repo), {
      project: request.project,
      query: { 'api-version': API_VERSION },
      body: {
        sourceRefName: `${REF_PREFIX}${request.sourceBranch}`,
        targetRefName: `${REF_PREFIX}${request.targetBranch}`,
        title: request.title,
        description: fitDescription(request.description),
        isDraft: request.draft,
        workItemRefs: [{ id: String(request.workItemId) }],
      },
    });
    const opened: PullRequestRef = { id: created.pullRequestId, url: this.webUrl(request, created.pullRequestId), created: true };
    if (request.reviewer) {
      // The pull request exists whatever happens here, so a reviewer who cannot be added is reported, not thrown.
      opened.reviewer = await this.client
        .request<unknown>('PUT', `${this.path(request.repo)}/${created.pullRequestId}/reviewers/${encodeURIComponent(request.reviewer.id)}`, {
          project: request.project,
          query: { 'api-version': API_VERSION },
          body: { vote: 0, isRequired: request.reviewer.required },
        })
        .then(
          () => 'added' as const,
          () => 'failed' as const,
        );
    }
    // Azure DevOps has been seen to open one without the link `workItemRefs` asks for (pull request 224 in
    // Contoso Web), so it is checked, and added when missing. The pull request exists either way: reported, not thrown.
    opened.workItemLink = await this.ensureLinked(request, created).catch(() => 'failed' as const);
    return opened;
  }

  /** The work items a pull request is linked to, by ID, as its Work items list shows them. */
  private async linkedWorkItems(location: { project: string; repo: string }, pullRequestId: number): Promise<number[]> {
    const found = await this.client.get<{ value?: { id?: string | number }[] }>(`${this.path(location.repo)}/${pullRequestId}/workitems`, {
      project: location.project,
      query: { 'api-version': API_VERSION },
    });
    return (found.value ?? []).map((entry) => Number(entry.id)).filter((id) => Number.isInteger(id));
  }

  /** Makes sure the pull request just created is linked to the request's work item, adding the link as a person would when it is not. */
  private async ensureLinked(request: NewPullRequest, created: RawPullRequest): Promise<WorkItemLinkOutcome> {
    if ((await this.linkedWorkItems(request, created.pullRequestId)).includes(request.workItemId)) {
      return 'linked';
    }
    const projectId = created.repository?.project?.id;
    const repoId = created.repository?.id;
    if (!projectId || !repoId) {
      return 'failed';
    }
    try {
      await this.client.patch<unknown>(`wit/workitems/${request.workItemId}`, {
        project: request.project,
        query: { 'api-version': API_VERSION },
        contentType: 'application/json-patch+json',
        body: [{ op: 'add', path: '/relations/-', value: { rel: 'ArtifactLink', url: pullRequestArtifactUrl(projectId, repoId, created.pullRequestId), attributes: { name: 'Pull Request' } } }],
      });
      return 'added';
    } catch {
      // Refused, perhaps because the link arrived in the meantime: what counts is whether it is there now.
      return (await this.linkedWorkItems(request, created.pullRequestId)).includes(request.workItemId) ? 'linked' : 'failed';
    }
  }

  /** Adds a label (Azure DevOps also calls it a tag) to a pull request. Adding one it already has changes nothing. */
  async addLabel(location: PullRequestLocation, name: string): Promise<void> {
    await this.client.post<unknown>(`${this.path(location.repo)}/${location.pullRequestId}/labels`, {
      project: location.project,
      query: { 'api-version': API_VERSION },
      body: { name },
    });
  }

  /**
   * Reads one pull request: whether it is active, completed or abandoned, each reviewer's
   * vote, and what Azure DevOps last made of merging it. Any other status Azure DevOps gives
   * counts as active, and a merge status it gives that is not known counts as `notSet`. A
   * group among the reviewers is left out, because its vote only repeats a member's.
   */
  async getState(location: PullRequestLocation): Promise<PullRequestState> {
    const found = await this.client.get<RawPullRequest>(`${this.path(location.repo)}/${location.pullRequestId}`, {
      project: location.project,
      query: { 'api-version': API_VERSION },
    });
    return stateOf(found);
  }

  /**
   * Completes a pull request: sets its status to completed for the head of its branch the
   * caller read, with the options that leave its work items as they are and say whether its
   * branch is deleted. Azure DevOps answers with the pull request before the merge is done, so
   * the state given back may still be active. Not checked against the real service yet
   * (docs/live-checks.md).
   */
  async complete(location: PullRequestLocation, completion: PullRequestCompletion): Promise<PullRequestState> {
    const answered = await this.client.patch<RawPullRequest>(`${this.path(location.repo)}/${location.pullRequestId}`, {
      project: location.project,
      query: { 'api-version': API_VERSION },
      body: {
        status: 'completed',
        lastMergeSourceCommit: { commitId: completion.sourceCommit },
        completionOptions: { transitionWorkItems: completion.transitionWorkItems, deleteSourceBranch: completion.deleteSourceBranch },
      },
    });
    return stateOf(answered);
  }

  /**
   * Publishes a draft pull request: sets `isDraft` to false, and nothing else. Azure DevOps
   * completes no draft, so a draft is published before the factory completes it. A pull request
   * that is not a draft is left as it was. Not checked against the real service yet
   * (docs/live-checks.md).
   */
  async publish(location: PullRequestLocation): Promise<void> {
    await this.client.patch<RawPullRequest>(`${this.path(location.repo)}/${location.pullRequestId}`, {
      project: location.project,
      query: { 'api-version': API_VERSION },
      body: { isDraft: false },
    });
  }

  /**
   * Replaces the pull request's description, and nothing else, shortened to the limit as a new
   * one's is. Not checked against the real service yet (docs/live-checks.md).
   */
  async updateDescription(location: PullRequestLocation, description: string): Promise<void> {
    await this.client.patch<RawPullRequest>(`${this.path(location.repo)}/${location.pullRequestId}`, {
      project: location.project,
      query: { 'api-version': API_VERSION },
      body: { description: fitDescription(description) },
    });
  }

  /**
   * The files a pull request conflicts in: the unresolved entries of its conflicts list, each
   * by its path from the root of the repo, once, in the order Azure DevOps gives them. An
   * entry with no path, such as some kinds of rename, is left out.
   */
  async listConflicts(location: PullRequestLocation): Promise<string[]> {
    const found = await this.client.get<{ value?: RawConflict[] }>(`${this.path(location.repo)}/${location.pullRequestId}/conflicts`, {
      project: location.project,
      query: { excludeResolved: 'true', 'api-version': API_VERSION },
    });
    const paths = (found.value ?? []).map((conflict) => (conflict.conflictPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '')).filter((path) => path.length > 0);
    return [...new Set(paths)];
  }

  /**
   * Asks Azure DevOps to work the merge out again: an update with `mergeStatus: queued` and
   * nothing else, as its "Restart merge" does (bug 754).
   */
  async restartMerge(location: PullRequestLocation): Promise<void> {
    await this.client.patch<RawPullRequest>(`${this.path(location.repo)}/${location.pullRequestId}`, {
      project: location.project,
      query: { 'api-version': API_VERSION },
      body: { mergeStatus: 'queued' },
    });
  }

  /**
   * The commit a branch is at, from the repo's refs. The filter matches every ref whose name
   * begins with it, so the branch is picked out by its whole name.
   */
  async branchHead(location: { project: string; repo: string; branch: string }): Promise<string | null> {
    const found = await this.client.get<{ value?: { name?: string; objectId?: string }[] }>(`git/repositories/${encodeURIComponent(location.repo)}/refs`, {
      project: location.project,
      query: { filter: `heads/${location.branch}`, 'api-version': API_VERSION },
    });
    return found.value?.find((ref) => ref.name === `refs/heads/${location.branch}`)?.objectId || null;
  }

  /**
   * Starts a comment thread on a pull request. With a file and line it is attached to
   * that line of the new version of the file; otherwise it is a general comment. It is
   * active unless another status is asked for.
   */
  async addThread(location: PullRequestLocation, thread: ReviewThread): Promise<void> {
    const anchored = thread.filePath !== undefined && thread.line !== undefined && thread.line > 0;
    await this.client.post<unknown>(`${this.path(location.repo)}/${location.pullRequestId}/threads`, {
      project: location.project,
      query: { 'api-version': API_VERSION },
      body: {
        comments: [{ parentCommentId: 0, content: thread.content, commentType: TEXT_COMMENT }],
        status: STATUS_NUMBER[thread.status ?? 'active'],
        ...(anchored
          ? {
              threadContext: {
                filePath: `/${thread.filePath!.replace(/\\/g, '/').replace(/^\/+/, '')}`,
                rightFileStart: { line: thread.line, offset: 1 },
                rightFileEnd: { line: thread.line, offset: 1 },
              },
            }
          : {}),
      },
    });
  }

  /** Adds a comment to a thread, as an answer to its first comment. The thread's status is left as it is. */
  async replyToThread(location: PullRequestLocation, reply: ThreadReply): Promise<void> {
    await this.client.post<unknown>(`${this.path(location.repo)}/${location.pullRequestId}/threads/${reply.threadId}/comments`, {
      project: location.project,
      query: { 'api-version': API_VERSION },
      body: { content: reply.content, parentCommentId: reply.parentCommentId ?? FIRST_COMMENT_ID, commentType: TEXT_COMMENT },
    });
  }

  /** Sets a thread's status and nothing else about it. */
  async setThreadStatus(location: PullRequestLocation, threadId: number, status: ThreadStatus): Promise<void> {
    await this.client.patch<unknown>(`${this.path(location.repo)}/${location.pullRequestId}/threads/${threadId}`, {
      project: location.project,
      query: { 'api-version': API_VERSION },
      body: { status: STATUS_NUMBER[status] },
    });
  }

  /**
   * The threads on a pull request that are still open: active or pending, not deleted,
   * with at least one comment a person or the factory wrote. Status changes, votes and
   * other system entries are left out.
   */
  async listOpenThreads(location: PullRequestLocation): Promise<OpenReviewThread[]> {
    const found = await this.client.get<{ value: RawThread[] }>(`${this.path(location.repo)}/${location.pullRequestId}/threads`, {
      project: location.project,
      query: { 'api-version': API_VERSION },
    });
    const threads: OpenReviewThread[] = [];
    for (const thread of found.value) {
      const status = String(thread.status ?? '').toLowerCase();
      if (thread.isDeleted || (status !== 'active' && status !== 'pending')) {
        continue;
      }
      const written = thread.comments ?? [];
      const comments = written
        .filter((comment) => !comment.isDeleted && String(comment.commentType ?? 'text').toLowerCase() === 'text' && (comment.content ?? '').trim().length > 0)
        .map((comment) => ({ author: comment.author?.displayName ?? comment.author?.uniqueName ?? 'someone', text: comment.content!.trim() }));
      if (comments.length === 0) {
        continue;
      }
      const filePath = thread.threadContext?.filePath?.replace(/^\/+/, '');
      const line = thread.threadContext?.rightFileStart?.line ?? thread.threadContext?.leftFileStart?.line;
      // A reply names the thread's first comment, whatever it is: the lowest number among them.
      const ids = written.map((comment) => comment.id).filter((id): id is number => typeof id === 'number' && id > 0);
      const firstCommentId = ids.length > 0 ? Math.min(...ids) : undefined;
      threads.push({ id: thread.id, ...(filePath ? { filePath } : {}), ...(line ? { line } : {}), ...(firstCommentId ? { firstCommentId } : {}), comments });
    }
    return threads.sort((a, b) => a.id - b.id);
  }

  private path(repo: string): string {
    return `git/repositories/${encodeURIComponent(repo)}/pullrequests`;
  }

  private webUrl(location: { project: string; repo: string }, id: number): string {
    const base = this.organizationUrl.replace(/\/+$/, '');
    return `${base}/${encodeURIComponent(location.project)}/_git/${encodeURIComponent(location.repo)}/pullrequest/${id}`;
  }
}

/** A pull request as the factory reads it, from what Azure DevOps answers for one. */
function stateOf(found: RawPullRequest): PullRequestState {
  const status = String(found.status ?? '').toLowerCase();
  return {
    status: status === 'completed' || status === 'abandoned' ? status : 'active',
    reviewers: (found.reviewers ?? [])
      .filter((reviewer) => typeof reviewer.id === 'string' && reviewer.id.length > 0 && reviewer.isContainer !== true)
      .map((reviewer) => ({
        id: reviewer.id!,
        name: reviewer.displayName ?? reviewer.uniqueName ?? 'a reviewer',
        uniqueName: reviewer.uniqueName ?? '',
        vote: typeof reviewer.vote === 'number' ? reviewer.vote : 0,
      })),
    mergeStatus: mergeStatusOf(found.mergeStatus),
    sourceCommit: found.lastMergeSourceCommit?.commitId || null,
    targetCommit: found.lastMergeTargetCommit?.commitId || null,
    mergeCommit: found.lastMergeCommit?.commitId || null,
    ...(typeof found.isDraft === 'boolean' ? { isDraft: found.isDraft } : {}),
    targetBranch: stripRef(found.targetRefName ?? ''),
    closed: status === 'completed' || status === 'abandoned' ? closedOf(found) : null,
  };
}

/** Who closed a pull request and when, as Azure DevOps gives them; null when it names nobody. */
function closedOf(found: RawPullRequest): PullRequestState['closed'] {
  const by = found.closedBy;
  if (!by?.id) {
    return null;
  }
  return { by: { id: by.id, name: by.displayName ?? by.uniqueName ?? 'someone', uniqueName: by.uniqueName ?? '' }, at: found.closedDate ?? '' };
}

/** A merge status as Azure DevOps gives it, by name or by its enum's number; one it does not know is `notSet`. */
function mergeStatusOf(raw: string | number | undefined): MergeStatus {
  if (typeof raw === 'number') {
    return MERGE_STATUSES[raw] ?? 'notSet';
  }
  return MERGE_STATUSES.find((status) => status.toLowerCase() === String(raw ?? '').toLowerCase()) ?? 'notSet';
}

/** The address a work item's link names a pull request by: its project's and repo's IDs and its number, the slashes between them escaped. */
export function pullRequestArtifactUrl(projectId: string, repoId: string, pullRequestId: number): string {
  return `vstfs:///Git/PullRequestId/${projectId}%2F${repoId}%2F${pullRequestId}`;
}

const stripRef = (ref: string) => (ref.startsWith(REF_PREFIX) ? ref.slice(REF_PREFIX.length) : ref);

/** Shortens a description to the limit and says so, instead of letting the request fail or cutting silently. */
function fitDescription(description: string): string {
  if (description.length <= MAX_PULL_REQUEST_DESCRIPTION_CHARS) {
    return description;
  }
  return description.slice(0, MAX_PULL_REQUEST_DESCRIPTION_CHARS - SHORTENED_NOTE.length).trimEnd() + SHORTENED_NOTE;
}
