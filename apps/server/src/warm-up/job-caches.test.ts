// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { NO_WARM_UP, type WarmUp } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { repoCachesPath } from '../workspace/folders.js';
import { CacheUse } from './cache-keeper.js';
import { JobCaches, jobCacheLog, type JobCacheFiles } from './job-caches.js';

const WORK = '/work';
const TARGET = { project: 'Sandbox', repo: 'sandbox-web' };
const CACHES = repoCachesPath(WORK, TARGET.project, TARGET.repo);
const OLD = 'a'.repeat(64);
const NEW = 'b'.repeat(64);
const JOB = { id: 'j1', home: '/work/homes/j1', workspace: '/work/workspaces/j1' };
const WARM_UP: WarmUp = {
  commands: ['npm ci'],
  keyFiles: ['package-lock.json'],
  probe: null,
  paths: [
    { path: 'npm', mode: 'read' },
    { path: 'ms-playwright', mode: 'read' },
    { path: 'cargo', mode: 'copy', to: 'home' },
    { path: 'node_modules', mode: 'copy', to: 'workspace' },
  ],
};

const LOCK = '{ "lockfileVersion": 3 }\n';

/** The key files where a job's branch has them and where each cache's commit has them: the same lock file everywhere unless a test says otherwise. */
interface KeyFileContents {
  branch?: string | null;
  /** By the cache's key: the lock file at the commit its warm-up filled it from. */
  atCache?: Record<string, string | null>;
}

function setUp(existing: string[], filled: string[] = [NEW, OLD], use?: CacheUse, onReleased?: () => void, keyFiles: KeyFileContents = {}, branches: Record<string, string> = {}, clones = false) {
  const there = new Set(existing);
  // Each probe of whether the work folder clones files, and the copies it came before.
  const probes: { from: string; to: string; copiesBefore: number }[] = [];
  const branchLock = keyFiles.branch === undefined ? LOCK : keyFiles.branch;
  const copied: [string, string][] = [];
  const excluded: string[][] = [];
  let clock = 1_000;
  const files: JobCacheFiles = {
    exists: async (target) => there.has(target),
    read: async (target) => (target === path.join(JOB.workspace, 'package-lock.json') ? branchLock : null),
    copy: async (from, to) => {
      copied.push([from, to]);
      clock += 2_500;
    },
    canClone: async (from, to) => {
      probes.push({ from, to, copiesBefore: copied.length });
      return clones;
    },
  };
  const caches = new JobCaches({
    workDir: WORK,
    repository: { filledCaches: async () => filled.map((key) => ({ key, commit: `commit-of-${key}`, branch: branches[key] ?? null })) },
    fileAt: async (_target, commit, file) => {
      const key = commit.slice('commit-of-'.length);
      return file === 'package-lock.json' ? (keyFiles.atCache && key in keyFiles.atCache ? keyFiles.atCache[key]! : LOCK) : null;
    },
    excludeCopies: async (_target, paths) => {
      excluded.push(paths);
    },
    files,
    now: () => clock,
    ...(use ? { use } : {}),
    ...(onReleased ? { onReleased } : {}),
  });
  return { caches, copied, excluded, probes };
}

describe('JobCaches', () => {
  it('gives a job the newest cache whose folder is there: its read paths named, its copy paths copied into its own folders', async () => {
    const cache = path.join(CACHES, OLD);
    const { caches, copied, excluded } = setUp([cache, ...['npm', 'ms-playwright', 'cargo', 'node_modules'].map((name) => path.join(cache, name))]);

    const given = await caches.forJob(TARGET, WARM_UP, JOB);

    expect(given.cache).toEqual({ key: OLD, folder: cache, reads: [path.join(cache, 'npm'), path.join(cache, 'ms-playwright')] });
    expect(copied).toEqual([
      [path.join(cache, 'cargo'), path.join(JOB.home, 'cargo')],
      [path.join(cache, 'node_modules'), path.join(JOB.workspace, 'node_modules')],
    ]);
    // What is copied into the workspace is kept out of what the factory commits, before it is copied.
    expect(excluded).toEqual([['node_modules']]);
    expect(given.record).toEqual({ key: OLD, copyMs: 5_000, cloned: false });
    expect(jobCacheLog(given.record)).toBe(`the job was given the repo's warm cache aaaaaaaaaaaa, its copies made byte by byte in 5.0 s, as the work folder's file system cannot clone files`);
  });

  it('names the paths the cache does not have, and gives the rest', async () => {
    const cache = path.join(CACHES, NEW);
    const { caches, copied, excluded } = setUp([cache, path.join(cache, 'npm')]);

    const given = await caches.forJob(TARGET, { ...WARM_UP, paths: WARM_UP.paths.filter((each) => each.path !== 'node_modules') }, JOB);

    expect(given.cache?.reads).toEqual([path.join(cache, 'npm')]);
    expect(copied).toEqual([]);
    expect(excluded).toEqual([]);
    expect(given.record).toEqual({ key: NEW, copyMs: 0, missing: ['ms-playwright', 'cargo'] });
  });

  it('copies the build output into the workspace of a job that changes code, kept out of commits, and only for one (story 653)', async () => {
    const cache = path.join(CACHES, NEW);
    const built: WarmUp = { ...WARM_UP, paths: [{ path: 'npm', mode: 'read' }], build: ['npm run build'], outputs: ['.angular/cache', 'dist'] };
    const output = (name: string) => path.join(cache, '.build-output', ...name.split('/'));
    const existing = [cache, path.join(cache, 'npm'), output('.angular/cache')];

    const plain = setUp(existing);
    expect((await plain.caches.forJob(TARGET, built, JOB)).record).toEqual({ key: NEW, copyMs: 0 });
    expect(plain.copied).toEqual([]);

    const changing = setUp(existing);
    const given = await changing.caches.forJob(TARGET, built, JOB, { buildOutput: true });
    expect(changing.copied).toEqual([[output('.angular/cache'), path.join(JOB.workspace, '.angular', 'cache')]]);
    expect(changing.excluded).toEqual([['.angular/cache', 'dist']]);
    expect(given.record).toEqual({ key: NEW, copyMs: 2_500, cloned: false, buildOutput: ['.angular/cache'], missing: [path.join('.build-output', 'dist')] });
  });

  it('asks once, before the first copy, whether the work folder clones files, and records and logs the answer (bug 735)', async () => {
    const cache = path.join(CACHES, NEW);
    const { caches, probes } = setUp([cache, path.join(cache, 'cargo'), path.join(cache, 'node_modules')], [NEW], undefined, undefined, {}, {}, true);

    const given = await caches.forJob(TARGET, WARM_UP, JOB);

    // From the repo's caches folder into the folder of the job's workspace, ahead of both copies.
    expect(probes).toEqual([{ from: CACHES, to: '/work/workspaces', copiesBefore: 0 }]);
    expect(given.record).toMatchObject({ key: NEW, copyMs: 5_000, cloned: true });
    expect(jobCacheLog(given.record)).toBe("the job was given the repo's warm cache bbbbbbbbbbbb, its copies cloned in 5.0 s");
  });

  it('asks nothing, and records no answer, when the job is given nothing to copy', async () => {
    const cache = path.join(CACHES, NEW);
    const { caches, probes } = setUp([cache, path.join(cache, 'npm')], [NEW]);

    const given = await caches.forJob(TARGET, WARM_UP, JOB);

    expect(probes).toEqual([]);
    expect(given.record).not.toHaveProperty('cloned');
    expect(jobCacheLog(given.record)).toBe("the job was given the repo's warm cache bbbbbbbbbbbb");
  });

  it('starts a job cold when its repo has no warm-up, or no cache yet', async () => {
    const none = await setUp([]).caches.forJob(TARGET, NO_WARM_UP, JOB);
    expect(none).toEqual({ cache: null, record: { key: null, cold: 'the repo has no warm-up' } });

    const unfilled = await setUp([], []).caches.forJob(TARGET, WARM_UP, JOB);
    expect(unfilled).toEqual({ cache: null, record: { key: null, cold: 'no warm-up has filled a cache for the repo yet' } });

    // A warm-up recorded as filled whose folder is gone gives nothing.
    const gone = await setUp([]).caches.forJob(TARGET, WARM_UP, JOB);
    expect(gone.cache).toBeNull();
    expect(jobCacheLog(gone.record)).toBe('the job starts cold: no warm-up has filled a cache for the repo yet');
  });

  it("gives a job only a cache whose key files match its branch's, and starts it cold, saying which differ, when none does (bug 701)", async () => {
    const newer = path.join(CACHES, NEW);
    const older = path.join(CACHES, OLD);
    const featureLock = '{ "lockfileVersion": 3, "packages": { "encoding": {} } }\n';

    // The newest cache was filled from a commit whose lock file differs from the branch's; the one before it matches.
    const matching = setUp([newer, older], [NEW, OLD], undefined, undefined, { branch: featureLock, atCache: { [NEW]: LOCK, [OLD]: featureLock } });
    expect((await matching.caches.forJob(TARGET, WARM_UP, JOB)).cache?.key).toBe(OLD);

    // None matches: the job starts cold, holds nothing and copies nothing, and the record names the key files.
    const use = new CacheUse();
    const none = setUp([newer, older], [NEW, OLD], use, undefined, { branch: featureLock });
    const given = await none.caches.forJob(TARGET, WARM_UP, JOB, { buildOutput: true });
    expect(given).toEqual({
      cache: null,
      record: {
        key: null,
        cold: 'the branch it works from has a different `package-lock.json` from every warm cache it may be given, which warm-ups fill from the default branch, and from a Feature branch for its run, as each was when the warm-up ran, so a cache could lack what the branch needs',
        keyFiles: ['package-lock.json'],
      },
    });
    expect(none.copied).toEqual([]);
    expect(use.inUse()).toEqual(new Set());

    // A branch that has removed the key file differs too; a matching cache whose folder is gone is not given.
    expect((await setUp([newer], [NEW], undefined, undefined, { branch: null }).caches.forJob(TARGET, WARM_UP, JOB)).record.keyFiles).toEqual(['package-lock.json']);
    expect((await setUp([newer], [NEW, OLD], undefined, undefined, { branch: featureLock, atCache: { [OLD]: featureLock } }).caches.forJob(TARGET, WARM_UP, JOB)).record.keyFiles).toEqual(['package-lock.json']);

    // A warm-up with no key files matches every branch.
    expect((await setUp([newer], [NEW], undefined, undefined, { branch: featureLock }).caches.forJob(TARGET, { ...WARM_UP, keyFiles: [] }, JOB)).cache?.key).toBe(NEW);
  });

  it("gives a Feature branch's cache only to a job of that branch, and the default branch's to every job (bug 708)", async () => {
    const newer = path.join(CACHES, NEW);
    const older = path.join(CACHES, OLD);
    const featureLock = '{ "lockfileVersion": 3, "packages": { "encoding": {} } }\n';
    // The newest cache was filled from the Feature branch after a story added a dependency; the one before it is the default branch's.
    const filled = () => setUp([newer, older], [NEW, OLD], undefined, undefined, { branch: featureLock, atCache: { [NEW]: featureLock, [OLD]: LOCK } }, { [NEW]: 'feature/418-f4' });

    expect((await filled().caches.forJob(TARGET, WARM_UP, { ...JOB, branches: ['feature/418-f4'] })).cache?.key).toBe(NEW);
    // Another run's job, or one of the default branch, is never given it, even with key files that match: it starts cold.
    for (const branches of [['feature/419-f5'], [], undefined]) {
      const given = await filled().caches.forJob(TARGET, WARM_UP, { ...JOB, ...(branches ? { branches } : {}) });
      expect(given.cache, JSON.stringify(branches)).toBeNull();
      expect(given.record.keyFiles).toEqual(['package-lock.json']);
    }
    // A job of the branch whose key files are the default branch's, before any story changed them, is given the default branch's.
    const unchanged = setUp([newer, older], [NEW, OLD], undefined, undefined, { atCache: { [NEW]: featureLock, [OLD]: LOCK } }, { [NEW]: 'feature/418-f4' });
    expect((await unchanged.caches.forJob(TARGET, WARM_UP, { ...JOB, branches: ['feature/418-f4'] })).cache?.key).toBe(OLD);
  });

  it('holds the cache it gave until the job lets go of it, and then tells the keeper', async () => {
    const cache = path.join(CACHES, NEW);
    const use = new CacheUse();
    let released = 0;
    const { caches } = setUp([cache], [NEW], use, () => {
      released += 1;
    });

    await caches.forJob(TARGET, WARM_UP, JOB);
    expect(use.inUse()).toEqual(new Set([cache]));

    caches.release(JOB.id);
    expect(use.inUse()).toEqual(new Set());
    expect(released).toBe(1);

    // A job that was given no cache holds none, and its end changes nothing.
    await caches.forJob(TARGET, NO_WARM_UP, { ...JOB, id: 'j2' });
    caches.release('j2');
    expect(released).toBe(1);
  });
});
