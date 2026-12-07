// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { applyOverrides, builtInDefaults, exampleValues, simpleSettings } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { dailyCapFrom, defaultJobSettings, jobSettingsFrom, valuesAt, type StoredJobSettings } from './job-settings.js';

const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const SCOPE = { project: PROJECT, repo: REPO };

/** Nothing stored, with what a test gives. */
const stored = (overrides: Partial<StoredJobSettings> = {}): StoredJobSettings => ({ factoryRows: [], allowedUsers: [], overrideRows: [], project: undefined, repo: undefined, holdoutFolders: [], ...overrides });

describe('jobSettingsFrom', () => {
  it('gives the built-in defaults, no guidance, no commands and no cap in UTC when nothing is stored', () => {
    expect(jobSettingsFrom(stored(), SCOPE)).toEqual({
      values: builtInDefaults(),
      guidance: { factory: {}, project: {}, repo: {} },
      setupCommands: [],
      verifyCommands: [],
      holdoutCommands: [],
      holdoutFolder: null,
      jobEnvironment: [],
      warmUp: { commands: [], keyFiles: [], probe: null, paths: [] },
      holdoutFolders: [],
      dailyCap: null,
      dayZone: 'UTC',
    });
    expect(defaultJobSettings()).toEqual(jobSettingsFrom(stored(), SCOPE));
  });

  it("applies the factory's rows, then the project's, then the repo's, and leaves another repo's out", () => {
    const settings = jobSettingsFrom(
      stored({
        factoryRows: [
          { key: 'max-cost-per-job-usd', value: '5' },
          { key: 'pr-open-as', value: 'ready' },
          { key: 'model/plan', value: 'claude-sonnet-5-5' },
          { key: 'organization-url', value: 'https://dev.azure.com/example' },
        ],
        allowedUsers: ['owner@example.com'],
        overrideRows: [
          { repo: '', key: 'max-cost-per-job-usd', value: '2' },
          { repo: '', key: 'plan-approval', value: 'false' },
          { repo: REPO, key: 'pr-open-as', value: 'draft' },
          { repo: REPO, key: 'model/plan', value: 'none' },
          { repo: 'Another', key: 'auto-review', value: 'true' },
        ],
      }),
      SCOPE,
    );

    expect(settings.values).toEqual(
      valuesAt([
        { maxCostPerJobUsd: 5, prOpenAs: 'ready', models: { plan: 'claude-sonnet-5-5' }, allowedUsers: ['owner@example.com'] },
        { maxCostPerJobUsd: 2, planApproval: false },
        { prOpenAs: 'draft', models: { plan: null } },
      ]),
    );
    expect(settings.values).toMatchObject({ maxCostPerJobUsd: 2, planApproval: false, prOpenAs: 'draft', autoReview: false, allowedUsers: ['owner@example.com'] });
    expect(settings.values.models.plan).toBeNull();
  });

  it("reads a project's own level for a job given no repo", () => {
    const settings = jobSettingsFrom(
      stored({ overrideRows: [{ repo: '', key: 'plan-tasks', value: 'true' }, { repo: REPO, key: 'plan-tasks', value: 'false' }] }),
      { project: PROJECT },
    );
    expect(settings.values.planTasks).toBe(true);
    expect(settings.dailyCap).toBeNull();
  });

  it('gives the guidance of every level, the repo\'s commands, and the factory\'s time zone', () => {
    const settings = jobSettingsFrom(
      stored({
        factoryRows: [
          { key: 'guidance', value: JSON.stringify({ all: ' A story needs acceptance criteria. ', nonsense: 'dropped' }) },
          { key: 'time-zone', value: 'America/New_York' },
        ],
        project: { guidance: { review: 'Be strict about tests.' } },
        repo: { guidance: { all: 'Use pnpm.' }, setupCommands: ['npm ci'], verifyCommands: ['npm test', 'npm run lint'], holdoutCommands: ['pytest "$SIGIL_HOLDOUT_DIR"'], holdoutDir: '/srv/holdout/sandbox', jobEnvironment: ['CARGO_HOME=/opt/rust/cargo'], warmUp: null },
        holdoutFolders: ['/srv/holdout/other', '/srv/holdout/sandbox', '/srv/holdout/other'],
      }),
      SCOPE,
    );

    expect(settings.guidance).toEqual({ factory: { all: 'A story needs acceptance criteria.' }, project: { review: 'Be strict about tests.' }, repo: { all: 'Use pnpm.' } });
    expect(settings.setupCommands).toEqual(['npm ci']);
    expect(settings.verifyCommands).toEqual(['npm test', 'npm run lint']);
    expect(settings).toMatchObject({ holdoutCommands: ['pytest "$SIGIL_HOLDOUT_DIR"'], holdoutFolder: '/srv/holdout/sandbox', holdoutFolders: ['/srv/holdout/other', '/srv/holdout/sandbox'] });
    expect(settings.jobEnvironment).toEqual(['CARGO_HOME=/opt/rust/cargo']);
    expect(settings.dayZone).toBe('America/New_York');
  });

  it('reads no commands and no guidance from a repo that stores none, and UTC for a zone this server does not know', () => {
    const settings = jobSettingsFrom(
      stored({ factoryRows: [{ key: 'time-zone', value: 'Mars/Olympus_Mons' }, { key: 'guidance', value: 'not json' }], project: { guidance: null }, repo: { guidance: null, setupCommands: null, verifyCommands: null, holdoutCommands: null, holdoutDir: null, jobEnvironment: null, warmUp: null } }),
      SCOPE,
    );
    expect(settings).toMatchObject({ guidance: { factory: {}, project: {}, repo: {} }, setupCommands: [], verifyCommands: [], holdoutCommands: [], holdoutFolder: null, jobEnvironment: [], dayZone: 'UTC' });
  });

  it('takes the daily cap from the most specific level that sets one, with the level whose jobs count', () => {
    const at = (overrideRows: StoredJobSettings['overrideRows'], factoryCap?: string) =>
      jobSettingsFrom(stored({ overrideRows, factoryRows: factoryCap ? [{ key: 'daily-cost-cap-usd', value: factoryCap }] : [] }), SCOPE).dailyCap;

    expect(at([], '50')).toEqual({ usd: 50, scope: null });
    expect(at([{ repo: '', key: 'daily-cost-cap-usd', value: '10' }], '50')).toEqual({ usd: 10, scope: { project: PROJECT } });
    expect(at([{ repo: '', key: 'daily-cost-cap-usd', value: '10' }, { repo: REPO, key: 'daily-cost-cap-usd', value: '3' }], '50')).toEqual({ usd: 3, scope: SCOPE });
    // A repo that switches the cap off has none, whatever its project and the factory set.
    expect(at([{ repo: '', key: 'daily-cost-cap-usd', value: '10' }, { repo: REPO, key: 'daily-cost-cap-usd', value: 'none' }], '50')).toBeNull();
    expect(at([])).toBeNull();
  });
});

describe('dailyCapFrom', () => {
  it('is no cap with no levels, and none where no level sets one', () => {
    expect(dailyCapFrom([])).toBeNull();
    expect(dailyCapFrom([{ level: null, overrides: {} }, { level: { project: PROJECT }, overrides: { planApproval: true } }])).toBeNull();
  });
});

describe('valuesAt', () => {
  it('applies each level in turn, from the whole factory down', () => {
    expect(valuesAt([])).toEqual(builtInDefaults());
    const factory = valuesAt([{ prOpenAs: 'ready', maxCostPerJobUsd: 5 }]);
    expect(factory).toEqual({ ...builtInDefaults(), prOpenAs: 'ready', maxCostPerJobUsd: 5 });
    const repo = valuesAt([{ prOpenAs: 'ready', maxCostPerJobUsd: 5 }, { maxCostPerJobUsd: null, planTasks: true }, { prOpenAs: 'draft' }]);
    expect(repo).toEqual({ ...builtInDefaults(), prOpenAs: 'draft', maxCostPerJobUsd: null, planTasks: true });
    expect(repo).toEqual(applyOverrides(applyOverrides(factory, { maxCostPerJobUsd: null, planTasks: true }), { prOpenAs: 'draft' }));
  });

  // Every simple setting of the registry, one case each: a new entry is covered here without a new test.
  describe.each(simpleSettings())('for the simple setting %s', (key, entry) => {
    const [some, other] = exampleValues(entry).filter((value) => value !== entry.default) as unknown[];
    const another = other ?? entry.default;

    it('is the built-in default where no level sets it, and a level that sets nothing inherits it from the level above', () => {
      expect(valuesAt([{}])[key]).toEqual(entry.default);
      expect(valuesAt([{ [key]: some }])[key]).toEqual(some);
      expect(valuesAt([{ [key]: some }, {}])[key]).toEqual(some);
      expect(valuesAt([{ [key]: some }, {}, {}])[key]).toEqual(some);
    });

    it('is taken from the most specific level that sets it: the repo before its project, the project before the factory', () => {
      expect(valuesAt([{ [key]: some }, { [key]: another }])[key]).toEqual(another);
      expect(valuesAt([{ [key]: some }, { [key]: another }, { [key]: some }])[key]).toEqual(some);
      expect(valuesAt([{}, { [key]: some }, {}])[key]).toEqual(some);
    });
  });
});
