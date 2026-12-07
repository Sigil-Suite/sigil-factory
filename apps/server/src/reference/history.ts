// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STOPPED_RUN_MINUTES, type ReferenceCaseView, type ReferenceRunDetailView, type ReferenceRunsView, type ReferenceRunSummary, type RunningReferenceRunView, type ValidatedVersions } from '@sigil-factory/shared';
import { jobView, pullRequestUrl } from '../api/views.js';
import type { JobRow, ReferenceRunItemRow, ReferenceRunRow } from '../db/schema.js';
import { validatedRunId } from '../retention/policy.js';
import { readReport, type ReferenceReport } from './report.js';

/**
 * The Validation screen's views of the reference suite's runs, built from the stored rows by
 * functions with no I/O: the list of every run, the runs still going, and one run with its
 * cases, their checks and their jobs. The route reads the rows and hashes the report.
 */

/** A run as the list shows it. `validatedId` is the run that holds the validated versions. */
export function runSummary(row: ReferenceRunRow, validatedId: string | null): ReferenceRunSummary {
  const report = readReport(row.report);
  return {
    id: row.id,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    ranBy: row.ranBy,
    project: row.project,
    repo: row.repo,
    passed: row.passed,
    reportSha256: row.reportSha256,
    validated: row.id === validatedId,
    versions: row.versions as unknown as ValidatedVersions,
    totals: report ? { cases: report.totals.cases, checks: report.totals.checks, costUsd: report.totals.costUsd } : null,
  };
}

/**
 * The runs with no report: those with work items in `reference_run_items` and no run recorded,
 * newest first, each with its jobs so far. `items` are the work items of runs with no report;
 * `jobs` are those runs' jobs. A run is `stopped` when none of its jobs is queued or running and
 * nothing has happened in it for `STOPPED_RUN_MINUTES` before `now`: no work item made, and no
 * job made or ended. A run between two steps is quiet for a few minutes at most.
 */
export function runningRuns(items: readonly ReferenceRunItemRow[], jobs: readonly JobRow[], now: number): RunningReferenceRunView[] {
  // Each run with when something last happened in it and whether a job of it is going.
  const runs = new Map<string, { view: RunningReferenceRunView; lastActive: number; busy: boolean }>();
  for (const item of items) {
    const run = runs.get(item.runId);
    if (run) {
      run.view.startedAt = Math.min(run.view.startedAt, item.createdAt);
      run.view.workItems += 1;
      run.lastActive = Math.max(run.lastActive, item.createdAt);
    } else {
      runs.set(item.runId, { view: { id: item.runId, project: item.project, repo: item.repo, startedAt: item.createdAt, workItems: 1, jobs: [], costUsd: 0, stopped: false }, lastActive: item.createdAt, busy: false });
    }
  }
  for (const job of jobs) {
    const run = job.referenceRunId === null ? undefined : runs.get(job.referenceRunId);
    if (run) {
      run.view.jobs.push(jobView(job));
      run.view.costUsd += job.costUsd;
      run.lastActive = Math.max(run.lastActive, job.createdAt, job.finishedAt ?? 0);
      run.busy ||= job.status === 'queued' || job.status === 'running';
    }
  }
  const views = [...runs.values()].map(({ view, lastActive, busy }) => ({ ...view, stopped: !busy && now - lastActive >= STOPPED_RUN_MINUTES * 60_000 }));
  return views.sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id));
}

/** The Validation screen's list: the runs still going, then every run recorded, newest first. */
export function runsView(rows: readonly ReferenceRunRow[], items: readonly ReferenceRunItemRow[], jobs: readonly JobRow[], now: number): ReferenceRunsView {
  const validatedId = validatedRunId(rows);
  const runs = [...rows].sort((a, b) => b.finishedAt - a.finishedAt || b.id.localeCompare(a.id)).map((row) => runSummary(row, validatedId));
  return { running: runningRuns(items, jobs, now), runs };
}

/**
 * One run, from its stored report, with each case's jobs from those the factory still has.
 * `allRows` gives which run holds the validated versions; `reportMatches` says whether the
 * bytes the download serves hash to the SHA-256 the run recorded.
 */
export function runDetailView(row: ReferenceRunRow, allRows: readonly ReferenceRunRow[], jobs: readonly JobRow[], reportMatches: boolean): ReferenceRunDetailView {
  const report = readReport(row.report);
  const kept = new Set(jobs.map((job) => job.id));
  return {
    run: runSummary(row, validatedRunId(allRows)),
    report: report ? reportView(report, jobs, kept) : null,
    reportMatches,
    jobs: jobs.map(jobView),
  };
}

function reportView(report: ReferenceReport, jobs: readonly JobRow[], kept: ReadonlySet<string>): NonNullable<ReferenceRunDetailView['report']> {
  const cases: ReferenceCaseView[] = report.cases.map((each) => ({
    id: each.id,
    title: each.title,
    status: each.status,
    reason: each.reason,
    workItem: each.workItem,
    pullRequestId: each.pullRequestId,
    pullRequestUrl: pullRequestUrl(report.organizationUrl || null, report.project, report.repo, each.pullRequestId),
    durationMs: each.durationMs,
    costUsd: each.costUsd,
    stages: each.stages.map((stage) => ({
      stage: stage.stage,
      status: stage.status,
      jobId: stage.jobId,
      jobKept: stage.jobId !== null && kept.has(stage.jobId),
      durationMs: stage.durationMs,
      costUsd: stage.costUsd,
      model: stage.model,
      promptVersion: stage.promptVersion,
      checks: stage.checks.map((check) => ({ name: check.name, passed: check.passed, detail: check.detail })),
    })),
    jobs: each.workItem === null ? [] : jobs.filter((job) => job.project === report.project && job.workItemId === each.workItem!.id).map(jobView),
  }));
  return {
    organizationUrl: report.organizationUrl,
    fixtureVersion: report.fixtureVersion,
    factory: report.versions.factory,
    agentSdk: report.versions.agentSdk,
    claudeCode: report.versions.claudeCode,
    cases,
    notCovered: report.notCovered,
    sinceLastRun: report.sinceLastRun,
    cleanup: report.cleanup,
  };
}
