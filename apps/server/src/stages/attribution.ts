// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * Taking a tool's or a model's credit off the end of an agent's answer. The stage prompts
 * tell the agent not to add one, and the factory signs what it posts itself; this is for
 * the answer that carries one all the same. No I/O.
 */

/**
 * The lines an agent ends an answer with to credit the tool or the model, each matched
 * against a whole line with the spaces around it trimmed, whatever its case:
 * - `Generated with [Claude Code](<any address>)`, with or without the robot emoji before it;
 * - a `Co-Authored-By:` trailer whose address is `noreply@anthropic.com`.
 */
const ATTRIBUTION_LINES = [/^(?:\u{1F916}️?\s*)?generated with \[claude code\]\([^)]*\)$/iu, /^co-authored-by:.*<noreply@anthropic\.com>$/iu];

const isAttribution = (line: string) => ATTRIBUTION_LINES.some((shape) => shape.test(line.trim()));

/**
 * The agent's answer, trimmed, without the attribution it ends with. Only the very end is
 * looked at: the last line, and the line that is last once that one is gone, for as long as
 * each is an attribution, with the blank lines between and before them. An attribution
 * anywhere else stays, as does every other line: an answer may quote or discuss one, in a
 * review for example. An answer that is nothing but attribution comes back empty.
 */
export function withoutAttribution(answer: string): string {
  const lines = answer.trim().split('\n');
  while (lines.length > 0 && isAttribution(lines.at(-1)!)) {
    lines.pop();
    while (lines.length > 0 && lines.at(-1)!.trim() === '') {
      lines.pop();
    }
  }
  return lines.join('\n').trimEnd();
}
