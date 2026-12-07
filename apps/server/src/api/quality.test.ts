// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { qualityOf, type QualityJob } from './quality.js';

const job = (workItemId: number, stage: string, status = 'succeeded', costUsd = 1, pullRequestId: number | null = null): QualityJob => ({ project: 'Contoso Labs', workItemId, stage, status, costUsd, pullRequestId });

describe('qualityOf', () => {
  it('says nothing can be measured when there are no jobs', () => {
    expect(qualityOf([])).toEqual({
      workItems: 0,
      implemented: 0,
      reworked: 0,
      reworkRate: null,
      fixJobs: 0,
      addressJobs: 0,
      codeJobs: 0,
      codeJobsSucceeded: 0,
      pullRequests: 0,
      costPerPullRequestUsd: null,
      jobsPerWorkItem: null,
    });
  });

  it('counts rework per work item: a second implement, a build fix or review comments addressed', () => {
    const quality = qualityOf([
      // Clean: planned, implemented once, reviewed.
      job(1, 'plan'), job(1, 'implement', 'succeeded', 2, 11), job(1, 'review'),
      // Needed a build fix.
      job(2, 'implement', 'succeeded', 2, 12), job(2, 'fix', 'failed'), job(2, 'fix', 'succeeded', 1, 12),
      // Changed after review.
      job(3, 'implement', 'succeeded', 3, 13), job(3, 'address', 'succeeded', 1, 13),
      // Implemented twice.
      job(4, 'implement', 'succeeded', 1, 14), job(4, 'implement', 'succeeded', 1, 14),
      // Only planned, and an implement that failed: not implemented, so not in the rate.
      job(5, 'plan'), job(6, 'implement', 'failed'),
      // The same work item number in another project is a different item.
      { ...job(1, 'implement', 'cancelled'), project: 'Other' },
    ]);

    expect(quality).toMatchObject({ workItems: 7, implemented: 4, reworked: 3, reworkRate: 0.75, fixJobs: 2, addressJobs: 1 });
    // Implement, fix and address jobs that finished: 8 succeeded, 2 failed; the cancelled one is left out.
    expect(quality).toMatchObject({ codeJobs: 9, codeJobsSucceeded: 7 });
    // Items 1 to 4 have pull requests; their jobs cost 4 + 4 + 4 + 2.
    expect(quality).toMatchObject({ pullRequests: 4, costPerPullRequestUsd: 3.5, jobsPerWorkItem: 1.9 });
  });
});
