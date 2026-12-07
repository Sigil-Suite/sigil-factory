// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { ALL_RUNNING_TAGS, ALLOW_DEPENDENCIES_TAG, CONFLICT_TAG, FACTORY_PULL_REQUEST_LABEL, hasTag, isRunningTag, LEGACY_RUNNING_TAG, parseTags, RUNNING_TAGS, stageFromTag, STATUS_TAGS, TRIGGER_TAGS } from './tags.js';

describe('stageFromTag', () => {
  it('maps trigger tags to stages', () => {
    expect(stageFromTag('factory:triage')).toBe('triage');
    expect(stageFromTag('factory:plan')).toBe('plan');
    expect(stageFromTag(' Factory:Implement ')).toBe('implement');
    expect(stageFromTag('factory:test')).toBe('test');
    expect(stageFromTag('factory:release-notes')).toBe('release-notes');
  });

  it('has a tag of its own for every stage, which maps back to it', () => {
    expect(new Set(Object.values(TRIGGER_TAGS)).size).toBe(STAGES.length);
    for (const stage of STAGES) {
      expect(TRIGGER_TAGS[stage]).toBe(`factory:${stage}`);
      expect(stageFromTag(TRIGGER_TAGS[stage])).toBe(stage);
    }
  });

  it('returns null for status, modifier and unrelated tags', () => {
    expect(stageFromTag('factory:running')).toBeNull();
    expect(stageFromTag('factory:auto')).toBeNull();
    expect(stageFromTag('mvp')).toBeNull();
  });

  it('has a running tag of its own for every stage, which is not a trigger', () => {
    expect(RUNNING_TAGS).toEqual({
      triage: 'factory:triaging',
      refine: 'factory:refining',
      plan: 'factory:planning',
      implement: 'factory:implementing',
      review: 'factory:reviewing',
      fix: 'factory:fixing',
      address: 'factory:addressing',
      test: 'factory:testing',
      'release-notes': 'factory:writing-release-notes',
    });
    expect(Object.keys(RUNNING_TAGS)).toEqual([...STAGES]);
    expect(new Set(Object.values(RUNNING_TAGS)).size).toBe(STAGES.length);
    for (const tag of Object.values(RUNNING_TAGS)) {
      expect(stageFromTag(tag), tag).toBeNull();
      expect(Object.values(TRIGGER_TAGS), tag).not.toContain(tag);
      expect(Object.values(STATUS_TAGS), tag).not.toContain(tag);
    }
  });

  it('still counts the one running tag of older versions among the running tags, after the nine', () => {
    expect(LEGACY_RUNNING_TAG).toBe('factory:running');
    expect(ALL_RUNNING_TAGS).toEqual([...Object.values(RUNNING_TAGS), 'factory:running']);
    expect(Object.values(RUNNING_TAGS)).not.toContain(LEGACY_RUNNING_TAG);
  });

  it('recognises a running tag whatever its case and the spaces around it, and nothing else', () => {
    for (const tag of ALL_RUNNING_TAGS) {
      expect(isRunningTag(tag), tag).toBe(true);
    }
    expect(isRunningTag(' Factory:Implementing ')).toBe(true);
    expect(isRunningTag('FACTORY:RUNNING')).toBe(true);
    for (const tag of ['factory:implement', 'factory:awaiting-review', 'factory:failed', 'factory:done', 'factory:abandoned', 'factory:auto', 'factory:implementing-soon', 'implementing', '']) {
      expect(isRunningTag(tag), tag).toBe(false);
    }
  });

  it('has the two final tags among the status tags, and none of them is a trigger', () => {
    expect(STATUS_TAGS).toEqual({
      awaitingReview: 'factory:awaiting-review',
      failed: 'factory:failed',
      done: 'factory:done',
      abandoned: 'factory:abandoned',
    });
    for (const tag of Object.values(STATUS_TAGS)) {
      expect(stageFromTag(tag), tag).toBeNull();
    }
  });

  it('has a conflict tag that is neither a trigger, a running tag nor a status tag', () => {
    expect(CONFLICT_TAG).toBe('factory:conflict');
    expect(stageFromTag(CONFLICT_TAG)).toBeNull();
    expect(isRunningTag(CONFLICT_TAG)).toBe(false);
    expect(Object.values(STATUS_TAGS)).not.toContain(CONFLICT_TAG);
  });

  it('names the label the factory puts on its pull requests in one place', () => {
    expect(FACTORY_PULL_REQUEST_LABEL).toBe('sigil-factory');
  });
});

describe('parseTags', () => {
  it('splits and trims the Azure DevOps tag string', () => {
    expect(parseTags('mvp; factory:plan ;repo:Contoso Web')).toEqual(['mvp', 'factory:plan', 'repo:Contoso Web']);
  });

  it('handles empty input', () => {
    expect(parseTags('')).toEqual([]);
    expect(parseTags(undefined)).toEqual([]);
  });
});

describe('hasTag', () => {
  it('finds a tag whatever its case or the spaces around it, and only that tag', () => {
    expect(ALLOW_DEPENDENCIES_TAG).toBe('factory:allow-dependencies');
    expect(hasTag(['mvp', ' Factory:Allow-Dependencies '], ALLOW_DEPENDENCIES_TAG)).toBe(true);
    expect(hasTag(['factory:allow-dependency', 'factory:allow-dependencies-later'], ALLOW_DEPENDENCIES_TAG)).toBe(false);
    expect(hasTag([], ALLOW_DEPENDENCIES_TAG)).toBe(false);
  });
});
