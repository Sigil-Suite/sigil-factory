// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import {
  KNOWN_MODELS,
  modelIdentity,
  STAGE_LABELS,
  STAGES,
  type ClaudeCredentialKind,
  type ClaudeModelEntry,
  type ClaudeModelsView,
  type ModelRefreshOutcome,
  type ModelRefreshView,
  type ModelSuggestion,
  type Stage,
} from '@sigil-factory/shared';
import { DEFAULT_MODEL, PROBE_MODEL } from './models.js';

/**
 * The decisions about the list of models Claude offers the factory's credential: which exact
 * IDs it holds, whether a model is on it, a model's family and version, a newer model of the
 * same family, the cheapest model for a credential's test, what the model boxes suggest, when
 * the list may be fetched again, and what the Health screen says of the stages' models. The
 * list is fetched and stored by `claude-models.ts`; nothing here reads or writes anything.
 */

/** The list as the factory keeps it: the models as Claude gave them, when, and with which credential. */
export interface StoredModelList {
  fetchedAt: number;
  credentialKind: ClaudeCredentialKind;
  models: ClaudeModelEntry[];
}

/** How the last refresh ended, as the factory keeps it. */
export type RefreshRecord = ModelRefreshView;

/** The list is asked for at most this often, except when a Claude credential changes. */
export const REFRESH_INTERVAL_MS = 10 * 60_000;

const CREDENTIAL_KINDS: readonly ClaudeCredentialKind[] = ['subscription-token', 'api-key'];
const OUTCOMES: readonly ModelRefreshOutcome[] = ['fetched', 'refused', 'failed', 'no-credential'];

/** The families from the cheapest to the dearest, which the credential's test picks by. */
const FAMILY_COST = ['haiku', 'sonnet', 'fable', 'opus'] as const;

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
/** A model ID without a bracketed suffix at its end, such as `[1m]`, as it is written. */
const suffixless = (model: string) => model.trim().replace(/\[[^\]]*\]$/, '');

/** The entries of a list that name a model, each kept with every field as given. */
export function modelEntries(raw: unknown): ClaudeModelEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((entry): entry is ClaudeModelEntry => typeof entry === 'object' && entry !== null && text((entry as { value?: unknown }).value) !== null).map((entry) => ({ ...entry }));
}

/** The stored list, or null when none is stored or what is stored cannot be read. */
export function parseModelList(stored: string | undefined): StoredModelList | null {
  try {
    const value = JSON.parse(stored ?? 'null') as Partial<StoredModelList> | null;
    if (!value || typeof value.fetchedAt !== 'number' || !CREDENTIAL_KINDS.includes(value.credentialKind as ClaudeCredentialKind)) {
      return null;
    }
    const models = modelEntries(value.models);
    return models.length === 0 ? null : { fetchedAt: value.fetchedAt, credentialKind: value.credentialKind!, models };
  } catch {
    return null;
  }
}

/** The stored record of the last refresh, or null when there is none or it cannot be read. */
export function parseRefreshRecord(stored: string | undefined): RefreshRecord | null {
  try {
    const value = JSON.parse(stored ?? 'null') as Partial<RefreshRecord> | null;
    if (!value || typeof value.at !== 'number' || !OUTCOMES.includes(value.outcome as ModelRefreshOutcome) || typeof value.message !== 'string') {
      return null;
    }
    const kind = CREDENTIAL_KINDS.includes(value.credentialKind as ClaudeCredentialKind) ? (value.credentialKind as ClaudeCredentialKind) : null;
    return { at: value.at, outcome: value.outcome!, message: value.message, credentialKind: kind };
  } catch {
    return null;
  }
}

/** The exact ID an entry stands for: the model its shorthand resolves to, or its own ID, without a suffix such as `[1m]`. */
export const exactIdOf = (entry: ClaudeModelEntry): string => suffixless(text(entry.resolvedModel) ?? entry.value);

/** The exact IDs on the list, each once, in the list's order. */
export function offeredIds(models: readonly ClaudeModelEntry[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const entry of models) {
    const id = exactIdOf(entry);
    if (!seen.has(modelIdentity(id))) {
      seen.add(modelIdentity(id));
      ids.push(id);
    }
  }
  return ids;
}

/**
 * Whether the list offers a model: its exact ID is one an entry stands for, or it is an
 * entry's own ID, as a shorthand such as `opus` is when Claude lists it. A suffix such as
 * `[1m]` and the case are left out (`modelIdentity`).
 */
export function isOffered(model: string, models: readonly ClaudeModelEntry[]): boolean {
  const id = modelIdentity(model);
  return models.some((entry) => modelIdentity(entry.value) === id || modelIdentity(exactIdOf(entry)) === id);
}

/** A model's family and version, read from `claude-<family>-<major>[-<minor>][-<date>]`; a missing minor is 0. */
export interface ModelVersion {
  family: string;
  major: number;
  minor: number;
  /** The snapshot's date, `YYYYMMDD`; null for an ID without one. */
  date: string | null;
}

/** The family and version of a model ID, or null when it is not written that way (a shorthand, or an older form such as `claude-3-5-sonnet-20241022`). */
export function modelVersion(model: string): ModelVersion | null {
  const found = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-(\d{8}))?$/.exec(modelIdentity(model));
  if (!found) {
    return null;
  }
  return { family: found[1]!, major: Number(found[2]), minor: Number(found[3] ?? 0), date: found[4] ?? null };
}

/** The family of a model: from its ID, or the family a shorthand such as `opus` names; null when neither says. */
export function familyOf(model: string): string | null {
  const id = modelIdentity(model);
  return modelVersion(id)?.family ?? ((FAMILY_COST as readonly string[]).includes(id) ? id : null);
}

/** Above zero when `one` is a later version than `other`; dated snapshots of one version are the same version. */
const laterVersion = (one: ModelVersion, other: ModelVersion) => one.major - other.major || one.minor - other.minor;

/** Newest first; within one version, the ID without a date first, then the later snapshot. */
function newestFirst(one: ModelVersion, other: ModelVersion): number {
  const later = laterVersion(other, one);
  if (later !== 0) {
    return later;
  }
  if ((one.date === null) !== (other.date === null)) {
    return one.date === null ? -1 : 1;
  }
  return (other.date ?? '').localeCompare(one.date ?? '');
}

/** The exact IDs on the list whose family and version can be read, each with them. */
const versioned = (models: readonly ClaudeModelEntry[]) =>
  offeredIds(models)
    .map((id) => ({ id, version: modelVersion(id) }))
    .filter((entry): entry is { id: string; version: ModelVersion } => entry.version !== null);

/** The newest model of a family on the list, or null when it has none. */
export function newestOfFamily(family: string, models: readonly ClaudeModelEntry[]): string | null {
  const ofFamily = versioned(models).filter((entry) => entry.version.family === family);
  ofFamily.sort((one, other) => newestFirst(one.version, other.version));
  return ofFamily[0]?.id ?? null;
}

/** A model of the same family on the list at a later version than `model`, the newest; null when there is none. A later snapshot of the same version does not count. */
export function newerInFamily(model: string, models: readonly ClaudeModelEntry[]): string | null {
  const version = modelVersion(model);
  if (!version) {
    return null;
  }
  const newest = newestOfFamily(version.family, models);
  const found = newest === null ? null : modelVersion(newest);
  return found && laterVersion(found, version) > 0 ? newest : null;
}

/**
 * The model a credential's test runs on: the cheapest the list offers. That is the model the
 * `haiku` shorthand resolves to, else the newest of the cheapest family on the list (haiku,
 * sonnet, fable, opus), else `PROBE_MODEL`, which is also the model while no list is stored.
 */
export function cheapestModel(models: readonly ClaudeModelEntry[] | null): string {
  if (!models) {
    return PROBE_MODEL;
  }
  const haiku = models.find((entry) => modelIdentity(entry.value) === 'haiku' && text(entry.resolvedModel) !== null);
  if (haiku) {
    return exactIdOf(haiku);
  }
  for (const family of FAMILY_COST) {
    const newest = newestOfFamily(family, models);
    if (newest) {
      return newest;
    }
  }
  return PROBE_MODEL;
}

/** The models a credential's test tries, in order: the cheapest, then, if Claude refuses that model, the default once. */
export function testModels(models: readonly ClaudeModelEntry[] | null): string[] {
  const cheapest = cheapestModel(models);
  return modelIdentity(cheapest) === modelIdentity(DEFAULT_MODEL) ? [cheapest] : [cheapest, DEFAULT_MODEL];
}

/** The name Claude gives an exact ID: an entry's own name for it, else a shorthand's other than `default`'s, else any. */
function nameOf(id: string, models: readonly ClaudeModelEntry[]): string | null {
  const identity = modelIdentity(id);
  const own = models.find((entry) => modelIdentity(entry.value) === identity && text(entry.displayName) !== null);
  const standing = models.filter((entry) => modelIdentity(exactIdOf(entry)) === identity && text(entry.displayName) !== null);
  const named = own ?? standing.find((entry) => modelIdentity(entry.value) !== 'default') ?? standing[0];
  return named ? text(named.displayName) : null;
}

/**
 * What the model boxes suggest: each exact ID on the list once, with the name Claude gives it;
 * the families in the order the list first names them, and within a family the newest first;
 * an ID whose version cannot be read after them, in the list's order. While no list is stored,
 * the list built into the factory (`KNOWN_MODELS`), with no names.
 */
export function modelSuggestions(models: readonly ClaudeModelEntry[] | null): ModelSuggestion[] {
  if (!models) {
    return KNOWN_MODELS.map((id) => ({ id, name: null }));
  }
  const ids = offeredIds(models);
  const families = [...new Set(ids.map((id) => modelVersion(id)?.family).filter((family): family is string => family !== undefined))];
  const ordered = families.flatMap((family) =>
    versioned(models)
      .filter((entry) => entry.version.family === family)
      .sort((one, other) => newestFirst(one.version, other.version))
      .map((entry) => entry.id),
  );
  const rest = ids.filter((id) => modelVersion(id) === null);
  return [...ordered, ...rest].map((id) => ({ id, name: nameOf(id, models) }));
}

/** When the list may next be fetched on request after the last refresh, or null when it may be now. A refresh that reached nothing does not count. */
export function nextRefreshAt(last: RefreshRecord | null, now: number): number | null {
  if (!last || last.outcome === 'no-credential') {
    return null;
  }
  const next = last.at + REFRESH_INTERVAL_MS;
  return next > now ? next : null;
}

/** Why a refresh asked for before `next` is not made. */
export function tooSoonMessage(next: number, now: number): string {
  const minutes = Math.max(1, Math.ceil((next - now) / 60_000));
  return `The list of Claude models was refreshed less than 10 minutes ago, and is refreshed at most that often, except when a Claude credential changes. Try again in ${minutes === 1 ? 'a minute' : `${minutes} minutes`}.`;
}

/** What the credential is called in a sentence. */
export const credentialWords = (kind: ClaudeCredentialKind) => (kind === 'subscription-token' ? 'Claude subscription token' : 'Claude API key');

/** What the record of a refresh says, for each way it can end. */
export const REFRESH_SAID = {
  fetched: (kind: ClaudeCredentialKind, count: number) => `Claude listed ${count === 1 ? '1 model' : `${count} models`} for the ${credentialWords(kind)}.`,
  refused: (kind: ClaudeCredentialKind, why: string) => `The ${credentialWords(kind)} did not pass its test, so the list of models was kept as it was. ${why}`,
  failed: (kind: ClaudeCredentialKind, why: string) => `The ${credentialWords(kind)} passed its test, but ${why}, so the list of models was kept as it was.`,
  noCredential: (why: string) => `${why.replace(/\.$/, '')}, so the list of models was not fetched.`,
};

/** The models each stage runs on at one level of the settings, as they are in force there: null where it runs on the default model. */
export interface StageModelsAt {
  /** Where: null for the whole factory, a project's name, or "project / repo". */
  where: string | null;
  /** The level above it, by its index in the list; null for the whole factory. */
  parent: number | null;
  models: Record<Stage, string | null>;
}

/** The levels whose model for the stage is their own: the whole factory's, and each below it whose model differs from the level above. */
function ownLevels(levels: readonly StageModelsAt[], stage: Stage): StageModelsAt[] {
  return levels.filter((level) => level.parent === null || levels[level.parent]?.models[stage] !== level.models[stage]);
}

const familyName = (family: string) => family.charAt(0).toUpperCase() + family.slice(1);
const where = (level: StageModelsAt) => (level.where === null ? 'for the whole factory' : `in ${level.where}`);
/** "Review", "Review and Plan", "Review, Plan and Fix build". */
const listed = (names: string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/**
 * What the Health screen says of the stages' models against the list: each model a stage runs
 * on, at the level that chose it, that is not on the list, with the newest of its family on
 * the list to choose instead (a warning); each that has a newer model of its family on the
 * list (a note). The default model is spoken of once, with the stages that run on it at any
 * level: when it is not on the list each stage's model must be set for the whole factory,
 * since the default never moves by itself. With no list stored there is nothing to say.
 */
export function modelFindings(levels: readonly StageModelsAt[], models: readonly ClaudeModelEntry[] | null, defaultModel: string = DEFAULT_MODEL): { notOffered: string[]; newer: string[] } {
  const notOffered: string[] = [];
  const newer: string[] = [];
  if (!models) {
    return { notOffered, newer };
  }
  const onDefault = STAGES.filter((stage) => levels.some((level) => level.models[stage] === null)).map((stage) => STAGE_LABELS[stage]);
  if (!isOffered(defaultModel, models)) {
    const family = familyOf(defaultModel);
    const instead = family ? newestOfFamily(family, models) : null;
    notOffered.push(
      `The default model, ${defaultModel}, is not among the models Claude offers. ${onDefault.length === 0 ? 'No stage runs on it now.' : `${listed(onDefault)} ${onDefault.length === 1 ? 'runs' : 'run'} on it.`} It does not change by itself: set each stage's model for the whole factory${instead ? `, such as ${instead}` : ''}.`,
    );
  } else {
    const later = newerInFamily(defaultModel, models);
    if (later && onDefault.length > 0) {
      newer.push(`The default model, ${defaultModel}, which ${listed(onDefault)} ${onDefault.length === 1 ? 'runs' : 'run'} on, has a newer ${familyName(familyOf(defaultModel)!)} model on offer: ${later}. The default does not change by itself; choose ${later} for a stage to use it.`);
    }
  }
  for (const stage of STAGES) {
    for (const level of ownLevels(levels, stage)) {
      const model = level.models[stage];
      if (model === null) {
        continue;
      }
      if (!isOffered(model, models)) {
        const family = familyOf(model);
        const instead = family ? newestOfFamily(family, models) : null;
        notOffered.push(`${STAGE_LABELS[stage]} runs on ${model} ${where(level)}, which is not among the models Claude offers. ${instead ? `Choose ${instead} instead.` : 'Choose one of the models Claude offers.'}`);
        continue;
      }
      const later = newerInFamily(model, models);
      if (later) {
        newer.push(`${STAGE_LABELS[stage]} runs on ${model} ${where(level)}; ${later} is a newer ${familyName(familyOf(model)!)} model on offer.`);
      }
    }
  }
  return { notOffered, newer };
}

export interface ModelsViewInput {
  list: StoredModelList | null;
  lastRefresh: RefreshRecord | null;
  levels: readonly StageModelsAt[];
  now: number;
  defaultModel?: string;
}

/** The Health screen's Claude models card. */
export function claudeModelsView(input: ModelsViewInput): ClaudeModelsView {
  const defaultModel = input.defaultModel ?? DEFAULT_MODEL;
  const models = input.list?.models ?? null;
  return {
    fetchedAt: input.list?.fetchedAt ?? null,
    credentialKind: input.list?.credentialKind ?? null,
    models: modelSuggestions(models),
    lastRefresh: input.lastRefresh,
    nextRefreshAt: nextRefreshAt(input.lastRefresh, input.now),
    defaultModel,
    ...modelFindings(input.levels, models, defaultModel),
  };
}

const isoMinute = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** What the admin command's `claude-models` prints: when the list was fetched and with what, how the last refresh ended, and every model on it. */
export function modelListReport(list: StoredModelList | null, lastRefresh: RefreshRecord | null): string[] {
  const lines = list
    ? [`Fetched ${isoMinute(list.fetchedAt)} with the ${credentialWords(list.credentialKind)}: ${offeredIds(list.models).length} models.`]
    : ['Not fetched yet; the list built into the factory is used:'];
  if (lastRefresh) {
    lines.push(`Last refresh, ${isoMinute(lastRefresh.at)}: ${lastRefresh.message}`);
  }
  const suggestions = modelSuggestions(list?.models ?? null);
  const width = Math.max(...suggestions.map((entry) => entry.id.length));
  lines.push(...suggestions.map((entry) => `  ${entry.name ? `${entry.id.padEnd(width)}  ${entry.name}` : entry.id}`));
  return lines;
}
