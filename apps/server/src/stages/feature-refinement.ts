// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FeatureRunPart, FeatureStory, StoryText } from '../orchestrator/ports.js';
import { shares } from './parent-section.js';

/**
 * What refine on a Feature adds to a refine job, with no I/O: the section of the task that
 * gives the job the Feature's stories, and how a story's answer is read for the text it
 * proposes. The Feature's own job checks the breakdown and is given every story; a story's job
 * refines that story and is given the titles of the others (`orchestrator/feature-refiner.ts`).
 */

/** How many characters of one story's Description and Acceptance Criteria, together, the Feature's job is given at most. */
export const STORY_TEXT_CAP = 3_000;
/** How many characters of all the stories' texts together the Feature's job is given: with many stories, each gets less. */
export const STORIES_TEXT_CAP = 120_000;
/** How many stories are listed; the rest are counted. With as many as this, each still gets some hundreds of characters of its text. */
export const LISTED_STORIES_CAP = 300;

const titleLine = (story: FeatureStory) => `#${story.id} [${story.type}, ${story.state}] ${story.title}`;
const shorten = (text: string, length: number) => (length >= text.length ? text : `${text.slice(0, length).trimEnd()}…`);

/**
 * The section of a Feature run's refine job that gives it the Feature's stories. It goes inside
 * the task's `<work_item>` block: the titles and texts are people's.
 *
 * - The Feature's job gets every story and bug under the Feature. One given with its text (an
 *   open story) has its Description and Acceptance Criteria, cut to a share of
 *   `STORIES_TEXT_CAP` and to `STORY_TEXT_CAP` at most; any other is one line.
 * - A story's job gets the other stories' titles, so that it can tell what is another story's
 *   work.
 */
export function featureRunSection(part: FeatureRunPart): string {
  const listed = part.stories.slice(0, LISTED_STORIES_CAP);
  const left = part.stories.length - listed.length;
  const more = left > 0 ? [`(${left} more ${left === 1 ? 'is' : 'are'} not listed: they are children of work item #${part.featureId}.)`] : [];
  if (part.role === 'story') {
    return [
      '## Sibling stories',
      `The other stories and bugs under Feature #${part.featureId}, by title. What one of them covers is not this work item's to cover.`,
      '',
      ...(listed.length > 0 ? listed.map((story) => `- ${titleLine(story)}`) : ['(none)']),
      ...more,
    ].join('\n');
  }
  const withText = listed.filter((story) => story.description !== undefined || story.acceptanceCriteria !== undefined);
  const cap = Math.min(STORY_TEXT_CAP, Math.floor(STORIES_TEXT_CAP / Math.max(1, withText.length)));
  let cut = false;
  const stories = listed.map((story) => {
    if (story.description === undefined && story.acceptanceCriteria === undefined) {
      return `### ${titleLine(story)}`;
    }
    const description = (story.description ?? '').trim();
    const criteria = (story.acceptanceCriteria ?? '').trim();
    const [descriptionShown, criteriaShown] = shares(description.length, criteria.length, cap);
    cut ||= descriptionShown < description.length || criteriaShown < criteria.length;
    return [`### ${titleLine(story)}`, `Description:\n${shorten(description, descriptionShown) || '(none)'}`, `Acceptance criteria:\n${shorten(criteria, criteriaShown) || '(none)'}`].join('\n\n');
  });
  return [
    '## Stories under this Feature',
    `The stories and bugs that are children of Feature #${part.featureId}, by ID. One with its Description and Acceptance criteria is still to be built; one given by its title alone is built, closed or removed, or is a bug.`,
    '',
    ...(stories.length > 0 ? [stories.join('\n\n')] : ['(none)']),
    ...(cut ? ['', `(A story's Description and Acceptance criteria are cut to ${cap.toLocaleString('en-US')} characters together; the rest is on the story.)`] : []),
    ...(more.length > 0 ? ['', ...more] : []),
  ].join('\n');
}

/** The labels of the fenced blocks a story's answer gives its proposed text in, and which text each is. */
const BLOCK_LABELS: Record<string, keyof StoryText> = { description: 'description', 'acceptance-criteria': 'acceptanceCriteria' };
/** What a story's answer is, alone on its only line, when the story needs nothing. */
export const NO_CHANGES_ANSWER = 'No changes proposed.';

/** What a story's refine job in a Feature run answered. */
export type StoryRefinement =
  /** It proposes new text: `comment` is the answer with each block of proposed text shown as a quote, and `text` what the blocks hold. */
  | { kind: 'proposal'; comment: string; text: StoryText }
  /** It has something to say and proposes no text. */
  | { kind: 'comment'; comment: string }
  /** The story is ready as it is, and nothing needs saying. */
  | { kind: 'nothing' };

/** A line that opens a fence: the fence, then its info string, whose first word is the label. */
const OPENING = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/;

/**
 * Reads a story's answer for the text it proposes. The prompt (`refine-feature-story.md`) asks
 * for the whole new Description in a fenced block labelled `description` and the whole new
 * Acceptance Criteria in one labelled `acceptance-criteria`, each only when it should change,
 * and for `NO_CHANGES_ANSWER` alone when nothing should.
 *
 * A block is a fence of three or more backticks or tildes with the label after it, closed by a
 * fence of the same character at least as long, as Markdown has it; so a proposed text may
 * hold code fences of its own inside a longer fence. Of two blocks with one label the last
 * counts. An empty block proposes nothing: the factory never empties a field. A block that
 * is never closed is no block, and stays in the comment as written. In the comment, a block is
 * shown as a quote, so that it reads as it will on the story.
 */
export function storyRefinement(answer: string): StoryRefinement {
  const lines = answer.replace(/\r\n/g, '\n').trim().split('\n');
  const text: StoryText = { description: null, acceptanceCriteria: null };
  const shown: string[] = [];
  let found = false;
  for (let at = 0; at < lines.length; at += 1) {
    const opening = OPENING.exec(lines[at]!);
    // A run of backticks with a backtick after it is code in a line, not a fence.
    if (!opening || (opening[1]!.startsWith('`') && opening[2]!.includes('`'))) {
      shown.push(lines[at]!);
      continue;
    }
    const fence = opening[1]!;
    const closing = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*$`);
    const end = lines.findIndex((line, index) => index > at && closing.test(line));
    if (end === -1) {
      shown.push(lines[at]!);
      continue;
    }
    const field = BLOCK_LABELS[opening[2]!.trim().split(/\s+/)[0]!.toLowerCase()];
    const inside = lines.slice(at + 1, end);
    if (field === undefined) {
      // Any other fence is copied whole, so that what it holds is never read as a block.
      shown.push(...lines.slice(at, end + 1));
    } else {
      const proposed = inside.join('\n').trim();
      found = true;
      text[field] = proposed.length > 0 ? proposed : text[field];
      shown.push(...(proposed.length > 0 ? proposed.split('\n').map((line) => (line.length > 0 ? `> ${line}` : '>')) : ['> (nothing)']));
    }
    at = end;
  }
  const comment = shown.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text.description !== null || text.acceptanceCriteria !== null) {
    return { kind: 'proposal', comment, text };
  }
  const plain = comment.replace(/[*_`#>]/g, '').trim().replace(/[.!]+$/, '').toLowerCase();
  return !found && plain === NO_CHANGES_ANSWER.replace(/[.]$/, '').toLowerCase() ? { kind: 'nothing' } : { kind: 'comment', comment };
}

/**
 * The note under a story's proposal: where the proposed text is kept, what writes it to the
 * story, and how the story's owner keeps the story as it is. `name` is what the deployment
 * calls the factory, already made literal for a comment.
 */
export function proposalNote(name: string, featureId: number, text: StoryText): string {
  const fields = [text.description !== null ? 'Description' : null, text.acceptanceCriteria !== null ? 'Acceptance Criteria' : null].filter((field): field is string => field !== null);
  return `**What happens to this proposal.** ${name} keeps the quoted text for this story's ${fields.join(' and ')}. Adding \`factory:plan\` to Feature #${featureId} writes it to this story before planning. To keep this story as it is, edit it or comment on it first: a story that someone edited or commented on after its proposal is left alone.`;
}
