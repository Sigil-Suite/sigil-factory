// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { pullRequestArtifactUrl } from '../../ado/pull-requests.js';
import { messageOf } from '../../errors.js';
import { isGone, WAITING_FOR_AUTHOR } from '../../orchestrator/pull-request-watch.js';
import { FACTORY_PULL_REQUEST_LABEL } from '../../orchestrator/tags.js';
import { Skip, type Check } from '../runner.js';
import { API, service, type AdoLiveContext, type RawStoredThread } from './context.js';

/** The branch and the draft pull request: pushed, opened, labelled, read, voted on, given threads and replies, and abandoned. */

export const missingPullRequest = ({ project, repo, pullRequests }: AdoLiveContext): Check => ({
  id: 'missing-pull-request',
  service,
  title: 'A pull request that does not exist is read as not found (404)',
  run: async () => {
    // No pull request has this number: they are numbered from 1 across the organization.
    const read = await pullRequests.getState({ project, repo, pullRequestId: 2_147_483_647 }).then(
      () => null,
      (error: unknown) => error,
    );
    if (read === null) {
      throw new Error('a pull request with a number no pull request has was read');
    }
    if (!isGone(read)) {
      throw new Error(`reading a pull request that does not exist did not fail with 404: ${messageOf(read)}`);
    }
  },
});

export const push = ({ target, client, project, repo, runId, branch, workspace, found }: AdoLiveContext): Check => ({
  id: 'push',
  service,
  title: `The repo "${repo}" is cloned, and a commit is pushed on a new branch`,
  creates: `the branch ${branch} in ${repo} (if the repo's pipeline builds factory/* branches, the push starts a run of it)`,
  run: async (context) => {
    const prepared = await target.workspaces.prepare(workspace, { branch });
    context.cleanup('the local workspace', () => target.workspaces.remove(workspace));
    fs.writeFileSync(path.join(prepared.path, `live-check-${runId}.md`), `Written by the Sigil Factory live checks, run ${runId}. Safe to delete.\n`);
    const committed = await target.workspaces.commitAll(workspace, prepared.baseBranch, `Live check ${runId}\n\nWritten by the Sigil Factory live checks.`);
    if (committed.commitsAhead !== 1) {
      throw new Error(`expected one commit ahead of ${prepared.baseBranch}, found ${committed.commitsAhead}`);
    }
    found.baseBranch = prepared.baseBranch;
    found.pushedCommit = committed.commit;
    await target.workspaces.push(workspace, branch);
    context.cleanup(`the branch ${branch} in ${repo}`, () =>
      client
        .post<unknown>(`git/repositories/${encodeURIComponent(repo)}/refs`, {
          project,
          query: { 'api-version': API },
          body: [{ name: `refs/heads/${branch}`, oldObjectId: committed.commit, newObjectId: '0'.repeat(40) }],
        })
        .then(() => undefined),
    );
    return `onto ${prepared.baseBranch}`;
  },
});

export const pullRequest = ({ client, project, repo, runId, branch, pullRequests, found }: AdoLiveContext): Check => ({
  id: 'pull-request',
  service,
  title: 'A draft pull request is opened, linked to the work item as the factory would link it, with its owner as a reviewer',
  creates: 'a draft pull request, abandoned at the end',
  needs: ['push', 'context'],
  run: async (context) => {
    // The reviewer is the work item's owner as the factory read it, exactly as a real job asks for one.
    const reviewer = found.owner ? { ...found.owner, required: false } : undefined;
    // Always a draft: one that is ready for review can notify its reviewers and start a pipeline, which a check must not.
    const opened = await pullRequests.ensureOpen({
      project,
      repo,
      sourceBranch: branch,
      targetBranch: found.baseBranch,
      title: `Sigil Factory live check ${runId}`,
      description: 'Opened by the factory live checks. It is abandoned when they finish.',
      workItemId: found.itemId,
      draft: true,
      reviewer,
    });
    found.pullRequest = opened;
    context.cleanup(`pull request ${opened.id} in ${repo}`, async () => {
      // A later check abandons it to read it back as abandoned; then there is nothing left to do.
      if (!found.abandoned) {
        await client.patch<unknown>(`git/repositories/${encodeURIComponent(repo)}/pullrequests/${opened.id}`, { project, query: { 'api-version': API }, body: { status: 'abandoned' } });
      }
    });
    if (!opened.created) {
      throw new Error(`pull request ${opened.id} already existed for a branch made a moment ago`);
    }
    if (reviewer && opened.reviewer !== 'added') {
      throw new Error(`the pull request was opened, but the reviewer was ${opened.reviewer ?? 'not reported'}`);
    }
    if (opened.workItemLink !== 'linked') {
      throw new Error(`the pull request was opened, but its link to work item ${found.itemId} was ${opened.workItemLink ?? 'not reported'}`);
    }
    // The link the gateway adds when Azure DevOps leaves it out must be the one Azure DevOps makes itself: the same address and name.
    const created = await client.get<{ repository?: { id?: string; project?: { id?: string } } }>(`git/repositories/${encodeURIComponent(repo)}/pullrequests/${opened.id}`, { project, query: { 'api-version': API } });
    const item = await client.get<{ relations?: { rel?: string; url?: string; attributes?: { name?: string } }[] }>(`wit/workitems/${found.itemId}`, {
      project,
      query: { $expand: 'relations', 'api-version': API },
    });
    const expected = pullRequestArtifactUrl(created.repository?.project?.id ?? '', created.repository?.id ?? '', opened.id);
    const made = (item.relations ?? []).find((relation) => relation.rel === 'ArtifactLink' && relation.url?.toLowerCase() === expected.toLowerCase());
    if (!made) {
      const links = (item.relations ?? []).filter((relation) => relation.rel === 'ArtifactLink').map((relation) => relation.url);
      throw new Error(`work item ${found.itemId} has no link ${expected}; its artifact links are ${links.join(', ') || 'none'}`);
    }
    if (made.attributes?.name !== 'Pull Request') {
      throw new Error(`the link to the pull request is named ${made.attributes?.name ?? 'nothing'}, not Pull Request`);
    }
    // Asking again must find the same pull request, not open a second one.
    const again = await pullRequests.ensureOpen({ project, repo, sourceBranch: branch, targetBranch: found.baseBranch, title: 'unused', description: 'unused', workItemId: found.itemId, draft: true });
    if (again.id !== opened.id || again.created) {
      throw new Error(`asking again gave pull request ${again.id} (created: ${again.created}) instead of finding ${opened.id}`);
    }
    return `pull request ${opened.id}`;
  },
});

export const findOpen = ({ project, repo, branch, pullRequests, found }: AdoLiveContext): Check => ({
  id: 'find-open',
  service,
  title: 'The open pull request is found from its branch',
  needs: ['pull-request'],
  run: async () => {
    const open = await pullRequests.findOpen({ project, repo, sourceBranch: branch });
    if (open?.id !== found.pullRequest!.id) {
      throw new Error(open ? `found pull request ${open.id} instead` : 'no open pull request was found for the branch');
    }
    return `into ${open.targetBranch}`;
  },
});

export const pullRequestLabel = ({ client, project, repo, pullRequests, found }: AdoLiveContext): Check => ({
  id: 'pull-request-label',
  service,
  title: "The factory's label is put on the pull request, read back, and adding it again changes nothing",
  needs: ['pull-request'],
  run: async () => {
    const location = { project, repo, pullRequestId: found.pullRequest!.id };
    const labels = async () =>
      (await client.get<{ value?: { name?: string; active?: boolean }[] }>(`git/repositories/${encodeURIComponent(repo)}/pullrequests/${location.pullRequestId}/labels`, { project, query: { 'api-version': API } })).value ?? [];
    await pullRequests.addLabel(location, FACTORY_PULL_REQUEST_LABEL);
    const once = (await labels()).filter((label) => label.name?.toLowerCase() === FACTORY_PULL_REQUEST_LABEL);
    if (once.length !== 1) {
      throw new Error(`the label "${FACTORY_PULL_REQUEST_LABEL}" was added, and ${once.length} labels of that name were read back`);
    }
    // Implement adds it once, but a rerun or a retry must not fail on a label that is already there.
    await pullRequests.addLabel(location, FACTORY_PULL_REQUEST_LABEL);
    const twice = (await labels()).filter((label) => label.name?.toLowerCase() === FACTORY_PULL_REQUEST_LABEL);
    if (twice.length !== 1) {
      throw new Error(`adding the label a second time left ${twice.length} labels of that name`);
    }
    return `"${once[0]!.name}"`;
  },
});

export const pullRequestState = ({ project, repo, pullRequests, found }: AdoLiveContext): Check => ({
  id: 'pull-request-state',
  service,
  title: 'The pull request is read by its number: it is active, and its reviewer is there with no vote',
  needs: ['pull-request'],
  run: async () => {
    const { me, owner } = found;
    const state = await pullRequests.getState({ project, repo, pullRequestId: found.pullRequest!.id });
    if (state.status !== 'active') {
      throw new Error(`a pull request opened a moment ago was read as ${state.status}`);
    }
    if (found.pullRequest!.reviewer === 'added') {
      const reviewer = state.reviewers.find((entry) => entry.id === owner!.id);
      if (!reviewer) {
        throw new Error(`the reviewer who was added (${owner!.name}) is not among the reviewers read back: ${state.reviewers.map((entry) => `${entry.name} [${entry.id}]`).join(', ') || 'none'}`);
      }
      if (reviewer.vote !== 0) {
        throw new Error(`a reviewer who has not voted was read with the vote ${reviewer.vote}`);
      }
      // The sign-in name is what the list of people allowed to start jobs is written in.
      if (reviewer.uniqueName.length === 0 || (me?.signIn && owner!.id === me.id && reviewer.uniqueName.toLowerCase() !== me.signIn.toLowerCase())) {
        throw new Error(`the reviewer's sign-in name was read as "${reviewer.uniqueName}", not "${me?.signIn ?? 'a sign-in name'}"`);
      }
    }
    return `${state.reviewers.length} ${state.reviewers.length === 1 ? 'reviewer' : 'reviewers'}`;
  },
});

export const pullRequestVote = ({ client, project, repo, pullRequests, found }: AdoLiveContext): Check => ({
  id: 'pull-request-vote',
  service,
  title: 'A "Waiting for author" vote is read back as -5, under the identity and sign-in name of whoever cast it',
  creates: 'a "Waiting for author" vote by the token owner on that pull request, which is published first (its only reviewer is the token owner)',
  needs: ['pull-request-state', 'identity'],
  run: async () => {
    const { me } = found;
    if (me?.kind === 'app') {
      throw new Skip('the suite signs in as the app, and a vote stands for a person; run it with --ado-credential pat to check a vote');
    }
    const location = { project, repo, pullRequestId: found.pullRequest!.id };
    // Azure DevOps refuses a vote on a draft ("You cannot vote on draft pull requests", seen live on
    // 25 November 2026), so the pull request is published first. It is abandoned later like the rest.
    try {
      await client.patch<unknown>(`git/repositories/${encodeURIComponent(repo)}/pullrequests/${location.pullRequestId}`, {
        project,
        query: { 'api-version': API },
        body: { isDraft: false },
      });
    } catch (error) {
      throw new Skip(`the pull request could not be published, and a draft cannot be voted on (${messageOf(error)})`);
    }
    // The factory never votes. A person does, and here the token owner stands in for one.
    try {
      await client.request<unknown>('PUT', `git/repositories/${encodeURIComponent(repo)}/pullrequests/${location.pullRequestId}/reviewers/${encodeURIComponent(me!.id)}`, {
        project,
        query: { 'api-version': API },
        body: { vote: WAITING_FOR_AUTHOR },
      });
    } catch (error) {
      throw new Skip(`the token owner could not vote on the pull request, so there is no vote to read (${messageOf(error)})`);
    }
    const state = await pullRequests.getState(location);
    const mine = state.reviewers.find((entry) => entry.id === me!.id);
    if (!mine) {
      throw new Error(`the vote was cast as ${me!.id}, and no reviewer with that identity was read back: ${state.reviewers.map((entry) => `${entry.name} [${entry.id}]`).join(', ') || 'none'}`);
    }
    if (mine.vote !== WAITING_FOR_AUTHOR) {
      throw new Error(`a "Waiting for author" vote was read back as ${mine.vote}, not ${WAITING_FOR_AUTHOR}`);
    }
    if (me!.signIn && mine.uniqueName.toLowerCase() !== me!.signIn.toLowerCase()) {
      throw new Error(`the voter's sign-in name was read as "${mine.uniqueName}", not "${me!.signIn}": the list of people allowed to start jobs would not match it`);
    }
    if (state.status !== 'active') {
      throw new Error(`the pull request was read as ${state.status} after a vote`);
    }
    return `by ${mine.name}`;
  },
});

export const threads = ({ project, repo, runId, pullRequests, found }: AdoLiveContext): Check => ({
  id: 'threads',
  service,
  title: 'Review threads are posted, one on a line of a file, and listed as open',
  needs: ['pull-request'],
  run: async () => {
    const location = { project, repo, pullRequestId: found.pullRequest!.id };
    const file = `live-check-${runId}.md`;
    await pullRequests.addThread(location, { content: `General comment from live check ${runId}.` });
    await pullRequests.addThread(location, { content: `Line comment from live check ${runId}.`, filePath: file, line: 1 });
    const open = await pullRequests.listOpenThreads(location);
    const general = open.find((thread) => thread.comments.some((entry) => entry.text.includes('General comment')));
    const onLine = open.find((thread) => thread.comments.some((entry) => entry.text.includes('Line comment')));
    if (!general || !onLine) {
      throw new Error(`posted two threads, but ${open.length} open ${open.length === 1 ? 'thread was' : 'threads were'} listed and one of them is missing`);
    }
    if (onLine.filePath !== file || onLine.line !== 1) {
      throw new Error(`the line comment was read back at ${onLine.filePath ?? 'no file'}:${onLine.line ?? '?'}, not ${file}:1`);
    }
    found.generalThread = general;
    found.lineThread = onLine;
    return `${open.length} open`;
  },
});

export const threadReply = ({ client, project, repo, runId, pullRequests, found, threadsPath }: AdoLiveContext): Check => ({
  id: 'thread-reply',
  service,
  title: 'A reply is posted inside an existing thread, as an answer to its first comment, and read back there',
  needs: ['threads'],
  run: async () => {
    const location = { project, repo, pullRequestId: found.pullRequest!.id };
    const thread = found.generalThread!;
    // The address stage names the thread's first comment as it was read from the listing.
    if (thread.firstCommentId === undefined) {
      throw new Error(`thread ${thread.id} was listed without the number of its first comment, so a reply cannot name it`);
    }
    const before = await pullRequests.listOpenThreads(location);
    await pullRequests.replyToThread(location, { threadId: thread.id, parentCommentId: thread.firstCommentId, content: `**Answered.**\n\nReply from live check ${runId}.` });
    const after = await pullRequests.listOpenThreads(location);
    if (after.length !== before.length) {
      throw new Error(`the reply changed the number of open threads from ${before.length} to ${after.length}: it was not added to thread ${thread.id}`);
    }
    const replied = after.find((entry) => entry.id === thread.id);
    if (!replied) {
      throw new Error(`thread ${thread.id} is no longer listed as open after a reply in it`);
    }
    const texts = replied.comments.map((entry) => entry.text);
    if (texts.length !== 2 || !texts[0]!.includes('General comment') || !texts[1]!.includes(`Reply from live check ${runId}`)) {
      throw new Error(`thread ${thread.id} was read back with ${texts.length} comments, not the first comment and then the reply: ${JSON.stringify(texts)}`);
    }
    // What Azure DevOps stored: the reply is a text comment whose parent is the thread's first comment.
    const stored = await client.get<RawStoredThread>(`${threadsPath(location.pullRequestId)}/${thread.id}`, { project, query: { 'api-version': API } });
    const reply = (stored.comments ?? []).find((entry) => (entry.content ?? '').includes(`Reply from live check ${runId}`));
    if (reply?.parentCommentId !== thread.firstCommentId || String(reply.commentType).toLowerCase() !== 'text') {
      throw new Error(`the reply was stored with parent ${reply?.parentCommentId ?? 'none'} and type ${String(reply?.commentType)}, not parent ${thread.firstCommentId} and type text`);
    }
    return `in thread ${thread.id}, under comment ${thread.firstCommentId}`;
  },
});

export const threadResolve = ({ client, project, repo, pullRequests, found, threadsPath }: AdoLiveContext): Check => ({
  id: 'thread-resolve',
  service,
  title: 'A thread set to fixed is stored as fixed and is no longer listed as open',
  needs: ['threads'],
  run: async () => {
    const location = { project, repo, pullRequestId: found.pullRequest!.id };
    const thread = found.lineThread!;
    await pullRequests.setThreadStatus(location, thread.id, 'fixed');
    const stored = await client.get<RawStoredThread>(`${threadsPath(location.pullRequestId)}/${thread.id}`, { project, query: { 'api-version': API } });
    if (String(stored.status).toLowerCase() !== 'fixed') {
      throw new Error(`thread ${thread.id} was set to fixed, and Azure DevOps gives its status as "${String(stored.status)}"`);
    }
    const open = await pullRequests.listOpenThreads(location);
    if (open.some((entry) => entry.id === thread.id)) {
      throw new Error(`thread ${thread.id} was set to fixed, but is still listed as open`);
    }
    // Setting the status must not have touched what the thread says or where it is.
    if (!(stored.comments ?? []).some((entry) => (entry.content ?? '').includes('Line comment')) || !stored.threadContext?.filePath) {
      throw new Error(`thread ${thread.id} lost its comment or its place when its status was set`);
    }
    return `thread ${thread.id}`;
  },
});

export const threadClosed = ({ client, project, repo, runId, pullRequests, found, threadsPath }: AdoLiveContext): Check => ({
  id: 'thread-closed',
  service,
  title: 'A thread posted as closed is on the pull request, and is never listed as open',
  needs: ['threads'],
  run: async () => {
    const location = { project, repo, pullRequestId: found.pullRequest!.id };
    await pullRequests.addThread(location, { content: `Closed report from live check ${runId}.`, status: 'closed' });
    const all = await client.get<{ value: RawStoredThread[] }>(threadsPath(location.pullRequestId), { project, query: { 'api-version': API } });
    const posted = all.value.find((thread) => (thread.comments ?? []).some((entry) => (entry.content ?? '').includes('Closed report')));
    if (!posted) {
      throw new Error('the closed thread was posted, but is not among the threads of the pull request');
    }
    if (String(posted.status).toLowerCase() !== 'closed') {
      throw new Error(`the thread was posted as closed, and Azure DevOps gives its status as "${String(posted.status)}"`);
    }
    const open = await pullRequests.listOpenThreads(location);
    if (open.some((thread) => thread.id === posted.id)) {
      throw new Error(`thread ${posted.id} was posted as closed, but is listed as open`);
    }
    return `thread ${posted.id}`;
  },
});

export const authoredAs = ({ client, project, repo, found, threadsPath }: AdoLiveContext): Check => ({
  id: 'authored-as',
  service,
  title: 'The pull request and a thread it was given show the identity the suite signed in as, by name',
  needs: ['threads', 'identity'],
  run: async () => {
    const { me } = found;
    const opened = await client.get<{ createdBy?: { id?: string; displayName?: string } }>(`git/repositories/${encodeURIComponent(repo)}/pullrequests/${found.pullRequest!.id}`, { project, query: { 'api-version': API } });
    const thread = await client.get<RawStoredThread>(`${threadsPath(found.pullRequest!.id)}/${found.generalThread!.id}`, { project, query: { 'api-version': API } });
    const author = thread.comments?.[0]?.author;
    const wrong = [opened.createdBy, author].find((who) => who?.id !== me!.id);
    if (wrong !== undefined) {
      throw new Error(`a pull request and a thread made as ${me!.name} [${me!.id}] show ${wrong?.displayName ?? 'nobody'} [${wrong?.id ?? '?'}]`);
    }
    return `${opened.createdBy!.displayName} on both`;
  },
});

export const pullRequestAbandoned = ({ client, project, repo, branch, pullRequests, found }: AdoLiveContext): Check => ({
  id: 'pull-request-abandoned',
  service,
  title: 'Once the pull request is abandoned it is read as abandoned by its number, and is no longer found as open',
  // The last check that uses the pull request: the ones above need it open.
  needs: ['pull-request'],
  run: async () => {
    const location = { project, repo, pullRequestId: found.pullRequest!.id };
    await client.patch<unknown>(`git/repositories/${encodeURIComponent(repo)}/pullrequests/${location.pullRequestId}`, { project, query: { 'api-version': API }, body: { status: 'abandoned' } });
    found.abandoned = true;
    const state = await pullRequests.getState(location);
    if (state.status !== 'abandoned') {
      throw new Error(`the pull request was abandoned, and is read as ${state.status}`);
    }
    const open = await pullRequests.findOpen({ project, repo, sourceBranch: branch });
    if (open) {
      throw new Error(`pull request ${open.id} is still found as open on the branch after it was abandoned`);
    }
    // Completing one cannot be checked here: it would merge the branch into the repo.
    return `${state.reviewers.length} ${state.reviewers.length === 1 ? 'reviewer' : 'reviewers'} still read`;
  },
});

/** How long `merge-conflicts` waits for Azure DevOps to work out the merge, and how often it looks. */
export const MERGE_STATUS_WAIT_MS = 3 * 60_000;
export const MERGE_STATUS_POLL_MS = 5_000;

const ZERO_COMMIT = '0'.repeat(40);

/** A commit Azure DevOps made from a push through its REST API, and the ref it moved. */
interface RawPush {
  commits?: { commitId?: string }[];
  refUpdates?: { name?: string; newObjectId?: string }[];
}

export const mergeConflicts = ({ client, project, repo, runId, pullRequests, found }: AdoLiveContext): Check => {
  const base = `factory/live-check-${runId}-base`;
  const other = `factory/live-check-${runId}-other`;
  const file = `live-check-${runId}-conflict.md`;
  return {
    id: 'merge-conflicts',
    service,
    title: 'A pull request whose branch and target changed the same line is read as conflicts once Azure DevOps has worked the merge out, and its conflicts list names the file',
    creates: `the branches ${base} and ${other} in ${repo}, and a draft pull request between them, abandoned at the end`,
    needs: ['push', 'work-item'],
    run: async (context) => {
      const refs = `git/repositories/${encodeURIComponent(repo)}/refs`;
      const pushes = `git/repositories/${encodeURIComponent(repo)}/pushes`;
      /** One commit onto `branch` with `file` as `content`: a new branch from `from`, or the next commit on one. */
      const commitOnto = async (branch: string, from: string, content: string, change: 'add' | 'edit', isNew: boolean) => {
        const pushed = await client.post<RawPush>(pushes, {
          project,
          query: { 'api-version': API },
          body: {
            refUpdates: [{ name: `refs/heads/${branch}`, oldObjectId: isNew ? ZERO_COMMIT : from }],
            commits: [{ comment: `Live check ${runId}: ${content}`, parents: [from], changes: [{ changeType: change, item: { path: `/${file}` }, newContent: { content: `${content}\n`, contentType: 'rawtext' } }] }],
          },
        });
        const commit = pushed.commits?.[0]?.commitId;
        if (!commit) {
          throw new Error(`a push to ${branch} was answered with no commit`);
        }
        return commit;
      };
      const heads = new Map<string, string>();
      const cleanBranch = (branch: string) =>
        context.cleanup(`the branch ${branch} in ${repo}`, () =>
          client.post<unknown>(refs, { project, query: { 'api-version': API }, body: [{ name: `refs/heads/${branch}`, oldObjectId: heads.get(branch)!, newObjectId: ZERO_COMMIT }] }).then(() => undefined),
        );

      // 1. A base branch from the default branch, with a file of one line.
      // The filter matches names that begin with it, so the default branch is picked out by its whole name.
      const startRef = await client.get<{ value?: { name?: string; objectId?: string }[] }>(refs, { project, query: { filter: `heads/${found.baseBranch}`, 'api-version': API } });
      const start = startRef.value?.find((ref) => ref.name === `refs/heads/${found.baseBranch}`)?.objectId;
      if (!start) {
        throw new Error(`the default branch ${found.baseBranch} was not found`);
      }
      const baseStart = await commitOnto(base, start, 'the line as it started', 'add', true);
      heads.set(base, baseStart);
      cleanBranch(base);
      // 2. A second branch from it that changes the line one way.
      heads.set(other, await commitOnto(other, baseStart, 'the line as the pull request changes it', 'edit', true));
      cleanBranch(other);
      // 3. The base branch changes the same line another way, pushed straight to it: it is a branch of the check's own, not the default branch.
      heads.set(base, await commitOnto(base, baseStart, 'the line as the target branch changed it', 'edit', false));
      // 4. A pull request from the second branch into the base branch.
      const opened = await pullRequests.ensureOpen({
        project,
        repo,
        sourceBranch: other,
        targetBranch: base,
        title: `Sigil Factory live check ${runId}: merge conflicts`,
        description: 'Opened by the factory live checks to read a merge conflict. It is abandoned when they finish.',
        workItemId: found.itemId,
        draft: true,
      });
      const location = { project, repo, pullRequestId: opened.id };
      context.cleanup(`pull request ${opened.id} in ${repo}`, () =>
        client.patch<unknown>(`git/repositories/${encodeURIComponent(repo)}/pullrequests/${opened.id}`, { project, query: { 'api-version': API }, body: { status: 'abandoned' } }).then(() => undefined),
      );
      // 5. Azure DevOps works the merge out by itself: look until it says, within a limit.
      const seen: string[] = [];
      const startedAt = Date.now();
      let state = await pullRequests.getState(location);
      seen.push(state.mergeStatus);
      while (state.mergeStatus !== 'conflicts' && state.mergeStatus !== 'succeeded' && Date.now() - startedAt < MERGE_STATUS_WAIT_MS) {
        await new Promise((resolve) => setTimeout(resolve, MERGE_STATUS_POLL_MS));
        state = await pullRequests.getState(location);
        if (seen.at(-1) !== state.mergeStatus) {
          seen.push(state.mergeStatus);
        }
      }
      if (state.mergeStatus !== 'conflicts') {
        throw new Error(`the merge status was read as ${seen.join(', then ')} in ${Math.round((Date.now() - startedAt) / 1000)} s, never as conflicts`);
      }
      if (state.targetBranch !== base) {
        throw new Error(`the pull request's target branch was read as "${state.targetBranch}", not "${base}"`);
      }
      if (state.sourceCommit !== heads.get(other)) {
        throw new Error(`the head of the branch when the merge was tried was read as ${state.sourceCommit ?? 'none'}, not ${heads.get(other)}`);
      }
      // 6. The conflicts list names the file, by its path from the root.
      const files = await pullRequests.listConflicts(location);
      if (!files.includes(file)) {
        throw new Error(`the conflicts list gave ${files.length === 0 ? 'no file' : files.join(', ')}, not ${file}`);
      }
      return `read as ${seen.join(', then ')}; ${files.length} ${files.length === 1 ? 'file' : 'files'} listed`;
    },
  };
};

/**
 * What the fix stage and the watcher take Azure DevOps to do when the branch a pull request
 * targets moves (bug 754): `branchHead` reads the branch's new head; `restartMerge` (an update of
 * `mergeStatus` to `queued` alone) is accepted, and the merge is then worked out again with the
 * target branch at its new head, which here conflicts. Whether the service had already worked the
 * merge out again by itself is said, not asserted: the factory restarts it either way.
 */
export const mergeRestart = ({ client, project, repo, runId, pullRequests, found }: AdoLiveContext): Check => {
  const base = `factory/live-check-${runId}-restart-base`;
  const other = `factory/live-check-${runId}-restart-other`;
  const file = `live-check-${runId}-restart.md`;
  return {
    id: 'merge-restart',
    service,
    title: "A pull request whose target branch moves after its merge was worked out has the merge worked out again with the target's new head once restarted, and the new head is read from the refs",
    creates: `the branches ${base} and ${other} in ${repo}, and a draft pull request between them, abandoned at the end`,
    needs: ['push', 'work-item'],
    run: async (context) => {
      const refs = `git/repositories/${encodeURIComponent(repo)}/refs`;
      const pushes = `git/repositories/${encodeURIComponent(repo)}/pushes`;
      const commitOnto = async (branch: string, from: string, content: string, change: 'add' | 'edit', isNew: boolean) => {
        const pushed = await client.post<RawPush>(pushes, {
          project,
          query: { 'api-version': API },
          body: {
            refUpdates: [{ name: `refs/heads/${branch}`, oldObjectId: isNew ? ZERO_COMMIT : from }],
            commits: [{ comment: `Live check ${runId}: ${content}`, parents: [from], changes: [{ changeType: change, item: { path: `/${file}` }, newContent: { content: `${content}\n`, contentType: 'rawtext' } }] }],
          },
        });
        const commit = pushed.commits?.[0]?.commitId;
        if (!commit) {
          throw new Error(`a push to ${branch} was answered with no commit`);
        }
        return commit;
      };
      const heads = new Map<string, string>();
      const cleanBranch = (branch: string) =>
        context.cleanup(`the branch ${branch} in ${repo}`, () =>
          client.post<unknown>(refs, { project, query: { 'api-version': API }, body: [{ name: `refs/heads/${branch}`, oldObjectId: heads.get(branch)!, newObjectId: ZERO_COMMIT }] }).then(() => undefined),
        );

      // 1. A base branch from the default branch with a file of one line, and a branch from it that changes the line.
      const start = await pullRequests.branchHead({ project, repo, branch: found.baseBranch });
      if (!start) {
        throw new Error(`the head of the default branch ${found.baseBranch} was not read`);
      }
      const baseStart = await commitOnto(base, start, 'the line as it started', 'add', true);
      heads.set(base, baseStart);
      cleanBranch(base);
      heads.set(other, await commitOnto(other, baseStart, 'the line as the pull request changes it', 'edit', true));
      cleanBranch(other);
      // 2. A pull request between them, which merges, as Azure DevOps works out by itself.
      const opened = await pullRequests.ensureOpen({
        project,
        repo,
        sourceBranch: other,
        targetBranch: base,
        title: `Sigil Factory live check ${runId}: merge restart`,
        description: 'Opened by the factory live checks to restart a merge. It is abandoned when they finish.',
        workItemId: found.itemId,
        draft: true,
      });
      const location = { project, repo, pullRequestId: opened.id };
      context.cleanup(`pull request ${opened.id} in ${repo}`, () =>
        client.patch<unknown>(`git/repositories/${encodeURIComponent(repo)}/pullrequests/${opened.id}`, { project, query: { 'api-version': API }, body: { status: 'abandoned' } }).then(() => undefined),
      );
      /** Reads the pull request until Azure DevOps has worked the merge out, within the limit, keeping each status read. */
      const workedOut = async (startedAt: number, seen: string[]) => {
        let state = await pullRequests.getState(location);
        seen.push(state.mergeStatus);
        while ((state.mergeStatus === 'queued' || state.mergeStatus === 'notSet') && Date.now() - startedAt < MERGE_STATUS_WAIT_MS) {
          await new Promise((resolve) => setTimeout(resolve, MERGE_STATUS_POLL_MS));
          state = await pullRequests.getState(location);
          if (seen.at(-1) !== state.mergeStatus) {
            seen.push(state.mergeStatus);
          }
        }
        return state;
      };
      const first = await workedOut(Date.now(), []);
      if (first.mergeStatus !== 'succeeded' || first.targetCommit !== baseStart || !first.mergeCommit) {
        throw new Error(`the merge was first read as ${first.mergeStatus}, worked out with the target at ${first.targetCommit ?? 'none'} (not ${baseStart}), making ${first.mergeCommit ?? 'no merge commit'}`);
      }
      // 3. The target branch changes the same line another way, pushed straight to it: it is a branch of the check's own.
      const moved = await commitOnto(base, baseStart, 'the line as the target branch changed it', 'edit', false);
      heads.set(base, moved);
      const head = await pullRequests.branchHead({ project, repo, branch: base });
      if (head !== moved) {
        throw new Error(`the head of ${base} was read as ${head ?? 'none'}, not ${moved}`);
      }
      const kept = await pullRequests.getState(location);
      const keptSaid = kept.targetCommit === baseStart ? `still ${kept.mergeStatus} with the earlier head` : `${kept.mergeStatus} with ${kept.targetCommit === moved ? 'the new head already' : `the head ${kept.targetCommit ?? 'none'}`}`;
      // 4. The merge restarted: worked out again with the new head, in conflict.
      const restartedAt = Date.now();
      await pullRequests.restartMerge(location);
      const seen: string[] = [];
      const after = await workedOut(restartedAt, seen);
      if (after.mergeStatus !== 'conflicts' || after.targetCommit !== moved) {
        throw new Error(`once restarted, the merge was read as ${seen.join(', then ')}, with the target at ${after.targetCommit ?? 'none'}: not conflicts at ${moved}`);
      }
      return `after the target moved, read at once as ${keptSaid}; once restarted, read as ${seen.join(', then ')} in ${Math.round((Date.now() - restartedAt) / 1000)} s, with the target at its new head`;
    },
  };
};
