// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { JobOnRecord } from '../stages/independence.js';
import type { Db } from './client.js';
import { auditLog, factoryPullRequests, factoryPushes, jobs, type ConflictSeen, type FactoryPullRequestRow } from './schema.js';

/** Which pull request a record is about. */
export interface PullRequestKey {
  project: string;
  repo: string;
  pullRequestId: number;
}

export interface OpenedPullRequest extends PullRequestKey {
  workItemId: number;
  /** The source branch, without `refs/heads/`. */
  branch: string;
}

/** True when a query finds at least one row. */
const any = async (rows: PromiseLike<unknown[]>) => (await rows).length > 0;

/**
 * The factory's lasting record of the pull requests it opened. Whether a pull request is
 * the factory's is answered here and nowhere else. Rows are written when a pull request is
 * created and are never removed: the retention policy does not know this table.
 */
export class PullRequestRecords {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Records a pull request the factory has just created. Nobody has voted on it yet, so its
   * remembered votes start empty, not unknown: the first vote cast on it counts as new.
   */
  async recordOpened(opened: OpenedPullRequest): Promise<void> {
    await this.db
      .insert(factoryPullRequests)
      .values({ ...opened, openedAt: this.now(), status: 'active', votes: {} })
      .onConflictDoNothing();
  }

  async get(key: PullRequestKey): Promise<FactoryPullRequestRow | undefined> {
    const [row] = await this.db.select().from(factoryPullRequests).where(this.is(key));
    return row;
  }

  /** True when the factory opened this pull request. */
  async isRecorded(key: PullRequestKey): Promise<boolean> {
    return (await this.get(key)) !== undefined;
  }

  /** True when the factory has ever opened a pull request from this branch of the repo, open or not. */
  async hasBranch(project: string, repo: string, branch: string): Promise<boolean> {
    return any(
      this.db
        .select({ id: factoryPullRequests.pullRequestId })
        .from(factoryPullRequests)
        .where(and(eq(factoryPullRequests.project, project), eq(factoryPullRequests.repo, repo), eq(factoryPullRequests.branch, branch)))
        .limit(1),
    );
  }

  /** True when a job other than `exceptJobId` recorded that it pushed this branch of the repo. */
  async hasJobOnBranch(project: string, repo: string, branch: string, exceptJobId: string): Promise<boolean> {
    return any(
      this.db
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.project, project), eq(jobs.repo, repo), eq(jobs.branch, branch), ne(jobs.id, exceptJobId)))
        .limit(1),
    );
  }

  /**
   * Whether the factory's records account for a branch that a job found on the remote: the
   * factory opened a pull request from it, another job recorded pushing it, or the record of
   * pushes holds it. Implement pushes onto such a branch, and onto no other.
   */
  async madeBranch(job: { id: string; project: string; repo: string }, branch: string): Promise<boolean> {
    return (
      (await this.hasBranch(job.project, job.repo, branch)) ||
      (await this.hasJobOnBranch(job.project, job.repo, branch, job.id)) ||
      (await this.pushedBranch(job.project, job.repo, branch))
    );
  }

  /** Records a push the factory has just made. Called after every push that succeeds, also by a job that fails afterwards. */
  async recordPush(push: { project: string; repo: string; branch: string; jobId: string }): Promise<void> {
    const at = this.now();
    await this.db
      .insert(factoryPushes)
      .values({ ...push, firstPushedAt: at, lastPushedAt: at })
      .onConflictDoUpdate({ target: [factoryPushes.project, factoryPushes.repo, factoryPushes.branch], set: { jobId: push.jobId, lastPushedAt: at } });
  }

  /**
   * True when the factory has pushed this branch of the repo. Its own record of pushes says
   * so for every push since that record was added. A push made before then is found in the
   * audit log, where every push has left an entry; the audit log is read only for that.
   */
  async pushedBranch(project: string, repo: string, branch: string): Promise<boolean> {
    return (
      (await any(
        this.db
          .select({ jobId: factoryPushes.jobId })
          .from(factoryPushes)
          .where(and(eq(factoryPushes.project, project), eq(factoryPushes.repo, repo), eq(factoryPushes.branch, branch)))
          .limit(1),
      )) ||
      any(
        this.db
          .select({ id: auditLog.id })
          .from(auditLog)
          .where(and(eq(auditLog.action, 'factory.push'), eq(auditLog.target, `${project}/${repo}`), sql`json_extract(${auditLog.detail}, '$.branch') = ${branch}`))
          .limit(1),
      )
    );
  }

  /**
   * The jobs on record for a job's work item in its repo, oldest first, with whether a push by
   * each is on record: in the record of pushes, which keeps the last job to push each branch,
   * or in the audit log, where every push has left an entry with its job. A review or a test
   * job reads them to find who wrote the change it checks (`changeAuthors`).
   */
  async changeHistory(job: { project: string; workItemId: number; repo: string }): Promise<JobOnRecord[]> {
    const rows = await this.db
      .select({ id: jobs.id, stage: jobs.stage, status: jobs.status, model: jobs.model, sessionId: jobs.sessionId, pullRequestId: jobs.pullRequestId, repoCommit: jobs.repoCommit })
      .from(jobs)
      .where(and(eq(jobs.project, job.project), eq(jobs.workItemId, job.workItemId), eq(jobs.repo, job.repo)))
      .orderBy(asc(jobs.createdAt), asc(sql`rowid`));
    if (rows.length === 0) {
      return [];
    }
    const ids = rows.map((row) => row.id);
    const [recorded, audited] = await Promise.all([
      this.db
        .select({ jobId: factoryPushes.jobId })
        .from(factoryPushes)
        .where(and(eq(factoryPushes.project, job.project), eq(factoryPushes.repo, job.repo), inArray(factoryPushes.jobId, ids))),
      this.db
        .select({ jobId: sql<string>`json_extract(${auditLog.detail}, '$.job')` })
        .from(auditLog)
        .where(and(eq(auditLog.action, 'factory.push'), eq(auditLog.target, `${job.project}/${job.repo}`), inArray(sql`json_extract(${auditLog.detail}, '$.job')`, ids))),
    ]);
    const pushed = new Set([...recorded, ...audited].map((row) => row.jobId));
    // A job with neither a session nor a model ran no agent: a fix that pushed a clean merge.
    return rows.map(({ sessionId, ...row }) => ({ ...row, pushRecorded: pushed.has(row.id), agentRan: sessionId !== null || row.model !== null }));
  }

  /** The pull requests the factory still watches: those not yet finished and tagged, oldest first. */
  async watched(): Promise<FactoryPullRequestRow[]> {
    return this.db.select().from(factoryPullRequests).where(isNull(factoryPullRequests.settledAt)).orderBy(asc(factoryPullRequests.openedAt), asc(factoryPullRequests.pullRequestId));
  }

  /** True when the factory has opened no newer pull request for the same work item. */
  async isLatestForWorkItem(record: Pick<FactoryPullRequestRow, 'project' | 'repo' | 'pullRequestId' | 'workItemId'>): Promise<boolean> {
    const [latest] = await this.db
      .select({ repo: factoryPullRequests.repo, pullRequestId: factoryPullRequests.pullRequestId })
      .from(factoryPullRequests)
      .where(and(eq(factoryPullRequests.project, record.project), eq(factoryPullRequests.workItemId, record.workItemId)))
      .orderBy(desc(factoryPullRequests.openedAt), desc(factoryPullRequests.pullRequestId))
      .limit(1);
    return latest === undefined || (latest.repo === record.repo && latest.pullRequestId === record.pullRequestId);
  }

  /**
   * What Azure DevOps last said of the newest pull request the factory opened for the work
   * item (`active`, `completed` or `abandoned`), as the watcher stored it; null when the factory
   * opened none for it.
   */
  async latestStatusForWorkItem(project: string, workItemId: number): Promise<string | null> {
    const [latest] = await this.db
      .select({ status: factoryPullRequests.status })
      .from(factoryPullRequests)
      .where(and(eq(factoryPullRequests.project, project), eq(factoryPullRequests.workItemId, workItemId)))
      .orderBy(desc(factoryPullRequests.openedAt), desc(factoryPullRequests.pullRequestId))
      .limit(1);
    return latest?.status ?? null;
  }

  /**
   * Stores what a look at the pull request found: its status, the votes to remember and, when
   * `conflict` is given, the conflict to remember (null for none); without it, the one
   * remembered stays. With `settled`, the factory is finished with it and will not look again.
   */
  async saveLook(key: PullRequestKey, look: { status: string; votes: Record<string, number> | null; settled: boolean; conflict?: ConflictSeen | null }): Promise<void> {
    const now = this.now();
    await this.db
      .update(factoryPullRequests)
      .set({ status: look.status, votes: look.votes, checkedAt: now, failures: 0, ...(look.settled ? { settledAt: now } : {}), ...(look.conflict !== undefined ? { conflict: look.conflict } : {}) })
      .where(this.is(key));
  }

  /** Counts a read that failed. */
  async noteFailure(key: PullRequestKey): Promise<void> {
    await this.db
      .update(factoryPullRequests)
      .set({ checkedAt: this.now(), failures: sql`${factoryPullRequests.failures} + 1` })
      .where(this.is(key));
  }

  /**
   * Forgets the votes remembered for a pull request, for one the factory is not watching for
   * now (its project or repo is switched off). What is cast meanwhile is then not acted on
   * when watching starts again.
   */
  async forgetVotes(key: PullRequestKey): Promise<void> {
    await this.db.update(factoryPullRequests).set({ votes: null }).where(this.is(key));
  }

  private is(key: PullRequestKey) {
    return and(eq(factoryPullRequests.project, key.project), eq(factoryPullRequests.repo, key.repo), eq(factoryPullRequests.pullRequestId, key.pullRequestId));
  }
}
