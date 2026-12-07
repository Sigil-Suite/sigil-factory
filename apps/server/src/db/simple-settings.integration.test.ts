// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { builtInDefaults } from '@sigil-factory/shared';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from './client.js';
import { settingOverrides, settings as settingsTable } from './schema.js';
import { SettingsRepository } from './settings.js';
import { openTestDatabase } from './testing.js';

/**
 * An upgrade keeps every value of the simple settings at every level. The rows below are
 * written by hand, as the version before the registry stored them: its keys and its forms,
 * written out here rather than read from the registry, so that a storage name changed in
 * the registry fails this test instead of losing what an install has stored.
 */

const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';

/** The whole factory's rows of the `settings` table, as the previous version wrote them: true and false as text, an amount as its number. */
const FACTORY_ROWS = {
  'max-cost-per-job-usd': '7.5',
  'daily-cost-cap-usd': '40',
  'plan-approval': 'false',
  'plan-tasks': 'true',
  'pr-reviewer': 'required',
  'pr-open-as': 'ready',
  'auto-review': 'true',
  'auto-address': 'true',
};
/** A project's rows of `setting_overrides`: `none` for no limit there. */
const PROJECT_ROWS = {
  'max-cost-per-job-usd': 'none',
  'daily-cost-cap-usd': '12',
  'plan-approval': 'true',
  'plan-tasks': 'false',
  'pr-reviewer': 'off',
  'pr-open-as': 'draft',
  'auto-review': 'false',
  'auto-address': 'false',
};
/** A repo's rows: a few, the rest inherited from its project. */
const REPO_ROWS = { 'max-cost-per-job-usd': '3', 'pr-open-as': 'ready', 'auto-review': 'true' };

describe('the simple settings an install stored before the registry', () => {
  let handle: DbHandle;
  let settings: SettingsRepository;

  const store = async (rows: Record<string, string>, level: { project: string; repo: string } | null) => {
    for (const [key, value] of Object.entries(rows)) {
      if (level === null) {
        await handle.db.insert(settingsTable).values({ key, value, updatedAt: 1 });
      } else {
        await handle.db.insert(settingOverrides).values({ ...level, key, value, updatedAt: 1 });
      }
    }
  };
  /** A level's rows as they are in the database now. */
  const stored = async (level: { project: string; repo: string } | null) =>
    Object.fromEntries(
      (level === null
        ? await handle.db.select().from(settingsTable)
        : await handle.db.select().from(settingOverrides).where(and(eq(settingOverrides.project, level.project), eq(settingOverrides.repo, level.repo)))
      ).map((row) => [row.key, row.value]),
    );

  beforeEach(async () => {
    handle = await openTestDatabase();
    settings = new SettingsRepository(handle.db, () => 2);
    await settings.addRepo(PROJECT, REPO);
    await store(FACTORY_ROWS, null);
    await store(PROJECT_ROWS, { project: PROJECT, repo: '' });
    await store(REPO_ROWS, { project: PROJECT, repo: REPO });
  });

  afterEach(() => {
    handle.close();
  });

  it('reads every value back at every level', async () => {
    expect(await settings.getOverrides(null)).toEqual({
      allowedUsers: [],
      maxCostPerJobUsd: 7.5,
      dailyCostCapUsd: 40,
      planApproval: false,
      planTasks: true,
      prReviewer: 'required',
      prOpenAs: 'ready',
      autoReview: true,
      autoAddress: true,
    });
    expect(await settings.getOverrides({ project: PROJECT })).toEqual({
      maxCostPerJobUsd: null,
      dailyCostCapUsd: 12,
      planApproval: true,
      planTasks: false,
      prReviewer: 'off',
      prOpenAs: 'draft',
      autoReview: false,
      autoAddress: false,
    });
    expect(await settings.getOverrides({ project: PROJECT, repo: REPO })).toEqual({ maxCostPerJobUsd: 3, prOpenAs: 'ready', autoReview: true });
    expect(await settings.effective({ project: PROJECT, repo: REPO })).toEqual({
      ...builtInDefaults(),
      maxCostPerJobUsd: 3,
      dailyCostCapUsd: 12,
      planApproval: true,
      planTasks: false,
      prReviewer: 'off',
      prOpenAs: 'ready',
      autoReview: true,
      autoAddress: false,
    });
    expect((await settings.jobSettings({ project: PROJECT, repo: REPO })).dailyCap).toEqual({ usd: 12, scope: { project: PROJECT } });
  });

  it('writes a change into the same rows, in the same form, and removes a row for "inherit" or no limit at the factory', async () => {
    await settings.setOverrides(null, { maxCostPerJobUsd: null, planApproval: true, prReviewer: 'off' });
    await settings.setOverrides({ project: PROJECT }, { maxCostPerJobUsd: 9, autoAddress: 'inherit', prOpenAs: 'ready' });
    await settings.setOverrides({ project: PROJECT, repo: REPO }, { maxCostPerJobUsd: null, autoReview: 'inherit' });

    const { 'max-cost-per-job-usd': removed, ...factoryRest } = FACTORY_ROWS;
    expect(removed).toBe('7.5');
    expect(await stored(null)).toEqual({ ...factoryRest, 'plan-approval': 'true', 'pr-reviewer': 'off' });
    const { 'auto-address': inherited, ...projectRest } = PROJECT_ROWS;
    expect(inherited).toBe('false');
    expect(await stored({ project: PROJECT, repo: '' })).toEqual({ ...projectRest, 'max-cost-per-job-usd': '9', 'pr-open-as': 'ready' });
    expect(await stored({ project: PROJECT, repo: REPO })).toEqual({ 'max-cost-per-job-usd': 'none', 'pr-open-as': 'ready' });
  });

  it('reads a row it cannot make sense of as not set, as before', async () => {
    await handle.db.update(settingsTable).set({ value: 'sometimes' }).where(eq(settingsTable.key, 'pr-reviewer'));
    await handle.db.update(settingsTable).set({ value: '-4' }).where(eq(settingsTable.key, 'daily-cost-cap-usd'));

    const factory = await settings.factoryValues();
    expect(factory.prReviewer).toBe(builtInDefaults().prReviewer);
    expect(factory.dailyCostCapUsd).toBeNull();
    expect(factory.planTasks).toBe(true);
  });
});
