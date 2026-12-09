// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from './audit.js';
import { MIGRATIONS_FOLDER, openDatabase, type DbHandle } from './client.js';
import { JobRepository } from './jobs.js';
import { PullRequestRecords } from './pull-requests.js';
import { factoryPullRequests, factoryPushes } from './schema.js';
import { openTestDatabase } from './testing.js';

const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const KEY = { project: PROJECT, repo: REPO, pullRequestId: 7 };

describe('PullRequestRecords', () => {
  let handle: DbHandle;
  let records: PullRequestRecords;
  let now: number;

  beforeEach(async () => {
    handle = await openTestDatabase();
    now = 1_000;
    records = new PullRequestRecords(handle.db, () => now);
  });

  afterEach(() => handle.close());

  it('records a pull request the factory opened, as active, watched, and with nobody having voted yet', async () => {
    expect(await records.isRecorded(KEY)).toBe(false);

    await records.recordOpened({ ...KEY, workItemId: 42, branch: 'factory/wi-42' });

    expect(await records.isRecorded(KEY)).toBe(true);
    expect(await records.get(KEY)).toEqual({ ...KEY, workItemId: 42, branch: 'factory/wi-42', openedAt: 1_000, status: 'active', checkedAt: null, failures: 0, settledAt: null, votes: {}, conflict: null });
    expect(await records.watched()).toHaveLength(1);
  });

  it('tells pull requests apart by project, repo and number, and keeps the first record of one', async () => {
    await records.recordOpened({ ...KEY, workItemId: 42, branch: 'factory/wi-42' });
    now = 2_000;
    await records.recordOpened({ ...KEY, workItemId: 99, branch: 'another' });

    expect(await records.get(KEY)).toMatchObject({ workItemId: 42, branch: 'factory/wi-42', openedAt: 1_000 });
    expect(await records.isRecorded({ ...KEY, pullRequestId: 8 })).toBe(false);
    expect(await records.isRecorded({ ...KEY, repo: 'Sigil Docs' })).toBe(false);
    expect(await records.isRecorded({ ...KEY, project: 'Other' })).toBe(false);
  });

  it('knows a branch the factory opened a pull request from, in that repo only and whatever became of the pull request', async () => {
    await records.recordOpened({ ...KEY, workItemId: 42, branch: 'factory/wi-42' });
    await records.saveLook(KEY, { status: 'abandoned', votes: {}, settled: true });

    expect(await records.hasBranch(PROJECT, REPO, 'factory/wi-42')).toBe(true);
    expect(await records.hasBranch(PROJECT, REPO, 'factory/wi-43')).toBe(false);
    expect(await records.hasBranch(PROJECT, 'Sigil Docs', 'factory/wi-42')).toBe(false);
  });

  it('records the pushes the factory makes, by repo and branch, keeping the first time and the latest job', async () => {
    await records.recordPush({ project: PROJECT, repo: REPO, branch: 'factory/wi-42', jobId: 'job-1' });
    now = 2_000;
    await records.recordPush({ project: PROJECT, repo: REPO, branch: 'factory/wi-42', jobId: 'job-2' });

    expect(await handle.db.select().from(factoryPushes)).toEqual([{ project: PROJECT, repo: REPO, branch: 'factory/wi-42', jobId: 'job-2', firstPushedAt: 1_000, lastPushedAt: 2_000 }]);
    expect(await records.pushedBranch(PROJECT, REPO, 'factory/wi-42')).toBe(true);
    expect(await records.pushedBranch(PROJECT, REPO, 'factory/wi-43')).toBe(false);
    expect(await records.pushedBranch(PROJECT, 'Sigil Docs', 'factory/wi-42')).toBe(false);
    expect(await records.pushedBranch('Other', REPO, 'factory/wi-42')).toBe(false);
    // The audit log holds no entry for these: the record alone answers.
    expect((await new AuditLog(handle.db).list()).total).toBe(0);
  });

  it('gives the jobs of a work item in its repo, oldest first, with the commit each checked out and whether a push by each is in the record of pushes or the audit log', async () => {
    const jobs = new JobRepository(handle.db, () => now);
    const create = async (stage: 'implement' | 'review' | 'fix' | 'address' | 'test', repo = REPO, workItemId = 42) => {
      now += 1;
      return jobs.create({ project: PROJECT, workItemId, repo, stage, triggeredBy: 'ana@example.com', triggerTag: `factory:${stage}`, triggeredAt: now });
    };
    const implement = await create('implement');
    await jobs.finish(implement.id, { status: 'succeeded', model: 'claude-opus-5-5', pullRequestId: 7, branch: 'factory/wi-42', repoCommit: 'abc123' });
    const address = await create('address');
    await jobs.finish(address.id, { status: 'succeeded', model: 'claude-fable-5-2', pullRequestId: 7, branch: 'factory/wi-42' });
    const tests = await create('test');
    // Its agent ran, and did not say which model it ran on.
    await jobs.finish(tests.id, { status: 'succeeded', sessionId: 'session-3', pullRequestId: 7, branch: 'factory/wi-42' });
    // A fix that pushed a clean merge ran no agent: no session, no model.
    const merge = await create('fix');
    await jobs.finish(merge.id, { status: 'succeeded', pullRequestId: 7, branch: 'factory/wi-42' });
    const review = await create('review');
    // Another repo's job, and another work item's, are not this one's.
    await create('implement', 'Sigil Docs');
    await create('implement', REPO, 43);
    // The implement job's push is only in the audit log, from before the record of pushes; the test job's is the last in that record.
    const audit = new AuditLog(handle.db);
    await audit.record({ actor: 'factory', action: 'factory.push', target: `${PROJECT}/${REPO}`, detail: { branch: 'factory/wi-42', job: implement.id } });
    await audit.record({ actor: 'factory', action: 'factory.push', target: `${PROJECT}/Sigil Docs`, detail: { branch: 'factory/wi-42', job: address.id } });
    await records.recordPush({ project: PROJECT, repo: REPO, branch: 'factory/wi-42', jobId: tests.id });

    expect(await records.changeHistory(review)).toEqual([
      { id: implement.id, stage: 'implement', status: 'succeeded', model: 'claude-opus-5-5', pullRequestId: 7, repoCommit: 'abc123', pushRecorded: true, agentRan: true },
      { id: address.id, stage: 'address', status: 'succeeded', model: 'claude-fable-5-2', pullRequestId: 7, repoCommit: null, pushRecorded: false, agentRan: true },
      { id: tests.id, stage: 'test', status: 'succeeded', model: null, pullRequestId: 7, repoCommit: null, pushRecorded: true, agentRan: true },
      { id: merge.id, stage: 'fix', status: 'succeeded', model: null, pullRequestId: 7, repoCommit: null, pushRecorded: false, agentRan: false },
      { id: review.id, stage: 'review', status: 'queued', model: null, pullRequestId: null, repoCommit: null, pushRecorded: false, agentRan: false },
    ]);
    expect(await records.changeHistory({ project: PROJECT, workItemId: 99, repo: REPO })).toEqual([]);
  });

  it('finds a push made before the record of pushes existed in the audit log, by repo and branch', async () => {
    const audit = new AuditLog(handle.db);
    await audit.record({ actor: 'factory', action: 'factory.push', target: `${PROJECT}/${REPO}`, detail: { branch: 'factory/wi-42', job: 'job-1' } });
    await audit.record({ actor: 'factory', action: 'factory.pull-request', target: `${PROJECT}/${REPO}!7`, detail: { branch: 'factory/wi-50' } });

    expect(await records.pushedBranch(PROJECT, REPO, 'factory/wi-42')).toBe(true);
    expect(await records.pushedBranch(PROJECT, REPO, 'factory/wi-43')).toBe(false);
    expect(await records.pushedBranch(PROJECT, 'Sigil Docs', 'factory/wi-42')).toBe(false);
    // Only a push counts, not another entry that names the branch.
    expect(await records.pushedBranch(PROJECT, REPO, 'factory/wi-50')).toBe(false);
  });

  it('finds a job that recorded pushing a branch, other than the job that asks', async () => {
    const jobs = new JobRepository(handle.db);
    const job = await jobs.create({ project: PROJECT, workItemId: 42, repo: REPO, stage: 'implement', triggeredBy: 'owner@example.com', triggerTag: 'factory:implement', triggeredAt: 1 });
    await jobs.finish(job.id, { status: 'succeeded', branch: 'factory/wi-42', pullRequestId: 7 });

    expect(await records.hasJobOnBranch(PROJECT, REPO, 'factory/wi-42', 'another-job')).toBe(true);
    expect(await records.hasJobOnBranch(PROJECT, REPO, 'factory/wi-42', job.id)).toBe(false);
    expect(await records.hasJobOnBranch(PROJECT, REPO, 'factory/wi-43', 'another-job')).toBe(false);
    expect(await records.hasJobOnBranch(PROJECT, 'Sigil Docs', 'factory/wi-42', 'another-job')).toBe(false);
  });

  it('accounts for a branch found on the remote by any one of its records, and for no other branch', async () => {
    const asking = { id: 'job-now', project: PROJECT, repo: REPO };
    expect(await records.madeBranch(asking, 'factory/wi-42')).toBe(false);

    // A pull request the factory opened from it, even one that is finished.
    await records.recordOpened({ ...KEY, workItemId: 42, branch: 'factory/wi-42' });
    await records.saveLook(KEY, { status: 'abandoned', votes: {}, settled: true });
    expect(await records.madeBranch(asking, 'factory/wi-42')).toBe(true);

    // A job that stored the branch when it succeeded.
    const jobs = new JobRepository(handle.db);
    const job = await jobs.create({ project: PROJECT, workItemId: 43, repo: REPO, stage: 'implement', triggeredBy: 'owner@example.com', triggerTag: 'factory:implement', triggeredAt: 1 });
    await jobs.finish(job.id, { status: 'succeeded', branch: 'factory/wi-43' });
    expect(await records.madeBranch(asking, 'factory/wi-43')).toBe(true);
    // The job that asks does not vouch for itself.
    expect(await records.madeBranch({ ...asking, id: job.id }, 'factory/wi-43')).toBe(false);

    // A push in the record of pushes, as a job leaves that pushed and then failed.
    await records.recordPush({ project: PROJECT, repo: REPO, branch: 'factory/wi-46', jobId: 'job-earlier' });
    expect(await records.madeBranch(asking, 'factory/wi-46')).toBe(true);

    // A push in the audit log, from before that record existed.
    await new AuditLog(handle.db).record({ actor: 'factory', action: 'factory.push', target: `${PROJECT}/${REPO}`, detail: { branch: 'factory/wi-44', job: 'job-earlier' } });
    expect(await records.madeBranch(asking, 'factory/wi-44')).toBe(true);

    expect(await records.madeBranch(asking, 'factory/wi-45')).toBe(false);
    expect(await records.madeBranch({ ...asking, repo: 'Sigil Docs' }, 'factory/wi-42')).toBe(false);
  });

  it('stores what a look found, and stops watching a pull request once it is settled', async () => {
    await records.recordOpened({ ...KEY, workItemId: 42, branch: 'factory/wi-42' });
    now = 5_000;
    await records.saveLook(KEY, { status: 'active', votes: { 'id-ana': -5 }, settled: false });

    expect(await records.get(KEY)).toMatchObject({ status: 'active', votes: { 'id-ana': -5 }, checkedAt: 5_000, settledAt: null });
    expect(await records.watched()).toHaveLength(1);

    now = 6_000;
    await records.saveLook(KEY, { status: 'completed', votes: { 'id-ana': 10 }, settled: true });
    expect(await records.get(KEY)).toMatchObject({ status: 'completed', votes: { 'id-ana': 10 }, checkedAt: 6_000, settledAt: 6_000 });
    expect(await records.watched()).toEqual([]);
  });

  it('remembers a conflict once it is given, keeps it through a look that does not say, and forgets it when told none', async () => {
    await records.recordOpened({ ...KEY, workItemId: 42, branch: 'factory/wi-42' });
    expect((await records.get(KEY))!.conflict).toBeNull();

    await records.saveLook(KEY, { status: 'active', votes: {}, settled: false, conflict: { sourceCommit: 'abc123', fixQueued: true } });
    expect((await records.get(KEY))!.conflict).toEqual({ sourceCommit: 'abc123', fixQueued: true });

    await records.saveLook(KEY, { status: 'active', votes: { 'id-ana': -5 }, settled: false });
    expect((await records.get(KEY))!.conflict).toEqual({ sourceCommit: 'abc123', fixQueued: true });

    await records.saveLook(KEY, { status: 'active', votes: {}, settled: false, conflict: null });
    expect((await records.get(KEY))!.conflict).toBeNull();
  });

  it('counts failed reads in a row, starts again from none after a look, and can forget the votes', async () => {
    await records.recordOpened({ ...KEY, workItemId: 42, branch: 'factory/wi-42' });
    now = 2_000;
    await records.noteFailure(KEY);
    now = 3_000;
    await records.noteFailure(KEY);
    expect(await records.get(KEY)).toMatchObject({ failures: 2, checkedAt: 3_000, votes: {} });

    await records.saveLook(KEY, { status: 'active', votes: { 'id-ana': 0 }, settled: false });
    expect(await records.get(KEY)).toMatchObject({ failures: 0 });

    await records.forgetVotes(KEY);
    expect((await records.get(KEY))!.votes).toBeNull();
  });

  it('lists the watched pull requests oldest first, and knows the latest one of a work item', async () => {
    await records.recordOpened({ ...KEY, workItemId: 42, branch: 'factory/wi-42' });
    now = 2_000;
    await records.recordOpened({ ...KEY, pullRequestId: 12, workItemId: 42, branch: 'factory/wi-42' });
    await records.recordOpened({ ...KEY, pullRequestId: 11, workItemId: 43, branch: 'factory/wi-43' });

    expect((await records.watched()).map((row) => row.pullRequestId)).toEqual([7, 11, 12]);
    expect(await records.isLatestForWorkItem({ ...KEY, workItemId: 42 })).toBe(false);
    expect(await records.isLatestForWorkItem({ ...KEY, pullRequestId: 12, workItemId: 42 })).toBe(true);
    expect(await records.isLatestForWorkItem({ ...KEY, pullRequestId: 11, workItemId: 43 })).toBe(true);
    // A work item with no record at all has none newer.
    expect(await records.isLatestForWorkItem({ ...KEY, pullRequestId: 50, workItemId: 50 })).toBe(true);
  });

  it('reads the status of the newest pull request it opened for a work item, as the watcher last saved it', async () => {
    await records.recordOpened({ ...KEY, workItemId: 42, branch: 'factory/wi-42' });
    await records.saveLook(KEY, { status: 'completed', votes: {}, settled: true });

    expect(await records.latestStatusForWorkItem(KEY.project, 42)).toBe('completed');
    // None for a work item the factory opened no pull request for.
    expect(await records.latestStatusForWorkItem(KEY.project, 43)).toBeNull();
    expect(await records.latestStatusForWorkItem('Another project', 42)).toBeNull();

    // A newer one, opened by implement run again, is what counts.
    now = 2_000;
    await records.recordOpened({ ...KEY, pullRequestId: 12, workItemId: 42, branch: 'factory/wi-42' });
    expect(await records.latestStatusForWorkItem(KEY.project, 42)).toBe('active');
  });
});

describe('upgrading a database from before the record existed', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-upgrade-'));
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      // On Windows the database file can stay locked briefly after close; the folder is in the OS temp directory.
    }
  });

  /** The migrations as they were before the record's own: the same folder without the journal's later entries. */
  function migrationsBefore(tag: string): string {
    const folder = path.join(dir, 'drizzle');
    fs.cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
    const journalFile = path.join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(fs.readFileSync(journalFile, 'utf8')) as { entries: { tag: string }[] };
    const index = journal.entries.findIndex((entry) => entry.tag.startsWith(tag));
    expect(index).toBeGreaterThan(0);
    journal.entries = journal.entries.slice(0, index);
    fs.writeFileSync(journalFile, JSON.stringify(journal));
    return folder;
  }

  it('fills the record from the jobs that recorded a pull request, with nothing remembered about votes', async () => {
    const file = path.join(dir, 'factory.db');
    // The database as an earlier version left it, with jobs that opened and worked on pull requests.
    const old = createClient({ url: pathToFileURL(file).href });
    await migrate(drizzle(old), { migrationsFolder: migrationsBefore('0020_') });
    const job = (id: string, workItemId: number, repo: string, stage: string, pullRequestId: number | null, branch: string | null, finishedAt: number) =>
      old.execute({
        sql: `insert into jobs (id, project, work_item_id, repo, stage, status, triggered_by, trigger_tag, triggered_at, branch, pull_request_id, created_at, finished_at)
              values (?, ?, ?, ?, ?, 'succeeded', 'owner@example.com', ?, 1, ?, ?, ?, ?)`,
        args: [id, PROJECT, workItemId, repo, stage, `factory:${stage}`, branch, pullRequestId, finishedAt - 10, finishedAt],
      });
    await job('plan-42', 42, REPO, 'plan', null, null, 1_000);
    await job('implement-42', 42, REPO, 'implement', 7, 'factory/wi-42', 2_000);
    await job('review-42', 42, REPO, 'review', 7, 'factory/wi-42', 3_000);
    await job('address-42', 42, REPO, 'address', 7, 'factory/wi-42', 4_000);
    // A second pull request for the same item, after the first was abandoned, and one in another repo.
    await job('implement-42-again', 42, REPO, 'implement', 12, 'factory/wi-42', 5_000);
    await job('implement-50', 50, 'Sigil Docs', 'implement', 9, null, 6_000);
    old.close();

    const upgraded = await openDatabase(file);
    try {
      const rows = await upgraded.db.select().from(factoryPullRequests).orderBy(factoryPullRequests.pullRequestId);
      expect(rows).toEqual([
        { project: PROJECT, repo: REPO, pullRequestId: 7, workItemId: 42, branch: 'factory/wi-42', openedAt: 2_000, status: 'active', checkedAt: null, failures: 0, settledAt: null, votes: null, conflict: null },
        // A job that stored no branch gets the branch the factory names after the work item.
        { project: PROJECT, repo: 'Sigil Docs', pullRequestId: 9, workItemId: 50, branch: 'factory/wi-50', openedAt: 6_000, status: 'active', checkedAt: null, failures: 0, settledAt: null, votes: null, conflict: null },
        { project: PROJECT, repo: REPO, pullRequestId: 12, workItemId: 42, branch: 'factory/wi-42', openedAt: 5_000, status: 'active', checkedAt: null, failures: 0, settledAt: null, votes: null, conflict: null },
      ]);
      const records = new PullRequestRecords(upgraded.db);
      expect(await records.isRecorded(KEY)).toBe(true);
      // Every one is watched until Azure DevOps says it is finished.
      expect(await records.watched()).toHaveLength(3);
    } finally {
      upgraded.close();
    }

    // Opening it again applies nothing twice.
    const reopened = await openDatabase(file);
    try {
      expect(await reopened.db.select().from(factoryPullRequests)).toHaveLength(3);
    } finally {
      reopened.close();
    }
  });
});
