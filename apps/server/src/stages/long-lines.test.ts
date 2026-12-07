// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { cutLongLines, LONG_LINE_CHARS } from './long-lines.js';

describe('cutLongLines', () => {
  it('keeps every line up to the limit as it is', () => {
    const text = ['short', 'x'.repeat(LONG_LINE_CHARS), '', 'end'].join('\n');
    expect(cutLongLines(text)).toBe(text);
  });

  it("cuts a longer line to its first 600 and last 200 characters, counting what was left out", () => {
    const line = `${'a'.repeat(600)}${'b'.repeat(1_234)}${'c'.repeat(200)}`;
    expect(cutLongLines(`before\n${line}\nafter`)).toBe(`before\n${'a'.repeat(600)} … (1,234 characters left out) … ${'c'.repeat(200)}\nafter`);
    expect(cutLongLines('x'.repeat(LONG_LINE_CHARS + 1))).toBe(`${'x'.repeat(600)} … (201 characters left out) … ${'x'.repeat(200)}`);
  });
});
