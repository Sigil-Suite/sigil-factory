// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { JobStatus, Stage } from '@sigil-factory/shared';
import { isCatchUpJob } from '../orchestrator/feature-catch-up.js';
import { TERMINAL_JOB_STATUSES } from '../orchestrator/job-statuses.js';
import { resultText, type PreviousRun } from '../stages/feedback.js';
import type { Db } from './client.js';
import type { JobSettings } from './job-settings.js';
import { jobEvents, jobs, jobTexts, referenceRunItems, type JobEventRow, type JobPlan, type JobRow, type JobWaitingFor } from './schema.js';

/** How many work items one query of `listForWorkItems` names, which keeps its condition well inside what SQLite accepts. */
const ITEMS_PER_QUERY = 100;

/** The SHA-256 of a text's UTF-8 bytes, in hex: what a stored text is known by. */
export const textSha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

export interface NewJob {
  /** The job's ID, when the caller recorded it somewhere before creating the job (a Feature run's story claims its step with it first); a new one otherwise. */
  id?: string;
  project: string;
  workItemId: number;
  workItemTitle?: string;
  /** The work item's type, such as User Story or Bug. */
  workItemType?: string;
  repo: string;
  stage: Stage;
  triggeredBy: string;
  triggerTag: string;
  triggeredAt: number;
  /** True for a job the factory queues by itself: a review after implement, or an address after a "Waiting for author" vote. */
  automatic?: boolean;
  promptVersion?: string;
  model?: string;
  /** The Feature run whose phase queues the job (`jobs.feature_run_id`); left out for a job outside a Feature run. */
  featureRunId?: string;
}

export interface JobResult {
  status: Extract<JobStatus, 'succeeded' | 'failed' | 'cancelled'>;
  error?: string;
  sessionId?: string;
  branch?: string;
  pullRequestId?: number;
  repoCommit?: string;
  promptVersion?: string;
  model?: string;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  numTurns?: number;
  /** What the job's own processes used, where they were measured (`host/job-meter.ts`). */
  peakMemoryMb?: number;
  cpuSeconds?: number;
  /** For a change that failed its repo's holdout suite: the suite's whole output, for operators and administrators only. */
  holdoutOutput?: string;
  /** For a plan job that wrote its plan into a work item of its own: which, as the job's record. */
  plan?: JobPlan;
}

export interface JobFilter {
  /** Jobs created in this range, in Unix milliseconds, inclusive. */
  createdFrom?: number;
  createdTo?: number;
  status?: JobStatus[];
  stage?: Stage;
  project?: string;
  /** Only jobs for the repo of this name. */
  repo?: string;
  /** A work item ID, or part of a work item title. */
  text?: string;
  /** Only jobs that finished at or after this time. */
  finishedSince?: number;
  /** False leaves out the reference suite's jobs; they are included when it is not given. */
  referenceSuite?: boolean;
  limit?: number;
  offset?: number;
}

export interface JobStatistics {
  totals: {
    jobs: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    costUsd: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  };
  byStage: { stage: string; jobs: number; succeeded: number; failed: number; costUsd: number; averageTurns: number }[];
  byProject: { project: string; jobs: number; costUsd: number }[];
  byModel: { model: string; jobs: number; costUsd: number }[];
}

type UsageField ='costUsd' | 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'numTurns';

/** Column updates that add one attempt's usage to a job's running totals. */
function addUsage(usage: Partial<Pick<JobResult, UsageField>>) {
  return {
    costUsd: sql`${jobs.costUsd} + ${usage.costUsd ?? 0}`,
    inputTokens: sql`${jobs.inputTokens} + ${usage.inputTokens ?? 0}`,
    outputTokens: sql`${jobs.outputTokens} + ${usage.outputTokens ?? 0}`,
    cacheReadTokens: sql`${jobs.cacheReadTokens} + ${usage.cacheReadTokens ?? 0}`,
    cacheWriteTokens: sql`${jobs.cacheWriteTokens} + ${usage.cacheWriteTokens ?? 0}`,
    numTurns: sql`${jobs.numTurns} + ${usage.numTurns ?? 0}`,
  };
}

/**
 * Column updates that end a job's wait, if it is in one (`startWaiting`): the wait is cleared,
 * and how long it lasted until `now` is added to what the job has waited in all. Part of every
 * statement that stops a job running, so that no job is left marked as waiting.
 */
function endWait(now: number) {
  return {
    waitedMs: sql`${jobs.waitedMs} + coalesce(max(0, ${now} - ${jobs.waitingSince}), 0)`,
    waitingSince: null,
    waitingFor: null,
  };
}

/**
 * All reads and writes of jobs and their events go through this class, so the rest
 * of the service never depends on the database engine.
 */
export class JobRepository {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Queues a job. A job of a work item the reference suite created belongs to the suite's
   * run, which is read from `reference_run_items` in the same statement: every way a job is
   * created comes here, so none can miss it.
   */
  async create(input: NewJob): Promise<JobRow> {
    const referenceRunId = sql<string | null>`(select ${referenceRunItems.runId} from ${referenceRunItems} where ${referenceRunItems.project} = ${input.project} and ${referenceRunItems.workItemId} = ${input.workItemId} order by ${referenceRunItems.createdAt} desc limit 1)`;
    const [job] = await this.db
      .insert(jobs)
      .values({ ...input, id: input.id ?? randomUUID(), status: 'queued', createdAt: this.now(), referenceRunId })
      .returning();
    return job!;
  }

  async get(id: string): Promise<JobRow | undefined> {
    const [job] = await this.db.select().from(jobs).where(eq(jobs.id, id));
    return job;
  }

  async list(options: { status?: JobStatus[]; limit?: number } = {}): Promise<JobRow[]> {
    const where = options.status?.length ? inArray(jobs.status, options.status) : undefined;
    return this.db
      .select()
      .from(jobs)
      .where(where)
      .orderBy(desc(jobs.createdAt), desc(sql`rowid`))
      .limit(options.limit ?? 100);
  }

  /** Jobs matching the filters, newest first, with the number that match before paging. */
  async search(filter: JobFilter = {}): Promise<{ jobs: JobRow[]; total: number }> {
    const conditions = [
      filter.status?.length ? inArray(jobs.status, filter.status) : undefined,
      filter.stage ? eq(jobs.stage, filter.stage) : undefined,
      filter.project ? eq(jobs.project, filter.project) : undefined,
      filter.repo ? eq(jobs.repo, filter.repo) : undefined,
      filter.finishedSince !== undefined ? sql`${jobs.finishedAt} >= ${filter.finishedSince}` : undefined,
      filter.createdFrom !== undefined ? sql`${jobs.createdAt} >= ${filter.createdFrom}` : undefined,
      filter.createdTo !== undefined ? sql`${jobs.createdAt} <= ${filter.createdTo}` : undefined,
      filter.referenceSuite === false ? isNull(jobs.referenceRunId) : undefined,
    ];
    const text = filter.text?.trim();
    if (text) {
      const id = Number(text.replace(/^#/, ''));
      const like = `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
      conditions.push(
        Number.isInteger(id) && id > 0
          ? sql`(${jobs.workItemId} = ${id} or ${jobs.workItemTitle} like ${like} escape '\\')`
          : sql`${jobs.workItemTitle} like ${like} escape '\\'`,
      );
    }
    const where = and(...conditions.filter((condition) => condition !== undefined));
    const [rows, [count]] = await Promise.all([
      this.db
        .select()
        .from(jobs)
        .where(where)
        .orderBy(desc(jobs.createdAt), desc(sql`rowid`))
        .limit(Math.min(Math.max(filter.limit ?? 50, 1), 200))
        .offset(Math.max(filter.offset ?? 0, 0)),
      this.db.select({ total: sql<number>`count(*)` }).from(jobs).where(where),
    ]);
    return { jobs: rows, total: count?.total ?? 0 };
  }

  /** Jobs that are running or waiting, in the order the worker will take them. */
  async queue(): Promise<JobRow[]> {
    return this.db
      .select()
      .from(jobs)
      .where(inArray(jobs.status, ['queued', 'running']))
      .orderBy(desc(sql`${jobs.status} = 'running'`), asc(jobs.createdAt), asc(sql`rowid`));
  }

  /**
   * Totals and breakdowns of real work's jobs that finished at or after `since`: the reference suite's jobs are
   * counted apart, by `referenceSuiteSince`. Nothing here is per day: a day is the factory's time zone's, which
   * SQLite does not know, so the jobs are put in their days from `finishedSince`.
   */
  async statistics(since: number): Promise<JobStatistics> {
    const finished = sql`${jobs.finishedAt} >= ${since} and ${jobs.referenceRunId} is null`;
    const count = sql<number>`count(*)`;
    const cost = sql<number>`coalesce(sum(${jobs.costUsd}), 0)`;
    const where = (status: string) => sql<number>`coalesce(sum(${jobs.status} = ${status}), 0)`;
    const [[totals], byStage, byProject, byModel] = await Promise.all([
      this.db
        .select({
          jobs: count,
          succeeded: where('succeeded'),
          failed: where('failed'),
          cancelled: where('cancelled'),
          costUsd: cost,
          inputTokens: sql<number>`coalesce(sum(${jobs.inputTokens}), 0)`,
          outputTokens: sql<number>`coalesce(sum(${jobs.outputTokens}), 0)`,
          cacheReadTokens: sql<number>`coalesce(sum(${jobs.cacheReadTokens}), 0)`,
          cacheWriteTokens: sql<number>`coalesce(sum(${jobs.cacheWriteTokens}), 0)`,
        })
        .from(jobs)
        .where(finished),
      this.db
        .select({
          stage: jobs.stage,
          jobs: count,
          succeeded: where('succeeded'),
          failed: where('failed'),
          costUsd: cost,
          averageTurns: sql<number>`coalesce(avg(${jobs.numTurns}), 0)`,
        })
        .from(jobs)
        .where(finished)
        .groupBy(jobs.stage),
      this.db.select({ project: jobs.project, jobs: count, costUsd: cost }).from(jobs).where(finished).groupBy(jobs.project),
      this.db
        .select({ model: sql<string>`coalesce(${jobs.model}, 'unknown')`, jobs: count, costUsd: cost })
        .from(jobs)
        .where(finished)
        .groupBy(jobs.model),
    ]);
    return { totals: totals!, byStage, byProject, byModel };
  }

  /**
   * The jobs that finished at or after `since`, the reference suite's among them, with only what the quality
   * figures and the days of Analytics need.
   */
  async finishedSince(since: number): Promise<{ project: string; workItemId: number; stage: string; status: string; costUsd: number; pullRequestId: number | null; finishedAt: number | null; referenceRunId: string | null }[]> {
    return this.db
      .select({ project: jobs.project, workItemId: jobs.workItemId, stage: jobs.stage, status: jobs.status, costUsd: jobs.costUsd, pullRequestId: jobs.pullRequestId, finishedAt: jobs.finishedAt, referenceRunId: jobs.referenceRunId })
      .from(jobs)
      .where(sql`${jobs.finishedAt} >= ${since}`);
  }

  /**
   * What the jobs that finished at or after `since` were measured to use, with how long each held
   * a place among the jobs running at once: how long it ran, less the time it waited without one
   * (`waited_ms`), so that a review's wait for its pipeline run does not thin out its CPU use.
   * Only jobs that have figures.
   */
  async usageFiguresSince(since: number): Promise<{ peakMemoryMb: number; cpuSeconds: number; durationMs: number }[]> {
    const rows = await this.db
      .select({ peakMemoryMb: jobs.peakMemoryMb, cpuSeconds: jobs.cpuSeconds, durationMs: jobs.durationMs, waitedMs: jobs.waitedMs })
      .from(jobs)
      .where(and(sql`${jobs.finishedAt} >= ${since}`, isNotNull(jobs.peakMemoryMb), isNotNull(jobs.cpuSeconds), isNotNull(jobs.durationMs)));
    return rows.map((row) => ({ peakMemoryMb: row.peakMemoryMb!, cpuSeconds: row.cpuSeconds!, durationMs: Math.max(0, row.durationMs! - row.waitedMs) }));
  }

  /** How many of the reference suite's jobs finished at or after `since`, and what they cost: what `statistics` leaves out. */
  async referenceSuiteSince(since: number): Promise<{ jobs: number; costUsd: number }> {
    const [row] = await this.db
      .select({ jobs: sql<number>`count(*)`, costUsd: sql<number>`coalesce(sum(${jobs.costUsd}), 0)` })
      .from(jobs)
      .where(and(sql`${jobs.finishedAt} >= ${since}`, isNotNull(jobs.referenceRunId)));
    return { jobs: Number(row?.jobs ?? 0), costUsd: Number(row?.costUsd ?? 0) };
  }

  /** Every job of the given runs of the reference suite, oldest first. */
  async forReferenceRuns(runIds: string[]): Promise<JobRow[]> {
    const found: JobRow[] = [];
    for (let start = 0; start < runIds.length; start += ITEMS_PER_QUERY) {
      found.push(...(await this.db.select().from(jobs).where(inArray(jobs.referenceRunId, runIds.slice(start, start + ITEMS_PER_QUERY))).orderBy(asc(jobs.createdAt), asc(sql`rowid`))));
    }
    return found;
  }

  /**
   * The work items that have jobs, most recently active first, each with how many jobs it
   * has had and what they cost.
   */
  async workItems(limit = 100): Promise<{ project: string; workItemId: number; jobs: number; costUsd: number; lastActivityAt: number }[]> {
    const rows = await this.db
      .select({
        project: jobs.project,
        workItemId: jobs.workItemId,
        jobs: sql<number>`count(*)`,
        costUsd: sql<number>`coalesce(sum(${jobs.costUsd}), 0)`,
        lastActivityAt: sql<number>`max(coalesce(${jobs.finishedAt}, ${jobs.startedAt}, ${jobs.createdAt}))`,
      })
      .from(jobs)
      .groupBy(jobs.project, jobs.workItemId)
      .orderBy(desc(sql`max(coalesce(${jobs.finishedAt}, ${jobs.startedAt}, ${jobs.createdAt}))`))
      .limit(Math.min(Math.max(limit, 1), 500));
    return rows.map((row) => ({ ...row, jobs: Number(row.jobs), costUsd: Number(row.costUsd), lastActivityAt: Number(row.lastActivityAt) }));
  }

  /** How many work items have jobs, however many `workItems` returns. */
  async countWorkItems(): Promise<number> {
    const items = this.db.select({ workItemId: jobs.workItemId }).from(jobs).groupBy(jobs.project, jobs.workItemId).as('items');
    const [row] = await this.db.select({ total: sql<number>`count(*)` }).from(items);
    return Number(row?.total ?? 0);
  }

  /** Every job for a work item, oldest first. */
  async listForWorkItem(project: string, workItemId: number): Promise<JobRow[]> {
    return this.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.project, project), eq(jobs.workItemId, workItemId)))
      .orderBy(asc(jobs.createdAt), asc(sql`rowid`));
  }

  /**
   * Every job of each of the given work items, each item's oldest first as `listForWorkItem`
   * gives them, in one query for every hundred items instead of one for each.
   */
  async listForWorkItems(items: { project: string; workItemId: number }[]): Promise<JobRow[]> {
    const found: JobRow[] = [];
    for (let start = 0; start < items.length; start += ITEMS_PER_QUERY) {
      const wanted = items.slice(start, start + ITEMS_PER_QUERY).map((item) => and(eq(jobs.project, item.project), eq(jobs.workItemId, item.workItemId)));
      found.push(...(await this.db.select().from(jobs).where(or(...wanted)).orderBy(asc(jobs.createdAt), asc(sql`rowid`))));
    }
    return found;
  }

  /**
   * How many fix jobs have finished for the work item since its most recent implement
   * job, not counting `exceptJobId`. Implementing again starts the count afresh. A Feature
   * run's catch-ups of its Feature branch (`isCatchUpJob`) fix no pull request, and do not count.
   */
  async countFixAttempts(project: string, workItemId: number, exceptJobId: string): Promise<number> {
    const history = await this.listForWorkItem(project, workItemId);
    const lastImplement = history.findLastIndex((job) => job.stage === 'implement');
    return history
      .slice(lastImplement + 1)
      .filter((job) => job.stage === 'fix' && job.id !== exceptJobId && TERMINAL_JOB_STATUSES.includes(job.status as JobStatus) && !isCatchUpJob(job)).length;
  }

  /**
   * The pull request of the most recent job for the work item that opened or updated one,
   * or null when no job on record did. It may have been completed or abandoned since: the
   * factory does not follow a pull request after its job.
   */
  async lastPullRequest(project: string, workItemId: number): Promise<number | null> {
    const history = await this.listForWorkItem(project, workItemId);
    return history.findLast((job) => job.pullRequestId !== null)?.pullRequestId ?? null;
  }

  /**
   * The last time the job's stage succeeded for its work item before this job, with what
   * the agent wrote then. The result is null when the transcript has been removed; the
   * answer is null when no such job is on record, which the retention policy may be why.
   */
  async previousRun(job: Pick<JobRow, 'id' | 'project' | 'workItemId' | 'stage'>): Promise<PreviousRun | null> {
    const [previous] = await this.db
      .select({ id: jobs.id, finishedAt: jobs.finishedAt })
      .from(jobs)
      .where(and(eq(jobs.project, job.project), eq(jobs.workItemId, job.workItemId), eq(jobs.stage, job.stage), eq(jobs.status, 'succeeded'), ne(jobs.id, job.id), isNotNull(jobs.finishedAt)))
      .orderBy(desc(jobs.finishedAt), desc(sql`rowid`))
      .limit(1);
    if (!previous) {
      return null;
    }
    const [result] = await this.db
      .select({ payload: jobEvents.payload })
      .from(jobEvents)
      .where(and(eq(jobEvents.jobId, previous.id), eq(jobEvents.type, 'result')))
      .orderBy(desc(jobEvents.seq))
      .limit(1);
    return { jobId: previous.id, finishedAt: previous.finishedAt!, result: result ? resultText(result.payload) : null };
  }

  /** Records on a running job that it is a rerun with feedback: of how many comments, and of which earlier job. */
  async markRerun(id: string, rerun: { feedbackComments: number; previousJobId: string | null }): Promise<void> {
    await this.db.update(jobs).set(rerun).where(eq(jobs.id, id));
  }

  /** Every job a Feature run's phases queued, oldest first. */
  async forFeatureRun(runId: string): Promise<JobRow[]> {
    return this.db.select().from(jobs).where(eq(jobs.featureRunId, runId)).orderBy(asc(jobs.createdAt), sql`rowid asc`);
  }

  /** Records that a job's Feature run has dealt with how the job ended (`feature_run_reported_at`). */
  async markReportedToFeatureRun(jobId: string): Promise<void> {
    await this.db.update(jobs).set({ featureRunReportedAt: this.now() }).where(eq(jobs.id, jobId));
  }

  /** True while a job a Feature run's phases queued is queued or running: the run's phase is not over. */
  async hasActiveFeatureRunJob(runId: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.featureRunId, runId), inArray(jobs.status, ['queued', 'running'])))
      .limit(1);
    return rows.length > 0;
  }

  async countByStatus(status: JobStatus): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(jobs)
      .where(eq(jobs.status, status));
    return row?.count ?? 0;
  }

  /** How many running jobs are waiting and take no place (`startWaiting`): a review waiting for its pull request's pipeline run. */
  async countWaiting(): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(jobs)
      .where(and(eq(jobs.status, 'running'), isNotNull(jobs.waitingSince)));
    return row?.count ?? 0;
  }

  /** True if a queued or running job already exists for the work item. */
  async hasActiveJob(project: string, workItemId: number): Promise<boolean> {
    const rows = await this.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.project, project), eq(jobs.workItemId, workItemId), inArray(jobs.status, ['queued', 'running'])))
      .limit(1);
    return rows.length > 0;
  }

  /**
   * Takes the oldest queued job and marks it running in a single statement, so two
   * workers can never start the same job. Returns undefined when the queue is empty.
   */
  async claimNext(eligible?: (job: JobRow) => boolean | Promise<boolean>): Promise<JobRow | undefined> {
    const now = this.now();
    if (eligible) {
      // Oldest first, passing over jobs that may not start yet (their level's daily cap is reached, say).
      const ready = await this.db
        .select()
        .from(jobs)
        .where(sql`${jobs.status} = 'queued' and (${jobs.notBefore} is null or ${jobs.notBefore} <= ${now})`)
        .orderBy(asc(jobs.createdAt), sql`rowid asc`)
        .limit(100);
      for (const candidate of ready) {
        if (!(await eligible(candidate))) {
          continue;
        }
        const [claimed] = await this.db
          .update(jobs)
          .set({ status: 'running', startedAt: now })
          .where(and(eq(jobs.id, candidate.id), eq(jobs.status, 'queued')))
          .returning();
        if (claimed) {
          return claimed;
        }
      }
      return undefined;
    }
    const [job] = await this.db
      .update(jobs)
      .set({ status: 'running', startedAt: now })
      .where(
        and(
          eq(jobs.status, 'queued'),
          eq(
            jobs.id,
            // A job postponed after a usage limit waits until its time has come.
            sql`(select id from jobs where status = 'queued' and (not_before is null or not_before <= ${now}) order by created_at asc, rowid asc limit 1)`,
          ),
        ),
      )
      .returning();
    return job;
  }

  /**
   * Puts a running job back in the queue to run again no earlier than `notBefore`, and
   * counts the attempt. What the attempt used is added to the job's totals.
   */
  async postpone(id: string, notBefore: number, usage: Partial<Pick<JobResult, UsageField>> = {}): Promise<JobRow | undefined> {
    const [job] = await this.db
      .update(jobs)
      .set({
        status: 'queued',
        startedAt: null,
        notBefore,
        attempts: sql`${jobs.attempts} + 1`,
        ...addUsage(usage),
        ...endWait(this.now()),
      })
      .where(and(eq(jobs.id, id), eq(jobs.status, 'running')))
      .returning();
    return job;
  }

  /**
   * The estimated cost of everything that finished at or after `since`, in US dollars: what the daily cost cap is
   * held to. The reference suite's jobs count here like any other, because they cost real money.
   */
  async costSince(since: number, scope?: { project: string; repo?: string | null } | null): Promise<number> {
    const [row] = await this.db
      .select({ total: sql<number>`coalesce(sum(${jobs.costUsd}), 0)` })
      .from(jobs)
      .where(
        and(
          sql`${jobs.finishedAt} >= ${since}`,
          scope ? eq(jobs.project, scope.project) : undefined,
          scope?.repo ? eq(jobs.repo, scope.repo) : undefined,
        ),
      );
    return row?.total ?? 0;
  }

  /** Records the outcome of a job. A job that already finished is left unchanged. */
  async finish(id: string, result: JobResult): Promise<JobRow> {
    const job = await this.require(id);
    if (TERMINAL_JOB_STATUSES.includes(job.status as JobStatus)) {
      return job;
    }
    const finishedAt = this.now();
    const { costUsd, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, numTurns, ...rest } = result;
    const [updated] = await this.db
      .update(jobs)
      .set({
        ...rest,
        // Added to what earlier, postponed attempts of the same job already used.
        ...addUsage({ costUsd, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, numTurns }),
        finishedAt,
        durationMs: job.startedAt ? finishedAt - job.startedAt : null,
        // A job that ends while it waits, cancelled or stopped, is waiting no more.
        ...endWait(finishedAt),
      })
      .where(and(eq(jobs.id, id), inArray(jobs.status, ['queued', 'running'])))
      .returning();
    return updated ?? (await this.require(id));
  }

  /**
   * Counts an interruption of a job still marked as running: the process that ran it
   * stopped without cancelling it. Returns the job with its new count, or undefined when
   * it is not running. Used at start-up, before the worker takes any job.
   */
  async countInterruption(id: string): Promise<JobRow | undefined> {
    const [job] = await this.db
      .update(jobs)
      .set({ interruptions: sql`${jobs.interruptions} + 1` })
      .where(and(eq(jobs.id, id), eq(jobs.status, 'running')))
      .returning();
    return job;
  }

  /** Puts a running job back in the queue to start again from the beginning, as an interrupted one is. */
  async requeue(id: string): Promise<JobRow | undefined> {
    const [job] = await this.db
      .update(jobs)
      .set({ status: 'queued', startedAt: null, ...endWait(this.now()) })
      .where(and(eq(jobs.id, id), eq(jobs.status, 'running')))
      .returning();
    return job;
  }

  /**
   * Records that a running job waits for something outside the factory, and for what: from now it
   * takes no place among the jobs running at once (`Worker`), and its page says what it waits for.
   * A job already waiting keeps the time it started at, and is given what it waits for now (the
   * run it waited to appear, once it has). Nothing is written for a job that is not running.
   */
  async startWaiting(id: string, waitingFor: JobWaitingFor): Promise<void> {
    await this.db
      .update(jobs)
      .set({ waitingSince: sql`coalesce(${jobs.waitingSince}, ${this.now()})`, waitingFor })
      .where(and(eq(jobs.id, id), eq(jobs.status, 'running')));
  }

  /** Records that a job's wait is over (`startWaiting`), however it ended, and adds how long it lasted to what the job has waited in all. */
  async stopWaiting(id: string): Promise<void> {
    await this.db.update(jobs).set(endWait(this.now())).where(and(eq(jobs.id, id), isNotNull(jobs.waitingSince)));
  }

  /**
   * The latest job of each of the given work items, newest by creation, with whether any
   * of its jobs is still queued or running. An item with no job on record is left out. The
   * stuck-tag repair reads it for the items that carry a running tag.
   */
  async latestForWorkItems(items: { project: string; workItemId: number }[]): Promise<Map<string, { latest: JobRow; active: boolean }>> {
    const found = new Map<string, { latest: JobRow; active: boolean }>();
    for (const job of await this.listForWorkItems(items)) {
      const key = `${job.project}#${job.workItemId}`;
      const active = (found.get(key)?.active ?? false) || job.status === 'queued' || job.status === 'running';
      // `listForWorkItems` gives each item's jobs oldest first, so the last one seen is the latest.
      found.set(key, { latest: job, active });
    }
    return found;
  }

  /**
   * Stores what a job's agent is told, as the run starts: the instructions added to its
   * system prompt and its task message, each text once by its SHA-256 however many jobs are
   * given it, and the job's reference to each. A run started again (after a usage limit, or
   * an interruption) replaces the job's references with what that run was told.
   */
  async recordInstructions(jobId: string, told: { instructions?: string | null; task: string }): Promise<{ instructionsSha256: string | null; taskSha256: string }> {
    const now = this.now();
    const store = async (text: string) => {
      const sha256 = textSha256(text);
      await this.db.insert(jobTexts).values({ sha256, text, createdAt: now, lastUsedAt: now }).onConflictDoUpdate({ target: jobTexts.sha256, set: { lastUsedAt: now } });
      return sha256;
    };
    const instructionsSha256 = told.instructions ? await store(told.instructions) : null;
    const taskSha256 = await store(told.task);
    await this.db.update(jobs).set({ instructionsSha256, taskSha256 }).where(eq(jobs.id, jobId));
    return { instructionsSha256, taskSha256 };
  }

  /** The stored texts of the given hashes; a hash with no text (or none at all) is left out. */
  async texts(hashes: (string | null)[]): Promise<Map<string, string>> {
    const wanted = [...new Set(hashes.filter((hash): hash is string => hash !== null))];
    const found = new Map<string, string>();
    for (let start = 0; start < wanted.length; start += ITEMS_PER_QUERY) {
      const rows = await this.db.select({ sha256: jobTexts.sha256, text: jobTexts.text }).from(jobTexts).where(inArray(jobTexts.sha256, wanted.slice(start, start + ITEMS_PER_QUERY)));
      for (const row of rows) {
        found.set(row.sha256, row.text);
      }
    }
    return found;
  }

  /** Stores the settings a job runs with, as the worker read them when it started the job. */
  async recordSettings(jobId: string, settings: JobSettings): Promise<void> {
    await this.db.update(jobs).set({ settings: settings as unknown as Record<string, unknown> }).where(eq(jobs.id, jobId));
  }

  /** Stores the comment the factory posted on the work item as the job's result. */
  async recordResultComment(jobId: string, comment: string): Promise<void> {
    await this.db.update(jobs).set({ resultComment: comment }).where(eq(jobs.id, jobId));
  }

  /** Stores the plan's work item an implement job builds from, as its record. */
  async recordPlan(jobId: string, plan: JobPlan): Promise<void> {
    await this.db.update(jobs).set({ plan }).where(eq(jobs.id, jobId));
  }

  /** Appends a transcript event, numbering it after the job's last event in the same statement. */
  async appendEvent(jobId: string, type: string, payload: unknown): Promise<JobEventRow> {
    const [event] = await this.db
      .insert(jobEvents)
      .values({
        jobId,
        seq: sql`(select coalesce(max(seq), 0) + 1 from job_events where job_id = ${jobId})`,
        type,
        payload,
        createdAt: this.now(),
      })
      .returning();
    return event!;
  }

  async listEvents(jobId: string, afterSeq = 0): Promise<JobEventRow[]> {
    return this.db
      .select()
      .from(jobEvents)
      .where(and(eq(jobEvents.jobId, jobId), gt(jobEvents.seq, afterSeq)))
      .orderBy(asc(jobEvents.seq));
  }

  private async require(id: string): Promise<JobRow> {
    const job = await this.get(id);
    if (!job) {
      throw new Error(`Job ${id} not found`);
    }
    return job;
  }
}
