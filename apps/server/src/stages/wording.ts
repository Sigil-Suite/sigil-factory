// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_BRAND_NAME, type Stage } from '@sigil-factory/shared';
import { literalText } from './feedback.js';

/**
 * What every stage's comment is made of, and the small pieces of wording the stages' texts
 * share. No I/O.
 */

export const threadWord = (count: number) => (count === 1 ? 'thread' : 'threads');
export const counted = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
/** A pull request as a link, the way Azure DevOps shows one: `!7`. */
export const link = (pullRequest: { id: number; url: string }) => `[!${pullRequest.id}](${pullRequest.url})`;

/**
 * The line under every comment that says which stage, prompt and commit produced it. `name`
 * is what the deployment calls the factory. It is an administrator's text inside italics, so
 * it goes in as `literalText` makes it; "Sigil Factory" is unchanged by that. Only the live
 * checks, which run outside any deployment, leave the name out.
 */
export const stageFooter = (stage: Stage, promptVersion: string, commit: string, name: string = DEFAULT_BRAND_NAME) =>
  `_${literalText(name)}, ${stage} stage. Prompt ${promptVersion}, repo at ${commit.slice(0, 8)}._`;

/** A text with `credit`, the line naming the models (`modelsLine`), as its last paragraph; the text as it is with none. */
export const withCredit = (text: string, credit: string | null) => (credit ? `${text}\n\n${credit}` : text);

/**
 * A comment on the work item: the stage's heading, the body, and the footer. `credit`, the
 * line that names the models that wrote and checked the change (`modelsLine` in
 * `independence.ts`), closes the body when there is one.
 */
/**
 * A stage's comment (`stageComment`) with a note added at the end of its body, before the
 * line that ends it and the footer under it. A comment with no footer gets the note at its end.
 */
export function withNoteBeforeFooter(comment: string, note: string): string {
  if (!note) {
    return comment;
  }
  const end = comment.lastIndexOf('\n\n---\n');
  return end === -1 ? `${comment}\n\n${note}` : `${comment.slice(0, end)}\n\n${note}${comment.slice(end)}`;
}

export const stageComment = (heading: string, body: string[], footer: string, credit: string | null = null) =>
  [`## ${heading}`, '', ...body, ...(credit ? ['', credit] : []), '', '---', footer].join('\n');
