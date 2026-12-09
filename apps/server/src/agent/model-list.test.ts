// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { KNOWN_MODELS, STAGES, type ClaudeModelEntry, type Stage } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import {
  cheapestModel,
  claudeModelsView,
  exactIdOf,
  familyOf,
  isOffered,
  modelEntries,
  modelFindings,
  modelListReport,
  modelSuggestions,
  modelVersion,
  newerInFamily,
  newestOfFamily,
  nextRefreshAt,
  offeredIds,
  parseModelList,
  parseRefreshRecord,
  REFRESH_SAID,
  testModels,
  tooSoonMessage,
  type RefreshRecord,
  type StageModelsAt,
} from './model-list.js';
import { DEFAULT_MODEL, PROBE_MODEL } from './models.js';
import { BUILT_IN_LIST, LIVE_LIST } from './testing.js';

const NOW = Date.UTC(2026, 10, 27, 12, 0);
const only = (...values: string[]): ClaudeModelEntry[] => values.map((value) => ({ value, displayName: value }));
/** Every stage on the default model, except those given. */
const models = (over: Partial<Record<Stage, string | null>> = {}): Record<Stage, string | null> => ({ ...(Object.fromEntries(STAGES.map((stage) => [stage, null])) as Record<Stage, null>), ...over });
const factory = (over: Partial<Record<Stage, string | null>> = {}): StageModelsAt => ({ where: null, parent: null, models: models(over) });
const record = (over: Partial<RefreshRecord> = {}): RefreshRecord => ({ at: NOW, outcome: 'fetched', message: 'Claude listed 14 models.', credentialKind: 'subscription-token', ...over });

describe('the exact IDs on the list', () => {
  it('stand for each entry by the model its shorthand resolves to, or its own ID, without a suffix', () => {
    expect(exactIdOf({ value: 'opus', resolvedModel: 'claude-opus-5-5' })).toBe('claude-opus-5-5');
    expect(exactIdOf({ value: 'claude-fable-5-2[1m]', resolvedModel: 'claude-fable-5-2' })).toBe('claude-fable-5-2');
    expect(exactIdOf({ value: 'claude-fable-5-2[1m]' })).toBe('claude-fable-5-2');
    expect(exactIdOf({ value: 'claude-opus-4-8', resolvedModel: '  ' })).toBe('claude-opus-4-8');
  });

  it('are each listed once, in the order of the list', () => {
    expect(offeredIds(LIVE_LIST)).toEqual([
      'claude-opus-5-5',
      'claude-fable-5-2',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'claude-fable-5-1',
      'claude-haiku-4-5-20251001',
      'claude-sonnet-5',
      'claude-opus-5',
      'claude-fable-5',
      'claude-opus-4-8',
      'claude-opus-4-7',
      'claude-opus-4-6',
      'claude-sonnet-4-6',
    ]);
  });

  it('keep only the entries that name a model, each with every field as given', () => {
    const kept = modelEntries([{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', supportsFastMode: true }, { value: '' }, { displayName: 'No ID' }, null, 'opus', 7]);

    expect(kept).toEqual([{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', supportsFastMode: true }]);
    expect(modelEntries({ value: 'opus' })).toEqual([]);
    expect(modelEntries(undefined)).toEqual([]);
  });
});

describe('whether a model is offered', () => {
  it('compares exact IDs without a suffix or case, and counts a shorthand on the list', () => {
    expect(isOffered('claude-opus-5-5', LIVE_LIST)).toBe(true);
    expect(isOffered('Claude-Opus-5-5[1m]', LIVE_LIST)).toBe(true);
    expect(isOffered('claude-haiku-4-5-20251001', LIVE_LIST)).toBe(true);
    expect(isOffered('opus', LIVE_LIST)).toBe(true);
    expect(isOffered('claude-fable-5-2[1m]', BUILT_IN_LIST)).toBe(true);
  });

  it('does not count a model that is not on the list, or a shorthand that is not', () => {
    expect(isOffered('claude-opus-4-5', LIVE_LIST)).toBe(false);
    expect(isOffered('claude-haiku-4-5', LIVE_LIST)).toBe(false);
    expect(isOffered('opusplan', LIVE_LIST)).toBe(false);
    expect(isOffered('mythos', LIVE_LIST)).toBe(false);
  });
});

describe("a model's family and version", () => {
  it('are read from claude-<family>-<major>[-<minor>][-<date>]', () => {
    expect(modelVersion('claude-opus-5-5')).toEqual({ family: 'opus', major: 5, minor: 5, date: null });
    expect(modelVersion('claude-opus-6')).toEqual({ family: 'opus', major: 6, minor: 0, date: null });
    expect(modelVersion('claude-haiku-4-5-20251001')).toEqual({ family: 'haiku', major: 4, minor: 5, date: '20251001' });
    expect(modelVersion('claude-sonnet-4-20250514')).toEqual({ family: 'sonnet', major: 4, minor: 0, date: '20250514' });
    expect(modelVersion('Claude-Fable-5-2[1m]')).toEqual({ family: 'fable', major: 5, minor: 2, date: null });
  });

  it('are not read from a shorthand or an older form', () => {
    expect(modelVersion('opus')).toBeNull();
    expect(modelVersion('claude-3-5-sonnet-20241022')).toBeNull();
    expect(modelVersion('claude-opus-5-5-latest')).toBeNull();
  });

  it('give the family of a shorthand that names one', () => {
    expect(familyOf('claude-sonnet-5')).toBe('sonnet');
    expect(familyOf('opus')).toBe('opus');
    expect(familyOf('Haiku')).toBe('haiku');
    expect(familyOf('default')).toBeNull();
    expect(familyOf('gpt-5')).toBeNull();
  });
});

describe('a newer model of the same family', () => {
  it('is the newest of the family on the list at a later version', () => {
    expect(newerInFamily('claude-opus-4-8', LIVE_LIST)).toBe('claude-opus-5-5');
    expect(newerInFamily('claude-opus-5', LIVE_LIST)).toBe('claude-opus-5-5');
    expect(newerInFamily('claude-fable-5-1', LIVE_LIST)).toBe('claude-fable-5-2');
    expect(newerInFamily('claude-haiku-4-5-20251001', LIVE_LIST)).toBe('claude-haiku-5-5');
    // An older model than any on the list, and one no longer on it, still have the newest.
    expect(newerInFamily('claude-sonnet-4-5', LIVE_LIST)).toBe('claude-sonnet-5-5');
  });

  it('is none for the newest, for another family, for a shorthand, and for a later snapshot of the same version', () => {
    expect(newerInFamily('claude-opus-5-5', LIVE_LIST)).toBeNull();
    expect(newerInFamily('claude-mythos-1', LIVE_LIST)).toBeNull();
    expect(newerInFamily('opus', LIVE_LIST)).toBeNull();
    expect(newerInFamily('claude-haiku-4-5-20250101', only('claude-haiku-4-5-20251001', 'claude-haiku-4-5'))).toBeNull();
  });

  it('prefers the ID without a date at one version, then the later snapshot', () => {
    expect(newestOfFamily('haiku', only('claude-haiku-4-5-20250101', 'claude-haiku-4-5', 'claude-haiku-4-5-20251001'))).toBe('claude-haiku-4-5');
    expect(newestOfFamily('haiku', only('claude-haiku-4-5-20250101', 'claude-haiku-4-5-20251001'))).toBe('claude-haiku-4-5-20251001');
    expect(newestOfFamily('haiku', only('claude-haiku-4-5-20251001', 'claude-haiku-4-5-20250101'))).toBe('claude-haiku-4-5-20251001');
    expect(newestOfFamily('fable', only('claude-opus-5'))).toBeNull();
  });
});

describe('the cheapest model, for the credential test', () => {
  it("is the model the haiku shorthand resolves to", () => {
    expect(cheapestModel(LIVE_LIST)).toBe('claude-haiku-5-5');
    expect(cheapestModel([{ value: 'haiku', resolvedModel: 'claude-haiku-6' }, ...only('claude-haiku-7')])).toBe('claude-haiku-6');
  });

  it('else the newest of the cheapest family on the list', () => {
    expect(cheapestModel(only('claude-opus-5-5', 'claude-haiku-4-5-20251001', 'claude-haiku-5'))).toBe('claude-haiku-5');
    expect(cheapestModel(only('claude-opus-5-5', 'claude-sonnet-5', 'claude-fable-5-2'))).toBe('claude-sonnet-5');
    expect(cheapestModel(only('claude-opus-5-5', 'claude-fable-5-2'))).toBe('claude-fable-5-2');
    expect(cheapestModel(only('claude-opus-5-5', 'claude-opus-6'))).toBe('claude-opus-6');
    // The built-in list's haiku names no model it resolves to.
    expect(cheapestModel(only('haiku', 'claude-sonnet-5-5'))).toBe('claude-sonnet-5-5');
  });

  it('else, and while no list is stored, the probe model', () => {
    expect(cheapestModel(null)).toBe(PROBE_MODEL);
    expect(cheapestModel(only('claude-mythos-1'))).toBe(PROBE_MODEL);
  });

  it('is tried first, and the default once after it, unless it is the default', () => {
    expect(testModels(LIVE_LIST)).toEqual(['claude-haiku-5-5', DEFAULT_MODEL]);
    expect(testModels(null)).toEqual([PROBE_MODEL, DEFAULT_MODEL]);
    expect(testModels(only(DEFAULT_MODEL))).toEqual([DEFAULT_MODEL]);
  });
});

describe("the model boxes' suggestions", () => {
  it('are the exact IDs, newest first within a family, the families in the order the list names them, with their names', () => {
    expect(modelSuggestions(LIVE_LIST)).toEqual([
      { id: 'claude-opus-5-5', name: 'Opus 5.5' },
      { id: 'claude-opus-5', name: 'Opus 5' },
      { id: 'claude-opus-4-8', name: 'Opus 4.8' },
      { id: 'claude-opus-4-7', name: 'Opus 4.7' },
      { id: 'claude-opus-4-6', name: 'Opus 4.6' },
      { id: 'claude-fable-5-2', name: 'Fable 5.2' },
      { id: 'claude-fable-5-1', name: 'Fable 5.1' },
      { id: 'claude-fable-5', name: 'Fable 5' },
      { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5' },
      { id: 'claude-sonnet-5', name: 'Sonnet 5' },
      { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6' },
      { id: 'claude-haiku-5-5', name: 'Haiku 5.5' },
      { id: 'claude-haiku-4-5-20251001', name: 'Haiku 4.5' },
    ]);
  });

  it("name an exact ID by its own entry first, then by a shorthand other than default's, and put an ID whose version cannot be read last", () => {
    const list: ClaudeModelEntry[] = [
      { value: 'default', resolvedModel: 'claude-opus-6', displayName: 'Default (recommended)' },
      { value: 'claude-3-5-sonnet-20241022', displayName: 'Old Sonnet' },
      { value: 'claude-sonnet-5', displayName: '' },
      { value: 'opus', resolvedModel: 'claude-opus-6', displayName: 'Opus 6' },
      { value: 'claude-opus-6', displayName: 'Claude Opus 6' },
      { value: 'claude-fable-5', resolvedModel: 'claude-fable-5' },
      { value: 'only-default', resolvedModel: 'claude-haiku-6' },
      { value: 'default-two', resolvedModel: 'claude-haiku-6', displayName: 'Haiku 6' },
    ];
    expect(modelSuggestions(list)).toEqual([
      { id: 'claude-opus-6', name: 'Claude Opus 6' },
      { id: 'claude-sonnet-5', name: null },
      { id: 'claude-fable-5', name: null },
      { id: 'claude-haiku-6', name: 'Haiku 6' },
      { id: 'claude-3-5-sonnet-20241022', name: 'Old Sonnet' },
    ]);
    expect(modelSuggestions([{ value: 'default', resolvedModel: 'claude-opus-6', displayName: 'Default (recommended)' }])).toEqual([{ id: 'claude-opus-6', name: 'Default (recommended)' }]);
  });

  it('are the built-in list while no list is stored', () => {
    expect(modelSuggestions(null)).toEqual(KNOWN_MODELS.map((id) => ({ id, name: null })));
  });
});

describe('the stored list and the record of the last refresh', () => {
  it('read back what was stored', () => {
    const list = { fetchedAt: NOW, credentialKind: 'api-key', models: LIVE_LIST };
    expect(parseModelList(JSON.stringify(list))).toEqual(list);
    expect(parseRefreshRecord(JSON.stringify(record()))).toEqual(record());
    expect(parseRefreshRecord(JSON.stringify(record({ outcome: 'no-credential', credentialKind: null })))).toEqual(record({ outcome: 'no-credential', credentialKind: null }));
  });

  it('are nothing when none is stored or what is stored cannot be read', () => {
    for (const stored of [undefined, 'null', '{', '[]', JSON.stringify({ fetchedAt: 'today', credentialKind: 'api-key', models: LIVE_LIST }), JSON.stringify({ fetchedAt: NOW, credentialKind: 'password', models: LIVE_LIST }), JSON.stringify({ fetchedAt: NOW, credentialKind: 'api-key', models: [] })]) {
      expect(parseModelList(stored), stored).toBeNull();
    }
    for (const stored of [undefined, '{', JSON.stringify({ at: NOW, outcome: 'maybe', message: '' }), JSON.stringify({ at: NOW, outcome: 'fetched' }), JSON.stringify({ outcome: 'fetched', message: '' })]) {
      expect(parseRefreshRecord(stored), stored).toBeNull();
    }
    expect(parseRefreshRecord(JSON.stringify({ ...record(), credentialKind: 'password' }))?.credentialKind).toBeNull();
  });
});

describe('when the list may be fetched again', () => {
  it('is 10 minutes after the last refresh that reached Claude', () => {
    expect(nextRefreshAt(null, NOW)).toBeNull();
    expect(nextRefreshAt(record({ at: NOW - 60_000 }), NOW)).toBe(NOW + 9 * 60_000);
    expect(nextRefreshAt(record({ at: NOW - 60_000, outcome: 'refused' }), NOW)).toBe(NOW + 9 * 60_000);
    expect(nextRefreshAt(record({ at: NOW - 10 * 60_000 + 1 }), NOW)).toBe(NOW + 1);
    expect(nextRefreshAt(record({ at: NOW - 10 * 60_000 }), NOW)).toBeNull();
    expect(nextRefreshAt(record({ at: NOW - 60_000, outcome: 'no-credential' }), NOW)).toBeNull();
  });

  it('is said in minutes', () => {
    expect(tooSoonMessage(NOW + 9 * 60_000 + 1, NOW)).toBe(
      'The list of Claude models was refreshed less than 10 minutes ago, and is refreshed at most that often, except when a Claude credential changes. Try again in 10 minutes.',
    );
    expect(tooSoonMessage(NOW + 20_000, NOW)).toContain('Try again in a minute.');
  });

  it('says how a refresh ended', () => {
    expect(REFRESH_SAID.fetched('subscription-token', 14)).toBe('Claude listed 14 models for the Claude subscription token.');
    expect(REFRESH_SAID.fetched('api-key', 1)).toBe('Claude listed 1 model for the Claude API key.');
    expect(REFRESH_SAID.refused('api-key', 'Claude refused the API key.')).toBe('The Claude API key did not pass its test, so the list of models was kept as it was. Claude refused the API key.');
    expect(REFRESH_SAID.failed('api-key', 'Claude listed no models')).toBe('The Claude API key passed its test, but Claude listed no models, so the list of models was kept as it was.');
    expect(REFRESH_SAID.noCredential('No Claude credential has been stored yet')).toBe('No Claude credential has been stored yet, so the list of models was not fetched.');
  });
});

describe("what the Health screen says of the stages' models", () => {
  it('says nothing while no list is stored', () => {
    expect(modelFindings([factory({ review: 'claude-opus-1' })], null)).toEqual({ notOffered: [], newer: [] });
  });

  it('says nothing when every model is on the list and the newest of its family', () => {
    expect(modelFindings([factory({ review: 'claude-sonnet-5-5', plan: 'opus' })], LIVE_LIST)).toEqual({ notOffered: [], newer: [] });
  });

  it('names a stage, the level and a model that is not on the list, with the newest of its family to choose instead', () => {
    const levels: StageModelsAt[] = [
      factory({ review: 'claude-sonnet-4-5' }),
      { where: 'Contoso Labs', parent: 0, models: models({ review: 'claude-sonnet-4-5', implement: 'claude-opus-4-1' }) },
      { where: 'Contoso Labs / Sigil Docs', parent: 1, models: models({ review: 'claude-sonnet-4-5', implement: 'claude-opus-4-1', test: 'gpt-5' }) },
    ];

    expect(modelFindings(levels, LIVE_LIST).notOffered).toEqual([
      'Implement runs on claude-opus-4-1 in Contoso Labs, which is not among the models Claude offers. Choose claude-opus-5-5 instead.',
      'Review runs on claude-sonnet-4-5 for the whole factory, which is not among the models Claude offers. Choose claude-sonnet-5-5 instead.',
      'Add tests runs on gpt-5 in Contoso Labs / Sigil Docs, which is not among the models Claude offers. Choose one of the models Claude offers.',
    ]);
  });

  it('notes a stage whose model has a newer one of its family on the list, once at the level that chose it', () => {
    const levels: StageModelsAt[] = [factory({ review: 'claude-opus-4-8' }), { where: 'Contoso Labs', parent: 0, models: models({ review: 'claude-opus-4-8' }) }];

    expect(modelFindings(levels, LIVE_LIST)).toEqual({ notOffered: [], newer: ['Review runs on claude-opus-4-8 for the whole factory; claude-opus-5-5 is a newer Opus model on offer.'] });
  });

  it('warns once of a default model that is not on the list, naming the stages on it, and says to set each stage for the whole factory', () => {
    const levels: StageModelsAt[] = [factory({ ...models({}), ...Object.fromEntries(STAGES.map((stage) => [stage, 'claude-sonnet-5-5'])), plan: null }), { where: 'Contoso Labs', parent: 0, models: { ...models(Object.fromEntries(STAGES.map((stage) => [stage, 'claude-sonnet-5-5']))), review: null } }];
    const list = only('claude-opus-6', 'claude-sonnet-5-5');

    expect(modelFindings(levels, list).notOffered).toEqual([
      `The default model, ${DEFAULT_MODEL}, is not among the models Claude offers. Plan and Review run on it. It does not change by itself: set each stage's model for the whole factory, such as claude-opus-6.`,
    ]);
    expect(modelFindings([factory({ plan: null, ...Object.fromEntries(STAGES.filter((stage) => stage !== 'plan').map((stage) => [stage, 'claude-sonnet-5-5'])) })], list).notOffered[0]).toContain('Plan runs on it.');
    expect(modelFindings([factory(Object.fromEntries(STAGES.map((stage) => [stage, 'claude-sonnet-5-5'])))], only('claude-sonnet-5-5')).notOffered).toEqual([
      `The default model, ${DEFAULT_MODEL}, is not among the models Claude offers. No stage runs on it now. It does not change by itself: set each stage's model for the whole factory.`,
    ]);
    expect(modelFindings([factory()], list, 'claude-mythos-1').notOffered[0]).toContain('set each stage\'s model for the whole factory.');
  });

  it('notes a newer model of the default model\'s family while a stage runs on the default', () => {
    expect(modelFindings([factory({ review: null })], only(DEFAULT_MODEL, 'claude-opus-6')).newer).toEqual([
      `The default model, ${DEFAULT_MODEL}, which Triage, Refine, Plan, Implement, Review, Fix build, Address review, Add tests and Release notes run on, has a newer Opus model on offer: claude-opus-6. The default does not change by itself; choose claude-opus-6 for a stage to use it.`,
    ]);
    const onlyPlan = factory({ ...Object.fromEntries(STAGES.map((stage) => [stage, 'claude-opus-6'])), plan: null });
    expect(modelFindings([onlyPlan], only(DEFAULT_MODEL, 'claude-opus-6')).newer[0]).toContain('which Plan runs on,');
    expect(modelFindings([factory(Object.fromEntries(STAGES.map((stage) => [stage, 'claude-opus-6'])))], only(DEFAULT_MODEL, 'claude-opus-6')).newer).toEqual([]);
  });
});

describe('the Claude models card', () => {
  it('shows the stored list with its findings, and when Refresh may next ask', () => {
    const view = claudeModelsView({
      list: { fetchedAt: NOW - 60_000, credentialKind: 'subscription-token', models: LIVE_LIST },
      lastRefresh: record({ at: NOW - 60_000 }),
      levels: [factory({ review: 'claude-opus-4-8', fix: 'claude-opus-4-1' })],
      now: NOW,
    });

    expect(view).toMatchObject({ fetchedAt: NOW - 60_000, credentialKind: 'subscription-token', nextRefreshAt: NOW + 9 * 60_000, defaultModel: DEFAULT_MODEL });
    expect(view.models).toHaveLength(13);
    expect(view.notOffered).toEqual(['Fix build runs on claude-opus-4-1 for the whole factory, which is not among the models Claude offers. Choose claude-opus-5-5 instead.']);
    expect(view.newer).toEqual(['Review runs on claude-opus-4-8 for the whole factory; claude-opus-5-5 is a newer Opus model on offer.']);
  });

  it('shows the built-in list, and nothing to warn of, before the first fetch', () => {
    expect(claudeModelsView({ list: null, lastRefresh: null, levels: [factory({ review: 'claude-opus-1' })], now: NOW, defaultModel: 'claude-opus-5-5' })).toEqual({
      fetchedAt: null,
      credentialKind: null,
      models: KNOWN_MODELS.map((id) => ({ id, name: null })),
      lastRefresh: null,
      nextRefreshAt: null,
      defaultModel: 'claude-opus-5-5',
      notOffered: [],
      newer: [],
    });
  });
});

describe("the admin command's claude-models", () => {
  it('says when the list was fetched and with what, how the last refresh ended, and every model with its name', () => {
    expect(modelListReport({ fetchedAt: NOW, credentialKind: 'subscription-token', models: LIVE_LIST.slice(0, 3) }, record({ at: NOW + 60_000, outcome: 'refused', message: 'The Claude subscription token did not pass its test.' }))).toEqual([
      'Fetched 2026-11-27 12:00 UTC with the Claude subscription token: 2 models.',
      'Last refresh, 2026-11-27 12:01 UTC: The Claude subscription token did not pass its test.',
      '  claude-opus-5-5   Opus 5.5',
      '  claude-fable-5-2  Fable 5.2',
    ]);
  });

  it('says the built-in list is used before the first fetch', () => {
    expect(modelListReport(null, null)).toEqual(['Not fetched yet; the list built into the factory is used:', ...KNOWN_MODELS.map((id) => `  ${id}`)]);
  });
});
