// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ParentWorkItem } from '../orchestrator/ports.js';

/** How much of the parent's Description and Acceptance Criteria, together, a stage is given. */
export const PARENT_TEXT_CAP = 8_000;

/**
 * The Parent work item section of a stage's task: the parent's ID, type, state and title, its
 * Description and Acceptance Criteria, and what it is for. Shared context such as design,
 * constraints and scope is often written once on a Feature or Epic, and the stories under it
 * say "see the parent". The two fields together are cut to `PARENT_TEXT_CAP` characters, and the
 * section says so when they are.
 */
export function parentSection(parent: ParentWorkItem, cap: number = PARENT_TEXT_CAP): string {
  const description = parent.description.trim();
  const criteria = parent.acceptanceCriteria.trim();
  const [descriptionShown, criteriaShown] = shares(description.length, criteria.length, cap);
  const cut = descriptionShown < description.length || criteriaShown < criteria.length;
  return [
    '## Parent work item',
    `#${parent.id} [${parent.type}, ${parent.state}] ${parent.title}`,
    "Background for this work item: the design, constraints and scope it shares with its siblings. Where the two disagree, this work item's own Description and Acceptance criteria decide what to build.",
    '',
    `### Parent's description\n${shorten(description, descriptionShown) || '(none)'}`,
    '',
    `### Parent's acceptance criteria\n${shorten(criteria, criteriaShown) || '(none)'}`,
    ...(cut ? ['', `(The parent's Description and Acceptance criteria are cut to ${cap.toLocaleString('en-US')} characters together; the rest is on work item #${parent.id}.)`] : []),
  ].join('\n');
}

/**
 * How many characters of each of two texts fit in `cap` together: both whole when they fit, and
 * otherwise each at least half of the cap, or all of itself when it is shorter, with the other
 * given what is left. Neither crowds the other out.
 */
export function shares(first: number, second: number, cap: number): [number, number] {
  if (first + second <= cap) {
    return [first, second];
  }
  const half = Math.floor(cap / 2);
  const firstShown = Math.min(first, Math.max(half, cap - second));
  return [firstShown, Math.min(second, cap - firstShown)];
}

/** The text cut to `length` characters, marked with an ellipsis where it was cut. */
function shorten(text: string, length: number): string {
  return length >= text.length ? text : `${text.slice(0, length).trimEnd()}…`;
}
