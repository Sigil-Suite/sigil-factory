// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * The retention policy: how long each kind of record is kept before the factory removes
 * it. Shared so the dashboard states the same minimums the server enforces.
 */

export const RETENTION_KINDS = ['transcripts', 'jobs', 'webhooks', 'audit'] as const;
export type RetentionKind = (typeof RETENTION_KINDS)[number];

/** The shortest period each kind accepts, in days, so a typo cannot remove everything. */
export const RETENTION_MINIMUM_DAYS: Record<RetentionKind, number> = {
  transcripts: 7,
  jobs: 30,
  webhooks: 7,
  audit: 90,
};

/** The longest period that can be set: a hundred years. Longer than that is "keep forever". */
export const RETENTION_MAXIMUM_DAYS = 36_500;

/** Each kind as it reads in a sentence: "the retention period for job records". */
export const RETENTION_LABELS: Record<RetentionKind, string> = {
  transcripts: 'transcripts',
  jobs: 'job records',
  webhooks: 'webhook deliveries',
  audit: 'the audit log',
};

/** Days to keep each kind; null keeps it forever. */
export type RetentionPeriods = Record<RetentionKind, number | null>;

/**
 * How many of each kind a run removed, or would remove. `transcripts` and `jobs` count
 * jobs; `workspaces` counts folders left on disk by jobs that have finished.
 */
export type RetentionCounts = Record<RetentionKind, number> & { workspaces: number };

const COUNT_NOUNS: Record<keyof RetentionCounts, [one: string, many: string]> = {
  transcripts: ['transcript', 'transcripts'],
  jobs: ['job record', 'job records'],
  webhooks: ['webhook delivery', 'webhook deliveries'],
  audit: ['audit entry', 'audit entries'],
  workspaces: ['leftover workspace', 'leftover workspaces'],
};

/** A count in words: `1 transcript`, `3 job records`. */
export const retentionCountText = (what: keyof RetentionCounts, count: number) => `${count.toLocaleString('en-US')} ${COUNT_NOUNS[what][count === 1 ? 0 : 1]}`;

/** The counts that are not zero, in words, or null when all are: `2 transcripts, 1 audit entry`. */
export function retentionCountsText(counts: RetentionCounts): string | null {
  const parts = ([...RETENTION_KINDS, 'workspaces'] as const).filter((what) => counts[what] > 0).map((what) => retentionCountText(what, counts[what]));
  return parts.length > 0 ? parts.join(', ') : null;
}

/** Why a period cannot be set, or null when it can. Null days means "keep forever". */
export function retentionPeriodProblem(kind: RetentionKind, days: number | null): string | null {
  if (days === null) {
    return null;
  }
  const minimum = RETENTION_MINIMUM_DAYS[kind];
  if (!Number.isInteger(days) || days < minimum) {
    return `The period for ${RETENTION_LABELS[kind]} is a whole number of days, at least ${minimum}, or forever.`;
  }
  if (days > RETENTION_MAXIMUM_DAYS) {
    return `The period for ${RETENTION_LABELS[kind]} can be at most ${RETENTION_MAXIMUM_DAYS} days. To keep them longer, keep them forever.`;
  }
  return null;
}

export interface RetentionView {
  periods: RetentionPeriods;
  minimumDays: Record<RetentionKind, number>;
  /** What an administrator should know about how the periods set now work together. */
  notes: string[];
  /**
   * The last time the policy was applied, by the schedule or by hand, what that removed, and
   * how many jobs it kept back because a retention hold was on for their repo.
   */
  lastRun: RetentionRun | null;
}

/** One application of the policy: when, what it removed, and how many jobs a retention hold kept back from it. */
export interface RetentionRun {
  at: number;
  removed: RetentionCounts;
  heldByHolds: number;
}

/** What applying the policy right now would remove. */
export interface RetentionPreview {
  wouldRemove: RetentionCounts;
  /**
   * Audit entries that are past their period but stay, because an audit export folder is
   * set and they have not been exported yet. Not counted in `wouldRemove`.
   */
  auditHeldBack: number;
  /**
   * Jobs whose record or transcript is past its period but stays, with everything of the
   * job, because a retention hold is on for its repo. Not counted in `wouldRemove`.
   */
  heldByHolds: number;
}

/** The answer to applying the policy by hand. */
export interface RetentionApplied {
  removed: RetentionCounts;
  retention: RetentionView;
}

/** What the retention policy says about the jobs a retention hold kept back from it. */
export const retentionHoldText = (jobs: number) =>
  `${jobs.toLocaleString('en-US')} ${jobs === 1 ? 'job is' : 'jobs are'} past the period but kept, with ${jobs === 1 ? 'its' : 'their'} transcript and instructions, because a retention hold is on for ${jobs === 1 ? 'its' : 'their'} repo.`;
