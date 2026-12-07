// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { terminalQr } from './qr.js';
import { otpauthUrl } from './totp.js';

describe('terminalQr', () => {
  const lines = terminalQr(otpauthUrl('ana', 'PZN3CJRFZAD5LUO6L2GRBLFXXR6DHEFK'));

  it('draws a square of block characters with a light border', () => {
    const width = lines[0]!.length;

    expect(width).toBeGreaterThanOrEqual(25);
    expect(lines.every((line) => line.length === width)).toBe(true);
    expect(lines.every((line) => /^[█▀▄ ]+$/.test(line))).toBe(true);
    // Two rows of the code per line of text.
    expect(lines).toHaveLength(Math.ceil(width / 2));
    expect(lines[0]).toBe('█'.repeat(width));
    expect(lines.every((line) => line.startsWith('██') && line.endsWith('██'))).toBe(true);
  });

  it('starts with the top of a corner marker after the border', () => {
    // The code's first two rows share a line of text: seven dark squares over a dark
    // square, five light ones and a dark square. Light is drawn, dark is left empty.
    expect(lines[1]!.slice(2, 10)).toBe(' ▄▄▄▄▄ █');
  });

  it('changes with the text', () => {
    expect(terminalQr(otpauthUrl('bob', 'PZN3CJRFZAD5LUO6L2GRBLFXXR6DHEFK'))).not.toEqual(lines);
  });
});
