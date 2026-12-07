// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { problemList, type OrderedStory, type PredecessorLink } from '../orchestrator/feature-plan.js';
import type { FeatureRunPart, Usage } from '../orchestrator/ports.js';
import { untrustedBlock } from './blocks.js';
import { shares } from './parent-section.js';

/**
 * What plan on a Feature adds to the plan job of the Feature, with no I/O: the section of the
 * task that gives the job the stories to build, what the job's Build order is checked against,
 * and what the agent is told when its Build order cannot be read (`orchestrator/feature-plan.ts`
 * reads it). The stage runner asks the agent to correct it once.
 */

/** How many characters of one story's Description and Acceptance Criteria, together, the plan job is given at most. */
export const PLAN_STORY_TEXT_CAP = 3_000;
/** How many characters of all the stories' texts together the plan job is given: with many stories, each gets less. */
export const PLAN_STORIES_TEXT_CAP = 120_000;

const shorten = (text: string, length: number) => (length >= text.length ? text : `${text.slice(0, length).trimEnd()}…`);

/**
 * The section of a Feature's plan job that gives it the stories to build: each open child story
 * still to be built, by ID, with its Description and Acceptance Criteria (cut to a share of
 * `PLAN_STORIES_TEXT_CAP`, and to `PLAN_STORY_TEXT_CAP` at most) and the stories it has a
 * Predecessor link to. It goes inside the task's `<work_item>` block: the texts are people's.
 */
export function featurePlanSection(part: FeatureRunPart): string {
  const cap = Math.min(PLAN_STORY_TEXT_CAP, Math.floor(PLAN_STORIES_TEXT_CAP / Math.max(1, part.stories.length)));
  let cut = false;
  const stories = part.stories.map((story) => {
    const description = (story.description ?? '').trim();
    const criteria = (story.acceptanceCriteria ?? '').trim();
    const [descriptionShown, criteriaShown] = shares(description.length, criteria.length, cap);
    cut ||= descriptionShown < description.length || criteriaShown < criteria.length;
    const after = story.predecessors && story.predecessors.length > 0 ? [`Comes after: ${story.predecessors.map((id) => `#${id}`).join(', ')}`] : [];
    return [`### #${story.id} [${story.type}, ${story.state}] ${story.title}`, ...after, `Description:\n${shorten(description, descriptionShown) || '(none)'}`, `Acceptance criteria:\n${shorten(criteria, criteriaShown) || '(none)'}`].join('\n\n');
  });
  return [
    '## Stories to build',
    `The open child stories of Feature #${part.featureId} that are still to be built, by ID: each goes in the Build order once. "Comes after" names the stories it has a Predecessor link to, which come before it in the order.`,
    '',
    ...(stories.length > 0 ? [stories.join('\n\n')] : ['(none)']),
    ...(cut ? ['', `(A story's Description and Acceptance criteria are cut to ${cap.toLocaleString('en-US')} characters together; the rest is on the story.)`] : []),
  ].join('\n');
}

/** What the Build order of the plan job's answer is read against: the stories it gives, and the Predecessor links between them. */
export function buildOrderInput(part: FeatureRunPart): { stories: OrderedStory[]; links: PredecessorLink[] } {
  return {
    stories: part.stories.map((story) => ({ id: story.id, title: story.title })),
    links: part.stories.flatMap((story) => (story.predecessors ?? []).map((before) => ({ before, after: story.id }))),
  };
}

/**
 * What the agent is told, after its task, when the Build order of its answer cannot be read:
 * its answer in a block, what is wrong, and to give the whole plan again with that corrected.
 */
export function buildOrderCorrection(answer: string, problems: readonly string[]): string {
  return [
    '',
    '',
    '## Correct the Build order',
    '',
    'You already wrote the plan below, in the <previous_result> block. The factory could not read its fixed part:',
    '',
    problemList(problems),
    '',
    'Give the whole plan again, as your final message, with these corrected and nothing else changed. You need not read the repository again.',
    '',
    untrustedBlock('previous_result', answer),
  ].join('\n');
}

/** Why the plan job failed: its Build order could not be read, even after the agent was asked to correct it. */
export function buildOrderFailedError(problems: readonly string[]): string {
  return [
    "The Feature's plan was not written: its Build order could not be read, even after the agent was asked to correct it once.",
    '',
    problemList(problems),
  ].join('\n');
}

/** Two agent runs' usage, added up. */
export const addUsage = (a: Usage, b: Usage): Usage => ({
  costUsd: a.costUsd + b.costUsd,
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  numTurns: a.numTurns + b.numTurns,
});
