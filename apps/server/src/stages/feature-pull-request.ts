// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FeatureRunPart } from '../orchestrator/ports.js';
import { shares } from './parent-section.js';
import { PLAN_TEXT_CAP } from './story-build.js';

/**
 * What the Feature's own jobs are given once its pull request from the Feature branch into the
 * default branch is open, with no I/O: the section of the task that names that pull request, and,
 * for the review of the whole Feature, the Feature's Plan, the stories and bugs built with their
 * text, and the lower-severity findings each one's own review left.
 */

/** How many characters of one story's Description and Acceptance Criteria, together, the review is given at most. */
export const REVIEW_STORY_TEXT_CAP = 2_000;
/** How many characters of all the stories' texts together the review is given: with many stories, each gets less. */
export const REVIEW_STORIES_TEXT_CAP = 60_000;
/** How many of the lower-severity findings the review is given at most; the rest are counted. */
export const REVIEW_FINDINGS_CAP = 200;

const shorten = (text: string, length: number) => (length >= text.length ? text : `${text.slice(0, length).trimEnd()}…`);

/**
 * The section of a Feature's own job on its pull request into the default branch. Every such job
 * is told which pull request and branch it works on; the review is also given what it judges the
 * Feature by. It goes inside the task's `<work_item>` block: the texts are people's, and the
 * findings an agent's.
 */
export function featurePullRequestSection(part: FeatureRunPart): string | null {
  const pullRequest = part.pullRequest;
  if (!pullRequest) {
    return null;
  }
  const sections = [
    [
      "## The Feature's pull request",
      `This work item is Feature #${part.featureId}. Its stories were built one at a time on the Feature branch \`${pullRequest.branch}\`, each merged into it after its own review. Pull request ${pullRequest.pullRequestId} merges the Feature branch into the default branch, and is the pull request this job works on.`,
    ].join('\n'),
  ];
  if (pullRequest.featurePlan !== undefined) {
    const plan = pullRequest.featurePlan;
    const text = plan ? plan.text.trim() : '';
    sections.push(
      [
        "## The Feature's Plan",
        plan
          ? `The approved Plan (${plan.type} #${plan.id}) the stories were built by:\n\n${text.length > PLAN_TEXT_CAP ? `${text.slice(0, PLAN_TEXT_CAP)}\n\n(Cut to ${PLAN_TEXT_CAP.toLocaleString('en-US')} characters; the rest is on its work item.)` : text || '(empty)'}`
          : 'The Feature has no approved Plan the factory could read: judge the Feature by its own Description and Acceptance criteria.',
      ].join('\n'),
    );
    const cap = Math.min(REVIEW_STORY_TEXT_CAP, Math.floor(REVIEW_STORIES_TEXT_CAP / Math.max(1, part.stories.length)));
    const stories = part.stories.map((story) => {
      const description = (story.description ?? '').trim();
      const criteria = (story.acceptanceCriteria ?? '').trim();
      const [descriptionShown, criteriaShown] = shares(description.length, criteria.length, cap);
      return [`### #${story.id} [${story.type}, ${story.state}] ${story.title}`, `Description:\n${shorten(description, descriptionShown) || '(none)'}`, `Acceptance criteria:\n${shorten(criteria, criteriaShown) || '(none)'}`].join('\n\n');
    });
    sections.push(['## The stories and bugs built', stories.length > 0 ? stories.join('\n\n') : 'None is on record as merged into the Feature branch.'].join('\n\n'));
    const all = (pullRequest.findings ?? []).flatMap((item) => item.findings.map((finding) => ({ item, finding })));
    const shown = all.slice(0, REVIEW_FINDINGS_CAP).map(({ item, finding }) => {
      const place = finding.file ? ` (${finding.file}${finding.line ? `:${finding.line}` : ''})` : '';
      return `- #${item.id} ${item.title}, ${finding.severity}${place}: ${finding.comment.replace(/\s*\n\s*/g, ' ').trim()}`;
    });
    sections.push(
      [
        "## Lower-severity findings from the stories' reviews",
        all.length === 0
          ? "The stories' own reviews left none."
          : [
              "Each story's own review left these, which did not hold the story back. Say which still matter in the finished Feature:",
              '',
              ...shown,
              ...(all.length > shown.length ? [`- … and ${all.length - shown.length} more, not shown.`] : []),
            ].join('\n'),
      ].join('\n\n'),
    );
  }
  return sections.join('\n\n');
}
