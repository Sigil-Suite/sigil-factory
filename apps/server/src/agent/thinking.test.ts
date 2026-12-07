// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AGENT_THINKING, THINKING_SETTINGS, thinkingTexts, transcriptContent } from './thinking.js';

/** A thinking block as Claude Opus 5.5 returned it on 27 November 2026, with summarized thinking asked for. */
const THINKING = { type: 'thinking', thinking: "I'm adding 9:47 and 2:38 to get 12:25. ", signature: 'EqQBCkgIBxABGAIqQ…' };

describe('the thinking the agent asks for', () => {
  it('is adaptive, with a summary shown', () => {
    expect(AGENT_THINKING).toEqual({ type: 'adaptive', display: 'summarized' });
  });

  it("keeps a repo's settings from turning thinking or its summaries off", () => {
    expect(THINKING_SETTINGS).toEqual({ alwaysThinkingEnabled: true, showThinkingSummaries: true });
  });
});

describe('transcriptContent', () => {
  it('keeps the text of a thinking block and drops its signature, leaving every other block as it came', () => {
    const text = { type: 'text', text: 'It is 12:25.' };
    const call = { type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: 'README.md' } };

    expect(transcriptContent([THINKING, text, call])).toEqual([{ type: 'thinking', thinking: "I'm adding 9:47 and 2:38 to get 12:25. " }, text, call]);
  });

  it('keeps a thinking block that came without text with an empty one, and a redacted one by its type alone', () => {
    expect(transcriptContent([{ type: 'thinking', thinking: '', signature: 'abc' }, { type: 'thinking', signature: 'abc' }, { type: 'redacted_thinking', data: 'opaque' }])).toEqual([
      { type: 'thinking', thinking: '' },
      { type: 'thinking', thinking: '' },
      { type: 'redacted_thinking' },
    ]);
  });

  it('keeps content that is not a list of blocks, and items that are not blocks, as they are', () => {
    expect(transcriptContent('plain text')).toBe('plain text');
    expect(transcriptContent(undefined)).toBeUndefined();
    expect(transcriptContent([null, 'text', 3])).toEqual([null, 'text', 3]);
  });

  it('does not change the content it is given', () => {
    const content = [{ ...THINKING }];
    transcriptContent(content);
    expect(content).toEqual([THINKING]);
  });
});

describe('thinkingTexts', () => {
  it('gives the text of each thinking block that has any, in order', () => {
    expect(thinkingTexts([THINKING, { type: 'text', text: 'It is 12:25.' }, { type: 'thinking', thinking: '  ' }, { type: 'thinking', thinking: 'Then checking it.' }])).toEqual([
      "I'm adding 9:47 and 2:38 to get 12:25. ",
      'Then checking it.',
    ]);
  });

  it('gives none for content without thinking, or that is not a list of blocks', () => {
    expect(thinkingTexts([{ type: 'text', text: 'hello' }, null, { type: 'thinking' }, { type: 'redacted_thinking', data: 'x' }])).toEqual([]);
    expect(thinkingTexts('hello')).toEqual([]);
  });
});
