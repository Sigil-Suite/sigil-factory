// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { TRIGGER_TAGS } from '../orchestrator/tags.js';
import { literalText } from './feedback.js';
import type { Finding } from './findings.js';
import { link } from './wording.js';

/**
 * What a review posts and says, with no I/O: on the pull request, a finding per thread or the
 * whole review; on the work item, what reached the pull request. An automatic review, which
 * the factory starts by itself after implement, posts only its high-severity findings, or every
 * finding when the repo is safety-critical.
 */

/** A review with no readable findings list, posted whole so nothing the agent found is lost, with the line naming the models (`modelsLine`) before the review's own line. */
export const wholeReviewComment = (answer: string, name: string, credit: string | null = null) => `${answer}${credit ? `\n\n${credit}` : ''}\n\n_${literalText(name)} review._`;
export const WHOLE_REVIEW_NOTE = 'The review is posted on the pull request as one comment.';

/** Where a finding is, as a prefix for a comment that could not be put on its line. Empty when it names no file. */
export const findingPlace = (finding: Pick<Finding, 'file' | 'line'>) => (finding.file ? `\`${finding.file}${finding.line ? `:${finding.line}` : ''}\`: ` : '');

/**
 * What the work item comment says about a review, given how many findings reached the pull request
 * (`posted`), and how many were not posted again because an open thread of an earlier review already
 * makes them (`repeated`, which `repeatedNote` names after this). Those still count as findings.
 */
export function reviewReport(summary: string, findings: Finding[], posted: number, repeated = 0): { summary: string; note: string } {
  const total = findings.length;
  const fresh = total - repeated;
  const note =
    total === 0
      ? 'No findings.'
      : posted === fresh
        ? fresh === 0
          ? ''
          : `${fresh} ${repeated > 0 ? 'new ' : ''}finding${fresh === 1 ? '' : 's'} posted on the pull request.`
        : `${posted} of ${fresh} ${repeated > 0 ? 'new ' : ''}findings could be posted on the pull request; all of them are listed below.`;
  const missing = posted === fresh ? '' : `\n\n${findings.map((finding) => `- ${findingPlace(finding)}${finding.comment}`).join('\n')}`;
  return { summary: `${summary}${missing}`, note };
}

/** The first line of the comment for a review: what was posted, then whether the pipeline's result was before the review (`pipelineSeenNote`). */
export const reviewedLead = (pullRequest: { id: number; url: string }, note: string, pipelineNote: string) => `Pull request ${link(pullRequest)}: ${note} ${pipelineNote}`;

// Automatic reviews: started by the factory after implement, and posting only high-severity findings, unless the repo is safety-critical

/** The findings an automatic review posts on the pull request. */
export const highSeverityFindings = (findings: Finding[]) => findings.filter((finding) => finding.severity === 'high');

/** Said on the work item when an automatic review has no readable findings list. Nothing goes on the pull request then. */
export const UNREADABLE_AUTOMATIC_REVIEW_NOTE =
  'The review could not be read as a list of findings, so nothing was posted on the pull request. It is given below as the agent wrote it.';

/** How to have a review that posts every finding, said wherever an automatic review is. */
export const FULL_REVIEW_HINT = `Add the \`${TRIGGER_TAGS.review}\` tag for a review that posts every finding.`;
const findingWord = (count: number) => (count === 1 ? 'finding' : 'findings');

/**
 * What the work item comment says about an automatic review: how many high-severity
 * findings reached the pull request, and how many lower ones were found and kept back.
 * The lower ones are counted, not listed. `repeated` high-severity findings were not posted again,
 * because an open thread of an earlier review already makes them (`repeatedNote` names them).
 */
export function automaticReviewReport(summary: string, findings: Finding[], posted: number, repeated = 0): { summary: string; note: string } {
  const high = highSeverityFindings(findings);
  const fresh = high.length - repeated;
  const lower = findings.length - high.length;
  const said =
    high.length === 0
      ? lower === 0
        ? 'No findings.'
        : 'No high-severity findings.'
      : posted === fresh
        ? fresh === 0
          ? ''
          : `${fresh} ${repeated > 0 ? 'new ' : ''}high-severity ${findingWord(fresh)} posted on the pull request.`
        : `${posted} of ${fresh} ${repeated > 0 ? 'new ' : ''}high-severity findings could be posted on the pull request; all of them are listed below.`;
  const kept = lower === 0 ? '' : `${lower} lower-severity ${findingWord(lower)}, not posted. ${FULL_REVIEW_HINT}`;
  const missing = posted === fresh ? '' : `\n\n${high.map((finding) => `- ${findingPlace(finding)}${finding.comment}`).join('\n')}`;
  return { summary: `${summary}${missing}`, note: [said, kept].filter(Boolean).join(' ') };
}

/** What an automatic review posts, said on the work item: only the high-severity findings, or every finding for a safety-critical repo. */
export const automaticReviewPosts = (everyFinding: boolean) => (everyFinding ? 'The repo is safety-critical, so every finding is posted.' : '');

/**
 * The findings an automatic review posts on the pull request: only the high-severity ones, or
 * every one when the repo is safety-critical (`everyFinding`).
 */
export const automaticReviewFindings = (findings: Finding[], everyFinding: boolean) => (everyFinding ? findings : highSeverityFindings(findings));

/**
 * The first line of the comment for an automatic review: the pull request, what reached it, and
 * the pipeline's result. That the review is the factory's own, started after implement, is its
 * heading's to say. A safety-critical repo's says that every finding is posted (`everyFinding`).
 */
export const automaticReviewLead = (pullRequest: { id: number; url: string }, note: string, pipelineNote: string, everyFinding = false) =>
  [`Pull request ${link(pullRequest)}: ${note}`, automaticReviewPosts(everyFinding), pipelineNote].filter(Boolean).join(' ');
