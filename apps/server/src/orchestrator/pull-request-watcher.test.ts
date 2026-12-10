// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NewJob } from '../db/jobs.js';
import type { FactoryPullRequestRow, JobRow } from '../db/schema.js';
import { createLogger } from '../logger.js';
import { FakePullRequestGateway, FakeWorkItemGateway } from './fakes.js';
import { PullRequestWatcher, type PullRequestWatcherOptions } from './pull-request-watcher.js';

const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const ANA = { id: 'id-ana', name: 'Ana Reviewer', uniqueName: 'ana@example.com' };

/**
 * The watcher with everything around it kept in memory: what it does when something fails
 * half way, and its timer. What it does with a real database is in the integration test.
 */
describe('PullRequestWatcher, with its record kept in memory', () => {
  let rows: FactoryPullRequestRow[];
  let workItems: FakeWorkItemGateway;
  let pullRequests: FakePullRequestGateway;
  let created: NewJob[];
  let createError: Error | null;
  let activeJob: boolean;
  let recordsError: Error | null;
  let options: Partial<PullRequestWatcherOptions>;
  let now: number;
  const logger = createLogger('silent');

  const row = (set: Partial<FactoryPullRequestRow> = {}): FactoryPullRequestRow => ({
    project: PROJECT,
    repo: REPO,
    pullRequestId: 7,
    workItemId: 42,
    branch: 'factory/wi-42',
    openedAt: 1_000,
    status: 'active',
    checkedAt: null,
    failures: 0,
    settledAt: null,
    votes: {},
    conflict: null,
    ...set,
  });
  const find = (key: { pullRequestId: number }) => rows.find((entry) => entry.pullRequestId === key.pullRequestId)!;

  const watcher = () =>
    new PullRequestWatcher(
      {
        watched: async () => {
          if (recordsError) throw recordsError;
          return rows.filter((entry) => entry.settledAt === null).map((entry) => ({ ...entry }));
        },
        isLatestForWorkItem: async (record) => !rows.some((other) => other.workItemId === record.workItemId && other.pullRequestId > record.pullRequestId),
        saveLook: async (key, look) => {
          Object.assign(find(key), { status: look.status, votes: look.votes, checkedAt: now, failures: 0, ...(look.settled ? { settledAt: now } : {}), ...(look.conflict !== undefined ? { conflict: look.conflict } : {}) });
        },
        noteFailure: async (key) => {
          Object.assign(find(key), { failures: find(key).failures + 1, checkedAt: now });
        },
        forgetVotes: async (key) => {
          find(key).votes = null;
        },
      },
      {
        hasActiveJob: async () => activeJob,
        create: async (input) => {
          if (createError) throw createError;
          created.push(input);
          return { id: `job-${created.length}` } as JobRow;
        },
      },
      workItems,
      pullRequests,
      { intervalMs: 60_000, isWatched: () => true, autoAddress: () => true, autoFixConflicts: () => true, isAllowedUser: (user) => user === 'ana@example.com', ...options },
      logger,
      () => now,
    );

  beforeEach(() => {
    rows = [row()];
    workItems = new FakeWorkItemGateway();
    workItems.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['mvp', 'factory:awaiting-review'] });
    pullRequests = new FakePullRequestGateway();
    pullRequests.addReviewerThread({ author: 'Ana Reviewer', text: 'This is off by one.' });
    created = [];
    createError = null;
    activeJob = false;
    recordsError = null;
    options = {};
    now = 5_000;
  });

  afterEach(() => vi.useRealTimers());

  it('reads nothing from Azure DevOps beyond the pull request while nothing has changed', async () => {
    pullRequests.vote(ANA, 10);
    let settingReads = 0;
    options = {
      autoAddress: () => {
        settingReads += 1;
        return true;
      },
    };

    expect(await watcher().pollOnce()).toEqual({ seen: 1, tagged: 0, queued: 0, noted: 0, gone: 0, conflicts: 0, cleared: 0, restarted: 0, errors: 0, finishedAt: 5_000 });
    expect(pullRequests.stateReads).toEqual([7]);
    expect(settingReads).toBe(0);
    expect(rows[0]).toMatchObject({ votes: { 'id-ana': 10 }, checkedAt: 5_000 });
  });

  it('queues the address job with the title of the work item as it is now', async () => {
    pullRequests.vote(ANA, -5);

    expect(await watcher().pollOnce()).toMatchObject({ queued: 1 });

    expect(created).toEqual([
      { project: PROJECT, workItemId: 42, workItemTitle: 'Add export', workItemType: 'User Story', repo: REPO, stage: 'address', triggeredBy: 'Ana Reviewer', triggerTag: 'factory:address', triggeredAt: 5_000, automatic: true },
    ]);
    expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:addressing']);
  });

  it('gives the work item its tags back when the job cannot be queued, and tries the vote again on the next poll', async () => {
    pullRequests.vote(ANA, -5);
    createError = new Error('The database is locked');
    const w = watcher();

    expect(await w.pollOnce()).toMatchObject({ queued: 0, errors: 1 });
    expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
    expect(workItems.comments).toEqual([]);
    expect(rows[0]).toMatchObject({ votes: {}, failures: 1 });

    createError = null;
    expect(await w.pollOnce()).toMatchObject({ queued: 1, errors: 0 });
    expect(rows[0]).toMatchObject({ votes: { 'id-ana': -5 }, failures: 0 });
  });

  it('still queues the job when the comment about it cannot be posted', async () => {
    pullRequests.vote(ANA, -5);
    workItems.addComment = async () => {
      throw new Error('Azure DevOps is unavailable');
    };
    expect(await watcher().pollOnce()).toMatchObject({ queued: 1, errors: 0 });
    expect(created).toHaveLength(1);
  });

  it("says what it has to say under the deployment's own name, and under the default when the name cannot be read", async () => {
    rows = [row(), row({ pullRequestId: 8, workItemId: 43 })];
    workItems.add({ project: PROJECT, id: 43, title: 'Other', tags: [] });
    pullRequests.threads[0]!.status = 'fixed';
    pullRequests.vote(ANA, -5);
    let reads = 0;
    options = {
      factoryName: () => {
        reads += 1;
        if (reads > 1) throw new Error('settings unreadable');
        return 'Acme Forge';
      },
    };

    expect(await watcher().pollOnce()).toMatchObject({ noted: 2 });

    expect(workItems.comments.map((comment) => comment.markdown.split(' did not start')[0])).toEqual(['Acme Forge', 'Sigil Factory']);
  });

  it('remembers the vote before saying why it started nothing, so that a comment that cannot be posted is not tried on every poll', async () => {
    pullRequests.vote({ id: 'id-sam', name: 'Sam', uniqueName: 'sam@elsewhere.example' }, -5);
    workItems.addComment = async () => {
      throw new Error('Azure DevOps is unavailable');
    };
    const w = watcher();

    expect(await w.pollOnce()).toMatchObject({ noted: 1, errors: 0 });
    expect(await w.pollOnce()).toMatchObject({ noted: 0 });
    expect(rows[0]!.votes).toEqual({ 'id-sam': -5 });
  });

  it('does not take a reviewer without a sign-in name for someone allowed to start jobs', async () => {
    pullRequests.vote({ id: 'id-anon', name: 'Someone', uniqueName: '' }, -5);
    const asked: string[] = [];
    options = {
      isAllowedUser: (user) => {
        asked.push(user);
        return true;
      },
    };

    expect(await watcher().pollOnce()).toMatchObject({ queued: 0, noted: 1 });
    expect(asked).toEqual([]);
  });

  it('does not read the work item while a job for it is queued or running', async () => {
    pullRequests.status = 'completed';
    activeJob = true;
    let reads = 0;
    const getWorkItem = workItems.getWorkItem.bind(workItems);
    workItems.getWorkItem = async (project, id) => {
      reads += 1;
      return getWorkItem(project, id);
    };

    expect(await watcher().pollOnce()).toMatchObject({ tagged: 0, errors: 0 });
    expect(reads).toBe(0);
    expect(rows[0]).toMatchObject({ status: 'completed', settledAt: null });
  });

  it("leaves a story's pull request alone while a Feature run is building the story, and acts on its vote once the run has let it go", async () => {
    pullRequests.vote(ANA, -5);
    let building = true;
    options = { inFeatureRun: (project, id) => project === PROJECT && id === 42 && building };
    const w = watcher();

    expect(await w.pollOnce()).toMatchObject({ queued: 0, noted: 0, errors: 0 });
    expect(created).toEqual([]);
    expect(workItems.comments).toEqual([]);

    building = false;
    expect(await w.pollOnce()).toMatchObject({ queued: 1 });
  });

  it('counts a pull request whose work item cannot be read as a failure, and carries on with the others', async () => {
    rows = [row({ workItemId: 99 }), row({ pullRequestId: 8 })];
    pullRequests.status = 'completed';
    // Azure DevOps is out of service for that one read: nothing says the work item is gone.
    const getWorkItem = workItems.getWorkItem.bind(workItems);
    workItems.getWorkItem = async (project, id) => {
      if (id === 99) throw Object.assign(new Error('Azure DevOps GET wit/workitems/99 failed with 503'), { status: 503 });
      return getWorkItem(project, id);
    };

    expect(await watcher().pollOnce()).toMatchObject({ seen: 1, tagged: 1, gone: 0, errors: 1 });
    expect(rows[0]).toMatchObject({ failures: 1, settledAt: null });
    expect(rows[1]).toMatchObject({ settledAt: 5_000 });
  });

  it('settles a record whose work item or pull request is gone, keeps the status and votes it had, and carries on with the others', async () => {
    rows = [row({ workItemId: 99, votes: { 'id-ana': 10 } }), row({ pullRequestId: 8 })];
    pullRequests.status = 'abandoned';

    expect(await watcher().pollOnce()).toMatchObject({ seen: 2, tagged: 1, gone: 1, errors: 0 });
    expect(rows[0]).toMatchObject({ status: 'abandoned', settledAt: 5_000, failures: 0, votes: { 'id-ana': 10 } });
    expect(workItems.comments).toEqual([]);

    // The pull request itself is gone: what the record last knew of its status stays.
    rows = [row({ status: 'active', votes: null })];
    pullRequests.missing = true;
    expect(await watcher().pollOnce()).toMatchObject({ seen: 1, gone: 1, errors: 0 });
    expect(rows[0]).toMatchObject({ status: 'active', settledAt: 5_000, votes: null });
  });

  it('fails the look, not the poll, when a tag change is refused for another reason than an edit in between', async () => {
    pullRequests.status = 'abandoned';
    workItems.setTags = async () => {
      throw new Error('TF401349: An unexpected error has occurred');
    };

    expect(await watcher().pollOnce()).toMatchObject({ tagged: 0, errors: 1 });
    expect(rows[0]).toMatchObject({ failures: 1, settledAt: null });

    pullRequests.status = 'active';
    pullRequests.vote(ANA, -5);
    expect(await watcher().pollOnce()).toMatchObject({ queued: 0, errors: 1 });
    expect(created).toEqual([]);
  });

  it('reports a record that cannot be read, or a failure that cannot be counted, without throwing', async () => {
    recordsError = new Error('The database is locked');
    expect(await watcher().pollOnce()).toEqual({ seen: 0, tagged: 0, queued: 0, noted: 0, gone: 0, conflicts: 0, cleared: 0, restarted: 0, errors: 1, finishedAt: 5_000 });

    recordsError = null;
    pullRequests.unreadable = true;
    const w = watcher();
    // The count itself fails: the poll still ends, with the error counted once.
    const failing = new PullRequestWatcher(
      { watched: async () => rows, isLatestForWorkItem: async () => true, saveLook: async () => undefined, forgetVotes: async () => undefined, noteFailure: async () => Promise.reject(new Error('locked')) },
      { hasActiveJob: async () => false, create: async () => ({ id: 'job' }) as JobRow },
      workItems,
      pullRequests,
      { intervalMs: 60_000, isWatched: () => true, autoAddress: () => true, autoFixConflicts: () => true, isAllowedUser: () => true },
      logger,
    );
    expect(await failing.pollOnce()).toMatchObject({ errors: 1 });
    expect(await w.pollOnce()).toMatchObject({ errors: 1 });
  });

  it('polls at once when started, then on its interval, and not after it is stopped', async () => {
    vi.useFakeTimers();
    const w = watcher();
    expect(w.lastResult).toBeNull();

    w.start();
    // Starting it twice starts one timer.
    w.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(pullRequests.stateReads).toHaveLength(1);
    expect(w.lastResult).toMatchObject({ seen: 1 });

    await vi.advanceTimersByTimeAsync(60_000);
    expect(pullRequests.stateReads).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(pullRequests.stateReads).toHaveLength(2);

    await w.stop();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(pullRequests.stateReads).toHaveLength(2);
    // Stopping one that is not running does nothing.
    await w.stop();
  });


  describe('a pull request in conflict', () => {
    beforeEach(() => {
      pullRequests.conflictIn(['src/list.ts'], 'aaa111');
    });

    it('queues a fix by itself, tags the item, says so once and remembers the conflict', async () => {
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ conflicts: 1, queued: 1, errors: 0 });
      expect(created).toEqual([{ project: PROJECT, workItemId: 42, workItemTitle: 'Add export', workItemType: 'User Story', repo: REPO, stage: 'fix', triggeredBy: 'factory', triggerTag: 'factory:fix', triggeredAt: 5_000, automatic: true }]);
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:conflict', 'factory:fixing']);
      expect(rows[0]!.conflict).toEqual({ sourceCommit: 'aaa111', fixQueued: true });
      expect(workItems.comments).toHaveLength(1);

      // The fix is running: the same conflict, seen again, is nothing.
      expect(await w.pollOnce()).toMatchObject({ conflicts: 0, queued: 0 });
      expect(created).toHaveLength(1);
      expect(workItems.comments).toHaveLength(1);
    });

    it('only tags and tells with automatic conflict fixing off', async () => {
      options = { autoFixConflicts: () => false };

      expect(await watcher().pollOnce()).toMatchObject({ conflicts: 1, queued: 0 });
      expect(created).toEqual([]);
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review', 'factory:conflict']);
      expect(workItems.comments[0]!.markdown).toContain('add the `factory:fix` tag');
    });

    it('says so without the files when their list cannot be read', async () => {
      pullRequests.unreadableConflicts = true;

      expect(await watcher().pollOnce()).toMatchObject({ conflicts: 1, errors: 0 });
      expect(workItems.comments[0]!.markdown).toContain('Azure DevOps did not list the files in conflict.');
    });

    it('waits while a job for the item is queued or running, and acts once it is free', async () => {
      activeJob = true;
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ conflicts: 0 });
      expect(rows[0]!.conflict).toBeNull();
      expect(workItems.comments).toEqual([]);

      activeJob = false;
      expect(await w.pollOnce()).toMatchObject({ conflicts: 1 });
    });

    it('gives the item its tags back when the fix cannot be queued, and tries the conflict again on the next poll', async () => {
      createError = new Error('The database is locked');
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ conflicts: 0, errors: 1 });
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(rows[0]!.conflict).toBeNull();
      expect(workItems.comments).toEqual([]);

      createError = null;
      expect(await w.pollOnce()).toMatchObject({ conflicts: 1, queued: 1 });
    });

    it('leaves the conflict to the next poll when someone edits the item in between', async () => {
      workItems.conflictOnNextSetTags = true;
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ conflicts: 0, errors: 0 });
      expect(rows[0]!.conflict).toBeNull();
      expect(await w.pollOnce()).toMatchObject({ conflicts: 1 });
    });

    it('takes the tag off and says so once the pull request merges again, and says nothing when a fix took it off already', async () => {
      options = { autoFixConflicts: () => false };
      const w = watcher();
      await w.pollOnce();

      pullRequests.mergesCleanly('bbb222');
      expect(await w.pollOnce()).toMatchObject({ cleared: 1 });
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(rows[0]!.conflict).toBeNull();
      expect(workItems.comments.at(-1)!.markdown).toBe('Pull request 7 no longer conflicts with `main`, so the `factory:conflict` tag is taken off.');

      // Found again, then resolved by a fix that took the tag off itself.
      pullRequests.conflictIn(['src/list.ts'], 'ccc333');
      await w.pollOnce();
      const item = await workItems.getWorkItem(PROJECT, 42);
      await workItems.setTags(PROJECT, 42, item.rev, ['mvp', 'factory:awaiting-review']);
      const said = workItems.comments.length;
      pullRequests.mergesCleanly('ddd444');
      expect(await w.pollOnce()).toMatchObject({ cleared: 1 });
      expect(workItems.comments).toHaveLength(said);
      expect(rows[0]!.conflict).toBeNull();
    });
  });

  describe('a target branch that moves on while Azure DevOps keeps the merge it worked out before (bug 754)', () => {
    beforeEach(() => {
      pullRequests.branchHeads.set('main', 'main-1');
      pullRequests.mergesCleanly('aaa111');
      pullRequests.targetMoves('main-2', ['README.md']);
    });

    it('asks for the merge to be worked out again, then tags the conflict it finds and queues a fix on the next poll', async () => {
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ restarted: 1, conflicts: 0, errors: 0 });
      expect(pullRequests.restarts).toBe(1);
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);

      expect(await w.pollOnce()).toMatchObject({ restarted: 0, conflicts: 1, queued: 1 });
      expect(created).toMatchObject([{ stage: 'fix', automatic: true }]);
      expect(workItems.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:conflict', 'factory:fixing']);
      expect(pullRequests.restarts).toBe(1);
    });

    it('restarts nothing while the target branch is where the merge was worked out', async () => {
      pullRequests.branchHeads.set('main', 'main-1');

      expect(await watcher().pollOnce()).toMatchObject({ restarted: 0, conflicts: 0 });
      expect(pullRequests.restarts).toBe(0);
    });

    it('reads the head of a target branch once a poll, however many pull requests go into it', async () => {
      rows = [row(), row({ pullRequestId: 8, workItemId: 43, branch: 'factory/wi-43' })];
      workItems.add({ project: PROJECT, id: 43, title: 'Add import', tags: ['factory:awaiting-review'] });
      let headReads = 0;
      const readHead = pullRequests.branchHead.bind(pullRequests);
      pullRequests.branchHead = async (location) => {
        headReads += 1;
        return readHead(location);
      };

      await watcher().pollOnce();

      expect(headReads).toBe(1);
    });

    it('tries again on the next poll when the restart is refused, and counts no failure', async () => {
      pullRequests.failRestart = true;
      const w = watcher();

      expect(await w.pollOnce()).toMatchObject({ restarted: 0, errors: 0 });
      expect(rows[0]!.failures).toBe(0);

      pullRequests.failRestart = false;
      expect(await w.pollOnce()).toMatchObject({ restarted: 1 });
    });

    it('restarts nothing when the head of the target branch cannot be read', async () => {
      pullRequests.branchHead = async () => {
        throw new Error('fetch failed');
      };

      expect(await watcher().pollOnce()).toMatchObject({ restarted: 0, errors: 0 });
      expect(pullRequests.restarts).toBe(0);
    });
  });

  it('runs one poll at a time: a second request joins the poll that is under way', async () => {
    const w = watcher();

    const [first, second] = await Promise.all([w.pollOnce(), w.pollOnce()]);

    expect(second).toBe(first);
    expect(pullRequests.stateReads).toHaveLength(1);
    await w.pollOnce();
    expect(pullRequests.stateReads).toHaveLength(2);
  });
});
