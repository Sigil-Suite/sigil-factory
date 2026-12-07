// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from '../db/audit.js';
import type { DbHandle } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { PullRequestRecords } from '../db/pull-requests.js';
import { factoryPullRequests } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { auditedJobs, auditedWorkItems } from './audited.js';
import { FakePullRequestGateway, FakeWorkItemGateway } from './fakes.js';
import { BACK_OFF_MS } from './pull-request-watch.js';
import { PullRequestWatcher } from './pull-request-watcher.js';

const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const KEY = { project: PROJECT, repo: REPO, pullRequestId: 7 };
const ANA = { id: 'id-ana', name: 'Ana Reviewer', uniqueName: 'Ana@Example.com' };
const STRANGER = { id: 'id-sam', name: 'Sam Stranger', uniqueName: 'sam@elsewhere.example' };
const WAITING = -5;

/**
 * The watcher against a real database: the record of pull requests, the queue, and the
 * settings with their real rule for who may start jobs. Azure DevOps is the in-memory fakes.
 */
describe('PullRequestWatcher', () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let records: PullRequestRecords;
  let settings: SettingsRepository;
  let audit: AuditLog;
  let workItems: FakeWorkItemGateway;
  let pullRequests: FakePullRequestGateway;
  let now: number;
  const logger = createLogger('silent');

  const watcher = () =>
    new PullRequestWatcher(
      records,
      auditedJobs(jobs, (entry) => audit.record(entry), logger),
      auditedWorkItems(workItems, (entry) => audit.record(entry), logger),
      pullRequests,
      {
        intervalMs: 60_000,
        isWatched: async (project, repo) => (await settings.resolveRepo(project, repo)) !== null,
        autoAddress: async (scope) => (await settings.effective(scope)).autoAddress,
        autoFixConflicts: async (scope) => (await settings.effective(scope)).autoFixConflicts,
        isAllowedUser: (user, scope) => settings.isAllowedUserFor(user, scope),
      },
      logger,
      () => now,
    );

  const record = () => records.get(KEY);
  const addressJobs = async () => (await jobs.list()).filter((job) => job.stage === 'address');
  /** The job the watcher queued runs and ends, as the worker would have it. */
  const finishJobs = async () => {
    for (const job of await jobs.list({ status: ['queued', 'running'] })) {
      await jobs.finish(job.id, { status: 'succeeded' });
    }
    const item = await workItems.getWorkItem(PROJECT, 42);
    await workItems.setTags(PROJECT, 42, item.rev, ['mvp', 'factory:awaiting-review']);
  };

  beforeEach(async () => {
    handle = await openTestDatabase();
    now = 1_000_000;
    jobs = new JobRepository(handle.db, () => now);
    records = new PullRequestRecords(handle.db, () => now);
    settings = new SettingsRepository(handle.db);
    audit = new AuditLog(handle.db);
    workItems = new FakeWorkItemGateway();
    pullRequests = new FakePullRequestGateway();
    await settings.addRepo(PROJECT, REPO);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.setRepoEnabled(PROJECT, REPO, true);
    await settings.allowUser('ana@example.com');
    workItems.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['mvp', 'factory:awaiting-review'] });
    await records.recordOpened({ ...KEY, workItemId: 42, branch: 'factory/wi-42' });
  });

  afterEach(() => handle.close());

  describe('a pull request that is finished', () => {
    it('gives the work item factory:done when its pull request is completed, leaves its other tags, and does not look again', async () => {
      pullRequests.status = 'completed';

      const result = await watcher().pollOnce();

      expect(result).toEqual({ seen: 1, tagged: 1, queued: 0, noted: 0, gone: 0, conflicts: 0, cleared: 0, errors: 0, finishedAt: now });
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:done']);
      expect(await record()).toMatchObject({ status: 'completed', settledAt: now, checkedAt: now, failures: 0 });
      // The tag change is in the audit log, under the factory's name.
      expect((await audit.list()).entries[0]).toMatchObject({ actor: 'factory', action: 'factory.tags', target: `${PROJECT}#42`, detail: { tags: ['factory:done'] } });

      const again = await watcher().pollOnce();
      expect(again).toMatchObject({ seen: 0, tagged: 0 });
      expect(pullRequests.stateReads).toEqual([7]);
      expect(workItems.comments).toEqual([]);
    });

    it('gives the work item factory:abandoned when its pull request is abandoned, in place of factory:failed too', async () => {
      const item = await workItems.getWorkItem(PROJECT, 42);
      await workItems.setTags(PROJECT, 42, item.rev, ['factory:failed', 'area:export']);
      pullRequests.status = 'abandoned';

      await watcher().pollOnce();

      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['area:export', 'factory:abandoned']);
      expect(await record()).toMatchObject({ status: 'abandoned', settledAt: now });
    });

    it('leaves the tags alone while a job for the work item is queued or running, and sets the final tag on a later poll', async () => {
      pullRequests.status = 'completed';
      const job = await jobs.create({ project: PROJECT, workItemId: 42, repo: REPO, stage: 'release-notes', triggeredBy: 'ana@example.com', triggerTag: 'factory:release-notes', triggeredAt: now });

      expect(await watcher().pollOnce()).toMatchObject({ seen: 1, tagged: 0 });
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(await record()).toMatchObject({ status: 'completed', settledAt: null });

      // The job is over, but the item still says a stage is running, by that stage's tag or by the one older versions set: not yet either.
      await jobs.finish(job.id, { status: 'succeeded' });
      for (const running of ['factory:writing-release-notes', 'factory:implementing', 'factory:running']) {
        const item = await workItems.getWorkItem(PROJECT, 42);
        await workItems.setTags(PROJECT, 42, item.rev, ['mvp', running]);
        expect(await watcher().pollOnce(), running).toMatchObject({ tagged: 0 });
        expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', running]);
      }

      const released = await workItems.getWorkItem(PROJECT, 42);
      await workItems.setTags(PROJECT, 42, released.rev, ['mvp', 'factory:awaiting-review']);
      expect(await watcher().pollOnce()).toMatchObject({ tagged: 1 });
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:done']);
    });

    it('leaves the work item for the next poll when it was edited at the same moment', async () => {
      pullRequests.status = 'completed';
      workItems.conflictOnNextSetTags = true;

      expect(await watcher().pollOnce()).toMatchObject({ tagged: 0, errors: 0 });
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(await record()).toMatchObject({ settledAt: null });

      expect(await watcher().pollOnce()).toMatchObject({ tagged: 1 });
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:done']);
    });

    it('does not mark the work item abandoned for an old pull request when the factory has opened a newer one for it', async () => {
      now += 5_000;
      await records.recordOpened({ project: PROJECT, repo: REPO, pullRequestId: 9, workItemId: 42, branch: 'factory/wi-42' });
      // The fake answers for both numbers with the same state: the first was abandoned, the second completed below.
      pullRequests.status = 'abandoned';
      await handle.db.update(factoryPullRequests).set({ settledAt: now }).where(eq(factoryPullRequests.pullRequestId, 9));

      await watcher().pollOnce();

      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(await record()).toMatchObject({ status: 'abandoned', settledAt: now });
    });

    it('starts a job for a trigger tag added to a done item as on any other: the final tag is one more status', async () => {
      pullRequests.status = 'completed';
      await watcher().pollOnce();
      const item = await workItems.getWorkItem(PROJECT, 42);

      // A trigger someone adds afterwards is left alone by the watcher, which no longer looks at the pull request.
      await workItems.setTags(PROJECT, 42, item.rev, [...item.tags, 'factory:release-notes']);
      await watcher().pollOnce();

      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:done', 'factory:release-notes']);
    });
  });

  describe('a Waiting for author vote', () => {
    beforeEach(async () => {
      await settings.setOverrides(null, { autoAddress: true });
      pullRequests.addReviewerThread({ author: 'Ana Reviewer', text: 'This is off by one.' });
    });

    it('queues exactly one address job, claims the work item, and says whose vote started it', async () => {
      pullRequests.vote(ANA, WAITING);

      const result = await watcher().pollOnce();

      expect(result).toMatchObject({ seen: 1, queued: 1, noted: 0, errors: 0 });
      const queued = await addressJobs();
      expect(queued).toHaveLength(1);
      expect(queued[0]).toMatchObject({
        project: PROJECT,
        workItemId: 42,
        workItemTitle: 'Add export',
        repo: REPO,
        stage: 'address',
        status: 'queued',
        automatic: true,
        triggeredBy: 'Ana Reviewer',
        triggerTag: 'factory:address',
        triggeredAt: now,
      });
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:addressing']);
      expect(workItems.comments.map((comment) => comment.markdown)).toEqual(['Sigil Factory started **address** by itself: Ana Reviewer voted Waiting for author on pull request 7. Its result will be posted here.']);
      expect(await record()).toMatchObject({ status: 'active', votes: { 'id-ana': -5 }, settledAt: null });
      // The job the factory queued by itself, and the tags and the comment, are in the audit log.
      const entries = (await audit.list()).entries.map((entry) => [entry.action, entry.detail]);
      expect(entries).toEqual([
        ['factory.comment', { characters: workItems.comments[0]!.markdown.length }],
        ['factory.auto-address', { job: queued[0]!.id, stage: 'address', vote: 'Ana Reviewer' }],
        ['factory.tags', { tags: ['factory:addressing'] }],
      ]);
    });

    it('does not queue again on the next poll, nor once the job has finished, while the vote stays as it is', async () => {
      pullRequests.vote(ANA, WAITING);
      const w = watcher();
      await w.pollOnce();

      expect(await w.pollOnce()).toMatchObject({ queued: 0, noted: 0 });
      await finishJobs();
      expect(await w.pollOnce()).toMatchObject({ queued: 0, noted: 0 });

      expect(await addressJobs()).toHaveLength(1);
      expect(workItems.comments).toHaveLength(1);
    });

    it('queues again after the reviewer changes the vote and votes Waiting for author once more', async () => {
      pullRequests.vote(ANA, WAITING);
      const w = watcher();
      await w.pollOnce();
      await finishJobs();

      pullRequests.vote(ANA, 0);
      expect(await w.pollOnce()).toMatchObject({ queued: 0 });
      expect((await record())!.votes).toEqual({ 'id-ana': 0 });
      pullRequests.vote(ANA, WAITING);
      expect(await w.pollOnce()).toMatchObject({ queued: 1 });

      expect(await addressJobs()).toHaveLength(2);
    });

    it('does not act on a vote that was there before the factory was watching, as on a record made by the upgrade', async () => {
      // A record as the migration fills it in: nothing remembered about votes.
      await handle.db.update(factoryPullRequests).set({ votes: null }).where(eq(factoryPullRequests.pullRequestId, 7));
      pullRequests.vote(ANA, WAITING);
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ seen: 1, queued: 0, noted: 0 });
      expect(await w.pollOnce()).toMatchObject({ queued: 0, noted: 0 });
      expect(await addressJobs()).toEqual([]);
      expect((await record())!.votes).toEqual({ 'id-ana': -5 });

      // A change the factory then sees is acted on.
      pullRequests.vote(ANA, 10);
      await w.pollOnce();
      pullRequests.vote(ANA, WAITING);
      expect(await w.pollOnce()).toMatchObject({ queued: 1 });
    });

    it('queues nothing for a vote by someone who may not start jobs, and says so once', async () => {
      pullRequests.vote(STRANGER, WAITING);
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ queued: 0, noted: 1 });
      expect(await w.pollOnce()).toMatchObject({ queued: 0, noted: 0 });

      expect(await addressJobs()).toEqual([]);
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(workItems.comments.map((comment) => comment.markdown)).toEqual([
        'Sigil Factory did not start **address**: Sam Stranger voted Waiting for author on pull request 7, but is not on the list of people allowed to trigger the factory. Someone on the list can add the `factory:address` tag to have the review comments addressed.',
      ]);
    });

    it('applies the rule for who may start jobs as it is set for the repo', async () => {
      // The repo has a list of its own, with the stranger on it and Ana not.
      await settings.setOverrides({ project: PROJECT, repo: REPO }, { allowedUsers: ['sam@elsewhere.example'] });
      pullRequests.vote(ANA, WAITING);
      const w = watcher();
      expect(await w.pollOnce()).toMatchObject({ queued: 0, noted: 1 });

      pullRequests.vote(STRANGER, WAITING);
      expect(await w.pollOnce()).toMatchObject({ queued: 1 });
      expect((await addressJobs())[0]).toMatchObject({ triggeredBy: 'Sam Stranger' });
    });

    it('does nothing with the setting off, and does not act on that vote when the setting is switched on later', async () => {
      await settings.setOverrides(null, { autoAddress: false });
      pullRequests.vote(ANA, WAITING);
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ seen: 1, queued: 0, noted: 0 });
      await settings.setOverrides(null, { autoAddress: true });
      expect(await w.pollOnce()).toMatchObject({ queued: 0, noted: 0 });

      expect(await addressJobs()).toEqual([]);
      expect(workItems.comments).toEqual([]);
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
    });

    it('follows the setting of the repo, which may be on while the factory is off', async () => {
      await settings.setOverrides(null, { autoAddress: false });
      await settings.setOverrides({ project: PROJECT, repo: REPO }, { autoAddress: true });
      pullRequests.vote(ANA, WAITING);

      expect(await watcher().pollOnce()).toMatchObject({ queued: 1 });
    });

    it('queues nothing while a job for the work item is queued or running, and acts on the vote once the item is free', async () => {
      const review = await jobs.create({ project: PROJECT, workItemId: 42, repo: REPO, stage: 'review', triggeredBy: 'ana@example.com', triggerTag: 'factory:review', triggeredAt: now });
      const item = await workItems.getWorkItem(PROJECT, 42);
      await workItems.setTags(PROJECT, 42, item.rev, ['mvp', 'factory:reviewing']);
      pullRequests.vote(ANA, WAITING);
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ queued: 0, noted: 0 });
      expect(await addressJobs()).toEqual([]);

      // The job has ended but the item still carries factory:reviewing: still not.
      await jobs.finish(review.id, { status: 'succeeded' });
      expect(await w.pollOnce()).toMatchObject({ queued: 0 });

      // Nor while it carries the one running tag an older version left on it.
      const reviewed = await workItems.getWorkItem(PROJECT, 42);
      await workItems.setTags(PROJECT, 42, reviewed.rev, ['mvp', 'factory:running']);
      expect(await w.pollOnce()).toMatchObject({ queued: 0, noted: 0 });
      expect(await addressJobs()).toEqual([]);

      const running = await workItems.getWorkItem(PROJECT, 42);
      await workItems.setTags(PROJECT, 42, running.rev, ['mvp', 'factory:awaiting-review']);
      expect(await w.pollOnce()).toMatchObject({ queued: 1 });
      expect(await addressJobs()).toHaveLength(1);
    });

    it('queues nothing when the pull request has no open thread, says so once, and counts the vote as acted on', async () => {
      pullRequests.threads[0]!.status = 'fixed';
      pullRequests.vote(ANA, WAITING);
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ queued: 0, noted: 1 });
      // A thread opened afterwards does not bring the old vote back.
      pullRequests.addReviewerThread({ author: 'Ana Reviewer', text: 'And this one.' });
      expect(await w.pollOnce()).toMatchObject({ queued: 0, noted: 0 });

      expect(await addressJobs()).toEqual([]);
      expect(workItems.comments.map((comment) => comment.markdown)).toEqual([
        'Sigil Factory did not start **address**: Ana Reviewer voted Waiting for author on pull request 7, but the pull request has no open review comments to address. Leave a comment on the pull request saying what to change, then add the `factory:address` tag to have the review comments addressed.',
      ]);
    });

    it('does not act on a comment alone, or on any other vote', async () => {
      pullRequests.addReviewerThread({ author: 'Ana Reviewer', text: 'One more thing.' });
      pullRequests.vote(ANA, -10);
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ queued: 0, noted: 0 });
      pullRequests.vote(ANA, 10);
      expect(await w.pollOnce()).toMatchObject({ queued: 0, noted: 0 });
      expect(await addressJobs()).toEqual([]);
    });

    it('tries again on the next poll when the work item was edited as it was being claimed', async () => {
      pullRequests.vote(ANA, WAITING);
      workItems.conflictOnNextSetTags = true;
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ queued: 0, errors: 0 });
      expect(await addressJobs()).toEqual([]);
      expect(await w.pollOnce()).toMatchObject({ queued: 1 });
    });
  });


  describe('a pull request in conflict with the branch it targets', () => {
    const fixJobs = async () => (await jobs.list()).filter((job) => job.stage === 'fix');

    beforeEach(() => {
      pullRequests.conflictIn(['src/list.ts'], 'aaa111');
    });

    it('queues one fix by itself by default, tags the item, says so once and records it, then clears the tag when the pull request merges again', async () => {
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ seen: 1, conflicts: 1, queued: 1 });
      const [fix] = await fixJobs();
      expect(fix).toMatchObject({ stage: 'fix', automatic: true, triggeredBy: 'factory', triggerTag: 'factory:fix', status: 'queued' });
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:conflict', 'factory:fixing']);
      expect(workItems.comments.map((comment) => comment.markdown)).toHaveLength(1);
      expect(workItems.comments[0]!.markdown).toContain('Pull request 7 conflicts with `main`, so Azure DevOps cannot complete it as it is. The file in conflict: `src/list.ts`.');
      expect(workItems.comments[0]!.markdown).toContain('Sigil Factory started **fix** by itself to resolve it');
      expect(await record()).toMatchObject({ conflict: { sourceCommit: 'aaa111', fixQueued: true } });
      expect((await audit.list()).entries.map((entry) => entry.action)).toContain('factory.auto-fix');

      // The fix runs, and pushes the merge; until Azure DevOps works the merge out again, the same conflict is nothing.
      expect(await w.pollOnce()).toMatchObject({ conflicts: 0, queued: 0 });
      await finishJobs();
      expect(await w.pollOnce()).toMatchObject({ conflicts: 0, queued: 0 });
      expect(await fixJobs()).toHaveLength(1);

      // The fix took the tag off as it succeeded (here, `finishJobs`): the clearing says nothing more.
      pullRequests.mergesCleanly('bbb222');
      expect(await w.pollOnce()).toMatchObject({ cleared: 1 });
      expect(await record()).toMatchObject({ conflict: null });
      expect(workItems.comments).toHaveLength(1);
    });

    it('only tags and tells with the setting off for the repo, and says so when a person resolves it by hand', async () => {
      await settings.setOverrides({ project: PROJECT, repo: REPO }, { autoFixConflicts: false });
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ conflicts: 1, queued: 0 });
      expect(await fixJobs()).toEqual([]);
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review', 'factory:conflict']);
      expect(workItems.comments[0]!.markdown).toContain('"Fix conflicts automatically" is switched off for this repo, so nothing was started.');

      pullRequests.mergesCleanly('bbb222');
      expect(await w.pollOnce()).toMatchObject({ cleared: 1 });
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(workItems.comments.at(-1)!.markdown).toBe('Pull request 7 no longer conflicts with `main`, so the `factory:conflict` tag is taken off.');
    });

    it('takes conflicts found again at a new head of the branch for a new conflict, and fixes it once more', async () => {
      const w = watcher();
      await w.pollOnce();
      await finishJobs();

      pullRequests.conflictIn(['src/list.ts', 'src/other.ts'], 'ccc333');
      expect(await w.pollOnce()).toMatchObject({ conflicts: 1, queued: 1 });
      expect(await fixJobs()).toHaveLength(2);
      expect(workItems.comments).toHaveLength(2);
    });

    it('says and queues nothing while the merge is not worked out yet', async () => {
      pullRequests.mergeStatus = 'queued';

      expect(await watcher().pollOnce()).toMatchObject({ seen: 1, conflicts: 0, queued: 0 });
      expect(workItems.comments).toEqual([]);
      expect(await record()).toMatchObject({ conflict: null });
    });

    it('takes the conflict tag off with the final tag when the pull request is completed', async () => {
      const w = watcher();
      await w.pollOnce();
      await finishJobs();
      const item = await workItems.getWorkItem(PROJECT, 42);
      await workItems.setTags(PROJECT, 42, item.rev, ['mvp', 'factory:awaiting-review', 'factory:conflict']);

      pullRequests.status = 'completed';
      expect(await w.pollOnce()).toMatchObject({ tagged: 1 });
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:done']);
      expect(await record()).toMatchObject({ conflict: null, settledAt: now });
    });
  });

  describe('a pull request or a work item that no longer exists', () => {
    it('settles a record whose work item was deleted on the first poll, tags nothing, and does not read it on the second', async () => {
      // As after the upgrade: an old pull request, long abandoned, whose work item was deleted since.
      await handle.db.update(factoryPullRequests).set({ votes: null }).where(eq(factoryPullRequests.pullRequestId, 7));
      pullRequests.status = 'abandoned';
      workItems.remove(PROJECT, 42);
      const w = watcher();

      expect(await w.pollOnce()).toEqual({ seen: 1, tagged: 0, queued: 0, noted: 0, gone: 1, conflicts: 0, cleared: 0, errors: 0, finishedAt: now });
      expect(await record()).toMatchObject({ status: 'abandoned', settledAt: now, failures: 0, votes: null });
      expect(await records.watched()).toEqual([]);

      now += 60_000;
      expect(await w.pollOnce()).toMatchObject({ seen: 0, gone: 0, errors: 0 });
      expect(pullRequests.stateReads).toEqual([7]);
      expect(workItems.comments).toEqual([]);
      expect((await audit.list()).entries).toEqual([]);
    });

    it('settles a record whose pull request is missing on the first poll, and does not read it on the second', async () => {
      pullRequests.missing = true;
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ seen: 1, tagged: 0, gone: 1, errors: 0 });
      expect(await record()).toMatchObject({ status: 'active', settledAt: now, failures: 0 });
      // The work item is still there, and is left exactly as it was.
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);

      expect(await w.pollOnce()).toMatchObject({ seen: 0, gone: 0, errors: 0 });
      expect(pullRequests.stateReads).toEqual([7]);
    });

    it('does not settle on a server error: a 500 is counted and backed off like any other failed read', async () => {
      pullRequests.unreadable = true;
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ seen: 0, gone: 0, errors: 1 });
      expect(await record()).toMatchObject({ settledAt: null, failures: 1 });
      expect(await records.watched()).toHaveLength(1);
      // It is read again on the next poll, and the one after.
      expect(await w.pollOnce()).toMatchObject({ gone: 0, errors: 1 });
      expect(pullRequests.stateReads).toEqual([7, 7]);
      expect(await record()).toMatchObject({ settledAt: null, failures: 2 });
    });
  });

  describe('a pull request that cannot be read', () => {
    it('counts the failures, then reads it once an hour, and carries on when it can be read again', async () => {
      pullRequests.unreadable = true;
      const w = watcher();

      for (let attempt = 1; attempt <= 5; attempt += 1) {
        expect(await w.pollOnce()).toMatchObject({ seen: 0, errors: 1 });
        now += 60_000;
      }
      expect(await record()).toMatchObject({ failures: 5, settledAt: null });
      expect(pullRequests.stateReads).toHaveLength(5);

      // Backing off: polls within the hour do not read it.
      expect(await w.pollOnce()).toMatchObject({ seen: 0, errors: 0 });
      expect(pullRequests.stateReads).toHaveLength(5);
      now += BACK_OFF_MS;
      expect(await w.pollOnce()).toMatchObject({ errors: 1 });
      expect(await record()).toMatchObject({ failures: 6 });

      pullRequests.unreadable = false;
      pullRequests.status = 'completed';
      now += BACK_OFF_MS;
      expect(await w.pollOnce()).toMatchObject({ seen: 1, tagged: 1, errors: 0 });
      expect(await record()).toMatchObject({ failures: 0, status: 'completed' });
    });
  });

  describe('a project or repo that is switched off', () => {
    it('leaves its pull requests alone, and does not act later on a vote cast meanwhile', async () => {
      await settings.setOverrides(null, { autoAddress: true });
      pullRequests.addReviewerThread({ author: 'Ana Reviewer', text: 'This is off by one.' });
      await settings.setRepoEnabled(PROJECT, REPO, false);
      pullRequests.vote(ANA, WAITING);
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ seen: 0, queued: 0, errors: 0 });
      expect(pullRequests.stateReads).toEqual([]);
      expect((await record())!.votes).toBeNull();

      await settings.setRepoEnabled(PROJECT, REPO, true);
      expect(await w.pollOnce()).toMatchObject({ seen: 1, queued: 0, noted: 0 });
      expect(await addressJobs()).toEqual([]);
    });
  });
});
