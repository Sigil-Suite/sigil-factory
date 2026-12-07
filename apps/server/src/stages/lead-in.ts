// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0

/**
 * A lead-in the agent wrote before the first section of an answer that is meant to start at a
 * heading, with no I/O: "I've read the code and am now writing the plan." The plan is written
 * into a work item a person approves, so a line like that would be approved with it.
 */

/** The most a lead-in may be and still be taken off: a line or two of prose, not a section. */
export const MAX_LEAD_IN_LINES = 3;
export const MAX_LEAD_IN_CHARS = 500;

const HEADING = /^ {0,3}#{1,6}(?:\s|$)/;
const FENCE = /^ {0,3}(?:```|~~~)/;
// A line that is part of the answer's structure, not a remark: a list item, a table row, a quote, a fence, or a line that opens with bold, as a section written as bold would.
const STRUCTURE = /^\s*(?:[-*+]\s|\d+[.)]\s|\||>|```|~~~|\*\*|__)/;

/** What `withoutLeadIn` did: the answer as it is to be posted, and the lead-in it took off, or null. */
export interface LeadInResult {
  text: string;
  dropped: string | null;
}

/**
 * The answer without the lead-in before its first heading. The lead-in is taken off only when it
 * is short prose: at most `MAX_LEAD_IN_LINES` lines with text, `MAX_LEAD_IN_CHARS` characters,
 * and no line that belongs to the answer's structure (`STRUCTURE`). An answer with no heading
 * outside a code block, one that starts with its heading, or one whose text before its heading
 * is more than that, is left as it is: anything else may be content, and is not the factory's
 * to take off.
 */
export function withoutLeadIn(answer: string): LeadInResult {
  const lines = answer.split('\n');
  let fenced = false;
  let first = -1;
  for (const [index, line] of lines.entries()) {
    if (FENCE.test(line)) {
      fenced = !fenced;
    } else if (!fenced && HEADING.test(line)) {
      first = index;
      break;
    }
  }
  if (first <= 0) {
    return { text: answer, dropped: null };
  }
  const before = lines.slice(0, first);
  const said = before.filter((line) => line.trim() !== '');
  const dropped = before.join('\n').trim();
  if (said.length === 0 || said.length > MAX_LEAD_IN_LINES || dropped.length > MAX_LEAD_IN_CHARS || said.some((line) => STRUCTURE.test(line))) {
    return { text: answer, dropped: null };
  }
  return { text: lines.slice(first).join('\n'), dropped };
}
