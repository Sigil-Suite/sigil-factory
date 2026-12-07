// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ReferenceRunView, ValidatedVersions } from '@sigil-factory/shared';
import { asc, desc, eq, notExists } from 'drizzle-orm';
import type { DbExecutor } from '../db/client.js';
import { referenceRunItems, referenceRuns, type ReferenceRunItemRow, type ReferenceRunRow } from '../db/schema.js';
import { readReport, validatedVersionsOf, type ReferenceReport } from './report.js';

/**
 * The runs of the reference suite the factory keeps (`reference_runs`): each run once its
 * report is written, and, read back, the last run and the last run that passed, whose
 * versions are the validated versions. Also the work items each run created
 * (`reference_run_items`), which is how the factory knows a job is the suite's.
 */
export class ReferenceRuns {
  constructor(private readonly db: DbExecutor) {}

  async record(report: ReferenceReport, reportSha256: string): Promise<void> {
    await this.db.insert(referenceRuns).values({
      id: report.runId,
      startedAt: report.startedAt,
      finishedAt: report.finishedAt,
      ranBy: report.ranBy,
      project: report.project,
      repo: report.repo,
      passed: report.passed,
      reportSha256,
      versions: validatedVersionsOf(report) as unknown as Record<string, unknown>,
      report: report as unknown as Record<string, unknown>,
    });
  }

  /**
   * Records that the run created a work item, before the suite adds the tag that starts its
   * first job: every job the factory creates for it from then on carries the run's ID.
   */
  async addItem(item: { runId: string; project: string; repo: string; workItemId: number; at: number }): Promise<void> {
    await this.db.insert(referenceRunItems).values({ runId: item.runId, project: item.project, repo: item.repo, workItemId: item.workItemId, createdAt: item.at });
  }

  /** Every run recorded, newest first. */
  async list(): Promise<ReferenceRunRow[]> {
    return this.db.select().from(referenceRuns).orderBy(desc(referenceRuns.finishedAt), desc(referenceRuns.id));
  }

  async get(id: string): Promise<ReferenceRunRow | null> {
    const [row] = await this.db.select().from(referenceRuns).where(eq(referenceRuns.id, id));
    return row ?? null;
  }

  /** The work items of runs with no report recorded: runs still going, or stopped before they wrote one. Oldest first. */
  async unrecordedItems(): Promise<ReferenceRunItemRow[]> {
    return this.db
      .select()
      .from(referenceRunItems)
      .where(notExists(this.db.select({ id: referenceRuns.id }).from(referenceRuns).where(eq(referenceRuns.id, referenceRunItems.runId))))
      .orderBy(asc(referenceRunItems.createdAt));
  }

  /** The last run, passed or not. */
  async last(): Promise<StoredRun | null> {
    const [row] = await this.db.select().from(referenceRuns).orderBy(desc(referenceRuns.finishedAt), desc(referenceRuns.id)).limit(1);
    return row ? storedRun(row) : null;
  }

  /** The last run in which every case passed: the validated versions. */
  async lastPassed(): Promise<StoredRun | null> {
    const [row] = await this.db.select().from(referenceRuns).where(eq(referenceRuns.passed, true)).orderBy(desc(referenceRuns.finishedAt), desc(referenceRuns.id)).limit(1);
    return row ? storedRun(row) : null;
  }
}

export interface StoredRun {
  view: ReferenceRunView;
  versions: ValidatedVersions;
  /** The report, when it is one this factory can read. */
  report: ReferenceReport | null;
}

function storedRun(row: ReferenceRunRow): StoredRun {
  return {
    view: { id: row.id, finishedAt: row.finishedAt, ranBy: row.ranBy, project: row.project, repo: row.repo, passed: row.passed, reportSha256: row.reportSha256 },
    versions: row.versions as unknown as ValidatedVersions,
    report: readReport(row.report),
  };
}
