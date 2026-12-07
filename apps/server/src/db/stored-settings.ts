// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { INHERIT, LOGO_TYPES, NOTIFY_EVENTS, simpleSettings, STAGES, type Inherit, type ListSetting, type LogoType, type ScopeOverrides, type ScopeOverridesPatch, type SimpleSetting, type Stage } from '@sigil-factory/shared';
import { isModelId } from '../agent/models.js';

/**
 * How the scoped settings are kept in the database, as functions with no I/O. Every
 * level is stored as key and value rows under the same keys: the whole factory's in the
 * `settings` table, a project's and a repo's in `setting_overrides`. The one exception is
 * the factory's list of people who may start jobs, which has a table of its own
 * (`allowed_users`). `db/settings.ts` reads and writes the rows these describe.
 *
 * A simple setting is stored under the key its registry entry names (`stored`), in the
 * form of its kind: a switch as `true` or `false`, a choice as its value, an amount as its
 * number, with `none` at a project or a repo for no amount there, a whole number as its digits,
 * and a list as a JSON array.
 * A setting only the whole factory has (`factoryOnly`) is read from the factory's rows alone,
 * and one a project decides for all its repos (`noRepo`) is not read from a repo's.
 */

/** The key each setting that is not simple is stored under, at every level. The simple ones' are in the registry. */
export const STORED_KEYS = {
  allowAnyone: 'allow-anyone',
  allowedUsers: 'allowed-users',
} as const;
/** Rows of the whole factory's in `settings` that are not scoped settings but that a job's settings read too. */
export const FACTORY_KEYS = {
  guidance: 'guidance',
  timeZone: 'time-zone',
} as const;
export const stageModelKey = (stage: Stage) => `model/${stage}`;
export const notifyEventKey = (event: string) => `notify/${event}`;

/**
 * Stored at a project or a repo for a spending limit that is switched off there, and for
 * a stage put back on the default model there. The factory stores neither: for it, no
 * limit and the default model are the absence of a row, as they have always been.
 */
export const NONE = 'none';

/**
 * The value when it is one of the allowed ones, and undefined otherwise. For a value read
 * back from storage, which may be missing or left by another version.
 */
export function oneOf<T extends string>(allowed: readonly T[], value: unknown): T | undefined {
  return (allowed as readonly unknown[]).includes(value) ? (value as T) : undefined;
}

/** True for a kind of logo this version stores, as the logo's row names it. */
export const isLogoType = (value: unknown): value is LogoType => LOGO_TYPES.includes(value as LogoType);

const readBoolean = (value: string | undefined) => (value === 'true' ? true : value === 'false' ? false : undefined);
const readLimit = (value: string | undefined): number | null | undefined => {
  if (value === NONE) {
    return null;
  }
  const amount = Number(value);
  return value !== undefined && Number.isFinite(amount) && amount > 0 ? amount : undefined;
};
/** A list's stored JSON as the entries the setting takes, tidied; one it does not take is left out. Undefined when it is missing or not a list. */
const readList = (entry: ListSetting, value: string | undefined): string[] | undefined => {
  if (value === undefined) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) {
      return undefined;
    }
    const items = parsed.filter((item): item is string => typeof item === 'string').filter((item) => entry.itemProblem(item) === null);
    return entry.schema.parse(items);
  } catch {
    return undefined;
  }
};
/** A simple setting's stored text as its value, or undefined when it is missing or unreadable. */
function readSimple(entry: SimpleSetting, value: string | undefined): unknown {
  switch (entry.kind) {
    case 'switch':
      return readBoolean(value);
    case 'choice':
      return oneOf(entry.values, value);
    case 'amount':
      return readLimit(value);
    case 'count': {
      // A number out of the setting's range, as another version may have stored, counts as not set.
      const parsed = entry.schema.safeParse(value === undefined || value.trim() === '' ? undefined : Number(value));
      return parsed.success ? parsed.data : undefined;
    }
    case 'list':
      return readList(entry, value);
    case 'name': {
      const parsed = entry.schema.safeParse(value);
      return value !== undefined && parsed.success ? parsed.data : undefined;
    }
  }
}

/** A simple setting's value as the text it is stored as; `none` is what no amount is stored as, or null for no row. */
function writeSimple(entry: SimpleSetting, value: unknown, none: string | null): string | null {
  if (value === INHERIT) {
    return null;
  }
  switch (entry.kind) {
    case 'switch':
      return String(value);
    case 'choice':
      return value as string;
    case 'amount':
      return value === null ? none : String(value);
    case 'count':
      return String(value);
    case 'list':
      return JSON.stringify(value);
    case 'name':
      return value as string;
  }
}

const readUsers = (value: string | undefined): string[] | undefined => {
  if (value === undefined) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((user): user is string => typeof user === 'string') : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Turns one level's stored rows into what it sets, leaving out anything unreadable, which
 * then counts as not set. `below` is a project; a repo's rows are read as `repo`. Other rows of the same table, such as the factory's
 * organization URL, are ignored.
 */
export function readStoredOverrides(rows: { key: string; value: string }[], level: 'factory' | 'below' | 'repo' = 'below'): ScopeOverrides {
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  const overrides: ScopeOverrides = {};
  const put = <K extends keyof ScopeOverrides>(key: K, value: ScopeOverrides[K] | undefined) => {
    if (value !== undefined) {
      overrides[key] = value;
    }
  };
  put('allowAnyone', readBoolean(stored.get(STORED_KEYS.allowAnyone)));
  put('allowedUsers', readUsers(stored.get(STORED_KEYS.allowedUsers)));
  for (const [key, entry] of simpleSettings()) {
    if ((entry.factoryOnly && level !== 'factory') || (entry.noRepo && level === 'repo')) {
      continue;
    }
    const value = readSimple(entry, stored.get(entry.stored));
    if (value !== undefined) {
      (overrides as Record<string, unknown>)[key] = value;
    }
  }
  for (const stage of STAGES) {
    const model = stored.get(stageModelKey(stage));
    if (model === NONE || isModelId(model)) {
      (overrides.models ??= {})[stage] = model === NONE ? null : model;
    }
  }
  for (const event of NOTIFY_EVENTS) {
    const enabled = readBoolean(stored.get(notifyEventKey(event)));
    if (enabled !== undefined) {
      (overrides.notifyEvents ??= {})[event] = enabled;
    }
  }
  return overrides;
}

/**
 * What the whole factory sets, from its rows of the `settings` table and its list of
 * people. The list is always the factory's own, so it is always set, empty or not.
 */
export function readFactoryOverrides(rows: { key: string; value: string }[], allowedUsers: string[]): ScopeOverrides {
  return { ...readStoredOverrides(rows.filter((row) => row.key !== STORED_KEYS.allowedUsers), 'factory'), allowedUsers };
}

const normaliseUser = (user: string) => user.trim().toLowerCase();

/**
 * The rows a change to a project's or a repo's overrides writes: a string to store under
 * the key, or null to remove the row, which is what "inherit" means.
 */
export function overrideWrites(patch: ScopeOverridesPatch): [string, string | null][] {
  return writes(patch, NONE);
}

/**
 * The rows a change to the whole factory writes to the `settings` table, in the form the
 * factory has always stored them: true and false as text, and no row for no limit or the
 * default model. Its list of people is not among them; see `allowedUsersChange`.
 */
export function factoryWrites(patch: ScopeOverrides): [string, string | null][] {
  return writes({ ...patch, allowedUsers: undefined }, null);
}

/** Who a new list of people adds to the factory's list and who it removes, each sorted. */
export function allowedUsersChange(before: string[], after: string[]): { added: string[]; removed: string[] } {
  const was = new Set(before.map(normaliseUser));
  const will = new Set(after.map(normaliseUser));
  return { added: [...will].filter((user) => !was.has(user)).sort(), removed: [...was].filter((user) => !will.has(user)).sort() };
}

/** The rows a patch writes; `none` is what a null limit or model is stored as, or null for no row. */
function writes(patch: ScopeOverridesPatch, none: string | null): [string, string | null][] {
  const rows: [string, string | null][] = [];
  const flag = (value: boolean | Inherit) => (value === INHERIT ? null : String(value));
  if (patch.allowAnyone !== undefined) rows.push([STORED_KEYS.allowAnyone, flag(patch.allowAnyone)]);
  if (patch.allowedUsers !== undefined) rows.push([STORED_KEYS.allowedUsers, patch.allowedUsers === INHERIT ? null : JSON.stringify(patch.allowedUsers.map(normaliseUser))]);
  for (const [key, entry] of simpleSettings()) {
    if (patch[key] !== undefined) rows.push([entry.stored, writeSimple(entry, patch[key], none)]);
  }
  for (const [stage, model] of Object.entries(patch.models ?? {})) {
    rows.push([stageModelKey(stage as Stage), model === INHERIT ? null : (model ?? none)]);
  }
  for (const [event, enabled] of Object.entries(patch.notifyEvents ?? {})) {
    rows.push([notifyEventKey(event), flag(enabled)]);
  }
  return rows;
}
