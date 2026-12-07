// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { exampleValues, PR_OPEN_MODES, PR_REVIEWER_MODES, simpleSettings } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { allowedUsersChange, factoryWrites, isLogoType, NONE, oneOf, overrideWrites, readFactoryOverrides, readStoredOverrides, STORED_KEYS } from './stored-settings.js';

const rows = (entries: Record<string, string>) => Object.entries(entries).map(([key, value]) => ({ key, value }));

describe('reading what a level has stored', () => {
  it('reads every setting from its row, under the same key at every level', () => {
    expect(
      readStoredOverrides(
        rows({
          'allow-anyone': 'true',
          'allowed-users': '["a@example.com","b@example.com"]',
          'max-cost-per-job-usd': '2.5',
          'daily-cost-cap-usd': NONE,
          'plan-approval': 'false',
          'plan-tasks': 'true',
          'auto-review': 'false',
          'auto-address': 'true',
          'pr-reviewer': 'required',
          'pr-open-as': 'ready',
          'model/review': 'claude-sonnet-5-5',
          'model/plan': NONE,
          'notify/job-failed': 'false',
        }),
      ),
    ).toEqual({
      allowAnyone: true,
      allowedUsers: ['a@example.com', 'b@example.com'],
      maxCostPerJobUsd: 2.5,
      dailyCostCapUsd: null,
      planApproval: false,
      planTasks: true,
      autoReview: false,
      autoAddress: true,
      prReviewer: 'required',
      prOpenAs: 'ready',
      models: { review: 'claude-sonnet-5-5', plan: null },
      notifyEvents: { 'job-failed': false },
    });
  });

  it('leaves out what it cannot read, so that it counts as not set, and ignores rows that are not a scoped setting', () => {
    expect(
      readStoredOverrides(
        rows({
          'allow-anyone': 'yes',
          'allowed-users': 'not json',
          'max-cost-per-job-usd': '0',
          'daily-cost-cap-usd': 'lots',
          'pr-reviewer': 'always',
          'pr-open-as': 'Draft',
          'model/review': 'not a model',
          'model/deploy': 'claude-sonnet-5-5',
          'notify/job-failed': 'on',
          'organization-url': 'https://dev.azure.com/example',
        }),
      ),
    ).toEqual({});
    expect(readStoredOverrides(rows({ 'allowed-users': '{"a":1}' }))).toEqual({});
    expect(readStoredOverrides(rows({ 'allowed-users': '["a@example.com", 5]' }))).toEqual({ allowedUsers: ['a@example.com'] });
  });

  it('reads the whole factory from its rows, with its list of people from their own table, always set', () => {
    expect(readFactoryOverrides(rows({ 'plan-approval': 'false', 'organization-url': 'https://dev.azure.com/example' }), [])).toEqual({ planApproval: false, allowedUsers: [] });
    // A row under the list's key is not how the factory stores its list, and is not read.
    expect(readFactoryOverrides(rows({ 'allowed-users': '["old@example.com"]' }), ['ana@example.com'])).toEqual({ allowedUsers: ['ana@example.com'] });
  });
});

describe('writing a change', () => {
  it('writes a project or a repo, with "none" for no limit or the default model, and removes a row for "inherit"', () => {
    expect(
      overrideWrites({
        allowAnyone: false,
        allowedUsers: [' A@Example.com '],
        maxCostPerJobUsd: null,
        dailyCostCapUsd: 3,
        planApproval: 'inherit',
        planTasks: true,
        autoReview: 'inherit',
        autoAddress: false,
        prReviewer: 'inherit',
        prOpenAs: 'draft',
        models: { review: null, plan: 'inherit', implement: 'claude-sonnet-5-5' },
        notifyEvents: { 'job-failed': 'inherit', 'job-cancelled': true },
      }),
    ).toEqual([
      ['allow-anyone', 'false'],
      ['allowed-users', '["a@example.com"]'],
      ['max-cost-per-job-usd', 'none'],
      ['daily-cost-cap-usd', '3'],
      ['plan-approval', null],
      ['plan-tasks', 'true'],
      ['pr-reviewer', null],
      ['pr-open-as', 'draft'],
      ['auto-review', null],
      ['auto-address', 'false'],
      ['model/review', 'none'],
      ['model/plan', null],
      ['model/implement', 'claude-sonnet-5-5'],
      ['notify/job-failed', null],
      ['notify/job-cancelled', 'true'],
    ]);
    expect(overrideWrites({ allowedUsers: 'inherit', prOpenAs: 'inherit' })).toEqual([
      ['allowed-users', null],
      ['pr-open-as', null],
    ]);
  });

  it('writes the whole factory as it has always been stored: no row for no limit or the default model, and its list elsewhere', () => {
    expect(factoryWrites({ allowAnyone: true, allowedUsers: ['a@example.com'], maxCostPerJobUsd: null, dailyCostCapUsd: 40.5, planApproval: true, prReviewer: 'optional', models: { review: null, plan: 'claude-haiku-5-5' }, notifyEvents: { 'job-failed': false } })).toEqual([
      ['allow-anyone', 'true'],
      ['max-cost-per-job-usd', null],
      ['daily-cost-cap-usd', '40.5'],
      ['plan-approval', 'true'],
      ['pr-reviewer', 'optional'],
      ['model/review', null],
      ['model/plan', 'claude-haiku-5-5'],
      ['notify/job-failed', 'false'],
    ]);
    expect(factoryWrites({})).toEqual([]);
    expect(STORED_KEYS.allowedUsers).toBe('allowed-users');
  });

  it('says whom a new list of people adds and whom it removes, without regard to case or spaces', () => {
    expect(allowedUsersChange(['ana@example.com', 'bo@example.com'], [' Bo@Example.com', 'cy@example.com', 'ab@example.com'])).toEqual({ added: ['ab@example.com', 'cy@example.com'], removed: ['ana@example.com'] });
    expect(allowedUsersChange([], [])).toEqual({ added: [], removed: [] });
  });
});

describe.each(simpleSettings())('the simple setting %s, as it is stored', (key, entry) => {
  /** The text a value is stored as: an amount of none as `none` (`below`) or no row at all, a list as JSON, the rest as text. */
  const text = (value: unknown, none: string | null) => (entry.kind === 'amount' && value === null ? none : entry.kind === 'list' ? JSON.stringify(value) : String(value));
  const asRows = (written: [string, string | null][]) => written.map(([stored, value]) => ({ key: stored, value: value! }));

  it.each(exampleValues(entry).map((value) => [value]))('keeps %j under its key at a project or a repo, and reads it back the same, unless only the whole factory has it', (value) => {
    const written = overrideWrites({ [key]: value });
    expect(written).toEqual([[entry.stored, text(value, NONE)]]);
    expect(readStoredOverrides(asRows(written))).toEqual(entry.factoryOnly ? {} : { [key]: value });
  });

  it.each(exampleValues(entry).map((value) => [value]))('keeps %j for the whole factory as it always has, with no row for no amount, and reads it back the same', (value) => {
    const written = factoryWrites({ [key]: value });
    expect(written).toEqual([[entry.stored, text(value, null)]]);
    if (written[0]![1] !== null) {
      expect(readFactoryOverrides(asRows(written), [])).toEqual({ [key]: value, allowedUsers: [] });
    }
  });

  it('removes its row for "inherit", and reads a missing or unreadable row as not set', () => {
    expect(overrideWrites({ [key]: 'inherit' })).toEqual([[entry.stored, null]]);
    expect(readStoredOverrides([])).toEqual({});
    expect(readStoredOverrides([{ key: entry.stored, value: 'not a value; of any setting' }])).toEqual({});
    expect(readFactoryOverrides([{ key: entry.stored, value: 'not a value; of any setting' }], [])).toEqual({ allowedUsers: [] });
  });

  it.each(exampleValues(entry).map((value) => [value]))("reads %j back from a repo's rows, unless the whole factory or a project alone sets it", (value) => {
    expect(readStoredOverrides(asRows(overrideWrites({ [key]: value })), 'repo')).toEqual(entry.factoryOnly || entry.noRepo ? {} : { [key]: value });
  });
});

describe('a list setting, as it is stored', () => {
  it('reads back only the entries it takes, tidied and each once, and a row that is not a list as not set', () => {
    const read = (value: string) => readFactoryOverrides([{ key: 'allowed-hosts', value }], []).allowedHosts;
    expect(read(JSON.stringify(['PyPI.org', 'pypi.org', 'https://evil.example', 7, 'crates.io']))).toEqual(['pypi.org', 'crates.io']);
    expect(read('[]')).toEqual([]);
    expect(read('{"hosts":["pypi.org"]}')).toBeUndefined();
    expect(read(JSON.stringify(Array.from({ length: 201 }, (_, at) => `h${at}.example.com`)))).toBeUndefined();
  });
});

describe('a whole number, as it is stored', () => {
  it('reads back its digits, and a number out of its range or not whole, or no number at all, as not set', () => {
    const read = (value: string) => readFactoryOverrides([{ key: 'jobs-at-once', value }], []).jobsAtOnce;
    expect(factoryWrites({ jobsAtOnce: 6 })).toEqual([['jobs-at-once', '6']]);
    expect([read('6'), read('1'), read('32')]).toEqual([6, 1, 32]);
    for (const value of ['0', '33', '2.5', '', ' ', 'six', '-3']) {
      expect(read(value), value).toBeUndefined();
    }
  });
});

describe('reading back one of a few values', () => {
  it('reads back a stored choice as the choice or as nothing', () => {
    expect(oneOf(PR_OPEN_MODES, 'ready')).toBe('ready');
    expect(oneOf(PR_REVIEWER_MODES, 'required')).toBe('required');
    for (const value of ['Ready', 'published', '', undefined, null, 1, ['draft']]) {
      expect(oneOf(PR_OPEN_MODES, value), String(value)).toBeUndefined();
    }
    expect(oneOf([], 'draft')).toBeUndefined();
  });

  it('knows the kinds of logo it stores', () => {
    expect(isLogoType('png')).toBe(true);
    expect(isLogoType('svg')).toBe(false);
    expect(isLogoType(undefined)).toBe(false);
  });
});
