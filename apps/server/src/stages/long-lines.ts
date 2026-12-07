// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0

/** The longest line of a command's output kept whole in a failure's account. */
export const LONG_LINE_CHARS = 1_000;

/** How much of a longer line is kept: its start, which names the command or the error, and its end. */
const KEPT_START = 600;
const KEPT_END = 200;

/**
 * Each line of `text` longer than `LONG_LINE_CHARS`, cut to its start and its end with what was
 * left out between them counted: "… (N characters left out) …". A failed build's output can hold
 * compiler command lines of many thousands of characters (rustc's `--extern … -L dependency=…`),
 * which say little and crowd out what does in the job's page, the work item's comment and what the
 * review and address agents are given. Shorter lines are kept as they are.
 */
export function cutLongLines(text: string): string {
  return text
    .split('\n')
    .map((line) => (line.length > LONG_LINE_CHARS ? `${line.slice(0, KEPT_START)} … (${(line.length - KEPT_START - KEPT_END).toLocaleString('en-US')} characters left out) … ${line.slice(-KEPT_END)}` : line))
    .join('\n');
}
