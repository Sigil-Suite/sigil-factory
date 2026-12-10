// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '../logger.js';
import { FACTORY_COMMENT_MARKER, markFactoryComment, stageResultComment } from '../stages/feedback.js';
import { FakeWorkItemGateway } from './fakes.js';
import type { PullRequestGateway, PullRequestLocation, ReviewThread, ThreadReply, ThreadStatus, WorkItemGateway } from './ports.js';
import { replacing, signedPullRequests, signedWorkItems, type Replacements } from './signed.js';

const PROJECT = 'Contoso Labs';
const SIGNED = 'Questions to the platform team';
const LINE = '_— Questions to the platform team_';
const LOCATION: PullRequestLocation = { project: PROJECT, repo: 'Contoso Web', pullRequestId: 7 };

/** A pull request gateway that keeps the threads and the replies it is given, and the statuses it is asked to set. */
function fakePullRequests() {
  const threads: ReviewThread[] = [];
  const replies: ThreadReply[] = [];
  const statuses: [number, ThreadStatus][] = [];
  const gateway: PullRequestGateway = {
    findOpen: async () => ({ id: 7, url: 'https://dev.azure.com/example/pr/7', created: false, targetBranch: 'main' }),
    ensureOpen: async () => ({ id: 7, url: 'https://dev.azure.com/example/pr/7', created: true }),
    addThread: async (_location, thread) => void threads.push(thread),
    replyToThread: async (_location, reply) => void replies.push(reply),
    setThreadStatus: async (_location, threadId, status) => void statuses.push([threadId, status]),
    listOpenThreads: async () => [],
    addLabel: async () => undefined,
    getState: async () => ({ status: 'active', reviewers: [], mergeStatus: 'succeeded', sourceCommit: null, targetBranch: 'main' }),
    complete: async () => ({ status: 'completed', reviewers: [], mergeStatus: 'succeeded', sourceCommit: null, targetBranch: 'main' }),
    publish: async () => undefined,
    updateDescription: async () => undefined,
    listConflicts: async () => [],
    restartMerge: async () => undefined,
    branchHead: async () => null,
  };
  return { gateway, threads, replies, statuses };
}

describe('signedWorkItems', () => {
  it('ends every comment with the signature, read anew for each one', async () => {
    const fake = new FakeWorkItemGateway();
    let signature: string | null = SIGNED;
    const gateway = signedWorkItems(fake, () => signature, createLogger('silent'));

    await gateway.addComment(PROJECT, 42, 'Sigil Factory cancelled the **plan** stage.');
    signature = 'Another line';
    await gateway.addComment(PROJECT, 42, 'A second notice.\n');
    signature = null;
    await gateway.addComment(PROJECT, 42, 'A third notice.');

    expect(fake.comments).toEqual([
      { id: 42, markdown: `Sigil Factory cancelled the **plan** stage.\n\n${LINE}` },
      { id: 42, markdown: 'A second notice.\n\n_— Another line_' },
      { id: 42, markdown: 'A third notice.' },
    ]);
  });

  it('puts the signature under the footer, the note and the link of a result, where the marker then goes below it and the result is still read', async () => {
    const fake = new FakeWorkItemGateway();
    const result = '## Implementation plan\n\n1. Add a button.\n\n---\n_Acme Forge, plan stage. Prompt v1, repo at 01234567._\n\n[Open this job in Acme Forge](https://factory.example.com/#/jobs/abc)';

    await signedWorkItems(fake, async () => SIGNED, createLogger('silent')).addComment(PROJECT, 42, result);

    expect(fake.comments[0]!.markdown).toBe(`${result}\n\n${LINE}`);
    // What the Azure DevOps gateway does next.
    const stored = markFactoryComment(fake.comments[0]!.markdown);
    expect(stored.endsWith(`\n\n${LINE}\n\n${FACTORY_COMMENT_MARKER}`)).toBe(true);
    expect(stageResultComment(stored)).toEqual({ stage: 'plan', body: '1. Add a button.' });
  });

  it('posts the comment without a signature when the signature cannot be read, and logs why', async () => {
    const fake = new FakeWorkItemGateway();
    const logger = createLogger('silent');
    const warned = vi.spyOn(logger, 'warn');
    const broken = new Error('The database is locked.');

    await signedWorkItems(
      fake,
      async () => {
        throw broken;
      },
      logger,
    ).addComment(PROJECT, 42, 'A notice.');

    expect(fake.comments).toEqual([{ id: 42, markdown: 'A notice.' }]);
    expect(warned).toHaveBeenCalledWith({ err: broken }, 'could not read the comment signature; the comment is posted without it');
  });

  it('passes everything else straight through to the gateway it wraps', async () => {
    const fake = new FakeWorkItemGateway();
    fake.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:plan'] });
    const gateway = signedWorkItems(fake, () => SIGNED, createLogger('silent'));

    expect(await gateway.getWorkItem(PROJECT, 42)).toMatchObject({ id: 42, title: 'Add export', tags: ['factory:plan'] });
    await gateway.setTags(PROJECT, 42, 1, ['factory:planning']);
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:planning']);
    expect(await gateway.whoAddedTag(PROJECT, 42, 'factory:plan')).toMatchObject({ name: 'owner@example.com' });
    // A property that is not a method is the wrapped gateway's own.
    expect(gateway.comments).toBe(fake.comments);
    expect(gateway.comments).toEqual([]);
  });

  it('lets a failure to post through as it is', async () => {
    const refused = new Error('Azure DevOps answered 503');
    const failing = {
      addComment: async (_project: string, _id: number, _markdown: string): Promise<void> => {
        throw refused;
      },
    };

    await expect(signedWorkItems(failing, () => SIGNED, createLogger('silent')).addComment(PROJECT, 42, 'A notice.')).rejects.toBe(refused);
  });
});

describe('signedPullRequests', () => {
  it('ends every thread with the signature and leaves where it is put alone', async () => {
    const { gateway, threads } = fakePullRequests();
    const signed = signedPullRequests(gateway, () => SIGNED, createLogger('silent'));

    await signed.addThread(LOCATION, { content: '**High severity.** Never closed.\n\n_Acme Forge review._', filePath: 'src/app/export.ts', line: 12 });
    await signed.addThread(LOCATION, { content: 'Changed 1, answered 1.\n\n_Acme Forge, address stage._' });

    expect(threads).toEqual([
      { content: `**High severity.** Never closed.\n\n_Acme Forge review._\n\n${LINE}`, filePath: 'src/app/export.ts', line: 12 },
      { content: `Changed 1, answered 1.\n\n_Acme Forge, address stage._\n\n${LINE}` },
    ]);
  });

  it('ends a reply in a thread with the signature too, and a thread that starts closed stays closed', async () => {
    const { gateway, threads, replies } = fakePullRequests();
    const signed = signedPullRequests(gateway, () => SIGNED, createLogger('silent'));

    await signed.replyToThread(LOCATION, { threadId: 174, parentCommentId: 1, content: '**Changed.**\n\nIt is a switch now.\n\n_Acme Forge, address stage._' });
    await signed.addThread(LOCATION, { content: 'Two tests added.\n\n_Acme Forge, test stage._', status: 'closed' });

    expect(replies).toEqual([{ threadId: 174, parentCommentId: 1, content: `**Changed.**\n\nIt is a switch now.\n\n_Acme Forge, address stage._\n\n${LINE}` }]);
    expect(threads).toEqual([{ content: `Two tests added.\n\n_Acme Forge, test stage._\n\n${LINE}`, status: 'closed' }]);
  });

  it('posts a reply without a signature while there is none, and when it cannot be read', async () => {
    const { gateway, replies } = fakePullRequests();
    const logger = createLogger('silent');
    const warned = vi.spyOn(logger, 'warn');

    await signedPullRequests(gateway, () => null, logger).replyToThread(LOCATION, { threadId: 3, content: 'A reply.' });
    await signedPullRequests(
      gateway,
      () => {
        throw new Error('The database is locked.');
      },
      logger,
    ).replyToThread(LOCATION, { threadId: 5, content: 'Another reply.' });

    expect(replies).toEqual([{ threadId: 3, content: 'A reply.' }, { threadId: 5, content: 'Another reply.' }]);
    expect(warned).toHaveBeenCalledTimes(1);
  });

  it('leaves a thread as it is while there is no signature, and when the signature cannot be read', async () => {
    const { gateway, threads } = fakePullRequests();
    const logger = createLogger('silent');
    const warned = vi.spyOn(logger, 'warn');

    await signedPullRequests(gateway, () => null, logger).addThread(LOCATION, { content: 'A reply.' });
    expect(warned).not.toHaveBeenCalled();
    await signedPullRequests(
      gateway,
      () => {
        throw new Error('The database is locked.');
      },
      logger,
    ).addThread(LOCATION, { content: 'Another reply.' });

    expect(threads).toEqual([{ content: 'A reply.' }, { content: 'Another reply.' }]);
    expect(warned).toHaveBeenCalledTimes(1);
  });

  it('passes everything else straight through, the description of a pull request included', async () => {
    const { gateway, statuses } = fakePullRequests();
    const signed = signedPullRequests(gateway, () => SIGNED, createLogger('silent'));

    expect(await signed.findOpen({ project: PROJECT, repo: 'Contoso Web', sourceBranch: 'factory/wi-42' })).toMatchObject({ id: 7 });
    expect(await signed.listOpenThreads(LOCATION)).toEqual([]);
    await signed.setThreadStatus(LOCATION, 174, 'fixed');
    expect(statuses).toEqual([[174, 'fixed']]);
    expect(await signed.ensureOpen({ project: PROJECT, repo: 'Contoso Web', sourceBranch: 'factory/wi-42', targetBranch: 'main', title: 'Add export', description: 'Done.', workItemId: 42, draft: true })).toMatchObject({ created: true });
  });
});

describe('Replacements', () => {
  it('refuses at compile time a replacement for a method the port does not have, and one of another type', async () => {
    const renamed: Replacements<WorkItemGateway> = {
      // @ts-expect-error A method renamed in the port cannot keep its signature under its old name.
      postComment: () => async () => Promise.reject(new Error('replaced')),
    };
    const mistyped: Replacements<WorkItemGateway> = {
      // @ts-expect-error The replacement must take and give the method's own type.
      addComment: () => async (project: number) => void project,
    };
    void mistyped;
    const fake = new FakeWorkItemGateway();

    await replacing<FakeWorkItemGateway, WorkItemGateway>(fake, renamed).addComment(PROJECT, 42, 'Hello');

    // At run time a renamed key replaces nothing, and the method goes on unsigned: this is why the type check matters.
    expect(fake.comments).toEqual([{ id: 42, markdown: 'Hello' }]);
  });
});
