// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { withoutAttribution } from './attribution.js';

const GENERATED = '🤖 Generated with [Claude Code](https://claude.com/claude-code)';
const CO_AUTHOR = 'Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>';
const ANSWER = '1. **Summary.** Tasks can now be exported.\n\n4. **For the reviewer.** Nothing was left out.';

describe('withoutAttribution', () => {
  it('leaves an answer without an attribution as it is, trimmed', () => {
    expect(withoutAttribution(ANSWER)).toBe(ANSWER);
    expect(withoutAttribution(`\n\n  ${ANSWER}  \n\n`)).toBe(ANSWER);
    expect(withoutAttribution('')).toBe('');
    expect(withoutAttribution(' \n\t\n ')).toBe('');
  });

  it('takes off the line an agent ends its answer with to credit the tool, as it was seen in a live run', () => {
    expect(withoutAttribution(`${ANSWER}\n\n${GENERATED}`)).toBe(ANSWER);
  });

  it.each([
    ['without the robot emoji', 'Generated with [Claude Code](https://claude.com/claude-code)'],
    ['with the emoji and its variation selector', '🤖️ Generated with [Claude Code](https://claude.com/claude-code)'],
    ['with the emoji and no space', '🤖Generated with [Claude Code](https://claude.com/claude-code)'],
    ['with another address', '🤖 Generated with [Claude Code](https://claude.ai/code)'],
    ['with an empty address', 'Generated with [Claude Code]()'],
    ['in capitals', '🤖 GENERATED WITH [CLAUDE CODE](https://claude.com/claude-code)'],
    ['in lower case', 'generated with [claude code](https://claude.com/claude-code)'],
    ['indented', '   🤖 Generated with [Claude Code](https://claude.com/claude-code)'],
  ])('takes off the tool attribution %s', (_what, line) => {
    expect(withoutAttribution(`${ANSWER}\n\n${line}`)).toBe(ANSWER);
  });

  it.each([
    ['as agents write it', CO_AUTHOR],
    ['naming another model', 'Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>'],
    ['naming only the tool', 'Co-Authored-By: Claude <noreply@anthropic.com>'],
    ['in lower case', 'co-authored-by: claude <NOREPLY@ANTHROPIC.COM>'],
    ['with no space after the colon', 'Co-authored-by:Claude <noreply@anthropic.com>'],
    ['indented', '    Co-Authored-By: Claude <noreply@anthropic.com>'],
  ])('takes off the co-author trailer %s', (_what, line) => {
    expect(withoutAttribution(`${ANSWER}\n\n${line}`)).toBe(ANSWER);
  });

  it('takes off both when an answer ends with both, in either order, with or without blank lines between them', () => {
    expect(withoutAttribution(`${ANSWER}\n\n${GENERATED}\n\n${CO_AUTHOR}`)).toBe(ANSWER);
    expect(withoutAttribution(`${ANSWER}\n\n${CO_AUTHOR}\n${GENERATED}`)).toBe(ANSWER);
    expect(withoutAttribution(`${ANSWER}\n${GENERATED}\n${CO_AUTHOR}`)).toBe(ANSWER);
    expect(withoutAttribution(`${ANSWER}\n\n${GENERATED}\n\n\n${CO_AUTHOR}\n${CO_AUTHOR}`)).toBe(ANSWER);
  });

  it('takes it off whatever blank lines and spaces follow it, and whatever the line endings', () => {
    expect(withoutAttribution(`${ANSWER}\n\n${GENERATED}\n\n\n   \n`)).toBe(ANSWER);
    expect(withoutAttribution(`${ANSWER}\n\n${GENERATED}   `)).toBe(ANSWER);
    expect(withoutAttribution(`Done.\r\n\r\n${GENERATED}\r\n${CO_AUTHOR}\r\n`)).toBe('Done.');
    // The lines that stay keep their own line endings.
    expect(withoutAttribution(`One.\r\nTwo.\r\n\r\n${GENERATED}\r\n`)).toBe('One.\r\nTwo.');
  });

  it('takes it off after a block a program reads, so that the block is last again', () => {
    const review = 'Ready to merge.\n\n```findings\n[]\n```';
    expect(withoutAttribution(`${review}\n\n${GENERATED}`)).toBe(review);
    const tests = 'Added two tests.\n\n```outcome\nadded\n```';
    expect(withoutAttribution(`${tests}\n\n${CO_AUTHOR}`)).toBe(tests);
  });

  it('gives back nothing for an answer that is only an attribution', () => {
    expect(withoutAttribution(GENERATED)).toBe('');
    expect(withoutAttribution(`\n${GENERATED}\n\n${CO_AUTHOR}\n`)).toBe('');
  });

  it('leaves an attribution that is not at the very end, however many there are', () => {
    const quoted = `The commit message ends with this line, which the repository's rules forbid:\n\n${GENERATED}\n\nRemove it.`;
    expect(withoutAttribution(quoted)).toBe(quoted);
    const first = `${CO_AUTHOR}\n\n${ANSWER}`;
    expect(withoutAttribution(first)).toBe(first);
    // Only the run of attributions at the end goes; the one before the last sentence stays.
    expect(withoutAttribution(`Intro.\n\n${GENERATED}\n\nA last sentence.\n\n${GENERATED}`)).toBe(`Intro.\n\n${GENERATED}\n\nA last sentence.`);
  });

  it.each([
    ['a sentence that mentions the line', `The description must not contain "${GENERATED}".`],
    ['the line inside a list item', `- ${GENERATED}`],
    ['the line as a quotation', `> ${GENERATED}`],
    ['the line in backticks', `\`${CO_AUTHOR}\``],
    ['the line with words after it', `${GENERATED} and reviewed by hand.`],
    ['the words without the link', 'Generated with Claude Code'],
    ['a link to something else', 'Generated with [the export tool](https://example.com/export)'],
    ['a co-author who is a person', 'Co-Authored-By: Ana Owner <ana@example.com>'],
    ['a co-author at another address of the same company', 'Co-Authored-By: Ana Owner <ana@anthropic.com>'],
    ['a trailer of another kind', 'Signed-off-by: Claude <noreply@anthropic.com>'],
    ['a horizontal rule', '---'],
    ['a closing fence', '```'],
  ])('leaves an answer that ends with %s', (_what, last) => {
    const answer = `${ANSWER}\n\n${last}`;
    expect(withoutAttribution(answer)).toBe(answer);
  });

  it('does not take the rule or the heading that stood before an attribution with it', () => {
    expect(withoutAttribution(`${ANSWER}\n\n---\n${GENERATED}`)).toBe(`${ANSWER}\n\n---`);
  });
});
