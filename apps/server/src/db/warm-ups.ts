// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { WarmCacheView, WarmUpRunView } from '@sigil-factory/shared';
import type { DbExecutor } from './client.js';
import { warmUps } from './schema.js';

export type WarmUpRow = typeof warmUps.$inferSelect;
export type WarmUpStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

/** How many warm-ups of each repo are kept: the newest, which the repo shows. */
export const KEPT_WARM_UPS = 10;

/** A warm-up as the repo's settings show it; null for none. */
export function warmUpRunView(row: WarmUpRow | undefined): WarmUpRunView | null {
  if (!row) {
    return null;
  }
  return {
    status: row.status as WarmUpStatus,
    key: row.key.slice(0, 12),
    commit: row.commit,
    branch: row.branch,
    queuedAt: row.queuedAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    error: row.error,
    outputTail: row.outputTail,
    refusedHosts: row.refusedHosts ?? [],
  };
}

/** A repo's cache as the repo's settings show it, from the succeeded warm-up that filled it. */
export const warmCacheView = (row: WarmUpRow): WarmCacheView => ({ key: row.key.slice(0, 12), branch: row.branch, sizeBytes: row.sizeBytes, filledAt: row.finishedAt ?? row.queuedAt });

/** How a warm-up ended: a success with the size of the cache it filled, when it was measured. */
export type WarmUpEnd = { status: 'succeeded'; sizeBytes?: number } | { status: 'failed' | 'cancelled'; error: string; outputTail?: string | null; refusedHosts?: string[] | null };

/**
 * The warm-ups of every repo's cache: queued, claimed by the worker one at a time, and kept
 * once finished, the newest `KEPT_WARM_UPS` of each repo, and every succeeded one whose cache is
 * still there (`removedAt` null), which is how the factory knows which caches it has.
 */
export class WarmUpRepository {
  constructor(
    private readonly db: DbExecutor,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Queues a warm-up of the repo's cache for `key`, from `commit` of the default branch, or of the
   * Feature branch `branch` (bug 708), unless one for that key is queued or running already: then
   * that one is returned, and nothing is queued. A queued one of the same branch for another key is
   * cancelled, since its key is no longer the branch's; another branch's is left.
   */
  async queue(target: { project: string; repo: string }, key: string, commit: string, branch: string | null = null): Promise<{ row: WarmUpRow; queued: boolean }> {
    const open = await this.db
      .select()
      .from(warmUps)
      .where(and(eq(warmUps.project, target.project), eq(warmUps.repo, target.repo), inArray(warmUps.status, ['queued', 'running'])));
    const same = open.find((row) => row.key === key);
    if (same) {
      return { row: same, queued: false };
    }
    const stale = open.filter((row) => row.status === 'queued' && row.branch === branch).map((row) => row.id);
    if (stale.length > 0) {
      await this.db
        .update(warmUps)
        .set({ status: 'cancelled', finishedAt: this.now(), error: 'a newer key was queued before it started' })
        .where(and(inArray(warmUps.id, stale), eq(warmUps.status, 'queued')));
    }
    const [row] = await this.db
      .insert(warmUps)
      .values({ id: randomUUID(), ...target, key, commit, branch, status: 'queued', queuedAt: this.now() })
      .returning();
    // An insert answers with the row it wrote.
    return { row: row!, queued: true };
  }

  /** Takes the oldest queued warm-up, marking it running; none when none is queued. */
  async claimNext(): Promise<WarmUpRow | undefined> {
    const [next] = await this.db.select({ id: warmUps.id }).from(warmUps).where(eq(warmUps.status, 'queued')).orderBy(asc(warmUps.queuedAt), sql`rowid asc`).limit(1);
    if (!next) {
      return undefined;
    }
    const [claimed] = await this.db
      .update(warmUps)
      .set({ status: 'running', startedAt: this.now() })
      .where(and(eq(warmUps.id, next.id), eq(warmUps.status, 'queued')))
      .returning();
    return claimed;
  }

  /** Records how a warm-up ended, and removes the repo's oldest beyond those kept. */
  async finish(id: string, end: WarmUpEnd): Promise<void> {
    const [row] = await this.db
      .update(warmUps)
      .set({
        status: end.status,
        finishedAt: this.now(),
        error: end.status === 'succeeded' ? null : end.error,
        outputTail: end.status === 'succeeded' ? null : (end.outputTail ?? null),
        refusedHosts: end.status === 'succeeded' ? null : (end.refusedHosts ?? null),
        sizeBytes: end.status === 'succeeded' ? (end.sizeBytes ?? null) : null,
      })
      .where(eq(warmUps.id, id))
      .returning({ project: warmUps.project, repo: warmUps.repo });
    if (!row) {
      return;
    }
    const kept = await this.db
      .select({ queuedAt: warmUps.queuedAt })
      .from(warmUps)
      .where(and(eq(warmUps.project, row.project), eq(warmUps.repo, row.repo)))
      .orderBy(desc(warmUps.queuedAt))
      .limit(1)
      .offset(KEPT_WARM_UPS - 1);
    if (kept[0]) {
      await this.db
        .delete(warmUps)
        .where(
          and(
            eq(warmUps.project, row.project),
            eq(warmUps.repo, row.repo),
            lt(warmUps.queuedAt, kept[0].queuedAt),
            // A succeeded one stays while its cache is there: it is how the cache is known.
            or(inArray(warmUps.status, ['failed', 'cancelled']), and(eq(warmUps.status, 'succeeded'), isNotNull(warmUps.removedAt))),
          ),
        );
    }
  }

  /**
   * Marks every warm-up a previous run of the service left running as cancelled, at start-up,
   * before the worker takes any: its temporary folder is removed by the caller. Returns them.
   */
  async cancelInterrupted(): Promise<WarmUpRow[]> {
    return this.db
      .update(warmUps)
      .set({ status: 'cancelled', finishedAt: this.now(), error: 'the factory stopped while it ran' })
      .where(eq(warmUps.status, 'running'))
      .returning();
  }

  /**
   * The caches the repo's warm-ups filled that are not removed, newest first, each key once with
   * the commit its newest warm-up was keyed at and the Feature branch it was filled from, or null
   * for the default branch: the caches a job may be given, if it is the default branch's or its own
   * Feature branch's (bug 708), their folders are there and their key files match the job's branch
   * (bug 701).
   */
  async filledCaches(target: { project: string; repo: string }): Promise<{ key: string; commit: string; branch: string | null }[]> {
    const rows = await this.db
      .select({ key: warmUps.key, commit: warmUps.commit, branch: warmUps.branch })
      .from(warmUps)
      .where(and(eq(warmUps.project, target.project), eq(warmUps.repo, target.repo), eq(warmUps.status, 'succeeded'), isNull(warmUps.removedAt)))
      .orderBy(desc(warmUps.finishedAt), sql`rowid desc`);
    const seen = new Set<string>();
    return rows.filter((row) => !seen.has(row.key) && seen.add(row.key));
  }

  /** Every repo's caches that are not removed, as the succeeded warm-ups that filled them, newest first. */
  async presentCaches(): Promise<WarmUpRow[]> {
    return this.db
      .select()
      .from(warmUps)
      .where(and(eq(warmUps.status, 'succeeded'), isNull(warmUps.removedAt)))
      .orderBy(desc(warmUps.finishedAt), sql`rowid desc`);
  }

  /** The warm-ups running now. */
  async running(): Promise<WarmUpRow[]> {
    return this.db.select().from(warmUps).where(eq(warmUps.status, 'running'));
  }

  /** Marks these warm-ups' caches removed: no job is given them again. */
  async markRemoved(ids: readonly string[]): Promise<void> {
    if (ids.length > 0) {
      await this.db.update(warmUps).set({ removedAt: this.now() }).where(and(inArray(warmUps.id, [...ids]), isNull(warmUps.removedAt)));
    }
  }

  /** Marks every cache of the repo removed, and returns the warm-ups that filled them. */
  async markRepoRemoved(target: { project: string; repo: string }): Promise<WarmUpRow[]> {
    return this.db
      .update(warmUps)
      .set({ removedAt: this.now() })
      .where(and(eq(warmUps.project, target.project), eq(warmUps.repo, target.repo), eq(warmUps.status, 'succeeded'), isNull(warmUps.removedAt)))
      .returning();
  }

  /** The newest warm-up of each repo, by `project/repo`. */
  async latest(): Promise<Map<string, WarmUpRow>> {
    const rows = await this.db.select().from(warmUps).orderBy(desc(warmUps.queuedAt), sql`rowid desc`);
    const latest = new Map<string, WarmUpRow>();
    for (const row of rows) {
      const name = `${row.project}/${row.repo}`;
      if (!latest.has(name)) {
        latest.set(name, row);
      }
    }
    return latest;
  }
}
