// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FeatureRunStoryProgress, FeatureRunStoryView, FeatureRunUndecidedBug, FeatureRunView, JobFeatureRun } from '@sigil-factory/shared';
import type { FeatureRunRow, FeatureRunStoryRow, JobRow } from '../db/schema.js';
import { runTotals } from '../orchestrator/feature-progress.js';
import { undecidedBugs } from '../orchestrator/feature-review.js';
import { bugStanding, buildOrder, runsOwn } from '../orchestrator/feature-run-changes.js';
import type { FeatureRunChild } from '../orchestrator/feature-runs.js';
import type { WorkItemTypeState } from '../orchestrator/ports.js';
import { categoryOf } from '../orchestrator/work-item-states.js';
import { noticeReason } from '../orchestrator/feature-stuck.js';
import { jobViewIn, pullRequestUrl, workItemUrl } from './views.js';

/**
 * A Feature run's page, as functions with no I/O: the run as it is recorded, its stories in the
 * Build order with where each stands, their jobs and pull requests, and the running total.
 */

/** How the jobs list names the run a job is part of. */
export const jobFeatureRun = (run: Pick<FeatureRunRow, 'id' | 'featureId' | 'featureTitle'>): JobFeatureRun => ({ id: run.id, featureId: run.featureId, featureTitle: run.featureTitle });

/** The address of a branch of a repo in Azure DevOps, or null when the organization is not known. */
export const branchUrl = (organizationUrl: string | null, project: string, repo: string, branch: string) =>
  organizationUrl ? `${organizationUrl}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}?version=GB${encodeURIComponent(branch)}` : null;

/** Where a story stands in the run, from its record (none before its turn), whether it is parked, and whether it is still open in Azure DevOps. */
export function storyProgress(row: Pick<FeatureRunStoryRow, 'step' | 'stuck'> | undefined, parked: boolean, open: boolean): FeatureRunStoryProgress {
  if (row?.step === 'merged') {
    return 'merged';
  }
  if (row?.step === 'dropped') {
    return 'left-out';
  }
  if (parked) {
    return 'parked';
  }
  if (row?.stuck) {
    return 'stopped';
  }
  if (row) {
    return 'building';
  }
  return open ? 'not-started' : 'left-out';
}

/** A type's States with their categories, as Azure DevOps gives them; none for a type whose States could not be read, which is then judged by Agile's. */
export type StatesOf = (type: string) => readonly WorkItemTypeState[];

/**
 * Whether a bug under the Feature is one the run builds: it has a record in the run, or a person
 * set it to a State in progress (Active in Agile, Committed in Scrum), which the run builds next.
 * Judged by the category of its State, as the run judges it (`bugStanding`).
 */
const builtBug = (child: FeatureRunChild, started: boolean, statesOf: StatesOf) => started || bugStanding(child, statesOf(child.type)) === 'in-progress';

/**
 * A Feature run as its page shows it. The stories are those of the Build order (the approved
 * order, then the stories added since), in its order, then any other story the run read under
 * the Feature or started. Bugs are apart: those the run builds, by ID as it builds them, and the
 * open ones nobody has decided on. The pull request into the default branch shows once open. A story's jobs are its jobs in the run; the Feature's own are
 * listed apart. `held` is whether the factory's queue is paused or draining; `statesOf` gives the
 * bugs' types' States, by whose categories the bugs are sorted, as the run sorts them.
 */
export function featureRunView(
  run: FeatureRunRow,
  rows: readonly FeatureRunStoryRow[],
  jobs: readonly JobRow[],
  organizationUrl: string | null,
  held = false,
  statesOf: StatesOf = () => [],
): FeatureRunView {
  const named = new Map([[run.id, jobFeatureRun(run)]]);
  const viewOf = (job: JobRow) => jobViewIn(job, named);
  const childOf = (id: number) => run.children.find((each) => each.id === id);
  const rowOf = (id: number) => rows.find((each) => each.storyId === id);
  const isBug = (id: number) => childOf(id)?.kind === 'bug';
  const order = buildOrder(run.approvedPlan?.order ?? [], run.appendedStories);
  const others = [...run.children.filter((child) => child.kind === 'story').map((child) => child.id), ...rows.map((row) => row.storyId).filter((id) => !isBug(id))];
  // A bug that names another repo is not the run's, and is not shown with it.
  const own = runsOwn(run.children, run.repo);
  const bugIds = own.filter((child) => child.kind === 'bug' && builtBug(child, rowOf(child.id) !== undefined, statesOf)).map((child) => child.id);
  const entry = (id: number): FeatureRunStoryView => {
    const child = childOf(id);
    const row = rowOf(id);
    const parked = run.parked.find((each) => each.storyId === id);
    const progress = storyProgress(row, parked !== undefined, child?.open ?? true);
    const reason = parked?.stuck ?? row?.stuck ?? null;
    const pullRequestId = row?.pullRequestId ?? null;
    return {
      id,
      title: child?.title ?? parked?.title ?? '',
      type: child?.type ?? 'User Story',
      state: child?.state ?? '',
      url: workItemUrl(organizationUrl, run.project, id),
      progress,
      step: row && (progress === 'building' || progress === 'stopped' || progress === 'parked') ? row.step : null,
      stuck: (progress === 'stopped' || progress === 'parked') && reason ? noticeReason(reason) : null,
      dependsOn: parked?.dependsOn ?? null,
      pullRequestId,
      pullRequestUrl: pullRequestUrl(organizationUrl, run.project, run.repo, pullRequestId),
      jobs: jobs.filter((job) => job.workItemId === id).map(viewOf),
    };
  };
  // The bugs still in a proposed State (New), by the rule the Feature's pull request lists them by.
  const undecided = undecidedBugs(own.map((child) => ({ child, category: categoryOf(statesOf(child.type), child.state) })))
    .filter((bug) => !bugIds.includes(bug.id))
    .map((bug): FeatureRunUndecidedBug => ({ ...bug, url: workItemUrl(organizationUrl, run.project, bug.id), triaged: run.triagedBugs.includes(bug.id) }));
  const plan = run.approvedPlan;
  return {
    id: run.id,
    project: run.project,
    repo: run.repo,
    featureId: run.featureId,
    featureTitle: run.featureTitle,
    featureUrl: workItemUrl(organizationUrl, run.project, run.featureId),
    phase: run.phase,
    state: run.state,
    startedBy: run.startedBy,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    branch: run.branch,
    branchUrl: run.branch ? branchUrl(organizationUrl, run.project, run.repo, run.branch) : null,
    plan: plan ? { id: plan.planId, type: plan.planType, approvedBy: plan.approvedBy, withoutApproval: plan.withoutApproval === true, url: workItemUrl(organizationUrl, run.project, plan.planId) } : null,
    totals: runTotals(jobs),
    stories: [...new Set([...order.filter((id) => !isBug(id)), ...others])].map(entry),
    bugs: [...new Set(bugIds)].sort((a, b) => a - b).map(entry),
    undecidedBugs: undecided,
    pullRequest: run.pullRequestId === null ? null : { id: run.pullRequestId, url: run.pullRequestUrl ?? pullRequestUrl(organizationUrl, run.project, run.repo, run.pullRequestId) },
    autoRounds: run.autoRounds,
    planWithdrawn: run.planWithdrawnAt !== null,
    held: held && run.phase === 'implement' && run.state === 'running',
    featureJobs: jobs.filter((job) => job.workItemId === run.featureId).map(viewOf),
  };
}
