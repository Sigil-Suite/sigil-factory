// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { exampleValues, SIMPLE_SETTINGS, simpleSettings } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { inheritedWords, settingLabel, settingOptions } from './setting-words.js';

describe.each(simpleSettings())('the editor words the simple setting %s', (_key, entry) => {
  it('with words for a level below to be told it inherits, whatever the value', () => {
    for (const value of exampleValues(entry)) {
      expect(inheritedWords(entry, value).trim()).not.toBe('');
    }
  });
});

describe('the words of the settings editor', () => {
  it("offer a switch's two positions and a choice's values as the choices of its row", () => {
    expect(settingOptions(SIMPLE_SETTINGS.autoReview)).toEqual([
      ['on', 'Review pull requests automatically'],
      ['off', 'Review only when someone asks'],
    ]);
    expect(settingOptions(SIMPLE_SETTINGS.prOpenAs)).toEqual([
      ['draft', 'Open pull requests as drafts'],
      ['ready', 'Open pull requests ready for review'],
    ]);
  });

  it('say what a level below inherits, by kind', () => {
    expect(inheritedWords(SIMPLE_SETTINGS.planTasks, true)).toBe('creating child tasks');
    expect(inheritedWords(SIMPLE_SETTINGS.planTasks, false)).toBe('not creating child tasks');
    expect(inheritedWords(SIMPLE_SETTINGS.prReviewer, 'required')).toBe('required reviewer');
    expect(inheritedWords(SIMPLE_SETTINGS.prReviewer, 'unknown')).toBe('unknown');
    expect(inheritedWords(SIMPLE_SETTINGS.maxCostPerJobUsd, null)).toBe('no limit');
    expect(inheritedWords(SIMPLE_SETTINGS.dailyCostCapUsd, 80)).toBe('$80');
    expect(inheritedWords(SIMPLE_SETTINGS.allowedHosts, ['pypi.org', '*.example.com'])).toBe('pypi.org, *.example.com');
    expect(inheritedWords(SIMPLE_SETTINGS.allowedHosts, [])).toBe('none');
    expect(inheritedWords(SIMPLE_SETTINGS.allowedHosts, 'not a list')).toBe('none');
    expect(inheritedWords(SIMPLE_SETTINGS.fixAndAddressRounds, 0)).toBe('0');
    expect(inheritedWords(SIMPLE_SETTINGS.planWorkItemType, 'Implementation Plan')).toBe('Implementation Plan');
  });

  it('name a setting by its level, with the zone of its days only where it counts days', () => {
    expect(settingLabel(SIMPLE_SETTINGS.dailyCostCapUsd, true)).toBe('Most all jobs may cost per day');
    expect(settingLabel(SIMPLE_SETTINGS.dailyCostCapUsd, false)).toBe('Most its jobs may cost per day');
    expect(settingLabel(SIMPLE_SETTINGS.dailyCostCapUsd, true, 'Asia/Tokyo')).toBe('Most all jobs may cost per day (Asia/Tokyo)');
    expect(settingLabel(SIMPLE_SETTINGS.dailyCostCapUsd, false, 'Asia/Tokyo')).toBe('Most its jobs may cost per day (Asia/Tokyo)');
    // One with no name of its own below the factory, and no days to count.
    expect(settingLabel(SIMPLE_SETTINGS.maxCostPerJobUsd, false, 'Asia/Tokyo')).toBe('Most one job may cost');
  });
});
