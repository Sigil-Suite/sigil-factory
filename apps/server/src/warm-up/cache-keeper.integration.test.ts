// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../db/client.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { WarmUpRepository } from '../db/warm-ups.js';
import { createLogger } from '../logger.js';
import { repoCachesPath } from '../workspace/folders.js';
import { CacheKeeper, CacheUse } from './cache-keeper.js';
import { JobCaches } from './job-caches.js';
import { warmUpFiles } from './warm-ups.js';

const API = { project: 'Contoso Labs', repo: 'Contoso Web' };
const OFF = { project: 'Contoso Labs', repo: 'Sigil Docs' };
const CARGO = { commands: ['cargo fetch'], keyFiles: ['Cargo.lock'], probe: null, paths: [{ path: 'cargo', mode: 'read' as const }] };
const key = (letter: string) => letter.repeat(64);
// No Cargo.lock at a cache's commit, nor in a job's workspace: every cache matches a job's branch.
const noKeyFile = async () => null;

/** The keeper with real folders, the real table and the real settings: what a job holds stays, the rest of what is not kept goes. */
describe("keeping the warm caches", () => {
  let root: string;
  let workDir: string;
  let handle: DbHandle;
  let repository: WarmUpRepository;
  let use: CacheUse;
  let keeper: CacheKeeper;
  let clock: number;

  /** A cache a warm-up filled for the repo: its folder, with a file in it, and its row. */
  const fill = async (target: { project: string; repo: string }, letter: string) => {
    const { row } = await repository.queue(target, key(letter), 'c1');
    await repository.claimNext();
    const folder = path.join(repoCachesPath(workDir, target.project, target.repo), key(letter));
    fs.mkdirSync(path.join(folder, 'cargo'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'cargo', 'crate.txt'), 'crate');
    await repository.finish(row.id, { status: 'succeeded', sizeBytes: await warmUpFiles.size(folder) });
    return folder;
  };

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-keeper-'));
    workDir = path.join(root, 'work');
    handle = await openTestDatabase();
    clock = 1_000;
    repository = new WarmUpRepository(handle.db, () => (clock += 1));
    const settings = new SettingsRepository(handle.db);
    for (const target of [API, OFF]) {
      await settings.addRepo(target.project, target.repo);
      await settings.setWarmUp(target.project, target.repo, CARGO);
    }
    await settings.setProjectEnabled(API.project, true);
    await settings.setRepoEnabled(API.project, API.repo, true);
    use = new CacheUse();
    keeper = new CacheKeeper({ workDir, repository, use, keptRepos: () => settings.warmUpRepos(), logger: createLogger('silent') });
  });

  afterEach(() => {
    handle.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("removes every cache of a repo but its newest, and a switched-off repo's, once no job holds them, and gives a job only what is kept", async () => {
    const oldest = await fill(API, 'a');
    const before = await fill(API, 'b');
    const newest = await fill(API, 'c');
    const off = await fill(OFF, 'd');
    // A file counts by its bytes, a link as a link. On Windows a symbolic link needs Developer Mode or an administrator, and a junction neither (bug 706).
    fs.symlinkSync('/nowhere/at/all', path.join(newest, 'cargo', 'link'), process.platform === 'win32' ? 'junction' : undefined);
    expect(await warmUpFiles.size(newest)).toBe(5 + fs.lstatSync(path.join(newest, 'cargo', 'link')).size);
    const jobs = new JobCaches({ workDir, repository, fileAt: noKeyFile, use, onReleased: () => void keeper.prune() });
    // A job that started before the newest was filled still holds the cache it was given.
    use.hold('job-old', before);

    expect(await keeper.prune()).toBe(2);
    expect([oldest, before, newest, off].map((folder) => fs.existsSync(folder))).toEqual([false, true, true, false]);

    const given = await jobs.forJob(API, CARGO, { id: 'job-new', home: path.join(root, 'home'), workspace: path.join(root, 'workspace') });
    expect(given.cache?.folder).toBe(newest);

    use.release('job-old');
    expect(await keeper.prune()).toBe(1);
    expect([before, newest].map((folder) => fs.existsSync(folder))).toEqual([false, true]);
    expect((await repository.presentCaches()).map((row) => row.key)).toEqual([key('c')]);
    // Nothing is left renamed beside it.
    expect(fs.readdirSync(path.dirname(newest))).toEqual([key('c')]);
  });

  it("removes every cache of a repo for a person, the one a job holds once it lets go", async () => {
    const before = await fill(API, 'b');
    const newest = await fill(API, 'c');
    const jobs = new JobCaches({ workDir, repository, fileAt: noKeyFile, use, onReleased: () => void keeper.prune() });
    await jobs.forJob(API, CARGO, { id: 'job-1', home: path.join(root, 'home'), workspace: path.join(root, 'workspace') });

    const removed = await keeper.removeRepo(API);

    expect(removed.map((row) => row.key).sort()).toEqual([key('b'), key('c')]);
    expect([fs.existsSync(before), fs.existsSync(newest)]).toEqual([false, true]);
    expect((await jobs.forJob(API, CARGO, { id: 'job-2', home: path.join(root, 'home'), workspace: path.join(root, 'workspace') })).cache).toBeNull();

    jobs.release('job-1');
    await keeper.prune();
    expect(fs.existsSync(newest)).toBe(false);
  });
});
