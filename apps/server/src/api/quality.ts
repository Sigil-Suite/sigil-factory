// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { QualityView } from '@sigil-factory/shared';

/** The few fields of a job that the quality figures need. */
export interface QualityJob {
  project: string;
  workItemId: number;
  stage: string;
  status: string;
  costUsd: number;
  pullRequestId: number | null;
}

const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;

/**
 * How well the factory's work held up, from the jobs that finished in a period. All of
 * it is counted per work item:
 *
 * - **Reworked**: the item was implemented, and then needed more code work: a second
 *   implement run, a build fix, or review comments addressed. The rework rate is the
 *   share of implemented items that were reworked.
 * - **First-time verification**: of the implement, fix and address jobs, the share that
 *   finished without failing. A failure there usually means the repo's own checks
 *   rejected the change.
 * - **Cost per pull request**: everything spent on the items that have a pull request,
 *   divided by how many there are.
 *
 * What it cannot say is whether a pull request was merged or caused a problem later:
 * the factory does not follow a pull request after opening it.
 */
export function qualityOf(jobs: QualityJob[]): QualityView {
  const items = new Map<string, QualityJob[]>();
  for (const job of jobs) {
    const key = `${job.project}#${job.workItemId}`;
    items.set(key, [...(items.get(key) ?? []), job]);
  }

  let implemented = 0;
  let reworked = 0;
  let withPullRequest = 0;
  let pullRequestCost = 0;
  for (const history of items.values()) {
    const implementRuns = history.filter((job) => job.stage === 'implement' && job.status === 'succeeded').length;
    const afterwards = history.filter((job) => job.stage === 'fix' || job.stage === 'address').length;
    if (implementRuns > 0) {
      implemented += 1;
      if (implementRuns > 1 || afterwards > 0) {
        reworked += 1;
      }
    }
    if (history.some((job) => job.pullRequestId !== null)) {
      withPullRequest += 1;
      pullRequestCost += history.reduce((sum, job) => sum + job.costUsd, 0);
    }
  }

  const codeJobs = jobs.filter((job) => (job.stage === 'implement' || job.stage === 'fix' || job.stage === 'address') && (job.status === 'succeeded' || job.status === 'failed'));
  return {
    workItems: items.size,
    implemented,
    reworked,
    reworkRate: implemented > 0 ? round(reworked / implemented, 3) : null,
    fixJobs: jobs.filter((job) => job.stage === 'fix').length,
    addressJobs: jobs.filter((job) => job.stage === 'address').length,
    codeJobs: codeJobs.length,
    codeJobsSucceeded: codeJobs.filter((job) => job.status === 'succeeded').length,
    pullRequests: withPullRequest,
    costPerPullRequestUsd: withPullRequest > 0 ? round(pullRequestCost / withPullRequest, 2) : null,
    jobsPerWorkItem: items.size > 0 ? round(jobs.length / items.size, 1) : null,
  };
}
