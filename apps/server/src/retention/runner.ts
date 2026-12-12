// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs/promises';
import path from 'node:path';
import type { RetentionCounts } from '@sigil-factory/shared';
import { and, eq, gte, inArray, lt, lte, not, or, sql, type SQL } from 'drizzle-orm';
import { AuditStore } from '../audit/store.js';
import { AuditLog } from '../db/audit.js';
import type { Db } from '../db/client.js';
import { auditLog, jobEvents, jobs, jobTexts, referenceRuns, slackMessages, slackThreads, webhookDeliveries } from '../db/schema.js';
import { OperationalState } from '../db/operational-state.js';
import { SettingsRepository } from '../db/settings.js';
import type { Logger } from '../logger.js';
import { TERMINAL_JOB_STATUSES } from '../orchestrator/job-statuses.js';
import { jobHomesDir, jobPluginsDir, jobReferencesDir, jobWorkspacesDir } from '../workspace/workspaces.js';
import { appliedDetail, AUDIT_REMOVED_ACTION, cutoffs, heldRepos, noCounts, orphanedWorkspaces, removableThrough, RETENTION_APPLIED_ACTION, slackCutoffs, totalRemoved, validatedRunId } from './policy.js';

export interface RetentionOptions {
  db: Db;
  /** The service's work folder, which holds the job workspaces. Without it, workspaces left on disk are not looked for. */
  workDir?: string | null;
  now?: () => number;
  logger?: Pick<Logger, 'warn'>;
  /** The most rows one statement removes. */
  batchSize?: number;
  /** Called between batches, so that whatever else is waiting for the database or the process gets its turn. */
  pause?: () => Promise<void>;
}

/** Jobs are taken this many at a time; each one's transcript is then removed in batches of rows. */
const JOBS_PER_BATCH = 50;
/** SQLite limits how many values one statement may carry. */
const IDS_PER_QUERY = 500;

/** A job that ended, and did so before `cutoff`. Queued and running jobs never match. */
const finishedBefore = (cutoff: number) => and(inArray(jobs.status, [...TERMINAL_JOB_STATUSES]), sql`${jobs.finishedAt} is not null`, lt(jobs.finishedAt, cutoff));
/**
 * The one kind of event a transcript's removal keeps, as part of the job's record: what a plan
 * job pinned of its plan's sources and could not, and what implement or review was given of them
 * (story 898). They name repos, paths at commits, work items at revisions and the copies' paths
 * and sizes, at most 40 sources and 100 lines not copied, a line not pinned cut to 300 characters
 * (`planSourcesRecord`); never a file's or a work item's text. Implement reads the plan job's, and
 * review implement's, however long the plan waited for approval; they go with the job.
 */
export const KEPT_EVENT_TYPE = 'sources';
/** A job with a transcript to remove: an event other than the one kind kept. */
const hasTranscript = sql`exists (select 1 from ${jobEvents} where ${jobEvents.jobId} = ${jobs.id} and ${jobEvents.type} <> ${KEPT_EVENT_TYPE})`;
const count = sql<number>`count(*)`;

/** Which jobs a retention hold keeps (`held`), and which it does not (`free`); both undefined while no hold is on anywhere. */
interface Holds {
  held: SQL | undefined;
  free: SQL | undefined;
}

/**
 * Applies the retention policy: removes what is older than the period set for its kind.
 *
 * - Nothing is removed for a kind with no period, which is how every kind starts.
 * - It is safe while jobs run: only jobs that have finished are touched.
 * - Rows go in batches, one short statement at a time with a pause between, so the
 *   database is never held for long. There is no transaction around a run: stopping one
 *   half way leaves less to do next time, and running it again does no harm.
 * - Removing audit entries is recorded first, in an entry the run itself never removes. The
 *   record carries the hash of the last entry removed, which is what lets a check of the
 *   hash chain accept a log that no longer starts at its first entry (`audit/chain.ts`).
 * - While an audit export folder is set, audit entries are removed only once they have
 *   been exported.
 * - While a retention hold is on for a job's repo, as it resolves when the run starts (the
 *   repo's own setting, else its project's, else the factory's), nothing of the job is
 *   removed: not its transcript, not the job, not the texts its agent was told. The run
 *   counts how many jobs it kept back so.
 * - The jobs of the run of the reference suite that holds the validated versions stay, with
 *   their transcripts and the texts their agents were told, whatever the periods
 *   (`validatedRunId`). Every other run's jobs follow the periods.
 * - A stored text an agent was told goes with the last job that refers to it.
 * - What is kept about the Slack app follows the period for job records (`slackCutoffs`): a
 *   job's messages go with the job, a message with no job by its age, and a work item's
 *   thread once nothing has been posted in it for the period.
 */
export class RetentionRunner {
  private readonly db: Db;
  private readonly settings: SettingsRepository;
  private readonly state: OperationalState;
  private readonly audit: AuditLog;
  private readonly auditStore: AuditStore;
  private readonly now: () => number;
  private readonly batchSize: number;
  private readonly pause: () => Promise<void>;
  private running: Promise<RetentionCounts> | null = null;

  constructor(private readonly options: RetentionOptions) {
    this.db = options.db;
    this.now = options.now ?? Date.now;
    this.settings = new SettingsRepository(this.db, this.now);
    this.state = new OperationalState(this.db, this.now);
    this.audit = new AuditLog(this.db, this.now);
    this.auditStore = new AuditStore(this.db, this.now);
    this.batchSize = Math.max(1, options.batchSize ?? 500);
    this.pause = options.pause ?? (() => new Promise((resolve) => setImmediate(resolve)));
  }

  /** What applying the policy right now would remove. Changes nothing. */
  async preview(): Promise<RetentionCounts> {
    const cutoff = cutoffs(await this.settings.getRetentionPeriods(), this.now());
    const free = await this.removable(await this.holds());
    const counts = noCounts();
    const goingJobs = cutoff.jobs === null ? null : finishedBefore(cutoff.jobs);
    if (goingJobs) {
      counts.jobs = await this.countJobs(and(goingJobs, free));
    }
    if (cutoff.transcripts !== null) {
      // A transcript that goes with its job is counted with the job, not twice.
      counts.transcripts = await this.countJobs(and(finishedBefore(cutoff.transcripts), hasTranscript, free, goingJobs ? sql`not (${goingJobs})` : undefined));
    }
    if (cutoff.webhooks !== null) {
      const [row] = await this.db.select({ count }).from(webhookDeliveries).where(lt(webhookDeliveries.receivedAt, cutoff.webhooks));
      counts.webhooks = Number(row?.count ?? 0);
    }
    if (cutoff.audit !== null) {
      counts.audit = (await this.oldAuditEntries(cutoff.audit)).old?.entries ?? 0;
    }
    counts.workspaces = (await this.leftoverWorkspaces()).length;
    return counts;
  }

  /**
   * How many jobs are past a period, their record's or their transcript's, but stay, with
   * everything of them, because a retention hold is on for their repo. Changes nothing.
   */
  async heldByHolds(): Promise<number> {
    return this.countHeld(cutoffs(await this.settings.getRetentionPeriods(), this.now()), await this.holds());
  }

  private async countJobs(where: SQL | undefined): Promise<number> {
    return Number((await this.db.select({ count }).from(jobs).where(where))[0]?.count ?? 0);
  }

  private async countHeld(cutoff: ReturnType<typeof cutoffs>, { held }: Holds): Promise<number> {
    const past = [cutoff.jobs === null ? undefined : finishedBefore(cutoff.jobs), cutoff.transcripts === null ? undefined : and(finishedBefore(cutoff.transcripts), hasTranscript)].filter((where) => where !== undefined);
    return held === undefined || past.length === 0 ? 0 : this.countJobs(and(held, or(...past)));
  }

  /**
   * The repos a retention hold is on for, resolved now for every repo that has jobs, as the
   * scoped settings resolve: a repo's own value, else its project's, else the factory's.
   */
  private async holds(): Promise<Holds> {
    const repos = await this.db.selectDistinct({ project: jobs.project, repo: jobs.repo }).from(jobs);
    const resolved: { project: string; repo: string; held: boolean }[] = [];
    for (const repo of repos) {
      resolved.push({ ...repo, held: (await this.settings.effective(repo)).retentionHold });
    }
    const held = heldRepos(resolved);
    if (held.length === 0) {
      return { held: undefined, free: undefined };
    }
    const isHeld = or(...held.map((repo) => and(eq(jobs.project, repo.project), eq(jobs.repo, repo.repo))))!;
    return { held: isHeld, free: not(isHeld) };
  }

  /**
   * What the run may remove: what no retention hold keeps, and not the jobs of the run of the
   * reference suite that holds the validated versions, which stay with everything of them
   * (`validatedRunId`). They are not counted among the jobs a hold kept back.
   */
  private async removable(holds: Holds): Promise<SQL | undefined> {
    const runs = await this.db.select({ id: referenceRuns.id, passed: referenceRuns.passed, finishedAt: referenceRuns.finishedAt }).from(referenceRuns);
    const validated = validatedRunId(runs);
    const notValidated = validated === null ? undefined : sql`(${jobs.referenceRunId} is null or ${jobs.referenceRunId} <> ${validated})`;
    return and(holds.free, notValidated);
  }

  /**
   * How many audit entries are past their period but stay for now, because an audit export
   * folder is set and they have not been exported yet. Changes nothing.
   */
  async auditHeldBack(): Promise<number> {
    const cutoff = cutoffs(await this.settings.getRetentionPeriods(), this.now());
    return cutoff.audit === null ? 0 : (await this.oldAuditEntries(cutoff.audit)).heldBack;
  }

  /**
   * Applies the policy now and returns what was removed. `actor` is who the removal is
   * recorded under: `factory` for the schedule, otherwise the person who asked. A call
   * made while a run is under way waits for that run and returns its counts.
   */
  apply(actor: string, options: { signal?: AbortSignal } = {}): Promise<RetentionCounts> {
    this.running ??= this.run(actor, () => options.signal?.aborted === true).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(actor: string, halted: () => boolean): Promise<RetentionCounts> {
    const cutoff = cutoffs(await this.settings.getRetentionPeriods(), this.now());
    const counts = noCounts();
    // Resolved once, when the run starts: a hold switched on or off meanwhile applies from the next run.
    const holds = await this.holds();
    const heldByHolds = await this.countHeld(cutoff, holds);
    const free = await this.removable(holds);
    try {
      // Workspaces first: once a job's record is gone, nothing says its folder may go.
      counts.workspaces = await this.removeWorkspaces();
      if (cutoff.jobs !== null) {
        counts.jobs = await this.removeJobs(cutoff.jobs, halted, free);
        await this.removeUnusedTexts(cutoff.jobs, halted);
      }
      const slack = slackCutoffs(cutoff);
      if (slack) {
        await this.removeSlackRows(slack, halted);
      }
      if (cutoff.transcripts !== null) {
        counts.transcripts = await this.removeTranscripts(cutoff.transcripts, halted, free);
      }
      if (cutoff.webhooks !== null) {
        counts.webhooks = await this.removeWebhookDeliveries(cutoff.webhooks, halted);
      }
      if (cutoff.audit !== null && !halted()) {
        counts.audit = await this.removeAuditEntries(cutoff.audit, actor);
      }
    } finally {
      // Whatever a run managed to remove is recorded, even when it was stopped or failed part way.
      if (totalRemoved(counts) > 0) {
        await this.audit.record({ actor, action: RETENTION_APPLIED_ACTION, detail: appliedDetail(counts, heldByHolds) });
      }
    }
    await this.state.setRetentionLastRun({ at: this.now(), removed: counts, heldByHolds });
    return counts;
  }

  /**
   * Removes a job's transcript rows, a batch at a time: all of them for a job that goes, and all
   * but the kind kept (`KEPT_EVENT_TYPE`) for a job that stays. False when the run was stopped
   * before the last of them.
   */
  private async removeEvents(jobId: string, halted: () => boolean, jobStays = false): Promise<boolean> {
    const which = jobStays ? sql`${jobEvents.jobId} = ${jobId} and ${jobEvents.type} <> ${KEPT_EVENT_TYPE}` : sql`${jobEvents.jobId} = ${jobId}`;
    for (;;) {
      const removed = await this.db.run(sql`delete from ${jobEvents} where ${jobEvents.id} in (select ${jobEvents.id} from ${jobEvents} where ${which} limit ${this.batchSize})`);
      if (removed.rowsAffected < this.batchSize) {
        return true;
      }
      if (halted()) {
        return false;
      }
      await this.pause();
    }
  }

  /** Whole jobs that finished before the cut-off and no hold keeps, with their transcripts. Returns how many went. */
  private async removeJobs(cutoff: number, halted: () => boolean, free: SQL | undefined): Promise<number> {
    const going = and(finishedBefore(cutoff), free);
    let removed = 0;
    while (!halted()) {
      const batch = await this.db.select({ id: jobs.id }).from(jobs).where(going).limit(JOBS_PER_BATCH);
      let removedHere = 0;
      for (const { id } of batch) {
        // The transcript goes first and in batches, so the delete of the job never has thousands of rows to cascade to.
        // The job is marked first: one that is not deleted after all still says where its transcript went.
        await this.db.update(jobs).set({ transcriptRemovedAt: this.now() }).where(and(eq(jobs.id, id), hasTranscript));
        if (!(await this.removeEvents(id, halted))) {
          return removed + removedHere;
        }
        // Checked again in the same statement that deletes, so only a job that is still finished and past the cut-off goes.
        const deleted = await this.db.delete(jobs).where(and(eq(jobs.id, id), going)).returning({ id: jobs.id });
        if (deleted.length > 0) {
          // Its messages in Slack app channels go with it; a run stopped in between leaves them to the rule for messages with no job.
          await this.db.delete(slackMessages).where(eq(slackMessages.jobId, id));
        }
        removedHere += deleted.length;
      }
      removed += removedHere;
      // An empty batch means done; a batch nothing could be removed from must not be tried for ever.
      if (removedHere === 0) {
        break;
      }
      await this.pause();
    }
    return removed;
  }

  /**
   * The texts agents were told that no job refers to any more, and none was given since the
   * cut-off, a batch at a time: they went with the last job that used them. A text given to a
   * job that has only just started is newer than the cut-off, so it is never caught between
   * being stored and the job's reference to it.
   */
  private async removeUnusedTexts(cutoff: number, halted: () => boolean): Promise<void> {
    const unused = sql`${jobTexts.lastUsedAt} < ${cutoff} and not exists (select 1 from ${jobs} where ${jobs.instructionsSha256} = ${jobTexts.sha256} or ${jobs.taskSha256} = ${jobTexts.sha256})`;
    while (!halted()) {
      const removed = await this.db.run(sql`delete from ${jobTexts} where ${jobTexts.sha256} in (select ${jobTexts.sha256} from ${jobTexts} where ${unused} limit ${this.batchSize})`);
      if (removed.rowsAffected < this.batchSize) {
        return;
      }
      await this.pause();
    }
  }

  /**
   * The Slack app's rows past the period for job records, a batch at a time: messages with no
   * job, or whose job is no longer recorded, posted before the cut-off; and the threads with
   * nothing posted in them since. Not counted in the run's figures, like the texts agents were told.
   */
  private async removeSlackRows(cutoff: { messagesBefore: number; threadsIdleBefore: number }, halted: () => boolean): Promise<void> {
    const jobless = sql`${slackMessages.postedAt} < ${cutoff.messagesBefore} and (${slackMessages.jobId} is null or not exists (select 1 from ${jobs} where ${jobs.id} = ${slackMessages.jobId}))`;
    const idle = sql`${slackThreads.lastPostedAt} < ${cutoff.threadsIdleBefore}`;
    for (const remove of [
      () => this.db.run(sql`delete from ${slackMessages} where rowid in (select rowid from ${slackMessages} where ${jobless} limit ${this.batchSize})`),
      () => this.db.run(sql`delete from ${slackThreads} where rowid in (select rowid from ${slackThreads} where ${idle} limit ${this.batchSize})`),
    ]) {
      while (!halted()) {
        if ((await remove()).rowsAffected < this.batchSize) {
          break;
        }
        await this.pause();
      }
    }
  }

  /** The transcripts of jobs that finished before the cut-off and no hold keeps. The job stays, with its `sources` events, and says when its transcript went. */
  private async removeTranscripts(cutoff: number, halted: () => boolean, free: SQL | undefined): Promise<number> {
    let removed = 0;
    while (!halted()) {
      const batch = await this.db.select({ id: jobs.id }).from(jobs).where(and(finishedBefore(cutoff), hasTranscript, free)).limit(JOBS_PER_BATCH);
      if (batch.length === 0) {
        break;
      }
      for (const { id } of batch) {
        // Marked before the rows go: a run stopped between the two leaves a job that is picked up again, never an unexplained empty transcript.
        // The output of a failed holdout suite goes with the transcript: it is as much a record of the run.
        await this.db.update(jobs).set({ transcriptRemovedAt: this.now(), holdoutOutput: null }).where(eq(jobs.id, id));
        if (!(await this.removeEvents(id, halted, true))) {
          return removed;
        }
        removed += 1;
      }
      await this.pause();
    }
    return removed;
  }

  /** Deliveries received before the cut-off, oldest first, so a run that is stopped has removed the oldest and left the rest. */
  private async removeWebhookDeliveries(cutoff: number, halted: () => boolean): Promise<number> {
    let removed = 0;
    while (!halted()) {
      const result = await this.db.run(
        sql`delete from ${webhookDeliveries} where ${webhookDeliveries.id} in (select ${webhookDeliveries.id} from ${webhookDeliveries} where ${webhookDeliveries.receivedAt} < ${cutoff} order by ${webhookDeliveries.id} limit ${this.batchSize})`,
      );
      removed += result.rowsAffected;
      if (result.rowsAffected < this.batchSize) {
        break;
      }
      await this.pause();
    }
    return removed;
  }

  /**
   * The audit entries the policy removes: every entry before the first one that is young
   * enough to keep. Entries are only ever taken from the old end, in order, so the log
   * that remains has no gaps; an old entry that sits after a newer one waits for it.
   * While an export folder is set, entries that have not been exported yet wait too, and
   * are counted in `heldBack`.
   */
  private async oldAuditEntries(cutoff: number): Promise<{ old: { entries: number; from: number; to: number; firstId: number; lastId: number } | null; heldBack: number }> {
    const [kept] = await this.db.select({ id: sql<number | null>`min(${auditLog.id})` }).from(auditLog).where(gte(auditLog.at, cutoff));
    const firstKept = kept?.id ?? null;
    const pastPeriod = firstKept === null ? undefined : lt(auditLog.id, firstKept);
    const [newest] = await this.db.select({ id: sql<number | null>`max(${auditLog.id})`, entries: count }).from(auditLog).where(pastPeriod);
    const through = newest?.id === null || newest?.id === undefined ? null : removableThrough(newest.id, await this.auditStore.retentionBound());
    if (through === null) {
      // Nothing is past its period, or nothing that is has been exported yet.
      return { old: null, heldBack: Number(newest?.entries ?? 0) };
    }
    const [old] = await this.db
      .select({ entries: count, from: sql<number | null>`min(${auditLog.at})`, to: sql<number | null>`max(${auditLog.at})`, firstId: sql<number | null>`min(${auditLog.id})`, lastId: sql<number | null>`max(${auditLog.id})` })
      .from(auditLog)
      .where(lte(auditLog.id, through));
    const heldBack = Number(newest!.entries) - Number(old?.entries ?? 0);
    if (!old || old.from === null || old.to === null || old.firstId === null || old.lastId === null) {
      return { old: null, heldBack };
    }
    return { old: { entries: Number(old.entries), from: old.from, to: old.to, firstId: old.firstId, lastId: old.lastId }, heldBack };
  }

  private async removeAuditEntries(cutoff: number, actor: string): Promise<number> {
    const { old } = await this.oldAuditEntries(cutoff);
    if (!old) {
      return 0;
    }
    const [last] = await this.db.select({ hash: auditLog.hash }).from(auditLog).where(eq(auditLog.id, old.lastId));
    // Recorded before the first entry goes, so entries are never removed without a record of it.
    // The new entry is newer than everything it describes, so this run cannot remove it.
    // `lastHash` is the previous hash the first entry left behind carries: it anchors the start of the
    // hash chain that remains. If this run is stopped before it has removed everything, the record
    // says more than was done; the next run writes its own for the rest, and a check of the chain
    // accepts a log that starts anywhere inside the range a record names.
    await this.audit.record({
      actor,
      action: AUDIT_REMOVED_ACTION,
      detail: { entries: old.entries, from: new Date(old.from).toISOString(), to: new Date(old.to).toISOString(), firstId: old.firstId, lastId: old.lastId, lastHash: last?.hash ?? null },
    });
    // Once recorded, the removal runs to its end even if the run is being stopped, so the record stays true.
    // Oldest first, so that what is left is always the log from some entry on, whenever the removal stops.
    let removed = 0;
    for (;;) {
      const result = await this.db.run(sql`delete from ${auditLog} where ${auditLog.id} in (select ${auditLog.id} from ${auditLog} where ${auditLog.id} <= ${old.lastId} order by ${auditLog.id} limit ${this.batchSize})`);
      removed += result.rowsAffected;
      if (result.rowsAffected < this.batchSize) {
        return removed;
      }
      await this.pause();
    }
  }

  /**
   * Folders under `workspaces/`, `homes/`, `references/` and `plugins/` whose job finished a while
   * ago: left by a clean-up that failed, or by a crash. A job's four folders have one name.
   */
  private async leftoverWorkspaces(): Promise<string[]> {
    if (!this.options.workDir) {
      return [];
    }
    const listed = async (dir: string) => {
      try {
        return (await fs.readdir(dir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
      } catch {
        // No job has run yet, so the folder does not exist.
        return [];
      }
    };
    const workDir = this.options.workDir;
    const folders = [...new Set((await Promise.all([jobWorkspacesDir, jobHomesDir, jobReferencesDir, jobPluginsDir].map((dir) => listed(dir(workDir))))).flat())];
    const known: { id: string; status: string; finishedAt: number | null }[] = [];
    for (let start = 0; start < folders.length; start += IDS_PER_QUERY) {
      known.push(
        ...(await this.db
          .select({ id: jobs.id, status: jobs.status, finishedAt: jobs.finishedAt })
          .from(jobs)
          .where(inArray(jobs.id, folders.slice(start, start + IDS_PER_QUERY)))),
      );
    }
    return orphanedWorkspaces(folders, known, this.now());
  }

  private async removeWorkspaces(): Promise<number> {
    let removed = 0;
    for (const folder of await this.leftoverWorkspaces()) {
      try {
        // The folder's entry in its clone's list of worktrees is pruned by git the next time a job uses that clone.
        await fs.rm(path.join(jobWorkspacesDir(this.options.workDir!), folder), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
        for (const dir of [jobHomesDir, jobReferencesDir, jobPluginsDir]) {
          await fs.rm(path.join(dir(this.options.workDir!), folder), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
        }
        removed += 1;
      } catch (error) {
        this.options.logger?.warn({ err: error, workspace: folder }, 'could not remove a leftover workspace');
      }
    }
    return removed;
  }
}
