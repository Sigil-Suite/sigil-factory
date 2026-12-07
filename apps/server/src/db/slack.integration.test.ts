// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from './client.js';
import { SlackStore } from './slack.js';
import { openTestDatabase } from './testing.js';

describe('what is kept about the Slack app', () => {
  let handle: DbHandle;
  let now: number;
  let slack: SlackStore;

  beforeEach(async () => {
    handle = await openTestDatabase();
    now = 1_000;
    slack = new SlackStore(handle.db, () => now);
  });

  afterEach(() => handle.close());

  it("keeps each level's Slack app channel apart, the whole factory's first", async () => {
    await slack.setChannel({ project: 'P', repo: 'R' }, 'C0REPO0001');
    await slack.setChannel({ project: 'P' }, 'C0PROJECT1');
    await slack.setChannel(null, 'C0FACTORY1');
    now = 2_000;
    await slack.setChannel(undefined, 'C0FACTORY2');

    expect(await slack.channelAt(null)).toBe('C0FACTORY2');
    expect(await slack.channelAt({ project: 'P' })).toBe('C0PROJECT1');
    expect(await slack.channelAt({ project: 'P', repo: 'R' })).toBe('C0REPO0001');
    expect(await slack.channelAt({ project: 'P', repo: 'Other' })).toBeNull();
    expect(await slack.listChannels()).toEqual([
      { project: null, repo: null, channelId: 'C0FACTORY2', updatedAt: 2_000 },
      { project: 'P', repo: null, channelId: 'C0PROJECT1', updatedAt: 1_000 },
      { project: 'P', repo: 'R', channelId: 'C0REPO0001', updatedAt: 1_000 },
    ]);

    expect(await slack.removeChannel({ project: 'P' })).toBe(true);
    expect(await slack.removeChannel({ project: 'P' })).toBe(false);
    expect(await slack.channelAt({ project: 'P', repo: 'R' })).toBe('C0REPO0001');
  });

  it("keeps each work item's thread in each channel, and replaces one that is started again", async () => {
    expect(await slack.thread('P', 42, 'C1')).toBeNull();
    await slack.startThread('P', 42, 'C1', '100.000100');
    await slack.startThread('P', 42, 'C2', '200.000100');
    now = 5_000;
    await slack.touchThread('P', 42, 'C1');

    expect(await slack.thread('P', 42, 'C1')).toEqual({ project: 'P', workItemId: 42, channelId: 'C1', threadTs: '100.000100', startedAt: 1_000, lastPostedAt: 5_000 });
    expect(await slack.thread('P', 42, 'C2')).toMatchObject({ threadTs: '200.000100' });
    expect(await slack.thread('Q', 42, 'C1')).toBeNull();

    now = 6_000;
    await slack.startThread('P', 42, 'C1', '300.000100');
    expect(await slack.thread('P', 42, 'C1')).toEqual({ project: 'P', workItemId: 42, channelId: 'C1', threadTs: '300.000100', startedAt: 6_000, lastPostedAt: 6_000 });
  });

  it('records every message by its channel and ts, and finds those of a job', async () => {
    const message = { channelId: 'C1', ts: '100.000100', threadTs: '100.000100', project: 'P', workItemId: 42, jobId: 'job-1', event: 'job-needs-review' };
    await slack.recordMessage(message);
    now = 2_000;
    await slack.recordMessage({ ...message, ts: '101.000100', jobId: 'job-2', event: 'job-failed' });
    await slack.recordMessage({ ...message, ts: '102.000100', jobId: null, event: 'job-failed' });
    // The same message twice is kept once.
    await slack.recordMessage({ ...message, event: 'job-failed' });

    expect(await slack.messagesForJob('job-1')).toEqual([{ ...message, postedAt: 1_000, note: null }]);
    expect(await slack.messagesForJob('job-2')).toEqual([{ ...message, ts: '101.000100', jobId: 'job-2', event: 'job-failed', postedAt: 2_000, note: null }]);
    expect(await slack.messagesForJob('job-3')).toEqual([]);
  });

  it('finds a message by its channel and ts, and keeps the line that replaced its buttons', async () => {
    const message = { channelId: 'C1', ts: '100.000100', threadTs: '100.000100', project: 'P', workItemId: 42, jobId: 'job-1', event: 'job-started' };
    await slack.recordMessage(message);
    expect(await slack.messageAt('C1', '100.000100')).toEqual({ ...message, postedAt: 1_000, note: null });
    expect(await slack.messageAt('C2', '100.000100')).toBeNull();

    await slack.setNote('C1', '100.000100', 'Ana cancelled the job from Slack.');
    expect(await slack.messageAt('C1', '100.000100')).toMatchObject({ note: 'Ana cancelled the job from Slack.' });
  });

  it('keeps each plan approved from Slack by the revision the move to Approved made, and replaces one recorded twice', async () => {
    const approval = { project: 'P', planId: 901, approvedRev: 4, rev: 3, workItemId: 42, jobId: 'job-1', slackTeamId: 'T1', slackUserId: 'U1', slackUserName: 'Ana Lima', email: 'ana@example.com' };
    await slack.recordApproval(approval);
    expect(await slack.approvalAt('P', 901, 4)).toEqual({ ...approval, approvedAt: 1_000 });
    expect(await slack.approvalAt('P', 901, 3)).toBeNull();
    expect(await slack.approvalAt('Q', 901, 4)).toBeNull();

    now = 2_000;
    await slack.recordApproval({ ...approval, slackUserName: 'Ana L.' });
    expect(await slack.approvalAt('P', 901, 4)).toEqual({ ...approval, slackUserName: 'Ana L.', approvedAt: 2_000 });
  });
});
