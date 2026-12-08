// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { atOrAbove, findingsFrom, REVIEW_SEVERITIES, SEVERITY_LABELS, type ReviewSeverity } from '@sigil-factory/shared';
import { literalText } from './feedback.js';
import type { Finding } from './findings.js';
import { link } from './wording.js';

/**
 * What a review posts and says, with no I/O: on the pull request, a finding per thread or the
 * whole review; on the work item, what reached the pull request. Every review, automatic or
 * asked for, posts the findings at or above the lowest severity the setting `reviewPostSeverity`
 * names, and holds back the rest: they are counted by severity and listed in its summary on the
 * work item, and posted nowhere else. A safety-critical repo's review posts every finding.
 */

/** A review with no readable findings list, posted whole so nothing the agent found is lost, with the line naming the models (`modelsLine`) before the review's own line. */
export const wholeReviewComment = (answer: string, name: string, credit: string | null = null) => `${answer}${credit ? `\n\n${credit}` : ''}\n\n_${literalText(name)} review._`;
export const WHOLE_REVIEW_NOTE = 'The review is posted on the pull request as one comment.';

/** Where a finding is, as a prefix for a comment that could not be put on its line. Empty when it names no file. */
export const findingPlace = (finding: Pick<Finding, 'file' | 'line'>) => (finding.file ? `\`${finding.file}${finding.line ? `:${finding.line}` : ''}\`: ` : '');

/**
 * Which findings a review posts: those at `from` or above (`reviewPostSeverity`), or every one when
 * the repo is safety-critical (`everyFinding`).
 */
export interface PostBar {
  from: ReviewSeverity;
  everyFinding: boolean;
}

/** The bar a review posts by, from the settings in force for its job. */
export const postBar = (values: { reviewPostSeverity: ReviewSeverity; safetyCritical: boolean }): PostBar => ({ from: values.reviewPostSeverity, everyFinding: values.safetyCritical });

/** A bar that posts every finding: the setting at Low. */
export const EVERY_FINDING: PostBar = { from: 'low', everyFinding: false };

const posts = (finding: Pick<Finding, 'severity'>, bar: PostBar) => bar.everyFinding || atOrAbove(finding.severity, bar.from);

/** The findings a review posts on the pull request, each as a thread of its own, in the order they were found. */
export const postedFindings = <T extends Pick<Finding, 'severity'>>(findings: readonly T[], bar: PostBar): T[] => findings.filter((finding) => posts(finding, bar));

/** The findings a review holds back, below the bar: listed in its summary, never posted as threads. */
export const heldBackFindings = <T extends Pick<Finding, 'severity'>>(findings: readonly T[], bar: PostBar): T[] => findings.filter((finding) => !posts(finding, bar));

/** The lowest severity the bar lets through, as the words name it: Low when it lets every finding through. */
const lowestPosted = (bar: PostBar): ReviewSeverity => (bar.everyFinding ? 'low' : bar.from);

const findingLine = (finding: Finding) => `- ${findingPlace(finding)}${finding.comment}`;

/** How many findings were held back, by severity: "1 medium, 2 low". */
const heldCounts = (held: readonly Finding[]) =>
  REVIEW_SEVERITIES.map((severity) => [severity, held.filter((finding) => finding.severity === severity).length] as const)
    .filter(([, count]) => count > 0)
    .map(([severity, count]) => `${count} ${severity}`)
    .join(', ');

/** What the work item is told of the findings held back: how many, at what severity, and the setting that held them. */
export const heldBackNote = (held: readonly Finding[], from: ReviewSeverity) =>
  `${held.length} ${held.length === 1 ? 'finding' : 'findings'} below ${from} severity held back (${heldCounts(held)}): listed below, not posted, as this repo's reviews post findings from ${SEVERITY_LABELS[from]}.`;

/** The findings held back, listed after the review's summary, each with its severity. */
export const heldBackList = (held: readonly Finding[], from: ReviewSeverity) =>
  [`**Held back**, below ${from} severity and not posted:`, ...held.map((finding) => `- ${SEVERITY_LABELS[finding.severity]}: ${findingPlace(finding)}${finding.comment}`)].join('\n');

/**
 * What the work item comment says about a review, given how many findings reached the pull request
 * (`posted`), and how many were not posted again because an open thread of an earlier review already
 * makes them (`repeated`, which `repeatedNote` names after this). Those still count as findings.
 * The findings `bar` holds back are counted by severity in the note and listed after the summary;
 * from High the posted ones are called high-severity, from Medium "of medium severity or higher".
 */
export function reviewReport(summary: string, findings: Finding[], posted: number, repeated = 0, bar: PostBar = EVERY_FINDING): { summary: string; note: string } {
  const shown = postedFindings(findings, bar);
  const held = heldBackFindings(findings, bar);
  const from = lowestPosted(bar);
  const fresh = shown.length - repeated;
  const added = repeated > 0 ? 'new ' : '';
  const said =
    findings.length === 0
      ? 'No findings.'
      : shown.length === 0
        ? `No ${findingsFrom(0, from)}.`
        : posted === fresh
          ? fresh === 0
            ? ''
            : `${fresh} ${added}${findingsFrom(fresh, from)} posted on the pull request.`
          : `${posted} of ${fresh} ${added}${findingsFrom(2, from)} could be posted on the pull request; all of them are listed below.`;
  const missing = posted === fresh ? '' : `\n\n${shown.map(findingLine).join('\n')}`;
  const kept = held.length === 0 ? '' : `\n\n${heldBackList(held, from)}`;
  return { summary: `${summary}${missing}${kept}`, note: [said, held.length === 0 ? '' : heldBackNote(held, from)].filter(Boolean).join(' ') };
}

/** That a safety-critical repo's review posts every finding, said in its lead; nothing otherwise. */
export const reviewPostsEvery = (everyFinding: boolean) => (everyFinding ? 'The repo is safety-critical, so every finding is posted.' : '');

/**
 * The first line of the comment for a review: the pull request, what was posted, that a
 * safety-critical repo's review posts every finding (`everyFinding`), then whether the pipeline's
 * result was before the review (`pipelineSeenNote`). An automatic review's says the same: that
 * it is the factory's own, started after implement, is its heading's to say.
 */
export const reviewedLead = (pullRequest: { id: number; url: string }, note: string, pipelineNote: string, everyFinding = false) =>
  [`Pull request ${link(pullRequest)}: ${note}`, reviewPostsEvery(everyFinding), pipelineNote].filter(Boolean).join(' ');

/**
 * The last paragraph of what a review in a Feature run is told (`review-feature-story.md`,
 * `review-feature.md`): the severity this repo's reviews post from, which findings of its own
 * reach the pull request as threads, and which send it back to be addressed.
 */
export function reviewBarParagraph(bar: PostBar): string {
  const label = SEVERITY_LABELS[bar.from];
  const posted =
    bar.from === 'low'
      ? 'Every finding of yours is posted as a thread on the pull request and holds it back until it is addressed.'
      : bar.everyFinding
        ? `The repo is safety-critical, so every finding of yours is posted as a thread on the pull request, but only your ${findingsFrom(2, bar.from)} hold it back until they are addressed.`
        : `Only your ${findingsFrom(2, bar.from)} are posted as threads on the pull request, and only they hold it back until they are addressed; the factory lists the others in its summary.`;
  return `**This repo's reviews post findings from ${label} severity.** ${posted}`;
}

/** A Feature run's review section with the paragraph on the bar after it (`reviewBarParagraph`); a section for no review (`bar` null) as it is. */
export const withReviewBar = (section: string, bar: PostBar | null) => (bar ? `${section}\n\n${reviewBarParagraph(bar)}` : section);

// Automatic reviews: started by the factory after implement. They post as any review does, and never post a whole review.

/** Said on the work item when an automatic review has no readable findings list. Nothing goes on the pull request then. */
export const UNREADABLE_AUTOMATIC_REVIEW_NOTE =
  'The review could not be read as a list of findings, so nothing was posted on the pull request. It is given below as the agent wrote it.';
