// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { RETENTION_KINDS, RETENTION_MAXIMUM_DAYS, RETENTION_MINIMUM_DAYS, retentionCountsText, retentionCountText, retentionHoldText, retentionPeriodProblem } from './retention.js';

describe('retention kinds', () => {
  it('are the four kinds of record the policy keeps for a period', () => {
    expect(RETENTION_KINDS).toEqual(['transcripts', 'jobs', 'webhooks', 'audit']);
  });

  it('gives every kind a minimum of at least a week, and the audit log the longest', () => {
    expect(RETENTION_MINIMUM_DAYS).toEqual({ transcripts: 7, jobs: 30, webhooks: 7, audit: 90 });
  });
});

describe('retentionPeriodProblem', () => {
  it('accepts forever for every kind', () => {
    for (const kind of RETENTION_KINDS) {
      expect(retentionPeriodProblem(kind, null)).toBeNull();
    }
  });

  it('accepts the minimum, the maximum and anything between', () => {
    for (const kind of RETENTION_KINDS) {
      expect(retentionPeriodProblem(kind, RETENTION_MINIMUM_DAYS[kind])).toBeNull();
      expect(retentionPeriodProblem(kind, 365)).toBeNull();
      expect(retentionPeriodProblem(kind, RETENTION_MAXIMUM_DAYS)).toBeNull();
    }
  });

  it('refuses a period below the minimum, naming the kind and the minimum', () => {
    expect(retentionPeriodProblem('transcripts', 6)).toBe('The period for transcripts is a whole number of days, at least 7, or forever.');
    expect(retentionPeriodProblem('jobs', 29)).toBe('The period for job records is a whole number of days, at least 30, or forever.');
    expect(retentionPeriodProblem('webhooks', 1)).toBe('The period for webhook deliveries is a whole number of days, at least 7, or forever.');
    expect(retentionPeriodProblem('audit', 89)).toBe('The period for the audit log is a whole number of days, at least 90, or forever.');
  });

  it('refuses zero, a negative number, a fraction and what is not a number', () => {
    for (const days of [0, -90, 90.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(retentionPeriodProblem('audit', days), String(days)).toContain('whole number of days');
    }
  });

  it('refuses a period longer than a hundred years, pointing to forever', () => {
    expect(retentionPeriodProblem('jobs', RETENTION_MAXIMUM_DAYS + 1)).toBe('The period for job records can be at most 36500 days. To keep them longer, keep them forever.');
  });
});

describe('counts in words', () => {
  it('uses the singular for one', () => {
    expect(retentionCountText('transcripts', 1)).toBe('1 transcript');
    expect(retentionCountText('jobs', 1)).toBe('1 job record');
    expect(retentionCountText('webhooks', 1)).toBe('1 webhook delivery');
    expect(retentionCountText('audit', 1)).toBe('1 audit entry');
    expect(retentionCountText('workspaces', 1)).toBe('1 leftover workspace');
  });

  it('uses the plural otherwise, with thousands separated', () => {
    expect(retentionCountText('transcripts', 0)).toBe('0 transcripts');
    expect(retentionCountText('audit', 12_345)).toBe('12,345 audit entries');
  });

  it('lists only what is not zero', () => {
    expect(retentionCountsText({ transcripts: 2, jobs: 0, webhooks: 1, audit: 0, workspaces: 3 })).toBe('2 transcripts, 1 webhook delivery, 3 leftover workspaces');
    expect(retentionCountsText({ transcripts: 0, jobs: 0, webhooks: 0, audit: 0, workspaces: 0 })).toBeNull();
  });
});

describe('retentionHoldText', () => {
  it('says how many jobs a retention hold kept back, one or many', () => {
    expect(retentionHoldText(1)).toBe('1 job is past the period but kept, with its transcript and instructions, because a retention hold is on for its repo.');
    expect(retentionHoldText(1200)).toBe('1,200 jobs are past the period but kept, with their transcript and instructions, because a retention hold is on for their repo.');
  });
});
