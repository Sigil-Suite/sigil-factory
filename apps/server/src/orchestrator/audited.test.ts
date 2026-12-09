// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { AuditEntry } from '../db/audit.js';
import { createLogger } from '../logger.js';
import { auditedBranchDeletes, auditedJobs, auditedPullRequests, auditedPushes, auditedWorkItems, recordingCalls, type Describers } from './audited.js';
import { FakePullRequestGateway, FakeWorkItemGateway } from './fakes.js';
import type { WorkItemGateway } from './ports.js';

const PROJECT = 'Contoso Labs';
const logger = createLogger('silent');

describe('the audit wrappers', () => {
  const recorder = () => {
    const entries: AuditEntry[] = [];
    return { entries, record: async (entry: AuditEntry) => void entries.push(entry) };
  };

  it('records the changes the factory makes to a work item, and passes reads straight through', async () => {
    const { entries, record } = recorder();
    const fake = new FakeWorkItemGateway();
    fake.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['mvp'] });
    const gateway = auditedWorkItems(fake, record, logger);

    const item = await gateway.getWorkItem(PROJECT, 42);
    await gateway.setTags(PROJECT, 42, item.rev, ['mvp', 'factory:planning']);
    await gateway.addComment(PROJECT, 42, 'Hello');

    expect(entries).toEqual([
      { actor: 'factory', action: 'factory.tags', target: 'Contoso Labs#42', detail: { tags: ['factory:planning'] } },
      { actor: 'factory', action: 'factory.comment', target: 'Contoso Labs#42', detail: { characters: 5 } },
    ]);
    expect(fake.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:planning']);
  });

  it('records a child task by the number it was given', async () => {
    const { entries, record } = recorder();
    const fake = Object.assign(new FakeWorkItemGateway(), { createChildTask: async (_project: string, _parentId: number, _title: string) => 77 });
    await auditedWorkItems(fake, record, logger).createChildTask(PROJECT, 42, 'Write the export');

    expect(entries).toEqual([{ actor: 'factory', action: 'factory.task', target: 'Contoso Labs#77', detail: { parent: 42, title: 'Write the export' } }]);
  });

  it("records a plan's work item created, revised and moved, by its number and revision, and passes its reads straight through", async () => {
    const { entries, record } = recorder();
    const fake = new FakeWorkItemGateway();
    fake.add({ project: PROJECT, id: 42, title: 'Add export', tags: [] });
    const gateway = auditedWorkItems(fake, record, logger);

    const plan = await gateway.createChild(PROJECT, 42, { type: 'Plan', title: 'Plan: Add export', markdown: '1. Add it.', tags: ['factory:plan-item'] });
    await gateway.setDescription(PROJECT, plan.id, '1. Add it, and test it.');
    await gateway.setState(PROJECT, plan.id, 'Superseded');
    expect(await gateway.workItemTypes()).toContain('Plan');
    expect((await gateway.changes(PROJECT, plan.id)).map((change) => change.rev)).toEqual([1, 2, 3]);

    const target = `Contoso Labs#${plan.id}`;
    expect(entries).toEqual([
      { actor: 'factory', action: 'factory.plan', target, detail: { did: 'created', parent: 42, type: 'Plan', rev: 1, characters: 10 } },
      { actor: 'factory', action: 'factory.plan', target, detail: { did: 'revised', rev: 2, characters: 23 } },
      { actor: 'factory', action: 'factory.plan', target, detail: { did: 'state', state: 'Superseded', rev: 3 } },
    ]);
  });

  it("records the owner a plan's work item is created with", async () => {
    const { entries, record } = recorder();
    const fake = new FakeWorkItemGateway();
    fake.add({ project: PROJECT, id: 42, title: 'Add export', tags: [] });

    const plan = await auditedWorkItems(fake, record, logger).createChild(PROJECT, 42, { type: 'Plan', title: 'Plan: Add export', markdown: '1. Add it.', tags: [], assignedTo: { id: 'id-olga', name: 'Olga Owner', signIn: 'olga@example.com' } });

    expect(entries).toEqual([{ actor: 'factory', action: 'factory.plan', target: `Contoso Labs#${plan.id}`, detail: { did: 'created', parent: 42, type: 'Plan', rev: 1, characters: 10, owner: 'olga@example.com' } }]);
  });

  it('records each State and each owner the factory sets on a work item, and nothing for a State Azure DevOps refused', async () => {
    const { entries, record } = recorder();
    const fake = new FakeWorkItemGateway();
    fake.add({ project: PROJECT, id: 42, title: 'Add export', tags: [], type: 'Bug' });
    const gateway = auditedWorkItems(fake, record, logger);

    await gateway.setWorkItemState(PROJECT, 42, 'Active');
    await expect(gateway.setWorkItemState(PROJECT, 42, 'Committed')).rejects.toThrow('TF401320');
    await gateway.setAssignedTo(PROJECT, 42, { id: 'id-olga', name: 'Olga Owner', signIn: 'olga@example.com' });
    await gateway.setAssignedTo(PROJECT, 42, null);
    expect((await gateway.typeStates(PROJECT, 'Bug')).map((state) => state.name)).toEqual(['New', 'Active', 'Resolved', 'Closed']);

    expect(entries).toEqual([
      { actor: 'factory', action: 'factory.state', target: 'Contoso Labs#42', detail: { state: 'Active', type: 'Bug', rev: 2 } },
      { actor: 'factory', action: 'factory.owner', target: 'Contoso Labs#42', detail: { owner: 'olga@example.com', type: 'Bug', rev: 3 } },
      { actor: 'factory', action: 'factory.owner', target: 'Contoso Labs#42', detail: { owner: null, type: 'Bug', rev: 4 } },
    ]);
  });

  it("records a story's text the factory writes from a proposal: which fields and how long, never the text, and nothing for a write refused for its revision", async () => {
    const { entries, record } = recorder();
    const fake = new FakeWorkItemGateway();
    fake.add({ project: PROJECT, id: 42, title: 'Add export', tags: [] });
    const gateway = auditedWorkItems(fake, record, logger);

    await gateway.setStoryText(PROJECT, 42, 1, { description: 'Export the plan.', acceptanceCriteria: '- It exports.' });
    await gateway.setStoryText(PROJECT, 42, 2, { description: null, acceptanceCriteria: '- It exports a PDF.' });
    await expect(gateway.setStoryText(PROJECT, 42, 2, { description: 'Too late.', acceptanceCriteria: null })).rejects.toThrow();

    expect(entries).toEqual([
      { actor: 'factory', action: 'factory.story-text', target: 'Contoso Labs#42', detail: { rev: 2, description: 16, acceptanceCriteria: 13 } },
      { actor: 'factory', action: 'factory.story-text', target: 'Contoso Labs#42', detail: { rev: 3, acceptanceCriteria: 19 } },
    ]);
  });

  it('records pull requests opened, published and completed, labels, comments and thread statuses, and nothing for one found open', async () => {
    const { entries, record } = recorder();
    const fake = new FakePullRequestGateway();
    const gateway = auditedPullRequests(fake, record, logger);
    const where = { project: PROJECT, repo: 'Contoso Web', pullRequestId: 7 };
    const request = { project: PROJECT, repo: 'Contoso Web', sourceBranch: 'factory/wi-42', targetBranch: 'main', title: 'x', description: 'y', workItemId: 42, draft: true };

    await gateway.ensureOpen(request);
    fake.open = null;
    await gateway.ensureOpen({ ...request, reviewer: { id: 'ana', name: 'Ana', required: true } });
    fake.open = null;
    await gateway.ensureOpen({ ...request, reviewer: { id: 'ben', name: 'Ben', required: false } });
    fake.open = null;
    await gateway.ensureOpen(request);
    fake.open = null;
    fake.dropsLinks = true;
    await gateway.ensureOpen(request);
    fake.open = null;
    fake.dropsLinks = true;
    fake.refusesLinks = true;
    await gateway.ensureOpen(request);
    // What is not a method passes straight through.
    expect(gateway.labels).toBe(fake.labels);
    await gateway.addLabel(where, 'sigil-factory');
    const thread = fake.addReviewerThread({ author: 'Ana', text: 'Why?' });
    await gateway.addThread(where, { content: 'Finding', filePath: 'src/a.ts', line: 3 });
    await gateway.replyToThread(where, { threadId: thread.id, content: 'Because.' });
    await gateway.setThreadStatus(where, thread.id, 'fixed');
    await gateway.listOpenThreads();
    // Opened as drafts: published before it is completed.
    await gateway.publish(where);
    await gateway.complete(where, { sourceCommit: 'abc123', transitionWorkItems: false, deleteSourceBranch: true });
    // The Feature's pull request has its description written again: the entry says how long, not what.
    await gateway.updateDescription(where, 'Built: #72.');

    expect(entries.map((entry) => [entry.action, entry.target, entry.detail])).toEqual([
      ['factory.pull-request', 'Contoso Labs/Contoso Web!7', { branch: 'factory/wi-42', workItemId: 42, reviewer: 'Ana (required)' }],
      ['factory.pull-request', 'Contoso Labs/Contoso Web!7', { branch: 'factory/wi-42', workItemId: 42, reviewer: 'Ben (optional)' }],
      ['factory.pull-request', 'Contoso Labs/Contoso Web!7', { branch: 'factory/wi-42', workItemId: 42, reviewer: undefined }],
      ['factory.pull-request', 'Contoso Labs/Contoso Web!7', { branch: 'factory/wi-42', workItemId: 42, reviewer: undefined, workItemLink: 'added' }],
      ['factory.pull-request', 'Contoso Labs/Contoso Web!7', { branch: 'factory/wi-42', workItemId: 42, reviewer: undefined, workItemLink: 'failed' }],
      ['factory.pull-request-label', 'Contoso Labs/Contoso Web!7', { label: 'sigil-factory' }],
      ['factory.pull-request-comment', 'Contoso Labs/Contoso Web!7', { file: 'src/a.ts', line: 3 }],
      ['factory.pull-request-comment', 'Contoso Labs/Contoso Web!7', { thread: thread.id }],
      ['factory.pull-request-thread', 'Contoso Labs/Contoso Web!7', { thread: thread.id, status: 'fixed' }],
      ['factory.pull-request-publish', 'Contoso Labs/Contoso Web!7', {}],
      ['factory.pull-request-complete', 'Contoso Labs/Contoso Web!7', { commit: 'abc123', transitionWorkItems: false, deleteSourceBranch: true }],
      ['factory.pull-request-description', 'Contoso Labs/Contoso Web!7', { characters: 11 }],
    ]);
  });

  it('records only the jobs the factory queues by itself, every push, and a Feature branch it created', async () => {
    const { entries, record } = recorder();
    const jobs = auditedJobs({ create: async (_input: { project: string; workItemId: number; stage: string; automatic?: boolean; triggeredBy?: string }) => ({ id: 'job-1' }) }, record, logger);
    // The remote has `feature/1-there` already; any other branch it is given, from main.
    const pushes = auditedPushes(
      {
        push: async (_target: { project: string; repo: string; jobId: string }, _branch: string) => undefined,
        ensureBranch: async (_target: { project: string; repo: string; jobId: string }, branch: string) => (branch === 'feature/1-there' ? { created: false as const } : { created: true as const, from: 'main', commit: 'abc123' }),
      },
      record,
      logger,
    );

    await jobs.create({ project: PROJECT, workItemId: 42, stage: 'plan' });
    await jobs.create({ project: PROJECT, workItemId: 42, stage: 'review', automatic: true });
    await jobs.create({ project: PROJECT, workItemId: 42, stage: 'address', automatic: true, triggeredBy: 'ana@example.com' });
    await jobs.create({ project: PROJECT, workItemId: 42, stage: 'fix', automatic: true, triggeredBy: 'factory' });
    await jobs.create({ project: PROJECT, workItemId: 42, stage: 'fix' });
    await pushes.push({ project: PROJECT, repo: 'Contoso Web', jobId: 'job-2' }, 'factory/wi-42');
    await pushes.ensureBranch({ project: PROJECT, repo: 'Contoso Web', jobId: 'job-3' }, 'feature/670-feature-runs');
    await pushes.ensureBranch({ project: PROJECT, repo: 'Contoso Web', jobId: 'job-4' }, 'feature/1-there');

    expect(entries.map((entry) => [entry.action, entry.detail])).toEqual([
      ['factory.auto-review', { job: 'job-1', stage: 'review' }],
      ['factory.auto-address', { job: 'job-1', stage: 'address', vote: 'ana@example.com' }],
      ['factory.auto-fix', { job: 'job-1', stage: 'fix' }],
      ['factory.push', { branch: 'factory/wi-42', job: 'job-2' }],
      // A Feature branch the factory created names the job it was for, not as one that pushed its own work; one that was there leaves nothing.
      ['factory.push', { branch: 'feature/670-feature-runs', from: 'main', commit: 'abc123', forJob: 'job-3' }],
    ]);
  });

  it('records a Feature branch the factory deleted, and nothing for one it left', async () => {
    const { entries, record } = recorder();
    // The remote deletes the branch only at the commit it is given.
    const remote = auditedBranchDeletes({ deleteBranch: async (_project: string, _repo: string, _branch: string, commit: string) => commit === 'abc123' }, record, logger);

    expect(await remote.deleteBranch(PROJECT, 'Contoso Web', 'feature/70-export', 'abc123')).toBe(true);
    expect(await remote.deleteBranch(PROJECT, 'Contoso Web', 'feature/70-export', 'def456')).toBe(false);

    expect(entries.map((entry) => [entry.action, entry.target, entry.detail])).toEqual([['factory.branch-delete', 'Contoso Labs/Contoso Web', { branch: 'feature/70-export', commit: 'abc123' }]]);
  });

  it('still returns the call when its entry cannot be written, and leaves a call that failed unrecorded', async () => {
    const fake = new FakeWorkItemGateway();
    const gateway = auditedWorkItems(fake, async () => Promise.reject(new Error('database is locked')), logger);
    await expect(gateway.addComment(PROJECT, 42, 'Hello')).resolves.toBeUndefined();

    const { entries, record } = recorder();
    await expect(auditedWorkItems(fake, record, logger).setTags(PROJECT, 404, 1, [])).rejects.toMatchObject({ status: 404 });
    expect(entries).toEqual([]);
  });

  it('refuses at compile time a describer for a method the port does not have', async () => {
    const { entries, record } = recorder();
    const fake = new FakeWorkItemGateway();
    const describers: Describers<WorkItemGateway> = {
      // @ts-expect-error A method renamed in the port cannot keep a describer under its old name.
      addComments: () => ({ action: 'factory.comment', target: 'Contoso Labs#42', detail: {} }),
    };

    await recordingCalls(fake, describers, record, logger).addComment(PROJECT, 42, 'Hello');

    // At run time such a key matches nothing, and the change goes unrecorded: this is why the type check matters.
    expect(fake.comments).toEqual([{ id: 42, markdown: 'Hello' }]);
    expect(entries).toEqual([]);
  });
});
