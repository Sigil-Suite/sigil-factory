// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { messageOf } from './errors.js';

describe('what was thrown, as text', () => {
  it("is an error's message", () => {
    expect(messageOf(new Error('the remote hung up'))).toBe('the remote hung up');
    expect(messageOf(new TypeError('fetch failed'))).toBe('fetch failed');
  });

  it('is anything else written out as it is', () => {
    expect(messageOf('a string')).toBe('a string');
    expect(messageOf(42)).toBe('42');
    expect(messageOf(undefined)).toBe('undefined');
  });
});
