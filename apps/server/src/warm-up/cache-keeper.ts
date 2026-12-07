// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AuditEntry } from '../db/audit.js';
import type { WarmUpRepository, WarmUpRow } from '../db/warm-ups.js';
import type { Logger } from '../logger.js';
import { FACTORY_ACTOR } from '../orchestrator/audited.js';
import { repoCachesPath, WORK_FOLDERS } from '../workspace/folders.js';
import { branchName, cachesToRemove, isCacheName, REMOVING_PREFIX, shortKey } from './key.js';

/**
 * Which cache folders running jobs use, and a turn for whoever chooses or removes one (story 654).
 * A job's cache is chosen and held in one turn, and the caches to remove are chosen and renamed
 * out of the way in another, so a job is never given a cache that is going, and a cache a job
 * holds is never removed. Held only in memory: a stop of the service ends every job.
 */
export class CacheUse {
  private readonly held = new Map<string, string>();
  private turn: Promise<unknown> = Promise.resolve();

  /** Runs `work` when no other turn is running. */
  alone<T>(work: () => Promise<T>): Promise<T> {
    const next = this.turn.then(work, work);
    this.turn = next.catch(() => undefined);
    return next;
  }

  /** Records that `holder` (a job) uses the cache in `folder`, until it is released. */
  hold(holder: string, folder: string): void {
    this.held.set(holder, folder);
  }

  /** Ends `holder`'s use of its cache; false when it held none. */
  release(holder: string): boolean {
    return this.held.delete(holder);
  }

  /** The cache folders running jobs use. */
  inUse(): Set<string> {
    return new Set(this.held.values());
  }
}

/** The files the keeper works with, replaceable in tests. */
export interface CacheKeeperFiles {
  /** The names in a folder; none when it is not there. */
  list(folder: string): Promise<string[]>;
  rename(from: string, to: string): Promise<void>;
  remove(folder: string): Promise<void>;
}

export const cacheKeeperFiles: CacheKeeperFiles = {
  list: (folder) => fs.readdir(folder).catch(() => []),
  rename: (from, to) => fs.rename(from, to),
  remove: (folder) => fs.rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }),
};

export interface CacheKeeperDependencies {
  workDir: string;
  repository: Pick<WarmUpRepository, 'running' | 'presentCaches' | 'markRemoved' | 'markRepoRemoved'>;
  use: CacheUse;
  /** The repos whose caches are kept: switched on, in a project switched on, with a warm-up. */
  keptRepos(): Promise<{ project: string; repo: string }[]>;
  /** The Feature branches whose caches are kept (bug 708): those of the runs that have not finished. Without it, none is. */
  keptBranches?(): Promise<{ project: string; repo: string; branch: string }[]>;
  logger: Logger;
  /** Writes an audit entry; its failure is logged. Without it, nothing is audited. */
  record?: (entry: AuditEntry) => Promise<void>;
  files?: CacheKeeperFiles;
}

/**
 * Keeps the warm caches to what jobs are given (story 654). Each repo keeps its newest cache, and
 * so does each Feature branch whose run has not finished (bug 708); everything else in `caches/`
 * is removed once no running job uses it: a repo's older keys, the caches of a finished run, of a
 * repo switched off, removed or left with no warm-up, and folders nothing recorded.
 *
 * Nothing older than the newest is kept for a job that started before the key changed: that job
 * holds the cache it was given. `JobCaches.forJob` chooses a cache whose folder is there and holds
 * it in one turn of `CacheUse`, and a pass here reads what is held and renames what goes out of
 * the way in another, so a job is never given a cache that is going, and a cache it was given is
 * not removed before `JobCaches.release`, once its stage has ended (the workspace removed, the
 * publishing and its commands done). A running warm-up's key counts as held too. What the
 * newest-only rule costs is a job whose branch's key files match only an older cache (bug 701):
 * once that cache has gone, the job starts cold, as one would once two newer keys had come.
 *
 * It runs at start-up, after a warm-up fills a cache, when a job lets go of one, and when a person
 * removes a repo's caches.
 */
export class CacheKeeper {
  private readonly files: CacheKeeperFiles;
  private running: Promise<number> | null = null;
  private again = false;

  constructor(private readonly deps: CacheKeeperDependencies) {
    this.files = deps.files ?? cacheKeeperFiles;
  }

  /**
   * Removes what is not kept, and answers how many caches went. One runs at a time: a call while
   * one runs makes it look again once it ends, and answers with it. Never throws: what goes
   * wrong is logged, and the next run tries again.
   */
  prune(): Promise<number> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const run = (async () => {
      let removed = 0;
      do {
        this.again = false;
        removed += await this.pass().catch((error: unknown) => {
          this.deps.logger.warn({ err: error }, 'could not remove the warm caches that are no longer kept; the next look tries again');
          return 0;
        });
      } while (this.again);
      return removed;
    })();
    this.running = run.finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /**
   * Removes every cache of the repo, for a person: no job is given one again, and each goes once
   * no running job uses it. Answers the warm-ups that had filled them.
   */
  async removeRepo(target: { project: string; repo: string }): Promise<WarmUpRow[]> {
    const rows = await this.deps.use.alone(() => this.deps.repository.markRepoRemoved(target));
    await this.prune();
    return rows;
  }

  private async pass(): Promise<number> {
    const caches = path.join(this.deps.workDir, WORK_FOLDERS.caches);
    const { going, removed } = await this.deps.use.alone(async () => {
      // The running warm-ups first: one that renames its folder into place and records it in between is then read as one or the other.
      const running = await this.deps.repository.running();
      const [stored, kept, branches] = await Promise.all([this.deps.repository.presentCaches(), this.deps.keptRepos(), this.deps.keptBranches?.() ?? []]);
      const onDisk: string[] = [];
      const going: string[] = [];
      for (const project of await this.files.list(caches)) {
        for (const repo of await this.files.list(path.join(caches, project))) {
          const folder = path.join(caches, project, repo);
          for (const name of await this.files.list(folder)) {
            if (isCacheName(name)) {
              onDisk.push(path.join(folder, name));
            } else if (name.startsWith(REMOVING_PREFIX)) {
              // One a previous run renamed and did not finish removing.
              going.push(path.join(folder, name));
            }
          }
        }
      }
      const decision = cachesToRemove({
        onDisk,
        stored: stored.map((row) => ({ id: row.id, project: row.project, repo: row.repo, branch: row.branch, key: row.key, sizeBytes: row.sizeBytes, folder: path.join(repoCachesPath(this.deps.workDir, row.project, row.repo), row.key) })),
        keptRepos: new Set(kept.map((repo) => `${repo.project}/${repo.repo}`)),
        keptBranches: new Set(branches.map((each) => branchName(each, each.branch))),
        // A running warm-up's key may be in place before its success is recorded.
        inUse: new Set([...this.deps.use.inUse(), ...running.map((row) => path.join(repoCachesPath(this.deps.workDir, row.project, row.repo), row.key))]),
      });
      const removed: string[] = [];
      for (const folder of decision.remove) {
        const to = path.join(path.dirname(folder), `${REMOVING_PREFIX}${path.basename(folder)}-${Date.now().toString(36)}`);
        try {
          await this.files.rename(folder, to);
          going.push(to);
          removed.push(path.relative(caches, folder));
        } catch (error) {
          this.deps.logger.warn({ err: error, folder }, 'could not move a warm cache out of the way to remove it; the next look tries again');
        }
      }
      await this.deps.repository.markRemoved(decision.forget);
      return { going, removed };
    });
    // Out of the turn: removing a large cache takes a while, and nothing gives a job a folder renamed so.
    for (const folder of going) {
      await this.files.remove(folder).catch((error: unknown) => this.deps.logger.warn({ err: error, folder }, 'could not remove a warm cache; the next look tries again'));
    }
    if (removed.length > 0) {
      this.deps.logger.info({ removed }, 'removed the warm caches that are no longer kept');
      await this.deps
        .record?.({ actor: FACTORY_ACTOR, action: 'factory.cache-remove', target: 'warm caches', detail: { removed: removed.map(shortFolder) } })
        .catch((error: unknown) => this.deps.logger.warn({ err: error }, 'could not write the audit entry'));
    }
    return removed.length;
  }
}

/** A cache's folder from `caches/`, with its key cut short as the logs give it. */
const shortFolder = (relative: string) => path.join(path.dirname(relative), shortKey(path.basename(relative)));
