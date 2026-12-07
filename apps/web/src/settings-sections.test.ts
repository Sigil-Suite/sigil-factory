// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { builtInDefaults, INHERIT, modelWarning, SETTING_GROUPS, simpleSettings, type ScopeValues } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { sectionsOf } from './settings-levels.js';
import {
  ALL_EVENTS,
  findSections,
  findSettings,
  GROUP_SECTIONS,
  independentWarning,
  inForce,
  JOB_EVENTS,
  marked,
  ownItems,
  resetPatch,
  rowStates,
  rowWords,
  sectionCounts,
  settingRows,
  stageWarnings,
  valuesAt,
  warningsAt,
  type Levels,
} from './settings-sections.js';
import type { ProjectSettingsView, RepoSettingsView, SettingsView } from '@sigil-factory/shared';

const repoSettingsView = (name: string, over: Partial<RepoSettingsView> = {}): RepoSettingsView => ({ name, formerNames: [], missingSince: null, enabled: true, verifyCommands: [], setupCommands: [], holdoutCommands: [], holdoutFolder: null, jobEnvironment: [], warmUp: { commands: [], keyFiles: [], probe: null, paths: [] }, lastWarmUp: null, warmCaches: [], guidance: {}, overrides: {}, ...over });
const projectSettingsView = (name: string, repos: RepoSettingsView[], over: Partial<ProjectSettingsView> = {}): ProjectSettingsView => ({ name, formerNames: [], enabled: true, overrides: {}, guidance: {}, repos, ...over });
const settingsView = ({ factory, projects }: { factory: ScopeValues; projects: ProjectSettingsView[] }): SettingsView => ({
  organizationUrl: null,
  dashboardUrl: null,
  projects,
  guidance: {},
  factory,
  defaultModel: 'claude-sonnet-5-5',
  modelSuggestions: [],
  lastRefreshAt: null,
  refreshNotes: [],
  branding: { name: null, accent: null, logo: null, darkLogo: null, signature: null },
  timeZone: null,
  serverTimeZone: 'UTC',
  // What the rows here are worked out from leaves out the machine: the row of Jobs at once has its own tests, in the editor's.
  capacity: { cpus: 8, memoryMb: 16_384, hostCpus: 8, hostMemoryMb: 16_384, cgroupCpus: null, cgroupMemoryMb: null, perJob: { cpus: 0.5, memoryMb: 1024 }, basis: { kind: 'assumed' }, reserved: { cpus: 1, memoryMb: 1024 }, recommended: 14, tooSmall: false },
});

const values = (over: Partial<ScopeValues> = {}): ScopeValues => ({ ...builtInDefaults(), ...over });
const sandbox = (over: Parameters<typeof repoSettingsView>[1] = {}) => repoSettingsView('sandbox-api', { verifyCommands: ['npm test'], ...over });
const sigil = (over: Parameters<typeof projectSettingsView>[2] = {}, repo = sandbox()) => projectSettingsView('Contoso Labs', [repo], over);

/** The factory at its built-in values, except what is given; and the project and repo as given. */
const levels = ({ factory = {}, project = null, repo = null }: { factory?: Partial<ScopeValues>; project?: ReturnType<typeof sigil> | null; repo?: ReturnType<typeof sandbox> | null } = {}): Levels => ({
  view: settingsView({ factory: { ...builtInDefaults(), ...factory }, projects: project ? [project] : [] }),
  project,
  repo,
});

describe('the section of each group of the registry', () => {
  it('is given for every group, and every simple setting is in the section of its group', () => {
    for (const group of SETTING_GROUPS) {
      expect(sectionsOf('factory').own, group).toContain(GROUP_SECTIONS[group]);
    }
    const rows = settingRows('factory');
    for (const [key, entry] of simpleSettings()) {
      expect(rows.find((row) => row.id === key)?.section, key).toBe(GROUP_SECTIONS[entry.group]);
    }
  });
});

describe('the rows of a level', () => {
  it('are every setting of the whole factory, section by section, with who may start jobs first and the events last', () => {
    const rows = settingRows('factory');

    expect(rows[0]).toEqual({ id: 'access', of: { kind: 'access' }, label: 'Whose tags start a job', section: 'access', group: null, help: null });
    expect(rows.filter((row) => row.section === 'models').map((row) => row.id)).toEqual([
      'model-triage',
      'model-refine',
      'model-plan',
      'model-implement',
      'model-review',
      'model-fix',
      'model-address',
      'model-test',
      'model-release-notes',
      'requireExactModels',
      'independentChecking',
    ]);
    expect(rows.filter((row) => row.section === 'notifications').map((row) => row.label)).toEqual([...ALL_EVENTS.map((event) => event.label), "Direct message to the work item's owner"]);
    expect([...new Set(rows.map((row) => row.section))]).toEqual(['access', 'models', 'plans', 'safety', 'capacity', 'spending', 'notifications']);
    expect(rows.filter((row) => row.section === 'capacity').map((row) => row.id)).toEqual(['jobsAtOnce', 'warmCachesGb']);
    expect(rows.find((row) => row.id === 'allowUnsandboxedAgents')?.group).toBe('Agent sandbox');
    expect(rows.find((row) => row.id === 'planApproval')?.help).toMatch(/^A plan always waits/);
  });

  it('leave out what only the whole factory sets for a project, and what a project decides for its repos for a repo', () => {
    const project = settingRows('project').map((row) => row.id);
    const repo = settingRows('repo').map((row) => row.id);

    expect(project).not.toContain('allowUnsandboxedAgents');
    expect(project).toContain('planWorkItemType');
    expect(repo).not.toContain('planWorkItemType');
    expect(repo).not.toContain('planFallbackToTask');
    expect(settingRows('repo').filter((row) => row.of.kind === 'notify').map((row) => row.label)).toEqual(JOB_EVENTS.map((event) => event.label));
    expect(repo).toContain('directMessageOwner');
  });

  it('name a setting as its level does, with the zone of its days when one is given', () => {
    expect(settingRows('factory', 'Europe/Paris').find((row) => row.id === 'dailyCostCapUsd')?.label).toBe('Most all jobs may cost per day (Europe/Paris)');
    expect(settingRows('project').find((row) => row.id === 'dailyCostCapUsd')?.label).toBe('Most its jobs may cost per day');
  });
});

describe('a value in words', () => {
  it('words each kind of simple setting by its entry', () => {
    expect(rowWords({ kind: 'simple', key: 'planTasks' }, values({ planTasks: true }), 'm')).toEqual({ text: 'Create child tasks', code: false });
    expect(rowWords({ kind: 'simple', key: 'planTasks' }, values(), 'm').text).toBe('Do not create child tasks');
    expect(rowWords({ kind: 'simple', key: 'prOpenAs' }, values({ prOpenAs: 'ready' }), 'm').text).toBe('Open pull requests ready for review');
    expect(rowWords({ kind: 'simple', key: 'prOpenAs' }, { ...values(), prOpenAs: 'unknown' as 'ready' }, 'm').text).toBe('unknown');
    expect(rowWords({ kind: 'simple', key: 'maxCostPerJobUsd' }, values(), 'm').text).toBe('No limit');
    expect(rowWords({ kind: 'simple', key: 'dailyCostCapUsd' }, values({ dailyCostCapUsd: 40 }), 'm').text).toBe('$40.00');
    expect(rowWords({ kind: 'simple', key: 'protectedPaths' }, values(), 'm')).toEqual({ text: 'No protected paths', code: false });
    expect(rowWords({ kind: 'simple', key: 'protectedPaths' }, values({ protectedPaths: ['infra/**', 'docs/legal'] }), 'm')).toEqual({ text: 'infra/**, docs/legal', code: true });
    expect(rowWords({ kind: 'simple', key: 'protectedPaths' }, values({ protectedPaths: ['a', 'b', 'c', 'd', 'e'] }), 'm').text).toBe('a, b, c and 2 more');
    expect(rowWords({ kind: 'simple', key: 'planWorkItemType' }, values(), 'm')).toEqual({ text: 'Plan', code: true });
  });

  it('words who may start jobs, a model and an event', () => {
    expect(rowWords({ kind: 'access' }, values({ allowAnyone: true }), 'm').text).toBe('Anyone in the organization');
    expect(rowWords({ kind: 'access' }, values(), 'm').text).toBe('Nobody listed');
    expect(rowWords({ kind: 'access' }, values({ allowedUsers: ['ana@example.com'] }), 'm').text).toBe('1 person listed');
    expect(rowWords({ kind: 'access' }, values({ allowedUsers: ['a', 'b'] }), 'm').text).toBe('2 people listed');
    expect(rowWords({ kind: 'model', stage: 'plan' }, values(), 'claude-sonnet-5-5')).toEqual({ text: 'claude-sonnet-5-5 (default)', code: true });
    expect(rowWords({ kind: 'model', stage: 'plan' }, values({ models: { ...builtInDefaults().models, plan: 'claude-opus-5-5' } }), 'm').text).toBe('claude-opus-5-5');
    expect(rowWords({ kind: 'notify', event: 'job-failed' }, values(), 'm').text).toBe('Sent');
    expect(rowWords({ kind: 'notify', event: 'job-cancelled' }, values(), 'm').text).toBe('Not sent');
  });
});

describe('putting a row back to the level above', () => {
  it('sends "inherit" for what the row is, as choosing "Same as …" does', () => {
    expect(resetPatch({ kind: 'simple', key: 'prOpenAs' })).toEqual({ prOpenAs: INHERIT });
    expect(resetPatch({ kind: 'access' })).toEqual({ allowAnyone: INHERIT, allowedUsers: INHERIT });
    expect(resetPatch({ kind: 'model', stage: 'review' })).toEqual({ models: { review: INHERIT } });
    expect(resetPatch({ kind: 'notify', event: 'job-failed' })).toEqual({ notifyEvents: { 'job-failed': INHERIT } });
  });
});

describe('the rows of a level, with their values', () => {
  const row = (all: ReturnType<typeof rowStates>, id: string) => all.find((entry) => entry.id === id)!;

  it('say for the whole factory whether each value is the built-in one or one set there', () => {
    const rows = rowStates(levels({ factory: { autoReview: true } }));

    expect(row(rows, 'autoReview')).toMatchObject({ value: 'Review pull requests automatically', source: 'Set here', set: true, above: null });
    expect(row(rows, 'prOpenAs')).toMatchObject({ value: 'Open pull requests as drafts', source: 'Default', set: false, above: null });
  });

  it('say for a project whether each value is its own, the factory\'s or the built-in one, and what the factory gives', () => {
    const project = sigil({ overrides: { prOpenAs: 'ready' } });
    const rows = rowStates(levels({ factory: { autoReview: true }, project }));

    expect(row(rows, 'prOpenAs')).toMatchObject({ value: 'Open pull requests ready for review', source: 'Set here', set: true, above: 'Open pull requests as drafts' });
    expect(row(rows, 'autoReview')).toMatchObject({ source: 'Factory', set: false, above: 'Review pull requests automatically' });
    expect(row(rows, 'planTasks')).toMatchObject({ source: 'Default', set: false });
  });

  it('say for a repo when its value is its project\'s, by the project\'s name', () => {
    const repo = sandbox({ overrides: { models: { review: 'claude-opus-5-5' } } });
    const project = sigil({ overrides: { prOpenAs: 'ready', allowAnyone: true } }, repo);
    const rows = rowStates(levels({ factory: { autoReview: true }, project, repo }));

    expect(row(rows, 'prOpenAs')).toMatchObject({ source: 'Contoso Labs', above: 'Open pull requests ready for review' });
    expect(row(rows, 'access')).toMatchObject({ value: 'Anyone in the organization', source: 'Contoso Labs' });
    expect(row(rows, 'autoReview')).toMatchObject({ source: 'Factory' });
    expect(row(rows, 'model-review')).toMatchObject({ value: 'claude-opus-5-5', source: 'Set here', above: 'claude-sonnet-5-5 (default)' });
    expect(row(rows, 'notify-job-failed')).toMatchObject({ value: 'Sent', source: 'Default' });
  });

  it('are worked out from the values in force at each level', () => {
    const repo = sandbox({ overrides: { prReviewer: 'required' } });
    const project = sigil({ overrides: { prOpenAs: 'ready' } }, repo);
    const at = valuesAt(levels({ project, repo }));

    expect(at.project?.prOpenAs).toBe('ready');
    expect(at.here).toMatchObject({ prOpenAs: 'ready', prReviewer: 'required' });
    expect(valuesAt(levels()).project).toBeNull();
  });
});

describe('what a project or a repo sets for itself', () => {
  it('is nothing for the whole factory', () => {
    expect(ownItems(levels({ factory: { autoReview: true } }))).toEqual([]);
  });

  it('is each own setting with what the level above gives and how to put it back, its guidance and its commands, in the order of the sections', () => {
    const repo = sandbox({
      overrides: { protectedPaths: ['infra/**'], prOpenAs: 'ready', allowAnyone: true },
      guidance: { all: 'Use npm.\nNot yarn.\nAsk first.\nKeep it short.' },
      setupCommands: ['npm ci'],
      verifyCommands: ['npm run lint', 'npm test'],
      holdoutCommands: ['pytest "$SIGIL_HOLDOUT_DIR"'],
      holdoutFolder: '/srv/holdout/sandbox-api',
      jobEnvironment: ['CARGO_HOME=/opt/rust/cargo', 'WGPU_BACKEND=vulkan'],
      warmUp: { commands: ['cargo fetch --locked', 'cargo build --locked'], keyFiles: ['Cargo.lock'], probe: null, paths: [{ path: 'cargo', mode: 'copy', to: 'home' }] },
    });
    const items = ownItems(levels({ project: sigil({}, repo), repo }));

    expect(items.map((item) => [item.label, item.value, item.above, item.section])).toEqual([
      ['Whose tags start a job', 'Anyone in the organization', 'Nobody listed', 'access'],
      ['Guidance: Every stage', '4 lines', null, 'guidance'],
      ['Setup commands', 'npm ci', null, 'commands'],
      ['Verification commands', 'npm run lint · npm test', null, 'commands'],
      ['Holdout commands', 'pytest "$SIGIL_HOLDOUT_DIR"', null, 'commands'],
      ['Holdout folder', '/srv/holdout/sandbox-api', null, 'commands'],
      ['Environment', 'CARGO_HOME=/opt/rust/cargo · WGPU_BACKEND=vulkan', null, 'commands'],
      ['Warm-up', 'cargo fetch --locked · cargo build --locked', null, 'commands'],
      ['Draft or ready pull request', 'Open pull requests ready for review', 'Open pull requests as drafts', 'plans'],
      ['Paths the agent may not change', 'infra/**', 'No protected paths', 'safety'],
    ]);
    expect(items.find((item) => item.id === 'prOpenAs')?.reset).toEqual({ prOpenAs: INHERIT });
    expect(items.find((item) => item.id === 'guidance-all')?.reset).toBeNull();
    expect(sectionCounts(items)).toEqual({ access: 1, guidance: 1, commands: 6, plans: 1, safety: 1 });
  });

  it('has no commands for a project, nor a list of commands that is empty', () => {
    const repo = sandbox({ verifyCommands: [] });
    expect(ownItems(levels({ project: sigil({ guidance: { plan: 'Short.' } }, repo) })).map((item) => item.label)).toEqual(['Guidance: Plan only']);
    expect(ownItems(levels({ project: sigil({}, repo), repo }))).toEqual([]);
    expect(sectionCounts([])).toEqual({});
  });
});

describe('what is in force at a level', () => {
  it('says who may start jobs, the models, the daily cap and where it comes from, and how many events are sent', () => {
    const project = sigil({ overrides: { dailyCostCapUsd: 40 } });

    expect(inForce(levels({ project, repo: project.repos[0]! }))).toEqual([
      ['Who may start jobs', 'Nobody listed', false],
      ['Models', 'claude-sonnet-5-5', true],
      ['Daily cap', '$40.00 (Contoso Labs)', false],
      ['Notifications', '2 of 3 events sent', false],
    ]);
    expect(inForce(levels({ project }))[2]).toEqual(['Daily cap', '$40.00', false]);
    expect(inForce(levels({ factory: { dailyCostCapUsd: 25 }, project: sigil() }))[2]).toEqual(['Daily cap', '$25.00 (the factory)', false]);
    expect(inForce(levels({ project: sigil() }))[2]).toEqual(['Daily cap', 'No cap', false]);
    expect(inForce(levels({ factory: { models: { ...builtInDefaults().models, review: 'claude-opus-5-5' } }, project: sigil() }))[1]).toEqual(['Models', 'claude-sonnet-5-5, claude-opus-5-5', true]);
  });
});

describe('what a level warns of', () => {
  const models = (over: Partial<ScopeValues['models']>) => ({ ...builtInDefaults().models, ...over });

  it('marks a stage on a model that is not an exact version, and a checking stage on implement\'s model under independent checking', () => {
    const at = values({ independentChecking: true, models: models({ review: 'sonnet', test: 'claude-opus-5-5', implement: 'claude-opus-5-5' }) });

    expect(stageWarnings(at, 'review', 'claude-sonnet-5-5')).toEqual({ notExact: modelWarning('sonnet'), sameAsImplement: null });
    expect(stageWarnings(at, 'test', 'claude-sonnet-5-5')).toEqual({ notExact: null, sameAsImplement: independentWarning('Add tests', 'claude-opus-5-5') });
    expect(stageWarnings(at, 'plan', 'claude-sonnet-5-5')).toEqual({ notExact: null, sameAsImplement: null });
    expect(stageWarnings({ ...at, independentChecking: false }, 'test', 'claude-sonnet-5-5').sameAsImplement).toBeNull();
  });

  it('suggests another model than the one in use', () => {
    expect(independentWarning('Review', 'claude-sonnet-5-5')).toContain('such as claude-fable-5-2.');
    expect(independentWarning('Review', 'claude-opus-5-5')).toContain('such as claude-sonnet-5-5.');
  });

  it('names a repo the factory would publish from unchecked, in its own warnings and in its project\'s', () => {
    const repo = sandbox({ verifyCommands: [] });
    const project = sigil({}, repo);

    expect(warningsAt(levels({ project, repo }))).toEqual(['No verification commands: the factory publishes without checking the result itself.']);
    expect(warningsAt(levels({ project }))).toEqual(['sandbox-api: No verification commands: the factory publishes without checking the result itself.']);
    expect(warningsAt(levels({ project: sigil() }))).toEqual([]);
    expect(warningsAt(levels())).toEqual([]);
  });

  it('names each stage\'s model warnings', () => {
    const project = sigil({ overrides: { independentChecking: true, models: { review: 'sonnet', implement: 'sonnet' } } });

    expect(warningsAt(levels({ project }))).toEqual([`Implement: ${modelWarning('sonnet')}`, `Review: ${modelWarning('sonnet')}`, independentWarning('Review', 'sonnet')]);
  });
});

describe('a search of the settings', () => {
  const rows = rowStates(levels());

  it('finds a setting by its name, ignoring case, or else by its help, without the marks of code', () => {
    expect(findSettings(rows, ' COST ').map((entry) => [entry.row.label, entry.in])).toEqual([
      ['Most one job may cost', 'name'],
      ['Most all jobs may cost per day', 'name'],
    ]);
    expect(findSettings(rows, 'spending limits').map((entry) => [entry.row.label, entry.in])).toEqual([
      ['Automatic review of a new pull request', 'help'],
      ['Fix conflicts automatically', 'help'],
    ]);
    expect(findSettings(rows, 'factory:plan-task').map((entry) => entry.row.id)).toEqual(['planTasks']);
  });

  it('finds nothing for a search of only spaces, or of what no setting says', () => {
    expect(findSettings(rows, '   ')).toEqual([]);
    expect(findSettings(rows, 'zebra')).toEqual([]);
  });

  it('finds the sections of the level whose name holds the search, but never the Overview', () => {
    expect(findSections('factory', 'zone')).toEqual(['time-zone']);
    expect(findSections('repo', 'zone')).toEqual([]);
    expect(findSections('project', 'over')).toEqual([]);
    expect(findSections('factory', ' ')).toEqual([]);
  });

  it('marks each place the text holds the search, ignoring case', () => {
    expect(marked('Most one job may cost', 'cost')).toEqual([
      { text: 'Most one job may ', mark: false },
      { text: 'cost', mark: true },
    ]);
    expect(marked('Plan, plan', 'PLAN')).toEqual([
      { text: 'Plan', mark: true },
      { text: ', ', mark: false },
      { text: 'plan', mark: true },
    ]);
    expect(marked('Models', 'x')).toEqual([{ text: 'Models', mark: false }]);
    expect(marked('Models', '')).toEqual([{ text: 'Models', mark: false }]);
  });
});
