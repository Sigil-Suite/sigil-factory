// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { KNOWN_MODELS } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { DEFAULT_MODEL, isModelId } from './models.js';

describe('model IDs', () => {
  it('runs a stage on one of the models the dashboard offers when none is chosen', () => {
    expect(KNOWN_MODELS).toContain(DEFAULT_MODEL);
  });

  it('takes every model offered, and an ID written the way Anthropic writes them', () => {
    for (const model of [...KNOWN_MODELS, 'claude-3-5-sonnet-20241022', 'us.anthropic.claude-opus-5-5', 'claude-opus-5-5@20261101', 'claude-opus-5-5[1m]']) {
      expect(isModelId(model), model).toBe(true);
    }
  });

  it('refuses what is not a model ID', () => {
    for (const value of ['', 'x', '-claude', 'claude opus', 'not a model', 'a'.repeat(101), null, undefined, 5]) {
      expect(isModelId(value), String(value)).toBe(false);
    }
  });
});
