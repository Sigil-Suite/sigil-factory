// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { atOrAbove, findingsFrom, REVIEW_SEVERITIES, reviewPostsSentence, SEVERITY_LABELS } from './review-severity.js';

describe('the severities of a finding', () => {
  it('are high, medium and low, highest first, each with its name', () => {
    expect(REVIEW_SEVERITIES).toEqual(['high', 'medium', 'low']);
    expect(SEVERITY_LABELS).toEqual({ high: 'High', medium: 'Medium', low: 'Low' });
  });

  it('lets through from High only high, from Medium high and medium, and from Low every finding', () => {
    const through = (from: (typeof REVIEW_SEVERITIES)[number]) => REVIEW_SEVERITIES.filter((severity) => atOrAbove(severity, from));
    expect(through('high')).toEqual(['high']);
    expect(through('medium')).toEqual(['high', 'medium']);
    expect(through('low')).toEqual(['high', 'medium', 'low']);
  });
});

describe('findings from a severity, in words', () => {
  it('names the bar from High and from Medium, in the singular and the plural, and none from Low', () => {
    expect(findingsFrom(1, 'high')).toBe('high-severity finding');
    expect(findingsFrom(3, 'high')).toBe('high-severity findings');
    expect(findingsFrom(1, 'medium')).toBe('finding of medium severity or higher');
    expect(findingsFrom(0, 'medium')).toBe('findings of medium severity or higher');
    expect(findingsFrom(1, 'low')).toBe('finding');
    expect(findingsFrom(2, 'low')).toBe('findings');
  });

  it('says what a review posts, by the setting, and every finding for a safety-critical repo', () => {
    expect(reviewPostsSentence('high', false)).toBe('It posts only high-severity findings; the rest are listed in its summary.');
    expect(reviewPostsSentence('medium', false)).toBe('It posts only findings of medium severity or higher; the rest are listed in its summary.');
    expect(reviewPostsSentence('low', false)).toBe('It posts every finding.');
    expect(reviewPostsSentence('high', true)).toBe('Its repo is safety-critical, so it posts every finding.');
  });
});
