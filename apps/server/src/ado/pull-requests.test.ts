// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { isGone } from '../orchestrator/pull-request-watch.js';
import { AdoPullRequests, pullRequestArtifactUrl } from './pull-requests.js';
import { fakeAdo, type CannedResponse, type RecordedRequest } from './testing.js';

const request = {
  project: 'Contoso Labs',
  repo: 'Contoso Web',
  sourceBranch: 'factory/wi-42',
  targetBranch: 'main',
  title: 'Add export',
  description: 'Adds the export button.',
  workItemId: 42,
  draft: true,
};

function pullRequestsWith(respond: (request: RecordedRequest, index: number) => CannedResponse) {
  const ado = fakeAdo(respond);
  return { ...ado, pullRequests: new AdoPullRequests(ado.client, 'https://dev.azure.com/example/') };
}

/** A pull request as Azure DevOps answers its creation: with its repo's and project's IDs. */
const CREATED = { pullRequestId: 7, repository: { id: 'repo-guid', project: { id: 'project-guid' } } };

/**
 * Azure DevOps opening a pull request: no open one for the branch, then the new one, whose work
 * items list gives `linked` at each read in turn (the last again after that), and whose link
 * written to the work item is answered with `linkWrite`.
 */
function opening(linked: number[][], linkWrite: CannedResponse = { json: { id: 42 } }) {
  let reads = 0;
  return pullRequestsWith((recorded) => {
    if (recorded.method === 'GET' && recorded.url.pathname.endsWith('/workitems')) {
      const ids = linked[Math.min(reads++, linked.length - 1)] ?? [];
      return { json: { count: ids.length, value: ids.map((id) => ({ id: String(id), url: `https://dev.azure.com/example/_apis/wit/workItems/${id}` })) } };
    }
    if (recorded.method === 'GET') {
      return { json: { value: [] } };
    }
    return recorded.method === 'PATCH' ? linkWrite : { json: CREATED };
  });
}

describe('AdoPullRequests', () => {
  it('opens a draft pull request linked to the work item, and checks the link is there', async () => {
    const { pullRequests, requests } = opening([[42]]);

    const result = await pullRequests.ensureOpen(request);

    expect(result).toEqual({ id: 7, url: 'https://dev.azure.com/example/Contoso%20Labs/_git/Contoso%20Web/pullrequest/7', created: true, workItemLink: 'linked' });
    expect(requests.map((recorded) => `${recorded.method} ${recorded.url.pathname}`).slice(2)).toEqual(['GET /example/Contoso%20Labs/_apis/git/repositories/Contoso%20Web/pullrequests/7/workitems']);
    expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/git/repositories/Contoso%20Web/pullrequests');
    expect(requests[0]!.url.searchParams.get('searchCriteria.sourceRefName')).toBe('refs/heads/factory/wi-42');
    expect(requests[0]!.url.searchParams.get('searchCriteria.status')).toBe('active');
    expect(requests[1]!.method).toBe('POST');
    expect(requests[1]!.body).toEqual({
      sourceRefName: 'refs/heads/factory/wi-42',
      targetRefName: 'refs/heads/main',
      title: 'Add export',
      description: 'Adds the export button.',
      isDraft: true,
      workItemRefs: [{ id: '42' }],
    });
  });

  it('opens a pull request that is ready for review when it is asked not to make a draft', async () => {
    const { pullRequests, requests } = opening([[42]]);

    const result = await pullRequests.ensureOpen({ ...request, draft: false, reviewer: { id: 'identity-ana', name: 'Ana Owner', required: false } });

    expect(result).toEqual({ id: 7, url: 'https://dev.azure.com/example/Contoso%20Labs/_git/Contoso%20Web/pullrequest/7', created: true, reviewer: 'added', workItemLink: 'linked' });
    // Sent as `false`, not left out: the request says which it wants either way.
    expect(requests[1]!.body).toEqual({
      sourceRefName: 'refs/heads/factory/wi-42',
      targetRefName: 'refs/heads/main',
      title: 'Add export',
      description: 'Adds the export button.',
      isDraft: false,
      workItemRefs: [{ id: '42' }],
    });
  });

  describe('when Azure DevOps created it without the link to the work item', () => {
    it('adds the link to the work item itself, as a Pull Request link naming the repo and project by their IDs', async () => {
      const { pullRequests, requests } = opening([[]]);

      const result = await pullRequests.ensureOpen(request);

      expect(result).toMatchObject({ id: 7, created: true, workItemLink: 'added' });
      const patch = requests.find((recorded) => recorded.method === 'PATCH')!;
      expect(patch.url.pathname).toBe('/example/Contoso%20Labs/_apis/wit/workitems/42');
      expect(patch.headers['content-type']).toBe('application/json-patch+json');
      expect(patch.body).toEqual([
        { op: 'add', path: '/relations/-', value: { rel: 'ArtifactLink', url: 'vstfs:///Git/PullRequestId/project-guid%2Frepo-guid%2F7', attributes: { name: 'Pull Request' } } },
      ]);
    });

    it('takes a refused link that is there when read again as linked: it arrived in the meantime', async () => {
      const { pullRequests } = opening([[], [42]], { status: 400, json: { message: 'TF201035: Relation already exists.' } });

      expect(await pullRequests.ensureOpen(request)).toMatchObject({ created: true, workItemLink: 'linked' });
    });

    it('still opens the pull request when the link cannot be added, and says so instead of failing', async () => {
      const { pullRequests } = opening([[], []], { status: 400, json: { message: 'TF401019: The link could not be added.' } });

      expect(await pullRequests.ensureOpen(request)).toMatchObject({ id: 7, created: true, workItemLink: 'failed' });
    });

    it('says it failed when the work items list cannot be read, or the answer names no repo to link to', async () => {
      const unreadable = pullRequestsWith((recorded) =>
        recorded.url.pathname.endsWith('/workitems') ? { status: 500, json: { message: 'Server error' } } : recorded.method === 'GET' ? { json: { value: [] } } : { json: CREATED },
      );
      expect(await unreadable.pullRequests.ensureOpen(request)).toMatchObject({ created: true, workItemLink: 'failed' });

      const nameless = pullRequestsWith((recorded) =>
        recorded.url.pathname.endsWith('/workitems') ? { json: { value: [] } } : recorded.method === 'GET' ? { json: { value: [] } } : { json: { pullRequestId: 7 } },
      );
      expect(await nameless.pullRequests.ensureOpen(request)).toMatchObject({ created: true, workItemLink: 'failed' });
      expect(nameless.requests.some((recorded) => recorded.method === 'PATCH')).toBe(false);
    });

    it('names a pull request in a link by project, repo and number, with the slashes between them escaped', () => {
      expect(pullRequestArtifactUrl('p-1', 'r-2', 224)).toBe('vstfs:///Git/PullRequestId/p-1%2Fr-2%2F224');
    });
  });

  it.each([true, false])('leaves a pull request that is already open as it is, draft or not, when asked for draft: %s', async (draft) => {
    const { pullRequests, requests } = pullRequestsWith(() => ({ json: { value: [{ pullRequestId: 5, isDraft: !draft }] } }));

    const result = await pullRequests.ensureOpen({ ...request, draft });

    expect(result).toEqual({ id: 5, url: expect.any(String), created: false });
    // Nothing is sent that could publish it or make it a draft again.
    expect(requests.map((recorded) => recorded.method)).toEqual(['GET']);
  });

  it('adds the reviewer that was asked for, as optional or required', async () => {
    for (const required of [false, true]) {
      const { pullRequests, requests } = pullRequestsWith((recorded) => (recorded.method === 'GET' ? { json: { value: [] } } : { json: { pullRequestId: 7 } }));

      const opened = await pullRequests.ensureOpen({ ...request, targetBranch: 'main', title: 'Add export', description: 'x', workItemId: 42, reviewer: { id: 'identity ana', name: 'Ana Owner', required } });

      expect(opened).toMatchObject({ id: 7, created: true, reviewer: 'added' });
      const put = requests.find((recorded) => recorded.method === 'PUT')!;
      expect(put.url.pathname).toBe('/example/Contoso%20Labs/_apis/git/repositories/Contoso%20Web/pullrequests/7/reviewers/identity%20ana');
      expect(put.body).toEqual({ vote: 0, isRequired: required });
    }
  });

  it('still opens the pull request when the reviewer cannot be added, and says so', async () => {
    const { pullRequests } = pullRequestsWith((recorded) => (recorded.method === 'GET' ? { json: { value: [] } } : recorded.method === 'PUT' ? { status: 400, json: { message: 'Invalid reviewer' } } : { json: { pullRequestId: 7 } }));

    const opened = await pullRequests.ensureOpen({ ...request, targetBranch: 'main', title: 'Add export', description: 'x', workItemId: 42, reviewer: { id: 'nobody', name: 'Ana Owner', required: true } });

    expect(opened).toMatchObject({ id: 7, created: true, reviewer: 'failed' });
  });

  it('adds no reviewer to a pull request that was already open', async () => {
    const { pullRequests, requests } = pullRequestsWith(() => ({ json: { value: [{ pullRequestId: 7, targetRefName: 'refs/heads/main' }] } }));

    const opened = await pullRequests.ensureOpen({ ...request, targetBranch: 'main', title: 'Add export', description: 'x', workItemId: 42, reviewer: { id: 'identity-ana', name: 'Ana Owner', required: true } });

    expect(opened).toEqual({ id: 7, url: expect.any(String), created: false });
    expect(requests.every((recorded) => recorded.method === 'GET')).toBe(true);
  });

  it('reuses the open pull request of the branch instead of opening another', async () => {
    const { pullRequests, requests } = pullRequestsWith(() => ({ json: { value: [{ pullRequestId: 5 }] } }));

    const result = await pullRequests.ensureOpen(request);

    expect(result).toMatchObject({ id: 5, created: false });
    expect(requests).toHaveLength(1);
  });

  it('finds the open pull request of a branch with its target', async () => {
    const { pullRequests } = pullRequestsWith(() => ({ json: { value: [{ pullRequestId: 5, targetRefName: 'refs/heads/main' }] } }));

    expect(await pullRequests.findOpen(request)).toEqual({
      id: 5,
      url: 'https://dev.azure.com/example/Contoso%20Labs/_git/Contoso%20Web/pullrequest/5',
      created: false,
      targetBranch: 'main',
    });
  });

  it('returns null when the branch has no open pull request', async () => {
    const { pullRequests } = pullRequestsWith(() => ({ json: { value: [] } }));

    expect(await pullRequests.findOpen(request)).toBeNull();
  });

  it('lists the threads that are still open, with who said what', async () => {
    const { pullRequests, requests } = pullRequestsWith(() => ({
      json: {
        value: [
          { id: 9, status: 'active', comments: [{ content: 'General question?', commentType: 'text', author: { displayName: 'Ben' } }] },
          {
            id: 4,
            status: 'active',
            threadContext: { filePath: '/src/app/list.ts', rightFileStart: { line: 12, offset: 1 } },
            comments: [
              { content: ' Off by one. ', commentType: 'text', author: { displayName: 'Ana' } },
              { content: 'Ana voted 10', commentType: 'system' },
              { content: 'removed', commentType: 'text', isDeleted: true },
              { content: 'Agreed.', commentType: 'text', author: { uniqueName: 'factory@example.com' } },
            ],
          },
          { id: 5, status: 'fixed', comments: [{ content: 'Done already', commentType: 'text' }] },
          { id: 6, status: 'closed', comments: [{ content: 'Closed', commentType: 'text' }] },
          { id: 7, status: 'active', isDeleted: true, comments: [{ content: 'Deleted', commentType: 'text' }] },
          { id: 8, status: 'active', comments: [{ content: 'Policy status updated', commentType: 'system' }] },
          { id: 10, comments: [{ content: 'No status: a system thread', commentType: 'text' }] },
        ],
      },
    }));

    const threads = await pullRequests.listOpenThreads({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 });

    expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/git/repositories/Contoso%20Web/pullrequests/7/threads');
    expect(threads).toEqual([
      { id: 4, filePath: 'src/app/list.ts', line: 12, comments: [{ author: 'Ana', text: 'Off by one.' }, { author: 'factory@example.com', text: 'Agreed.' }] },
      { id: 9, comments: [{ author: 'Ben', text: 'General question?' }] },
    ]);
  });

  it('posts a thread on a line of a file', async () => {
    const { pullRequests, requests } = pullRequestsWith(() => ({ json: { id: 1 } }));

    await pullRequests.addThread({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 }, { content: 'Off by one.', filePath: 'src\\app/list.ts', line: 12 });

    expect(requests[0]!.method).toBe('POST');
    expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/git/repositories/Contoso%20Web/pullrequests/7/threads');
    expect(requests[0]!.body).toEqual({
      comments: [{ parentCommentId: 0, content: 'Off by one.', commentType: 1 }],
      status: 1,
      threadContext: { filePath: '/src/app/list.ts', rightFileStart: { line: 12, offset: 1 }, rightFileEnd: { line: 12, offset: 1 } },
    });
  });

  it('posts a general thread when there is no file or line', async () => {
    const { pullRequests, requests } = pullRequestsWith(() => ({ json: { id: 1 } }));

    await pullRequests.addThread({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 }, { content: 'Overall fine.', filePath: 'src/x.ts' });

    expect(requests[0]!.body).toEqual({ comments: [{ parentCommentId: 0, content: 'Overall fine.', commentType: 1 }], status: 1 });
  });

  it('posts a thread that is closed from the start when asked to, and an active one otherwise', async () => {
    const { pullRequests, requests } = pullRequestsWith(() => ({ json: { id: 1 } }));
    const location = { project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 };

    await pullRequests.addThread(location, { content: 'Two tests added.', status: 'closed' });
    await pullRequests.addThread(location, { content: 'A finding.', status: 'active' });

    expect(requests[0]!.body).toEqual({ comments: [{ parentCommentId: 0, content: 'Two tests added.', commentType: 1 }], status: 4 });
    expect(requests[1]!.body).toEqual({ comments: [{ parentCommentId: 0, content: 'A finding.', commentType: 1 }], status: 1 });
  });

  it('replies in a thread, as an answer to the first comment it was given or to comment 1', async () => {
    const { pullRequests, requests } = pullRequestsWith(() => ({ json: { id: 2 } }));
    const location = { project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 };

    await pullRequests.replyToThread(location, { threadId: 174, parentCommentId: 3, content: '**Changed.**\n\nIt is a switch now.' });
    await pullRequests.replyToThread(location, { threadId: 175, content: '**Answered.**' });

    expect(requests.map((sent) => sent.method)).toEqual(['POST', 'POST']);
    expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/git/repositories/Contoso%20Web/pullrequests/7/threads/174/comments');
    expect(requests[0]!.url.searchParams.get('api-version')).toBe('7.1');
    expect(requests[0]!.body).toEqual({ content: '**Changed.**\n\nIt is a switch now.', parentCommentId: 3, commentType: 1 });
    expect(requests[1]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/git/repositories/Contoso%20Web/pullrequests/7/threads/175/comments');
    expect(requests[1]!.body).toEqual({ content: '**Answered.**', parentCommentId: 1, commentType: 1 });
  });

  it.each([
    ['fixed', 2],
    ['closed', 4],
    ['active', 1],
  ] as const)('sets the status of a thread to %s, and sends nothing else', async (status, sent) => {
    const { pullRequests, requests } = pullRequestsWith(() => ({ json: { id: 174, status } }));

    await pullRequests.setThreadStatus({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 }, 174, status);

    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('PATCH');
    expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/git/repositories/Contoso%20Web/pullrequests/7/threads/174');
    expect(requests[0]!.headers['content-type']).toBe('application/json');
    expect(requests[0]!.body).toEqual({ status: sent });
  });

  it("reads the number of a thread's first comment, for a reply to name", async () => {
    const { pullRequests } = pullRequestsWith(() => ({
      json: {
        value: [
          // The first comment was deleted: it is still the one the thread starts with.
          { id: 4, status: 'active', comments: [{ id: 2, content: 'Second.', commentType: 'text' }, { id: 1, content: 'First.', commentType: 'text', isDeleted: true }] },
          { id: 5, status: 'pending', comments: [{ content: 'No numbers given.', commentType: 'text' }] },
        ],
      },
    }));

    const threads = await pullRequests.listOpenThreads({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 });

    expect(threads).toEqual([
      { id: 4, firstCommentId: 1, comments: [{ author: 'someone', text: 'Second.' }] },
      { id: 5, comments: [{ author: 'someone', text: 'No numbers given.' }] },
    ]);
  });

  it('adds a label to a pull request by its name', async () => {
    const { pullRequests, requests } = pullRequestsWith(() => ({ json: { id: 'a1', name: 'sigil-factory', active: true } }));

    await pullRequests.addLabel({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 }, 'sigil-factory');

    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('POST');
    expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/git/repositories/Contoso%20Web/pullrequests/7/labels');
    expect(requests[0]!.url.searchParams.get('api-version')).toBe('7.1');
    expect(requests[0]!.body).toEqual({ name: 'sigil-factory' });
  });

  it('fails when the label is refused, so that the caller can say so', async () => {
    const { pullRequests } = pullRequestsWith(() => ({ status: 403, json: { message: 'No permission to label' } }));

    await expect(pullRequests.addLabel({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 }, 'sigil-factory')).rejects.toMatchObject({ name: 'AdoHttpError', status: 403 });
  });

  it("reads a pull request's status and each reviewer's vote by its number", async () => {
    const { pullRequests, requests } = pullRequestsWith(() => ({
      json: {
        pullRequestId: 7,
        status: 'active',
        targetRefName: 'refs/heads/main',
        mergeStatus: 'conflicts',
        lastMergeSourceCommit: { commitId: 'abc123' },
        lastMergeTargetCommit: { commitId: 'def456' },
        lastMergeCommit: { commitId: 'fed789' },
        reviewers: [
          { id: 'id-ana', displayName: 'Ana Reviewer', uniqueName: 'ana@example.com', vote: -5 },
          { id: 'id-ben', displayName: 'Ben', uniqueName: 'ben@example.com', vote: 10 },
          // A group repeats a member's vote, so it is left out.
          { id: 'id-team', displayName: '[Contoso Labs]\\Reviewers', uniqueName: 'vstfs:///Classification/TeamProject/1', vote: -5, isContainer: true },
          // One without a name or a vote still reads, as having no vote; one without an identity cannot be remembered.
          { id: 'id-cy', uniqueName: 'cy@example.com' },
          { id: 'id-dee' },
          { displayName: 'No identity', vote: -5 },
        ],
      },
    }));

    const state = await pullRequests.getState({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 });

    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('GET');
    expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/git/repositories/Contoso%20Web/pullrequests/7');
    expect(requests[0]!.url.searchParams.get('api-version')).toBe('7.1');
    expect(state).toEqual({
      status: 'active',
      reviewers: [
        { id: 'id-ana', name: 'Ana Reviewer', uniqueName: 'ana@example.com', vote: -5 },
        { id: 'id-ben', name: 'Ben', uniqueName: 'ben@example.com', vote: 10 },
        { id: 'id-cy', name: 'cy@example.com', uniqueName: 'cy@example.com', vote: 0 },
        { id: 'id-dee', name: 'a reviewer', uniqueName: '', vote: 0 },
      ],
      mergeStatus: 'conflicts',
      sourceCommit: 'abc123',
      targetCommit: 'def456',
      mergeCommit: 'fed789',
      targetBranch: 'main',
      closed: null,
    });
  });

  it('completes a pull request for the commit it was read at, with its work items left as they are, and gives back what Azure DevOps answered', async () => {
    const { pullRequests, requests } = pullRequestsWith(() => ({
      // As the service answers before the merge is done: still active, with the completion queued.
      json: { pullRequestId: 7, status: 'active', targetRefName: 'refs/heads/feature/670-feature-runs', mergeStatus: 'queued', lastMergeSourceCommit: { commitId: 'abc123' } },
    }));

    const state = await pullRequests.complete({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 }, { sourceCommit: 'abc123', transitionWorkItems: false, deleteSourceBranch: true });

    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('PATCH');
    expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/git/repositories/Contoso%20Web/pullrequests/7');
    expect(requests[0]!.url.searchParams.get('api-version')).toBe('7.1');
    expect(requests[0]!.body).toEqual({ status: 'completed', lastMergeSourceCommit: { commitId: 'abc123' }, completionOptions: { transitionWorkItems: false, deleteSourceBranch: true } });
    expect(state).toEqual({ status: 'active', reviewers: [], mergeStatus: 'queued', sourceCommit: 'abc123', targetCommit: null, mergeCommit: null, targetBranch: 'feature/670-feature-runs', closed: null });
  });

  it('publishes a draft with isDraft false alone, and reads whether a pull request is a draft', async () => {
    const { pullRequests, requests } = pullRequestsWith(() => ({ json: { pullRequestId: 7, status: 'active', isDraft: false } }));
    const location = { project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 };

    await pullRequests.publish(location);

    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('PATCH');
    expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/git/repositories/Contoso%20Web/pullrequests/7');
    expect(requests[0]!.body).toEqual({ isDraft: false });
    expect((await pullRequests.getState(location)).isDraft).toBe(false);
    const draft = pullRequestsWith(() => ({ json: { pullRequestId: 7, status: 'active', isDraft: true } }));
    expect((await draft.pullRequests.getState(location)).isDraft).toBe(true);
  });

  it('fails when the completion is refused, so that the caller can say so', async () => {
    const { pullRequests } = pullRequestsWith(() => ({ status: 409, json: { message: 'The pull request cannot be completed.' } }));

    await expect(pullRequests.complete({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 }, { sourceCommit: 'abc123', transitionWorkItems: false, deleteSourceBranch: false })).rejects.toMatchObject({ name: 'AdoHttpError', status: 409 });
  });

  it('reads who completed a pull request and when, and nobody for one Azure DevOps names nobody for', async () => {
    const named = pullRequestsWith(() => ({ json: { pullRequestId: 7, status: 'completed', closedBy: { id: 'id-ana', displayName: 'Ana Reviewer', uniqueName: 'ana@example.com' }, closedDate: '2026-11-26T10:00:00Z' } }));
    const unnamed = pullRequestsWith(() => ({ json: { pullRequestId: 7, status: 'abandoned', closedBy: { displayName: 'Nobody known' } } }));
    const bare = pullRequestsWith(() => ({ json: { pullRequestId: 7, status: 'completed', closedBy: { id: 'id-cy' } } }));
    const location = { project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 };

    expect((await named.pullRequests.getState(location)).closed).toEqual({ by: { id: 'id-ana', name: 'Ana Reviewer', uniqueName: 'ana@example.com' }, at: '2026-11-26T10:00:00Z' });
    expect((await unnamed.pullRequests.getState(location)).closed).toBeNull();
    expect((await bare.pullRequests.getState(location)).closed).toEqual({ by: { id: 'id-cy', name: 'someone', uniqueName: '' }, at: '' });
  });

  it.each([
    ['succeeded', 'succeeded'],
    ['Conflicts', 'conflicts'],
    ['queued', 'queued'],
    ['rejectedByPolicy', 'rejectedByPolicy'],
    [2, 'conflicts'],
    [3, 'succeeded'],
    ['somethingNew', 'notSet'],
    [99, 'notSet'],
    [undefined, 'notSet'],
  ] as const)('reads the merge status %s as %s, and one it does not know as not set', async (given, read) => {
    const { pullRequests } = pullRequestsWith(() => ({ json: { pullRequestId: 7, status: 'active', ...(given === undefined ? {} : { mergeStatus: given }) } }));

    expect(await pullRequests.getState({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 })).toMatchObject({ mergeStatus: read, sourceCommit: null });
  });

  it('lists the files a pull request conflicts in, by path from the root, each once, leaving out an entry with no path', async () => {
    const { pullRequests, requests } = pullRequestsWith(() => ({
      json: {
        count: 4,
        value: [
          { conflictId: 1, conflictType: 'editEdit', conflictPath: '/src/list.ts', resolutionStatus: 'unresolved' },
          { conflictId: 2, conflictType: 'addAdd', conflictPath: '/docs/read me.md' },
          { conflictId: 3, conflictType: 'editEdit', conflictPath: '/src/list.ts' },
          { conflictId: 4, conflictType: 'rename2to1' },
        ],
      },
    }));

    const files = await pullRequests.listConflicts({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 });

    expect(files).toEqual(['src/list.ts', 'docs/read me.md']);
    expect(requests[0]!.method).toBe('GET');
    expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/git/repositories/Contoso%20Web/pullrequests/7/conflicts');
    expect(requests[0]!.url.searchParams.get('excludeResolved')).toBe('true');
    expect(requests[0]!.url.searchParams.get('api-version')).toBe('7.1');
  });

  it('lists no files for a pull request with no conflicts list', async () => {
    const { pullRequests } = pullRequestsWith(() => ({ json: {} }));

    expect(await pullRequests.listConflicts({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 })).toEqual([]);
  });

  it('asks for the merge to be worked out again with an update of its merge status alone, to queued (bug 754)', async () => {
    const { pullRequests, requests } = pullRequestsWith(() => ({ json: { pullRequestId: 7, mergeStatus: 'queued' } }));

    await pullRequests.restartMerge({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 });

    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('PATCH');
    expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/git/repositories/Contoso%20Web/pullrequests/7');
    expect(requests[0]!.url.searchParams.get('api-version')).toBe('7.1');
    expect(requests[0]!.body).toEqual({ mergeStatus: 'queued' });
  });

  it("reads a branch's head from the repo's refs, by its whole name, not a longer one the filter also matches (bug 754)", async () => {
    const { pullRequests, requests } = pullRequestsWith(() => ({
      json: {
        value: [
          { name: 'refs/heads/main-old', objectId: 'old111' },
          { name: 'refs/heads/main', objectId: 'ccc333' },
        ],
      },
    }));

    expect(await pullRequests.branchHead({ project: 'Contoso Labs', repo: 'Contoso Web', branch: 'main' })).toBe('ccc333');
    expect(requests[0]!.method).toBe('GET');
    expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/git/repositories/Contoso%20Web/refs');
    expect(Object.fromEntries(requests[0]!.url.searchParams)).toEqual({ filter: 'heads/main', 'api-version': '7.1' });
  });

  it('reads no head for a branch the repo does not have', async () => {
    const { pullRequests } = pullRequestsWith(() => ({ json: { value: [{ name: 'refs/heads/main-old', objectId: 'old111' }] } }));

    expect(await pullRequests.branchHead({ project: 'Contoso Labs', repo: 'Contoso Web', branch: 'main' })).toBeNull();
  });

  it.each([
    ['completed', 'completed'],
    ['Abandoned', 'abandoned'],
    ['active', 'active'],
    ['notSet', 'active'],
    [undefined, 'active'],
  ])('reads the status %s of a pull request as %s', async (given, read) => {
    const { pullRequests } = pullRequestsWith(() => ({ json: { pullRequestId: 7, ...(given ? { status: given } : {}) } }));

    expect(await pullRequests.getState({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 })).toEqual({ status: read, reviewers: [], mergeStatus: 'notSet', sourceCommit: null, targetCommit: null, mergeCommit: null, targetBranch: '', closed: null });
  });

  it('fails with the status when the pull request cannot be read, so that one that does not exist is told from one that could not be reached', async () => {
    const location = { project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 };
    const missing = pullRequestsWith(() => ({ status: 404, json: { message: 'TF401180: The requested pull request was not found.' } }));
    const gone = await missing.pullRequests.getState(location).catch((error: unknown) => error);
    expect(gone).toMatchObject({ name: 'AdoHttpError', status: 404 });
    expect(isGone(gone)).toBe(true);

    for (const status of [401, 403, 500]) {
      const refused = pullRequestsWith(() => ({ status, json: { message: 'No.' } }));
      const error = await refused.pullRequests.getState(location).catch((caught: unknown) => caught);
      expect(error, String(status)).toMatchObject({ status });
      expect(isGone(error), String(status)).toBe(false);
    }
  });

  it('shortens a description that is over the limit, and says so', async () => {
    const { pullRequests, requests } = pullRequestsWith((req) => (req.method === 'GET' ? { json: { value: [] } } : { json: { pullRequestId: 7 } }));

    await pullRequests.ensureOpen({ ...request, description: 'x'.repeat(6000) });

    const sent = (requests[1]!.body as { description: string }).description;
    expect(sent.length).toBeLessThanOrEqual(4000);
    expect(sent.endsWith('_(Shortened to fit; the full text is on the work item.)_')).toBe(true);
  });
});
