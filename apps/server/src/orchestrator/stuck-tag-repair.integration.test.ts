// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeAzureDevOps } from '../../../../e2e/harness/fake-azure-devops.js';
import { AdoClient } from '../ado/client.js';
import { AdoWorkItemGateway } from '../ado/work-items.js';
import { AuditLog, type AuditEntry } from '../db/audit.js';
import type { DbHandle } from '../db/client.js';
import { JobRepository, type NewJob } from '../db/jobs.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { FakeWorkItemGateway } from './fakes.js';
import { Poller } from './poller.js';
import { StuckTagRepair } from './stuck-tag-repair.js';

const PROJECT = 'Contoso Labs';
const MINUTE = 60_000;
const NOW = Date.UTC(2026, 10, 25, 12);
const logger = createLogger('silent');
/** The settings of the factory under test: only Contoso Web is switched on. */
const resolveRepo = (_project: string, repo: string): string | null => (repo === 'Contoso Web' ? repo : null);

const newJob = (overrides: Partial<NewJob> = {}): NewJob => ({
  project: PROJECT,
  workItemId: 42,
  repo: 'Contoso Web',
  stage: 'implement',
  triggeredBy: 'owner@example.com',
  triggerTag: 'factory:implement',
  triggeredAt: 1_000,
  ...overrides,
});

describe('StuckTagRepair', () => {
  let handle: DbHandle;
  let clock: number;
  let jobs: JobRepository;
  let gateway: FakeWorkItemGateway;
  let audit: AuditLog;

  const repair = (records: (entry: AuditEntry) => Promise<void> = (entry) => audit.record(entry)) => new StuckTagRepair(gateway, gateway, jobs, records, { resolveRepo }, logger, () => clock);
  /** A job that ran and ended long ago, as one left behind is. */
  const ended = async (status: 'succeeded' | 'failed' | 'cancelled', overrides: Partial<NewJob> = {}) => {
    const job = await jobs.create(newJob(overrides));
    await jobs.claimNext();
    return jobs.finish(job.id, { status, ...(status === 'failed' ? { error: 'It broke.' } : {}) });
  };

  beforeEach(async () => {
    handle = await openTestDatabase();
    clock = NOW - 60 * MINUTE;
    jobs = new JobRepository(handle.db, () => clock);
    audit = new AuditLog(handle.db, () => clock);
    gateway = new FakeWorkItemGateway();
    gateway.now = () => clock;
  });

  afterEach(() => handle.close());

  it('clears a running tag whose job ended long ago without the item being told, says so once and records it', async () => {
    gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['mvp', 'factory:implementing'] });
    const job = await ended('failed');
    clock = NOW;

    expect(await repair().run([PROJECT])).toEqual({ found: 1, repaired: 1, errors: 0 });

    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:failed']);
    expect(gateway.comments).toHaveLength(1);
    expect(gateway.comments[0]!.markdown).toContain('Sigil Factory found this work item marked `factory:implementing` with no job of its own queued or running for it');
    expect(gateway.comments[0]!.markdown).toContain(`Its last job, ${job.id.slice(0, 8)} (implement), failed`);
    const { entries } = await audit.list();
    expect(entries.map((entry) => [entry.actor, entry.action, entry.target, entry.detail])).toEqual([
      ['factory', 'factory.stuck-tag', `${PROJECT}#42`, { cleared: ['factory:implementing'], tags: ['factory:failed'], job: job.id, status: 'failed' }],
    ]);

    // Once cleared, the item is no longer found: nothing is said twice.
    expect(await repair().run([PROJECT])).toEqual({ found: 0, repaired: 0, errors: 0 });
    expect(gateway.comments).toHaveLength(1);
  });

  it('never touches an item whose job is queued or running, however long ago it was claimed', async () => {
    gateway.add({ project: PROJECT, id: 42, title: 'Queued', tags: ['factory:implementing'] });
    gateway.add({ project: PROJECT, id: 43, title: 'Running', tags: ['factory:planning'] });
    await jobs.create(newJob());
    await jobs.create(newJob({ workItemId: 43, stage: 'plan', triggerTag: 'factory:plan' }));
    await jobs.claimNext();
    clock = NOW + 24 * 60 * MINUTE;

    expect(await repair().run([PROJECT])).toEqual({ found: 2, repaired: 0, errors: 0 });

    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:implementing']);
    expect(gateway.tagsOf(PROJECT, 43)).toEqual(['factory:planning']);
    expect(gateway.comments).toEqual([]);
  });

  it("leaves another factory's items in the same project: one in a repo not switched on here, and one naming none with no job here", async () => {
    gateway.add({ project: PROJECT, id: 42, title: 'Elsewhere', tags: ['factory:implementing'], description: 'Repo: Contoso App' });
    gateway.add({ project: PROJECT, id: 43, title: 'A Feature', type: 'Feature', tags: ['factory:implementing'], description: 'The whole Feature.' });
    gateway.add({ project: PROJECT, id: 44, title: 'Ours, never stored', tags: ['factory:implementing'] });
    // A job here long ago does not make an item in a repo switched off here this factory's.
    await ended('failed');
    clock = NOW;

    expect(await repair().run([PROJECT])).toEqual({ found: 3, repaired: 1, errors: 0 });

    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:implementing']);
    expect(gateway.tagsOf(PROJECT, 43)).toEqual(['factory:implementing']);
    expect(gateway.tagsOf(PROJECT, 44)).toEqual(['factory:failed']);
    expect(gateway.comments.map((comment) => comment.id)).toEqual([44]);
    expect((await audit.list()).entries.map((entry) => entry.target)).toEqual([`${PROJECT}#44`]);
  });

  it('leaves an item that was claimed a moment ago, before its job is stored', async () => {
    clock = NOW;
    gateway.add({ project: PROJECT, id: 42, title: 'Just claimed', tags: ['factory:implementing'] });

    expect(await repair().run([PROJECT])).toEqual({ found: 1, repaired: 0, errors: 0 });
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:implementing']);
  });

  it('looks at the job records again just before the change, and leaves an item whose job was queued meanwhile', async () => {
    gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:implementing'] });
    clock = NOW;
    const racing = new StuckTagRepair(gateway, gateway, { latestForWorkItems: (items) => jobs.latestForWorkItems(items), hasActiveJob: async () => true }, (entry) => audit.record(entry), { resolveRepo }, logger, () => clock);

    expect(await racing.run([PROJECT])).toEqual({ found: 1, repaired: 0, errors: 0 });
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:implementing']);
  });

  it('leaves an item edited since it was read for the next run, and counts other failures without stopping', async () => {
    gateway.add({ project: PROJECT, id: 42, title: 'Edited', tags: ['factory:implementing'] });
    gateway.add({ project: PROJECT, id: 43, title: 'Other', tags: ['factory:reviewing'] });
    gateway.add({ project: 'Other', id: 44, title: 'Elsewhere', tags: ['factory:running'] });
    clock = NOW;
    gateway.conflictOnNextSetTags = true;

    expect(await repair().run([PROJECT, 'Other'])).toEqual({ found: 3, repaired: 2, errors: 0 });
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:implementing']);
    expect(gateway.tagsOf(PROJECT, 43)).toEqual(['factory:failed']);
    expect(gateway.tagsOf('Other', 44)).toEqual(['factory:failed']);

    const broken = new StuckTagRepair({ findRunning: async () => Promise.reject(new Error('Azure DevOps is unavailable')) }, gateway, jobs, (entry) => audit.record(entry), { resolveRepo }, logger, () => clock);
    expect(await broken.run([PROJECT, 'Other'])).toEqual({ found: 0, repaired: 0, errors: 2 });
  });

  it('keeps the tag change when the comment or the audit entry cannot be written', async () => {
    gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:implementing'] });
    await ended('succeeded');
    clock = NOW;
    gateway.addComment = async () => {
      throw new Error('Azure DevOps refused the comment');
    };

    expect(await repair(async () => Promise.reject(new Error('database is locked'))).run([PROJECT])).toEqual({ found: 1, repaired: 1, errors: 0 });
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:awaiting-review']);
  });

  it('is run by the poller on its own interval, not on every poll', async () => {
    let runs = 0;
    const counted = async () => {
      runs += 1;
      return { found: 0, repaired: 0, errors: 0 };
    };
    const poller = new Poller(gateway, { consider: async () => ({ action: 'ignored', reason: 'no-trigger' }) }, { intervalMs: 30_000, enabledProjects: () => [PROJECT], repair: { intervalMs: 10 * MINUTE, run: counted } }, logger, () => clock);

    await poller.pollOnce();
    expect(runs).toBe(1);
    clock += 9 * MINUTE;
    await poller.pollOnce();
    expect(runs).toBe(1);
    clock += MINUTE;
    await poller.pollOnce();
    expect(runs).toBe(2);
    expect(poller.lastRepairResult).toEqual({ found: 0, repaired: 0, errors: 0 });

    // A repair that throws is logged; the poll still finishes.
    const failing = new Poller(gateway, { consider: async () => ({ action: 'ignored', reason: 'no-trigger' }) }, { intervalMs: 30_000, enabledProjects: () => [PROJECT], repair: { intervalMs: MINUTE, run: async () => Promise.reject(new Error('boom')) } }, logger, () => clock);
    expect((await failing.pollOnce()).errors).toBe(0);
  });
});

describe('StuckTagRepair against the fake Azure DevOps', () => {
  let handle: DbHandle;

  beforeEach(async () => {
    handle = await openTestDatabase();
  });

  afterEach(() => handle.close());

  // The query is checked against the fake only: see docs/live-checks.md.
  it('finds the items with a running tag through the WIQL query, and clears the one left behind', async () => {
    const ado = fakeAzureDevOps({ project: PROJECT });
    const stuck = ado.addWorkItem({ id: 42, title: 'Left behind', tags: 'mvp; factory:implementing' });
    const old = ado.addWorkItem({ id: 43, title: 'Older version', tags: 'factory:running' });
    const busy = ado.addWorkItem({ id: 44, title: 'Busy', tags: 'factory:reviewing' });
    ado.addWorkItem({ id: 45, title: 'Idle', tags: 'factory:awaiting-review' });
    ado.addWorkItem({ id: 46, title: 'Triggered', tags: 'factory:plan' });
    const fresh = ado.addWorkItem({ id: 47, title: 'Just claimed', tags: 'factory:planning' });
    const longAgo = new Date(Date.now() - 60 * MINUTE).toISOString();
    for (const item of [stuck, old, busy]) {
      item.changedDate = longAgo;
    }
    const jobs = new JobRepository(handle.db);
    await jobs.create(newJob({ workItemId: 44, stage: 'review', triggerTag: 'factory:review' }));
    const gateway = new AdoWorkItemGateway(new AdoClient({ organizationUrl: ado.organizationUrl, credential: () => ({ kind: 'pat', token: 'test-pat' }), fetch: ado.fetch }));

    const found = await gateway.findRunning(PROJECT);
    expect(found.map((item) => item.id).sort()).toEqual([42, 43, 44, 47]);
    expect(found.find((item) => item.id === 42)).toMatchObject({ tags: ['mvp', 'factory:implementing'], changedAt: Date.parse(longAgo) });

    const result = await new StuckTagRepair(gateway, gateway, jobs, (entry) => new AuditLog(handle.db).record(entry), { resolveRepo }, logger).run([PROJECT]);

    expect(result).toEqual({ found: 4, repaired: 2, errors: 0 });
    expect(stuck.tags).toBe('mvp; factory:failed');
    expect(old.tags).toBe('factory:failed');
    expect(busy.tags).toBe('factory:reviewing');
    expect(fresh.tags).toBe('factory:planning');
    expect(stuck.comments).toHaveLength(1);
    expect(stuck.comments[0]).toContain('found this work item marked `factory:implementing`');
    expect(ado.unexpected).toEqual([]);
  });
});
