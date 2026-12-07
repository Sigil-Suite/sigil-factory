// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from './client.js';
import { SettingsRepository } from './settings.js';
import { openTestDatabase } from './testing.js';
import { KEPT_WARM_UPS, WarmUpRepository, warmUpRunView } from './warm-ups.js';

const API = { project: 'Sandbox', repo: 'sandbox-api' };
const WEB = { project: 'Sandbox', repo: 'sandbox-web' };
const key = (letter: string) => letter.repeat(64);

describe('WarmUpRepository', () => {
  let handle: DbHandle;
  let clock: number;
  let warmUps: WarmUpRepository;

  beforeEach(async () => {
    handle = await openTestDatabase();
    clock = 1_000;
    warmUps = new WarmUpRepository(handle.db, () => (clock += 1));
  });

  afterEach(() => handle.close());

  it('queues a key once while it is queued or running, and cancels a queued one for an older key', async () => {
    const first = await warmUps.queue(API, key('a'), 'c1');
    expect(first).toMatchObject({ queued: true, row: { ...API, key: key('a'), commit: 'c1', status: 'queued' } });
    expect(await warmUps.queue(API, key('a'), 'c2')).toEqual({ queued: false, row: first.row });
    // Another repo's warm-up of the same key is its own.
    expect((await warmUps.queue(WEB, key('a'), 'c1')).queued).toBe(true);

    const newer = await warmUps.queue(API, key('b'), 'c3');

    expect(newer.queued).toBe(true);
    const latest = await warmUps.latest();
    expect(latest.get('Sandbox/sandbox-api')).toMatchObject({ key: key('b'), status: 'queued' });
    expect(latest.get('Sandbox/sandbox-web')).toMatchObject({ key: key('a'), status: 'queued' });
    // The older key's warm-up will never run: the next one claimed is the web repo's.
    expect(await warmUps.claimNext()).toMatchObject({ ...WEB, status: 'running' });
  });

  it("leaves a running warm-up of an older key to finish, and claims the oldest queued first", async () => {
    const old = await warmUps.queue(API, key('a'), 'c1');
    expect(await warmUps.claimNext()).toMatchObject({ id: old.row.id, status: 'running', startedAt: expect.any(Number) });
    const next = await warmUps.queue(API, key('b'), 'c2');
    expect(next.queued).toBe(true);
    expect(await warmUps.queue(API, key('a'), 'c1')).toMatchObject({ queued: false, row: { id: old.row.id } });

    expect(await warmUps.claimNext()).toMatchObject({ id: next.row.id });
    expect(await warmUps.claimNext()).toBeUndefined();
  });

  it('records how one ended, and keeps only the newest of each repo, and every one whose cache is there', async () => {
    const ids: string[] = [];
    for (let index = 0; index < KEPT_WARM_UPS + 2; index += 1) {
      const { row } = await warmUps.queue(API, key(index.toString(16)), `c${index}`);
      await warmUps.claimNext();
      await warmUps.finish(row.id, index === 0 ? { status: 'succeeded', sizeBytes: 2048 } : { status: 'failed', error: 'it failed', outputTail: 'error: oops', refusedHosts: ['index.crates.io'] });
      ids.push(row.id);
    }
    await warmUps.queue(WEB, key('a'), 'c1');

    const rows = await handle.db.query.warmUps.findMany();
    // The first filled a cache, which is still there: it stays, past the newest, while the second goes.
    expect(rows.filter((row) => row.repo === API.repo).map((row) => row.id).sort()).toEqual([ids[0]!, ...ids.slice(2)].sort());
    expect(rows.filter((row) => row.repo === WEB.repo)).toHaveLength(1);
    const latest = (await warmUps.latest()).get('Sandbox/sandbox-api')!;
    expect(warmUpRunView(latest)).toEqual({
      status: 'failed',
      key: key('b').slice(0, 12),
      commit: `c${KEPT_WARM_UPS + 1}`,
      branch: null,
      queuedAt: latest.queuedAt,
      startedAt: latest.startedAt,
      finishedAt: latest.finishedAt,
      error: 'it failed',
      outputTail: 'error: oops',
      refusedHosts: ['index.crates.io'],
    });
    expect(warmUpRunView(undefined)).toBeNull();
  });

  it('lists the caches a repo\'s warm-ups filled, newest first, each key once', async () => {
    for (const [letter, end, commit] of [['a', 'succeeded', 'c1'], ['b', 'failed', 'c2'], ['c', 'succeeded', 'c3'], ['a', 'succeeded', 'c4']] as const) {
      const { row } = await warmUps.queue(API, key(letter), commit);
      await warmUps.claimNext();
      await warmUps.finish(row.id, end === 'succeeded' ? { status: 'succeeded' } : { status: 'failed', error: 'it failed' });
    }
    await warmUps.queue(WEB, key('d'), 'c1');

    expect(await warmUps.filledCaches(API)).toEqual([
      { key: key('a'), commit: 'c4', branch: null },
      { key: key('c'), commit: 'c3', branch: null },
    ]);
    expect(await warmUps.filledCaches(WEB)).toEqual([]);
  });

  it("keeps a Feature branch's warm-ups apart from the default branch's, and lists its cache with its branch (bug 708)", async () => {
    const main = await warmUps.queue(API, key('a'), 'c1');
    const feature = await warmUps.queue(API, key('f'), 'f1', 'feature/418-f4');
    // Neither cancels the other: each is the newest key of its own branch.
    expect([main.queued, feature.queued]).toEqual([true, true]);
    expect(feature.row).toMatchObject({ key: key('f'), commit: 'f1', branch: 'feature/418-f4', status: 'queued' });
    // A newer key of the default branch cancels the default branch's older one, and leaves the Feature branch's.
    await warmUps.queue(API, key('b'), 'c2');
    const rows = await handle.db.query.warmUps.findMany();
    expect(rows.map((row) => [row.key.slice(0, 1), row.branch, row.status])).toEqual([
      ['a', null, 'cancelled'],
      ['f', 'feature/418-f4', 'queued'],
      ['b', null, 'queued'],
    ]);

    const claimed = (await warmUps.claimNext())!;
    expect(claimed.id).toBe(feature.row.id);
    await warmUps.finish(claimed.id, { status: 'succeeded', sizeBytes: 10 });
    expect(await warmUps.filledCaches(API)).toEqual([{ key: key('f'), commit: 'f1', branch: 'feature/418-f4' }]);
    expect(warmUpRunView((await warmUps.latest()).get('Sandbox/sandbox-api'))).toMatchObject({ key: key('b').slice(0, 12), branch: null });
  });

  it('cancels the warm-ups a previous run left running, and only those', async () => {
    const running = await warmUps.queue(API, key('a'), 'c1');
    await warmUps.claimNext();
    const queued = await warmUps.queue(WEB, key('a'), 'c1');

    const cancelled = await warmUps.cancelInterrupted();

    expect(cancelled.map((row) => [row.id, row.status, row.error])).toEqual([[running.row.id, 'cancelled', 'the factory stopped while it ran']]);
    expect((await warmUps.latest()).get('Sandbox/sandbox-web')).toMatchObject({ id: queued.row.id, status: 'queued' });
  });

  it("reads a repo's warm-up alone, and none for a repo it does not know", async () => {
    const settings = new SettingsRepository(handle.db);
    await settings.addRepo(API.project, API.repo);
    const cargo = { commands: ['cargo fetch'], keyFiles: ['Cargo.lock'], probe: null, paths: [{ path: 'cargo', mode: 'read' as const }] };
    await settings.setWarmUp(API.project, API.repo, cargo);

    expect(await settings.warmUpOf(API.project, API.repo)).toEqual(cargo);
    expect(await settings.warmUpOf(WEB.project, WEB.repo)).toEqual({ commands: [], keyFiles: [], probe: null, paths: [] });
  });

  it("gives each repo's settings its newest warm-up", async () => {
    const settings = new SettingsRepository(handle.db);
    await settings.addRepo(API.project, API.repo);
    await settings.addRepo(WEB.project, WEB.repo);
    await warmUps.queue(API, key('a'), 'c1');

    const [project] = await settings.listProjects();

    expect(project!.repos.map((repo) => [repo.name, repo.lastWarmUp?.status ?? null])).toEqual([
      ['sandbox-api', 'queued'],
      ['sandbox-web', null],
    ]);
  });

  it("knows each repo's caches by the warm-ups that filled them, until they are removed, and lets the rest of them go", async () => {
    const filled: Record<string, string> = {};
    for (const [target, letter] of [[API, 'a'], [API, 'b'], [WEB, 'c']] as const) {
      const { row } = await warmUps.queue(target, key(letter), 'c1');
      await warmUps.claimNext();
      await warmUps.finish(row.id, { status: 'succeeded', sizeBytes: 100 });
      filled[letter] = row.id;
    }
    const running = await warmUps.queue(API, key('d'), 'c2');
    await warmUps.claimNext();

    expect((await warmUps.presentCaches()).map((row) => [row.key, row.sizeBytes])).toEqual([
      [key('c'), 100],
      [key('b'), 100],
      [key('a'), 100],
    ]);
    expect((await warmUps.running()).map((row) => row.id)).toEqual([running.row.id]);

    // Removed caches are given to no job again, and are not shown.
    await warmUps.markRemoved([filled.b!]);
    await warmUps.markRemoved([]);
    expect((await warmUps.filledCaches(API)).map((cache) => cache.key)).toEqual([key('a')]);
    expect((await warmUps.markRepoRemoved(API)).map((row) => row.id)).toEqual([filled.a]);
    expect(await warmUps.markRepoRemoved(API)).toEqual([]);
    expect((await warmUps.presentCaches()).map((row) => row.key)).toEqual([key('c')]);
    expect(await warmUps.filledCaches(API)).toEqual([]);

    // A removed cache's warm-up is trimmed like any other once past the newest kept.
    for (let index = 0; index < KEPT_WARM_UPS; index += 1) {
      const { row } = await warmUps.queue(API, key(index.toString(16)), 'c3');
      await warmUps.claimNext();
      await warmUps.finish(row.id, { status: 'failed', error: 'it failed' });
    }
    const left = (await handle.db.query.warmUps.findMany()).map((row) => row.id);
    expect(left).not.toContain(filled.a);
    expect(left).not.toContain(filled.b);
    expect(left).toContain(filled.c);
  });

  it("shows each repo's caches with its settings, a key filled twice once, and knows which repos keep theirs", async () => {
    const settings = new SettingsRepository(handle.db);
    const cargo = { commands: ['cargo fetch'], keyFiles: ['Cargo.lock'], probe: null, paths: [{ path: 'cargo', mode: 'read' as const }] };
    for (const target of [API, WEB, { project: 'Off', repo: 'old' }]) {
      await settings.addRepo(target.project, target.repo);
      await settings.setWarmUp(target.project, target.repo, cargo);
    }
    await settings.addRepo(API.project, 'no-warm-up');
    // Switched on, as discovery leaves them off: all but the web repo, and the project Off.
    await settings.setProjectEnabled(API.project, true);
    await settings.setRepoEnabled(API.project, API.repo, true);
    await settings.setRepoEnabled(API.project, 'no-warm-up', true);
    await settings.setRepoEnabled('Off', 'old', true);
    for (const letter of ['a', 'a', 'b']) {
      const { row } = await warmUps.queue(API, key(letter), 'c1');
      await warmUps.claimNext();
      await warmUps.finish(row.id, { status: 'succeeded', ...(letter === 'b' ? { sizeBytes: 4096 } : {}) });
    }

    const [, project] = await settings.listProjects();
    const api = project!.repos.find((repo) => repo.name === API.repo)!;

    expect(api.warmCaches).toEqual([
      { key: key('b').slice(0, 12), branch: null, sizeBytes: 4096, filledAt: expect.any(Number) },
      { key: key('a').slice(0, 12), branch: null, sizeBytes: null, filledAt: expect.any(Number) },
    ]);
    expect(project!.repos.find((repo) => repo.name === WEB.repo)!.warmCaches).toEqual([]);
    expect(await settings.warmUpRepos()).toEqual([API]);
  });
});

