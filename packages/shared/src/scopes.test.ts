// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { applyOverrides, builtInDefaults, countOverrides, type ScopeValues } from './scopes.js';
import { SIMPLE_KEYS } from './settings-registry.js';

describe('the built-in defaults', () => {
  it('are what every setting is when no level has set it', () => {
    // Every simple setting has its default, and nothing else is there; a new entry's default is checked with the registry.
    expect(Object.keys(builtInDefaults()).sort()).toEqual(['allowAnyone', 'allowedUsers', 'models', 'notifyEvents', ...SIMPLE_KEYS].sort());
    expect(builtInDefaults()).toMatchObject({
      allowAnyone: false,
      allowedUsers: [],
      maxCostPerJobUsd: null,
      dailyCostCapUsd: null,
      planApproval: true,
      planTasks: false,
      autoReview: false,
      autoAddress: false,
      autoFixConflicts: true,
      prReviewer: 'optional',
      prOpenAs: 'draft',
      models: { refine: null, plan: null, implement: null, review: null, fix: null, address: null, test: null, 'release-notes': null },
      notifyEvents: { 'job-failed': true, 'job-needs-review': true, 'job-cancelled': false, 'credential-expiring': true },
    });
  });

  it('are a new object each time, so that changing one changes nobody else', () => {
    const one = builtInDefaults();
    one.models.plan = 'claude-haiku-5-5';
    one.notifyEvents['job-failed'] = false;
    one.allowedUsers.push('a@example.com');

    expect(builtInDefaults().models.plan).toBeNull();
    expect(builtInDefaults().notifyEvents['job-failed']).toBe(true);
    expect(builtInDefaults().allowedUsers).toEqual([]);
  });
});

const factory: ScopeValues = {
  ...builtInDefaults(),
  allowAnyone: false,
  allowedUsers: ['owner@example.com'],
  maxCostPerJobUsd: 5,
  dailyCostCapUsd: null,
  planApproval: true,
  planTasks: false,
  autoReview: false,
  autoAddress: false,
  prReviewer: 'optional',
  prOpenAs: 'draft',
  models: { triage: null, refine: null, plan: null, implement: 'claude-opus-5-5', review: 'claude-sonnet-5-5', fix: null, address: null, test: null, 'release-notes': null },
  notifyEvents: { 'job-failed': true, 'job-needs-review': true, 'job-cancelled': false, 'credential-expiring': true },
};

describe('applyOverrides', () => {
  it('changes nothing when nothing is overridden', () => {
    expect(applyOverrides(factory, {})).toEqual(factory);
  });

  it('takes what the level sets and inherits the rest', () => {
    const project = applyOverrides(factory, { prReviewer: 'required', maxCostPerJobUsd: null, models: { review: null, plan: 'claude-haiku-5-5' }, notifyEvents: { 'job-failed': false } });
    expect(project).toMatchObject({ prReviewer: 'required', maxCostPerJobUsd: null, planApproval: true, allowedUsers: ['owner@example.com'] });
    expect(project.models).toEqual({ ...factory.models, review: null, plan: 'claude-haiku-5-5' });
    expect(project.notifyEvents).toEqual({ ...factory.notifyEvents, 'job-failed': false });

    const repo = applyOverrides(project, { prReviewer: 'off', allowAnyone: true });
    expect(repo).toMatchObject({ prReviewer: 'off', allowAnyone: true, maxCostPerJobUsd: null });
  });

  it('lets a project switch automatic review on and a repo in it switch it off again', () => {
    const project = applyOverrides(factory, { autoReview: true });
    expect(project.autoReview).toBe(true);
    expect(applyOverrides(project, {}).autoReview).toBe(true);
    expect(applyOverrides(project, { autoReview: false }).autoReview).toBe(false);
  });

  it('lets a project switch automatic address on and a repo in it switch it off again', () => {
    expect(factory.autoAddress).toBe(false);
    const project = applyOverrides(factory, { autoAddress: true });
    expect(project.autoAddress).toBe(true);
    expect(project.autoReview).toBe(false);
    expect(applyOverrides(project, {}).autoAddress).toBe(true);
    expect(applyOverrides(project, { autoAddress: false }).autoAddress).toBe(false);
  });

  it('opens draft pull requests unless a level says ready, and a repo can go back to drafts', () => {
    expect(factory.prOpenAs).toBe('draft');
    const project = applyOverrides(factory, { prOpenAs: 'ready' });
    expect(project.prOpenAs).toBe('ready');
    // The reviewer setting is another setting: it stays as it was.
    expect(project.prReviewer).toBe('optional');
    expect(applyOverrides(project, {}).prOpenAs).toBe('ready');
    expect(applyOverrides(project, { prOpenAs: 'draft' }).prOpenAs).toBe('draft');
  });

  it('gives the test and release notes stages a model of their own like any other', () => {
    expect(applyOverrides(factory, { models: { 'release-notes': 'claude-haiku-5-5' } }).models).toEqual({ ...factory.models, 'release-notes': 'claude-haiku-5-5' });
  });
});

describe('countOverrides', () => {
  it('counts who may start jobs once, and each model and event', () => {
    expect(countOverrides({})).toBe(0);
    expect(countOverrides({ allowAnyone: false, allowedUsers: ['a@example.com'] })).toBe(1);
    expect(countOverrides({ dailyCostCapUsd: null, models: { plan: null, review: 'claude-sonnet-5-5' }, notifyEvents: { 'job-failed': false } })).toBe(4);
    expect(countOverrides({ autoReview: false })).toBe(1);
    expect(countOverrides({ autoAddress: false })).toBe(1);
    expect(countOverrides({ prOpenAs: 'draft' })).toBe(1);
  });
});
