// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0

/**
 * The severities a review gives its findings, and the lowest of them a review posts as threads
 * on the pull request (the setting `reviewPostSeverity`, "Reviews post findings from"). One bar
 * for every review: an automatic one, the review of a whole Feature, and one a person asks for
 * with `factory:review`. Findings below it are held back: counted and listed in the review's
 * summary only. A safety-critical repo's reviews post every finding whatever it says. The same
 * bar decides which findings send a pull request back for an address round in a Feature run and
 * under `factory:auto`. The server and the dashboard both word the bar from here.
 */

/** A finding's severity, highest first. */
export const REVIEW_SEVERITIES = ['high', 'medium', 'low'] as const;
export type ReviewSeverity = (typeof REVIEW_SEVERITIES)[number];

/** Each severity as the dashboard and a comment name it. */
export const SEVERITY_LABELS: Record<ReviewSeverity, string> = { high: 'High', medium: 'Medium', low: 'Low' };

/** True when a finding of `severity` is at `from` or above it. */
export const atOrAbove = (severity: ReviewSeverity, from: ReviewSeverity): boolean => REVIEW_SEVERITIES.indexOf(severity) <= REVIEW_SEVERITIES.indexOf(from);

/**
 * Findings from `from` up, counted: "1 high-severity finding", "2 findings of medium severity or
 * higher", and from low, where nothing is held back, plain "3 findings". `count` decides only
 * between one and many; the number is the caller's to give.
 */
export function findingsFrom(count: number, from: ReviewSeverity): string {
  const noun = count === 1 ? 'finding' : 'findings';
  switch (from) {
    case 'high':
      return `high-severity ${noun}`;
    case 'medium':
      return `${noun} of medium severity or higher`;
    case 'low':
      return noun;
  }
}

/**
 * What a review posts as threads, in a sentence: from the setting, or every finding for a
 * safety-critical repo (`everyFinding`). Said on the Job screen and on the work item.
 */
export function reviewPostsSentence(from: ReviewSeverity, everyFinding: boolean): string {
  if (everyFinding) {
    return 'Its repo is safety-critical, so it posts every finding.';
  }
  return from === 'low' ? 'It posts every finding.' : `It posts only ${findingsFrom(2, from)}; the rest are listed in its summary.`;
}
