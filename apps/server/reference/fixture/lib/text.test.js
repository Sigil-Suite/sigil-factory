// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slugify, truncate } from './text.js';

test('makes a slug of a title', () => {
  assert.equal(slugify('  Write the Notes!  '), 'write-the-notes');
  assert.equal(slugify('A -- b'), 'a-b');
});

test('leaves short text as it is', () => {
  assert.equal(truncate('Short', 10), 'Short');
  assert.equal(truncate('Exactly ten', 11), 'Exactly ten');
});
