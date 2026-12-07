// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ThinkingConfig } from '@anthropic-ai/claude-agent-sdk';
import type { AgentSettings } from './sandbox.js';

/**
 * The agent's thinking, as the factory asks for it and keeps it.
 *
 * Every stage's agent asks for summarized thinking (`AGENT_THINKING`): each thinking block
 * then carries a readable summary of the model's reasoning, which the job's transcript keeps
 * as evidence of why the agent did what it did. Without it, Claude Opus 5.5 returned no
 * thinking block at all (seen live on 27 November 2026). It costs nothing material: thinking is
 * billed the same whatever is shown. Anthropic never returns the raw reasoning, only the summary.
 */

/** What every stage's agent session asks for, as the Agent SDK's `thinking` option. */
export const AGENT_THINKING = { type: 'adaptive', display: 'summarized' } as const satisfies ThinkingConfig;

/**
 * Values in the settings layer the agent runs with, above the target repo's
 * `.claude/settings.json`, that keep a repo's settings from turning off what `AGENT_THINKING`
 * asks for: Claude Code turns thinking off for `alwaysThinkingEnabled: false`, and
 * `showThinkingSummaries` is its own switch for the summaries. Both are given as the factory
 * wants them, which is also Claude Code's default for thinking.
 */
export const THINKING_SETTINGS: AgentSettings = { alwaysThinkingEnabled: true, showThinkingSummaries: true };

interface ContentBlock {
  type?: unknown;
  thinking?: unknown;
}

/**
 * An assistant message's content as the transcript keeps it: every block as it came, except
 * that a thinking block keeps only its text, without its `signature`, and a redacted thinking
 * block only its type, without its `data`. Both are opaque, encrypted blobs, of no use to a
 * reader and large. A thinking block with no text (thinking that was not shown) is kept with an
 * empty one. Content that is not a list of blocks is kept as it is.
 */
export function transcriptContent(content: unknown): unknown {
  if (!Array.isArray(content)) {
    return content;
  }
  return content.map((block: unknown) => {
    if (block === null || typeof block !== 'object') {
      return block;
    }
    const { type, thinking } = block as ContentBlock;
    if (type === 'thinking') {
      return { type, thinking: typeof thinking === 'string' ? thinking : '' };
    }
    if (type === 'redacted_thinking') {
      return { type };
    }
    return block;
  });
}

/** The text of each thinking block in an assistant message's content that has any, in order. */
export function thinkingTexts(content: unknown): string[] {
  if (!Array.isArray(content)) {
    return [];
  }
  return content.flatMap((block: unknown) => {
    const { type, thinking } = (block ?? {}) as ContentBlock;
    return type === 'thinking' && typeof thinking === 'string' && thinking.trim() !== '' ? [thinking] : [];
  });
}
