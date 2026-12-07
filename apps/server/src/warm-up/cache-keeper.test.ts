// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AuditEntry } from '../db/audit.js';
import type { WarmUpRow } from '../db/warm-ups.js';
import { createLogger } from '../logger.js';
import { repoCachesPath } from '../workspace/folders.js';
import { CacheKeeper, CacheUse, type CacheKeeperFiles } from './cache-keeper.js';

const WORK = '/work';
const API = { project: 'Sandbox', repo: 'sandbox-api' };
const WEB = { project: 'Sandbox', repo: 'sandbox-web' };
const [A, B, C, W] = ['a', 'b', 'c', 'f'].map((letter) => letter.repeat(64)) as [string, string, string, string];
const folderOf = (target: { project: string; repo: string }, key: string) => path.join(repoCachesPath(WORK, target.project, target.repo), key);

/** The folders there are, kept in memory, each by its whole path, with the separator the keeper's own paths have. */
function memoryFiles(...existing: string[]): CacheKeeperFiles & { folders: Set<string>; failRename?: string } {
  const folders = new Set(existing);
  const files: CacheKeeperFiles & { folders: Set<string>; failRename?: string } = {
    folders,
    list: async (folder) => [...new Set([...folders].filter((each) => each.startsWith(`${folder}${path.sep}`)).map((each) => each.slice(folder.length + 1).split(path.sep)[0]!))],
    rename: async (from, to) => {
      if (from === files.failRename) {
        throw new Error('EBUSY');
      }
      folders.delete(from);
      folders.add(to);
    },
    remove: async (folder) => {
      folders.delete(folder);
    },
  };
  return files;
}

let order = 0;
const row = (target: { project: string; repo: string }, key: string, values: Partial<WarmUpRow> = {}): WarmUpRow => {
  order += 1;
  return { id: `${target.repo}-${key.slice(0, 1)}`, ...target, key, commit: 'c0ffee', branch: null, status: 'succeeded', queuedAt: order, startedAt: order, finishedAt: order, error: null, outputTail: null, refusedHosts: null, sizeBytes: 1, removedAt: null, ...values };
};

function setUp(options: { stored: WarmUpRow[]; running?: WarmUpRow[]; kept?: { project: string; repo: string }[]; branches?: { project: string; repo: string; branch: string }[]; existing: string[] }) {
  const files = memoryFiles(...options.existing);
  const use = new CacheUse();
  const removed: string[][] = [];
  const audited: AuditEntry[] = [];
  const warnings: string[] = [];
  const logger = createLogger('silent');
  logger.warn = ((_fields: unknown, message: string) => {
    warnings.push(message);
  }) as typeof logger.warn;
  const repository = {
    stored: options.stored,
    running: async () => options.running ?? [],
    presentCaches: async () => repository.stored.filter((each) => each.removedAt === null),
    markRemoved: async (ids: readonly string[]) => {
      removed.push([...ids]);
      for (const each of repository.stored) {
        if (ids.includes(each.id)) {
          each.removedAt = 1;
        }
      }
    },
    markRepoRemoved: async (target: { project: string; repo: string }) => {
      const rows = repository.stored.filter((each) => each.project === target.project && each.repo === target.repo && each.removedAt === null);
      for (const each of rows) {
        each.removedAt = 1;
      }
      return rows;
    },
  };
  const keeper = new CacheKeeper({
    workDir: WORK,
    repository,
    use,
    keptRepos: async () => options.kept ?? [API],
    ...(options.branches ? { keptBranches: async () => options.branches! } : {}),
    logger,
    record: async (entry) => void audited.push(entry),
    files,
  });
  return { keeper, files, use, removed, audited, warnings, repository };
}

describe('CacheKeeper', () => {
  it("keeps a repo's newest cache alone, and removes its older ones, the one before it too, and those of a repo not kept, saying so", async () => {
    // Newest first, as the table gives them.
    const stored = [row(API, C), row(WEB, W), row(API, B), row(API, A)];
    const { keeper, files, removed, audited } = setUp({ stored, existing: [folderOf(API, A), folderOf(API, B), folderOf(API, C), folderOf(WEB, W)] });

    expect(await keeper.prune()).toBe(3);

    expect([...files.folders]).toEqual([folderOf(API, C)]);
    expect(removed.map((ids) => [...ids].sort())).toEqual([[`${API.repo}-a`, `${API.repo}-b`, `${WEB.repo}-f`]]);
    expect(audited).toMatchObject([{ actor: 'factory', action: 'factory.cache-remove', target: 'warm caches' }]);
    const apiFolder = path.join('Sandbox', path.basename(repoCachesPath(WORK, API.project, API.repo)));
    expect((audited[0]!.detail as { removed: string[] }).removed.sort()).toEqual(
      [path.join(apiFolder, A.slice(0, 12)), path.join(apiFolder, B.slice(0, 12)), path.join('Sandbox', path.basename(repoCachesPath(WORK, WEB.project, WEB.repo)), W.slice(0, 12))].sort(),
    );
  });

  it("keeps a Feature branch's cache while its run has not finished, and removes it after (bug 708)", async () => {
    const branchKey = 'e'.repeat(64);
    const stored = [row(API, branchKey, { id: 'branch', branch: 'feature/418-F4' }), row(API, C), row(API, B)];
    const existing = [folderOf(API, branchKey), folderOf(API, B), folderOf(API, C)];

    const running = setUp({ stored: stored.map((each) => ({ ...each })), branches: [{ ...API, branch: 'feature/418-f4' }], existing });
    expect(await running.keeper.prune()).toBe(1);
    expect([...running.files.folders].sort()).toEqual([folderOf(API, branchKey), folderOf(API, C)].sort());

    // Without the run among those kept, as once it has finished, the branch's cache goes and the repo's own newest stays.
    const finished = setUp({ stored: stored.map((each) => ({ ...each })), existing });
    expect(await finished.keeper.prune()).toBe(2);
    expect([...finished.files.folders]).toEqual([folderOf(API, C)]);
    expect(finished.removed).toEqual([['branch', `${API.repo}-b`]]);
  });

  it('removes no cache a running job holds or a running warm-up is filling, until it is let go of', async () => {
    const stored = [row(API, A), row(API, B), row(API, C)].reverse();
    const { keeper, files, use } = setUp({ stored, running: [row(WEB, W, { status: 'running' })], existing: [folderOf(API, A), folderOf(API, B), folderOf(API, C), folderOf(WEB, W)] });
    // A job that started before the key changed holds the cache it was given, the one before the newest.
    use.hold('job-1', folderOf(API, B));

    expect(await keeper.prune()).toBe(1);
    expect([...files.folders].sort()).toEqual([folderOf(API, B), folderOf(API, C), folderOf(WEB, W)].sort());

    use.release('job-1');
    expect(await keeper.prune()).toBe(1);
    expect([...files.folders].sort()).toEqual([folderOf(API, C), folderOf(WEB, W)].sort());
  });

  it('removes what a run before it renamed and left, and forgets a recorded cache whose folder is gone', async () => {
    const leftover = path.join(repoCachesPath(WORK, API.project, API.repo), `.removing-${A}-x`);
    const filling = path.join(repoCachesPath(WORK, API.project, API.repo), '.filling-w9');
    const stored = [row(API, B), row(API, C)].reverse();
    const { keeper, files, removed } = setUp({ stored, existing: [leftover, filling, folderOf(API, C)] });

    expect(await keeper.prune()).toBe(0);

    // A warm-up's folder is its own to remove.
    expect([...files.folders].sort()).toEqual([filling, folderOf(API, C)].sort());
    expect(removed).toEqual([[`${API.repo}-b`]]);
  });

  it("removes every cache of a repo for a person: none is given again, and one a job holds goes when it is let go of", async () => {
    const stored = [row(API, B), row(API, C)].reverse();
    const { keeper, files, use } = setUp({ stored, existing: [folderOf(API, B), folderOf(API, C)] });
    use.hold('job-1', folderOf(API, C));

    const rows = await keeper.removeRepo(API);

    expect(rows.map((each) => each.key).sort()).toEqual([B, C]);
    expect([...files.folders]).toEqual([folderOf(API, C)]);
    use.release('job-1');
    await keeper.prune();
    expect([...files.folders]).toEqual([]);
  });

  it('runs once at a time, looking again when asked meanwhile, and never throws', async () => {
    const stored = [row(API, A), row(API, B), row(API, C)].reverse();
    const { keeper, files, repository, warnings } = setUp({ stored, existing: [folderOf(API, A), folderOf(API, B), folderOf(API, C)] });

    const first = keeper.prune();
    const second = keeper.prune();
    expect(second).toBe(first);
    expect(await first).toBe(2);
    expect(files.folders.size).toBe(1);

    repository.presentCaches = async () => Promise.reject(new Error('database is locked'));
    expect(await keeper.prune()).toBe(0);
    expect(warnings).toEqual(['could not remove the warm caches that are no longer kept; the next look tries again']);
  });

  it('leaves a cache it cannot move out of the way for the next look, and a folder it cannot remove too', async () => {
    const stored = [row(API, A), row(API, B), row(API, C)].reverse();
    const { keeper, files, warnings } = setUp({ stored, existing: [folderOf(API, A), folderOf(API, B), folderOf(API, C)] });
    files.failRename = folderOf(API, A);

    // The one before the newest goes; the oldest stays for the next look.
    expect(await keeper.prune()).toBe(1);
    expect([...files.folders].sort()).toEqual([folderOf(API, A), folderOf(API, C)].sort());
    expect(warnings).toEqual(['could not move a warm cache out of the way to remove it; the next look tries again']);

    files.failRename = undefined;
    files.remove = async () => Promise.reject(new Error('EACCES'));
    expect(await keeper.prune()).toBe(1);
    expect(warnings.at(-1)).toBe('could not remove a warm cache; the next look tries again');
  });
});

describe('CacheUse', () => {
  it('runs one turn at a time, in order, and goes on after a turn that failed', async () => {
    const use = new CacheUse();
    const seen: string[] = [];
    let open!: () => void;
    const first = use.alone(
      () =>
        new Promise<void>((resolve) => {
          seen.push('first starts');
          open = () => {
            seen.push('first ends');
            resolve();
          };
        }),
    );
    const failing = use.alone(async () => {
      seen.push('second');
      throw new Error('no');
    });
    const third = use.alone(async () => {
      seen.push('third');
      return 3;
    });
    await Promise.resolve();
    open();
    await first;
    await expect(failing).rejects.toThrow('no');
    expect(await third).toBe(3);
    expect(seen).toEqual(['first starts', 'first ends', 'second', 'third']);
  });
});
