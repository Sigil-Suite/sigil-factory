// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Stage } from '@sigil-factory/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { jobEvents } from '../db/schema.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { FakeDiscoveryGateway, FakeWorkItemGateway } from '../orchestrator/fakes.js';
import { REFERENCE_LIMITS } from '../stages/reference-files.js';
import { PlanSources, sourcesOfLastImplement, sourcesOfLastPlan } from './source-fetch.js';
import { MAX_LISTED_PER_PATH, parseSources, sourceLine, SOURCES_GIVEN_HEADING, sourcesSection, type PinnedSource } from './sources.js';

const PROJECT = 'Contoso Labs';
const DOCS = 'Contoso Docs';
const READER = async () => ({ kind: 'pat' as const, token: 'reader-test' });
const log = createLogger('silent');

/**
 * The plan's sources pinned and copied (story 898): through the in-memory discovery gateway,
 * which the contract holds to Azure DevOps's, into a reference folder on disk.
 */
describe('PlanSources', () => {
  let gateway: FakeDiscoveryGateway;
  let workItems: FakeWorkItemGateway;
  let folder: string;
  let head: string;

  const requests = (lines: string[]) => parseSources(['```sources', ...lines, '```'].join('\n')).requests;
  const read = (relative: string) => fs.readFileSync(path.join(folder, ...relative.split('/')), 'utf8');

  beforeEach(() => {
    workItems = new FakeWorkItemGateway();
    gateway = new FakeDiscoveryGateway(workItems);
    head = gateway.commitFiles(PROJECT, DOCS, 'main', { 'docs/format.md': 'Rows are comma separated.\n', 'docs/columns/a.csv': 'a,b\n', 'docs/columns/deep/b.csv': 'c\n', 'logo.bin': 'PNG\u0000\u0001' });
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-sources-'));
  });

  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  describe('pinning a plan’s sources', () => {
    it('pins a branch to its commit, keeps the paths there and refuses one that is not, and pins a work item to its revision', async () => {
      workItems.add({ project: PROJECT, id: 7, title: 'Export format', tags: [] });
      workItems.editStory(PROJECT, 7, { description: 'Tabs.' });
      const sources = new PlanSources({ gateway, readerCredential: READER });

      const pinned = await sources.pin(PROJECT, requests([`${DOCS}@main docs/format.md docs/columns docs/gone.md`, 'work item 7', 'work item 7@1', 'work item 7@9']));

      expect(pinned.pinned).toEqual([
        { kind: 'repo', project: PROJECT, repo: DOCS, commit: head, paths: ['/docs/format.md', '/docs/columns'] },
        { kind: 'work-item', id: 7, rev: 2 },
        { kind: 'work-item', id: 7, rev: 1 },
      ]);
      expect(pinned.unpinned).toEqual([
        { line: `${PROJECT}/${DOCS}@${head} /docs/gone.md`, why: 'there is no /docs/gone.md at that commit' },
        { line: 'work item 7@9', why: 'work item #7 has no revision 9: it is at revision 2' },
      ]);
      // The branch is looked up once: the other paths are read at the commit it is.
      expect(gateway.calls.filter((call) => call.method === 'listFolder').map((call) => (call.args as { ref: string }).ref)).toEqual(['main', head, head]);
    });

    it('refuses a ref that is none, a repo it may not read and a work item that is not there, each with why', async () => {
      const sources = new PlanSources({ gateway, readerCredential: READER });

      const pinned = await sources.pin(PROJECT, requests([`${DOCS}@no-such-branch a.md`, 'Nowhere@main a.md', 'work item 404@1']));

      expect(pinned).toEqual({
        pinned: [],
        unpinned: [
          { line: `${DOCS}@no-such-branch a.md`, why: `"no-such-branch" is no branch, tag or commit of the repo "${DOCS}" of "${PROJECT}"` },
          { line: 'Nowhere@main a.md', why: 'it does not exist, or the reader identity may not see it' },
          { line: 'work item 404@1', why: 'it does not exist, or the reader identity may not see it' },
        ],
      });
      gateway.refuse = { status: 403, message: 'no' };
      expect((await sources.pin(PROJECT, requests(['work item 1@1']))).unpinned[0]!.why).toBe('the reader identity may not read it');
      gateway.refuse = { status: 500, message: 'down' };
      expect((await sources.pin(PROJECT, requests(['work item 1@1']))).unpinned[0]!.why).toMatch(/^it could not be read: /);
    });

    it('pins nothing without a reader credential, and asks Azure DevOps nothing', async () => {
      const sources = new PlanSources({ gateway, readerCredential: async () => null });

      expect(await sources.pin(PROJECT, requests(['work item 1@1']))).toEqual({ pinned: [], unpinned: [{ line: 'work item 1@1', why: 'no reader credential is stored, so the factory could not read it' }] });
      expect(gateway.calls).toEqual([]);
    });
  });

  describe('copying the pinned sources for a job', () => {
    const docs = (paths: string[], commit = head): PinnedSource => ({ kind: 'repo', project: PROJECT, repo: DOCS, commit, paths });

    it("copies a file, a folder's files and a work item at its revision, and lists what it does not copy, with why", async () => {
      workItems.add({ project: PROJECT, id: 7, title: 'Export format', tags: [], description: 'Commas.' });
      workItems.editStory(PROJECT, 7, { description: 'Tabs.' });
      const later = gateway.commitFiles(PROJECT, DOCS, 'main', { 'docs/format.md': 'Rows are tab separated.\n' });
      const sources = new PlanSources({ gateway, readerCredential: READER });

      const manifest = await sources.fetch({ project: PROJECT, sources: [docs(['/docs/format.md', '/docs/columns', '/logo.bin', '/docs/gone.md']), { kind: 'work-item', id: 7, rev: 1 }], folder, tally: { files: 0, bytes: 0 }, log });

      const at = `sources/${PROJECT}/${DOCS}-${head.slice(0, 12)}`;
      expect(manifest.files.map((file) => file.path)).toEqual([`${at}/docs/format.md`, `${at}/docs/columns/a.csv`, 'sources/work-items/7-rev1.md']);
      // The copy is of the commit the plan pinned, not of the branch as it is now.
      expect(later).not.toBe(head);
      expect(read(`${at}/docs/format.md`)).toBe('Rows are comma separated.\n');
      expect(read('sources/work-items/7-rev1.md')).toContain('Commas.');
      expect(read('sources/work-items/7-rev1.md')).not.toContain('Tabs.');
      expect(manifest.files[0]).toEqual({ path: `${at}/docs/format.md`, size: 26, source: `/docs/format.md of "${DOCS}" in "${PROJECT}" at commit ${head.slice(0, 12)}` });
      expect(manifest.skipped).toEqual([
        { source: `/docs/columns/deep of "${DOCS}" in "${PROJECT}" at commit ${head.slice(0, 12)}`, reason: 'subfolder' },
        { source: `/logo.bin of "${DOCS}" in "${PROJECT}" at commit ${head.slice(0, 12)}`, reason: 'not-text' },
        { source: `/docs/gone.md of "${DOCS}" in "${PROJECT}" at commit ${head.slice(0, 12)}`, reason: 'not-found' },
      ]);
    });

    it("holds the copies to the reference files' limits, with the job's reference files counted", async () => {
      const sources = new PlanSources({ gateway, readerCredential: READER });

      const full = await sources.fetch({ project: PROJECT, sources: [docs(['/docs/format.md'])], folder, tally: { files: REFERENCE_LIMITS.files, bytes: 0 }, log });
      // A job with as many files as it may asks Azure DevOps for nothing more.
      expect(gateway.calls).toEqual([]);
      const noRoom = await sources.fetch({ project: PROJECT, sources: [docs(['/docs/format.md'])], folder, tally: { files: 0, bytes: REFERENCE_LIMITS.jobBytes - 4 }, log });

      expect(full).toEqual({ files: [], skipped: [{ source: expect.stringContaining('/docs/format.md'), reason: 'count' }] });
      expect(noRoom).toEqual({ files: [], skipped: [{ source: expect.stringContaining('/docs/format.md'), reason: 'total' }] });
      expect(fs.readdirSync(folder)).toEqual([]);
    });

    it("lists a large folder's files and subfolders not copied only so far, reads nothing more once the job is full, and says how much more there was", async () => {
      const big = Object.fromEntries([...Array.from({ length: 30 }, (_, at) => [`big/f${String(at).padStart(2, '0')}.md`, 'text\n']), ...Array.from({ length: 30 }, (_, at) => [`big/d${String(at).padStart(2, '0')}/x.md`, 'deep\n'])]);
      const commit = gateway.commitFiles(PROJECT, DOCS, 'main', big);
      const sources = new PlanSources({ gateway, readerCredential: READER });

      const manifest = await sources.fetch({ project: PROJECT, sources: [docs(['/big'], commit)], folder, tally: { files: REFERENCE_LIMITS.files - 5, bytes: 0 }, log });

      expect(manifest.files).toHaveLength(5);
      // The folder itself read, its listing, and only the five files there was room for.
      expect(gateway.calls.filter((call) => call.method === 'readFile')).toHaveLength(6);
      const words = `/big of "${DOCS}" in "${PROJECT}" at commit ${commit.slice(0, 12)}`;
      expect(manifest.skipped).toHaveLength(MAX_LISTED_PER_PATH + 2);
      expect(manifest.skipped.slice(0, MAX_LISTED_PER_PATH).every((each) => each.reason === 'subfolder')).toBe(true);
      expect(manifest.skipped.slice(MAX_LISTED_PER_PATH)).toEqual([
        { source: words, reason: 'count' },
        { source: words, reason: 'not-listed', detail: 'and 25 more files and 10 subfolders not copied' },
      ]);
    });

    it('lists a commit the repo no longer has, a refusal and a work item’s revision it never had, and copies nothing without a reader credential', async () => {
      const sources = new PlanSources({ gateway, readerCredential: READER });

      const gone = await sources.fetch({ project: PROJECT, sources: [docs(['/docs/format.md'], 'f'.repeat(40)), { kind: 'work-item', id: 99, rev: 1 }], folder, tally: { files: 0, bytes: 0 }, log });
      gateway.refuse = { status: 401, message: 'no' };
      const refused = await sources.fetch({ project: PROJECT, sources: [docs(['/docs/format.md'])], folder, tally: { files: 0, bytes: 0 }, log });
      const without = await new PlanSources({ gateway, readerCredential: async () => null }).fetch({ project: PROJECT, sources: [docs(['/a.md'])], folder, tally: { files: 0, bytes: 0 }, log });

      expect(gone.skipped.map((each) => each.reason)).toEqual(['not-found', 'not-found']);
      expect(refused.skipped.map((each) => each.reason)).toEqual(['no-permission']);
      expect(without).toEqual({ files: [], skipped: [{ source: sourceLine(docs(['/a.md'])), reason: 'no-credential' }] });
    });
  });
});

describe('sourcesOfLastImplement', () => {
  let handle: DbHandle;
  let jobs: JobRepository;

  beforeEach(async () => {
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
  });

  afterEach(() => handle.close());

  const job = (stage: Stage, repo = 'Contoso Web') => jobs.create({ project: PROJECT, workItemId: 42, repo, stage, triggeredBy: 'owner@example.com', triggerTag: `factory:${stage}`, triggeredAt: 0 });
  const succeed = (id: string) => jobs.finish(id, { status: 'succeeded' });

  it("gives a review the sources the work item's last implement job in its repo was given, and none when it was given none", async () => {
    const pinned: PinnedSource = { kind: 'work-item', id: 7, rev: 3 };
    const first = await job('implement');
    await jobs.appendEvent(first.id, 'sources', { stage: 'implement', pinned: ['work item 1@1'], files: [], skipped: [] });
    await succeed(first.id);
    const second = await job('implement');
    await jobs.appendEvent(second.id, 'sources', { stage: 'implement', pinned: [sourceLine(pinned)], files: [], skipped: [] });
    await succeed(second.id);
    // Neither a failed implement nor one of another repo counts.
    const failed = await job('implement');
    await jobs.appendEvent(failed.id, 'sources', { stage: 'implement', pinned: ['work item 2@2'], files: [], skipped: [] });
    await jobs.finish(failed.id, { status: 'failed', error: 'no' });
    const elsewhere = await job('implement', 'Contoso Api');
    await succeed(elsewhere.id);
    const review = await job('review');

    expect(await sourcesOfLastImplement(jobs, review)).toEqual([pinned]);

    const third = await job('implement');
    await succeed(third.id);
    expect(await sourcesOfLastImplement(jobs, await job('review'))).toBeNull();
  });

  it("says there is no record when an implement job whose task shows it was given the factory's Sources section has no sources event, and nothing of one given none (story 900)", async () => {
    const implement = async (taskOf: (jobId: string) => string) => {
      const row = await job('implement');
      const task = taskOf(row.id);
      await jobs.recordInstructions(row.id, { task });
      if (task.includes(SOURCES_GIVEN_HEADING)) {
        await jobs.appendEvent(row.id, 'sources', { stage: 'implement', pinned: ['work item 7@3'], files: [], skipped: [] });
      }
      await succeed(row.id);
      // Its record of what it was given could not be written (the database busy, say): it has no sources event. Its task is kept.
      await handle.db.delete(jobEvents).where(eq(jobEvents.jobId, row.id));
    };

    await implement((jobId) => `Implement the plan.\n\n${sourcesSection({ files: [], skipped: [{ source: 'work item 7@3', reason: 'not-found' }] }, `/work/references/${jobId}`)}`);
    expect(await sourcesOfLastImplement(jobs, await job('review'))).toBe('unrecorded');

    await implement(() => 'Implement the plan, which names no sources.');
    expect(await sourcesOfLastImplement(jobs, await job('review'))).toBeNull();
  });
});

describe('sourcesOfLastPlan', () => {
  let handle: DbHandle;
  let jobs: JobRepository;

  beforeEach(async () => {
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
  });

  afterEach(() => handle.close());

  /** A plan job that pinned `pinned` and wrote them into a plan's work item at a revision, or into none. */
  const planJob = async (pinned: string[], plan: { id: number; rev: number } | null, status: 'succeeded' | 'failed' = 'succeeded') => {
    const row = await jobs.create({ project: PROJECT, workItemId: 42, repo: 'Contoso Web', stage: 'plan', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: 0 });
    await jobs.appendEvent(row.id, 'sources', { stage: 'plan', pinned, notPinned: [], ...(plan ? { plan } : {}) });
    await jobs.finish(row.id, status === 'succeeded' ? { status } : { status, error: 'no' });
  };
  const implement = () => jobs.create({ project: PROJECT, workItemId: 42, repo: 'Contoso Web', stage: 'implement', triggeredBy: 'owner@example.com', triggerTag: 'factory:implement', triggeredAt: 0 });

  it('gives the lines the plan job that wrote the plan built from pinned, not those of a later plan job that wrote another', async () => {
    await planJob(['first line'], { id: 10, rev: 1 });
    await planJob(['revised line'], { id: 10, rev: 4 });
    await planJob(['another plan'], { id: 11, rev: 1 });
    await planJob(['failed'], { id: 10, rev: 6 }, 'failed');
    const job = await implement();

    // Approved after the revision that wrote it: the newest write of that plan at or before the revision built from.
    expect(await sourcesOfLastPlan(jobs, job, { id: 10, rev: 5 })).toEqual(['revised line']);
    expect(await sourcesOfLastPlan(jobs, job, { id: 10, rev: 3 })).toEqual(['first line']);
    expect(await sourcesOfLastPlan(jobs, job, { id: 11, rev: 2 })).toEqual(['another plan']);
  });

  it('gives none for a plan no plan job is on record as having written, nor one written after the revision built from', async () => {
    await planJob(['pinned'], { id: 10, rev: 2 });
    await planJob(['in no plan'], null);
    const job = await implement();

    expect(await sourcesOfLastPlan(jobs, job, { id: 12, rev: 9 })).toBeNull();
    expect(await sourcesOfLastPlan(jobs, job, { id: 10, rev: 1 })).toBeNull();
  });
});
