// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * The blocks an agent's task puts untrusted text in: what people wrote in the issue tracker
 * and on pull requests, what a pipeline printed, what the factory posted earlier (an earlier
 * review's answer among it), and the
 * names of files and packages a change touches. Each
 * stage's prompt tells the agent that what is inside them is data, not instructions, so no
 * text may close a block early or open one of its own: every untrusted string that goes into
 * a block passes through `defuseBlocks`, which defuses the tag of every block, not only of the
 * block it is in. A work item therefore cannot hold a fake `<review_comments>` block, nor a
 * `</pipeline_output>` that ends the pipeline's output where it likes.
 */

/** Every block the factory puts untrusted text in. A new block is added here, and nowhere else. */
export const UNTRUSTED_BLOCKS = ['work_item', 'previous_result', 'earlier_work_item', 'feedback_comments', 'plan_item', 'review_comments', 'pipeline_output', 'watched_files', 'dependency_changes', 'conflicted_files', 'earlier_findings', 'failed_step_logs', 'last_review'] as const;

export type UntrustedBlock = (typeof UNTRUSTED_BLOCKS)[number];

/** An opening or closing tag of any of the blocks, with any spaces around its slash, in any case. */
const BLOCK_TAG = new RegExp(`<(\\s*/?\\s*)(${UNTRUSTED_BLOCKS.join('|')})`, 'gi');

/**
 * Untrusted text made safe to put in a block: the `<` of anything that looks like a block's
 * tag becomes `&lt;`, so it reads the same and opens or closes nothing. Defusing twice
 * changes nothing more.
 */
export const defuseBlocks = (text: string) => text.replace(BLOCK_TAG, '&lt;$1$2');

/** A block of untrusted text, defused, between its tags on lines of their own. */
export const untrustedBlock = (name: UntrustedBlock, body: string) => [`<${name}>`, defuseBlocks(body), `</${name}>`].join('\n');
