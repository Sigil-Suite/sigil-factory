// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { KNOWN_MODELS } from './index.js';
import { MODEL_SHORTHANDS, modelExactness, modelIdentity, modelWarning, sameModel } from './models.js';

const SHORTHAND = 'it is a Claude Code shorthand, which moves to a newer model as one comes out';
const LATEST = 'an ID ending in -latest moves to each new snapshot';
const UNDATED = 'before version 4.6 an ID with no date is an alias, which moves to each new dated snapshot';
const UNKNOWN = 'it is not recognised as an exact version';

describe('modelExactness', () => {
  it('takes every model the dashboard offers as exact', () => {
    for (const model of KNOWN_MODELS) {
      expect(modelExactness(model), model).toEqual({ exact: true });
    }
  });

  it.each([
    'claude-haiku-4-5-20251001',
    'claude-sonnet-4-5-20250929',
    'claude-opus-4-1-20250805',
    'claude-3-5-sonnet-20241022',
    'claude-3-opus-20240229',
  ])('takes %s as exact: it ends in a date', (model) => {
    expect(modelExactness(model)).toEqual({ exact: true });
  });

  it.each(['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-4-6', 'claude-fable-5-2', 'claude-opus-6', 'claude-haiku-5-5', 'claude-opus-4-7', 'claude-sonnet-10-0'])(
    'takes %s as exact: from version 4.6 on the undated ID is the version itself',
    (model) => {
      expect(modelExactness(model)).toEqual({ exact: true });
    },
  );

  it.each(['claude-haiku-4-5', 'claude-sonnet-4-5', 'claude-opus-4-1', 'claude-opus-4', 'claude-sonnet-4-0', 'claude-opus-3', 'claude-haiku-3-9'])(
    'takes %s as an alias: before version 4.6 an undated ID points at a dated snapshot',
    (model) => {
      expect(modelExactness(model)).toEqual({ exact: false, why: UNDATED });
    },
  );

  it.each(['claude-3-5-sonnet-latest', 'claude-3-7-sonnet-latest', 'claude-opus-4-latest', 'claude-opus-5-5-latest'])('takes %s as an alias: it ends in -latest', (model) => {
    expect(modelExactness(model)).toEqual({ exact: false, why: LATEST });
  });

  it('takes every Claude Code shorthand as an alias, with or without a bracketed suffix, in any case', () => {
    expect(MODEL_SHORTHANDS).toEqual(['opus', 'sonnet', 'haiku', 'fable', 'mythos', 'best', 'default', 'opusplan']);
    for (const model of [...MODEL_SHORTHANDS, 'opus[1m]', 'sonnet[1m]', 'Opus', ' haiku ']) {
      expect(modelExactness(model), model).toEqual({ exact: false, why: SHORTHAND });
    }
  });

  it('judges the ID without a bracketed suffix at its end', () => {
    expect(modelExactness('claude-opus-5-5[1m]')).toEqual({ exact: true });
    expect(modelExactness('claude-sonnet-4-5-20250929[1m]')).toEqual({ exact: true });
    expect(modelExactness('claude-sonnet-4-5[1m]')).toEqual({ exact: false, why: UNDATED });
    expect(modelExactness('claude-3-5-sonnet-latest[1m]')).toEqual({ exact: false, why: LATEST });
  });

  it.each([
    'gpt-5',
    'claude',
    'claude-opus',
    'claude-opus-five',
    'claude-opus-100',
    'claude-opus-5-5-5',
    'claude-0pus-5-5',
    'Claude-Opus-5-5',
    'claude-opus-5-5-2025',
    'claude-opus-5-5-202511011',
    'us.anthropic.claude-opus-5-5',
    'claude-opus-5-5@20261101',
    'claude-opus-5-5[1m]x',
    '',
  ])('does not take %j as exact: it is not recognised', (model) => {
    expect(modelExactness(model)).toEqual({ exact: false, why: UNKNOWN });
  });
});

describe('sameModel', () => {
  it('takes two IDs as the same model with or without a bracketed suffix, in any case and with spaces around them', () => {
    expect(modelIdentity(' claude-opus-5-5[1m] ')).toBe('claude-opus-5-5');
    expect(sameModel('claude-opus-5-5', 'claude-opus-5-5[1m]')).toBe(true);
    expect(sameModel('Claude-Opus-5-5', ' claude-opus-5-5 ')).toBe(true);
  });

  it('takes different IDs as different models, and does not resolve an alias', () => {
    expect(sameModel('claude-opus-5-5', 'claude-sonnet-5-5')).toBe(false);
    expect(sameModel('opus', 'claude-opus-5-5')).toBe(false);
    expect(sameModel('claude-opus-5-5', 'claude-opus-5-5-20261101')).toBe(false);
  });
});

describe('modelWarning', () => {
  it('says nothing of an exact version', () => {
    expect(modelWarning('claude-opus-5-5')).toBeNull();
    expect(modelWarning('claude-haiku-4-5-20251001')).toBeNull();
  });

  it('names the model, says why it is not exact, and how to choose one that is', () => {
    expect(modelWarning('sonnet')).toBe(`sonnet is not an exact version: ${SHORTHAND}. Choose an exact model ID, such as claude-opus-5-5, so that the model changes only when someone chooses it.`);
    expect(modelWarning('claude-sonnet-4-5')).toContain(`claude-sonnet-4-5 is not an exact version: ${UNDATED}.`);
  });
});
