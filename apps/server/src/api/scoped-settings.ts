// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import {
  auditRecord,
  INHERIT,
  NOTIFY_EVENTS,
  SIMPLE_KEYS,
  simpleSetting,
  simpleSettings,
  STAGES,
  type AuditAction,
  type Inherit,
  type NotifyEvent,
  type ScopeOverrides,
  type ScopeOverridesPatch,
  type ScopeValues,
  type SettingsScope,
  type SimpleKey,
  type SimpleSetting,
  type Stage,
} from '@sigil-factory/shared';
import { z } from 'zod/mini';
import { isModelId } from '../agent/models.js';
import { allowedUsersChange } from '../db/stored-settings.js';
import type { Parsed } from './validation.js';

/**
 * The scoped settings as the dashboard API changes them, as functions with no I/O: what a
 * change may hold and which level it is for, whether it asks for the password again, and
 * what the audit log is told. For the simple settings each of these follows the setting's
 * entry in the registry (`settings-registry.ts` in the shared package). `settings.ts`
 * reads the request, calls these, and does the writing; the admin command checks its
 * changes with the same parser.
 */

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const refuse = (error: string): Parsed<never> => ({ ok: false, error });
type Body = Record<string, unknown>;

/** The values a choice takes, as a sentence: "off, optional or required". */
export const listed = (values: readonly string[]) => (values.length > 1 ? `${values.slice(0, -1).join(', ')} or ${values.at(-1)}` : (values[0] ?? ''));

/**
 * What is wrong with a value given for a simple setting, in the words each kind has always
 * been refused with; `inheritAllowed` when the level has a level above it to inherit from.
 * For a list, the first entry it does not take is named, when `given` has one.
 */
export function simpleValueProblem(key: SimpleKey, inheritAllowed: boolean, given?: unknown): string {
  const entry = simpleSetting(key);
  /** The sentence that lists what a key takes, with "inherit" among it where it may be given. */
  const takes = (values: readonly string[]) => (inheritAllowed ? `${key} must be ${values.join(', ')} or "${INHERIT}".` : `${key} must be ${listed(values)}.`);
  switch (entry.kind) {
    case 'switch':
      return takes(['true', 'false']);
    case 'choice':
      return takes(entry.values);
    case 'amount':
      return inheritAllowed ? `${key} must be a number of US dollars greater than zero, null for no limit, or "${INHERIT}".` : `${key} must be a number of US dollars greater than zero, or null for no limit.`;
    case 'count':
      return inheritAllowed ? `${key} must be a whole number from ${entry.min} to ${entry.max}, or "${INHERIT}".` : `${key} must be a whole number from ${entry.min} to ${entry.max}.`;
    case 'list': {
      const wrong = Array.isArray(given) ? given.map((item) => (typeof item === 'string' ? entry.itemProblem(item) : 'Each entry must be text.')).find((problem) => problem !== null) : undefined;
      const takes = inheritAllowed ? `${key} must be a list of ${entry.items}, or "${INHERIT}".` : `${key} must be a list of ${entry.items}.`;
      return wrong ? `${takes} ${wrong}` : Array.isArray(given) ? `${takes} It may hold at most ${entry.max} of them.` : takes;
    }
    case 'name': {
      const takes = inheritAllowed ? `${key} must be the name of a ${entry.what}, or "${INHERIT}".` : `${key} must be the name of a ${entry.what}.`;
      const wrong = typeof given === 'string' ? entry.itemProblem(given) : null;
      return wrong ? `${takes} ${wrong}` : takes;
    }
  }
}

/** Why a setting only the whole factory has cannot be given for a project or a repo. */
export const factoryOnlyProblem = (key: string) => `${key} is a setting of the machine the factory runs on, so only the whole factory sets it: leave out the project and the repo.`;

/** Why a setting a project decides for all its repos cannot be given for one repo. */
export const noRepoProblem = (key: string) => `${key} follows the project's process, so a project sets it for all its repos: leave out the repo.`;

/**
 * What a value given for a simple setting must be: its own schema, and at a level with one
 * above it (`inheritAllowed`) "inherit" as well.
 */
function patchSchema(key: SimpleKey, inheritAllowed: boolean): z.ZodMiniType<unknown> {
  const schema: z.ZodMiniType<unknown> = simpleSetting(key).schema;
  return inheritAllowed ? z.union([schema, z.literal(INHERIT)]) : schema;
}

/**
 * True when a change of the setting asks for the password again: at the whole factory (`top`)
 * when it widens what the factory does, at a project or a repo always. A list that widens asks
 * at every level, whatever the change, and one that does not never asks.
 */
export function asksPassword(entry: SimpleSetting, value: unknown, top: boolean): boolean {
  if (entry.kind === 'list') {
    return entry.widens;
  }
  if (entry.kind !== 'switch' || entry.widens === undefined) {
    return false;
  }
  return top ? value === entry.widens : true;
}

const isStageName = (value: string): value is Stage => (STAGES as readonly string[]).includes(value);
const isEventName = (value: string): value is NotifyEvent => (NOTIFY_EVENTS as readonly string[]).includes(value);

/**
 * Checks a change to a project's or a repo's overrides as it arrives from outside.
 * Returns the patch with only the known keys, or a sentence saying what is wrong with it.
 * A setting a project decides for all its repos (`noRepo`) is refused for a repo.
 */
export function parseOverridesPatch(raw: unknown, level: 'project' | 'repo' = 'project'): { patch: ScopeOverridesPatch } | { problem: string } {
  const parsed = parsePatch(raw, true);
  const forRepo = level === 'repo' && 'patch' in parsed ? SIMPLE_KEYS.find((key) => simpleSetting(key).noRepo && parsed.patch[key] !== undefined) : undefined;
  return forRepo ? { problem: noRepoProblem(forRepo) } : parsed;
}

/**
 * Checks a change to the whole factory's settings: the same keys and values as a
 * project's or a repo's, except "inherit", which is refused because the factory is the
 * top level and has nothing above it to inherit from.
 */
export function parseFactoryPatch(raw: unknown): { patch: ScopeOverrides } | { problem: string } {
  return parsePatch(raw, false) as { patch: ScopeOverrides } | { problem: string };
}

/** Why "inherit" cannot be given for the whole factory. */
export const factoryInheritProblem = (key: string) => `The whole factory is the top level, so there is nothing to inherit: give ${key} a value.`;

function parsePatch(raw: unknown, inheritAllowed: boolean): { patch: ScopeOverridesPatch } | { problem: string } {
  /** The sentence that lists what a key takes, with "inherit" among it where it may be given. */
  const takes = (key: string, values: string, last: string) => `${key} must be ${values}${inheritAllowed ? `, ${last} or "${INHERIT}"` : ` or ${last}`}.`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { problem: inheritAllowed ? 'Give the overrides to change as an object.' : 'Give the settings to change as an object.' };
  }
  const input = raw as Record<string, unknown>;
  const patch: ScopeOverridesPatch = {};
  /** True when the value is "inherit" and this level has nothing to inherit from. */
  const noInherit = (value: unknown) => value === INHERIT && !inheritAllowed;
  if ('allowAnyone' in input) {
    if (noInherit(input.allowAnyone)) {
      return { problem: factoryInheritProblem('allowAnyone') };
    }
    if (typeof input.allowAnyone !== 'boolean' && input.allowAnyone !== INHERIT) {
      return { problem: takes('allowAnyone', 'true', 'false') };
    }
    patch.allowAnyone = input.allowAnyone as boolean | Inherit;
  }
  for (const key of SIMPLE_KEYS) {
    if (key in input) {
      if (inheritAllowed && simpleSetting(key).factoryOnly) {
        return { problem: factoryOnlyProblem(key) };
      }
      if (noInherit(input[key])) {
        return { problem: factoryInheritProblem(key) };
      }
      const parsed = patchSchema(key, inheritAllowed).safeParse(input[key]);
      if (!parsed.success) {
        return { problem: simpleValueProblem(key, inheritAllowed, input[key]) };
      }
      (patch as Record<string, unknown>)[key] = parsed.data;
    }
  }
  if ('allowedUsers' in input) {
    const users = input.allowedUsers;
    if (noInherit(users)) {
      return { problem: factoryInheritProblem('allowedUsers') };
    }
    if (users !== INHERIT && !(Array.isArray(users) && users.every((user) => typeof user === 'string' && user.trim().length > 0 && user.length <= 200) && users.length <= 500)) {
      return { problem: inheritAllowed ? `allowedUsers must be a list of sign-in names, or "${INHERIT}".` : 'allowedUsers must be a list of sign-in names.' };
    }
    patch.allowedUsers = users === INHERIT ? INHERIT : [...new Set((users as string[]).map((user) => user.trim().toLowerCase()))].sort();
  }
  if ('models' in input) {
    const models = input.models;
    if (!models || typeof models !== 'object' || Array.isArray(models)) {
      return { problem: 'models must be an object of stage to model ID.' };
    }
    patch.models = {};
    for (const [stage, model] of Object.entries(models)) {
      if (!isStageName(stage)) {
        return { problem: `There is no stage "${stage}".` };
      }
      if (noInherit(model)) {
        return { problem: factoryInheritProblem(`the model for ${stage}`) };
      }
      if (model !== null && model !== INHERIT && !isModelId(model)) {
        return {
          problem: inheritAllowed
            ? `The model for ${stage} must be a model ID such as claude-sonnet-5-5, null for the default model, or "${INHERIT}".`
            : `The model for ${stage} must be a model ID such as claude-sonnet-5-5, or null for the default model.`,
        };
      }
      patch.models[stage] = model as string | null;
    }
  }
  if ('notifyEvents' in input) {
    const events = input.notifyEvents;
    if (!events || typeof events !== 'object' || Array.isArray(events)) {
      return { problem: 'notifyEvents must be an object of event to true or false.' };
    }
    patch.notifyEvents = {};
    for (const [event, enabled] of Object.entries(events)) {
      if (!isEventName(event)) {
        return { problem: `There is no event "${event}".` };
      }
      if (noInherit(enabled)) {
        return { problem: factoryInheritProblem(`the event ${event}`) };
      }
      if (typeof enabled !== 'boolean' && enabled !== INHERIT) {
        return { problem: takes(`The event ${event}`, 'true', 'false') };
      }
      patch.notifyEvents[event] = enabled as boolean | Inherit;
    }
  }
  if (Object.keys(patch).length === 0) {
    return { problem: inheritAllowed ? 'Give at least one override to change.' : 'Give at least one setting to change.' };
  }
  return { patch };
}

/** What the log and the audit log call the whole factory as the level of a change. */
export const FACTORY_TARGET = 'the whole factory';

/** A change to the scoped settings of one level, as a request asks for it. */
export type SettingsChange =
  | { level: null; patch: ScopeOverrides; target: typeof FACTORY_TARGET }
  | { level: SettingsScope; patch: ScopeOverridesPatch; target: string };

/**
 * The level and the change a request to `POST /api/settings/overrides` asks for. With no
 * project it is the whole factory, which takes values only; with a project it is that
 * project, or a repo in it when `repo` is given too. A project or repo that is named but
 * empty is a mistake, not a request for the whole factory.
 */
export function parseSettingsChange(body: Body): Parsed<SettingsChange> {
  const named = (value: unknown) => value !== undefined && value !== null;
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  if (!named(body.project)) {
    if (named(body.repo)) {
      return refuse('Give the project the repo is in, or leave both out to change the whole factory.');
    }
    const parsed = parseFactoryPatch(body.overrides);
    return 'problem' in parsed ? refuse(parsed.problem) : ok({ level: null, patch: parsed.patch, target: FACTORY_TARGET });
  }
  const project = text(body.project);
  const repo = named(body.repo) ? text(body.repo) : null;
  if (!project || repo === '') {
    return refuse('Give the project, and the repo when the overrides are for one repo, or leave both out to change the whole factory.');
  }
  const parsed = parseOverridesPatch(body.overrides, repo ? 'repo' : 'project');
  return 'problem' in parsed ? refuse(parsed.problem) : ok({ level: { project, repo }, patch: parsed.patch, target: repo ? `${project}/${repo}` : project });
}

/**
 * Whether a change asks for the password again. At the whole factory it is the changes
 * that widen what the factory does: letting anyone start jobs, any change to the list of
 * people, and a switch of the registry set to the position its entry says widens (plan
 * approval off; child tasks, automatic review or automatic address on). At a project or a
 * repo, any change to one of those settings, in either direction, and "inherit" too, since
 * what it inherits may be wider.
 */
export function needsPassword(change: SettingsChange): boolean {
  const top = change.level === null;
  const patch = change.patch as Record<string, unknown>;
  const whoMayStart = top ? patch.allowAnyone === true || patch.allowedUsers !== undefined : 'allowAnyone' in patch || 'allowedUsers' in patch;
  return whoMayStart || simpleSettings().some(([key, entry]) => patch[key] !== undefined && asksPassword(entry, patch[key], top));
}

/** One entry for the audit log, and what the service's own log says of the change. */
export interface ChangeRecord {
  action: AuditAction;
  target: string;
  detail?: Record<string, unknown>;
  /** The few words the service log gives the change. */
  said: string;
}

const onOff = (on: boolean) => (on ? 'on' : 'off');

/**
 * What the audit log records of a change to the whole factory: under the action name and
 * with the detail each setting has always been recorded with, so that an entry reads the
 * same whichever way the change was made. A change of several settings is one entry each,
 * except that simple settings sharing an action (the two spending limits) are one entry
 * with the detail of each. The list of people is recorded by whom it adds and whom it
 * removes, given the list `before` the change.
 */
export function factoryChangeRecords(patch: ScopeOverrides, before: ScopeValues): ChangeRecord[] {
  const records: ChangeRecord[] = [];
  const named = (said: string, action: AuditAction, detail?: Record<string, unknown>, target = said) => records.push({ action, target, said, ...(detail ? { detail } : {}) });
  if (patch.allowAnyone !== undefined) {
    named(`anyone may start jobs ${onOff(patch.allowAnyone)}`, 'settings.allow-anyone', { allowed: patch.allowAnyone });
  }
  if (patch.allowedUsers !== undefined) {
    const { added, removed } = allowedUsersChange(before.allowedUsers, patch.allowedUsers);
    for (const user of added) {
      named(`allow ${user}`, 'settings.allow-user', undefined, user);
    }
    for (const user of removed) {
      named(`disallow ${user}`, 'settings.disallow-user', undefined, user);
    }
  }
  const simple: ChangeRecord[] = [];
  for (const [key, entry] of simpleSettings()) {
    const value = patch[key];
    if (value === undefined) {
      continue;
    }
    const { action, target, detail } = auditRecord(entry, value);
    const shared = simple.find((record) => record.action === action);
    if (shared) {
      Object.assign(shared.detail!, detail);
    } else {
      simple.push({ action, target, said: target, detail });
    }
  }
  records.push(...simple);
  for (const [stage, model] of Object.entries(patch.models ?? {})) {
    named(`model for ${stage}`, 'settings.model', { model: model ?? 'default' }, stage);
  }
  for (const [event, enabled] of Object.entries(patch.notifyEvents ?? {})) {
    named(`notification event ${event} ${onOff(enabled)}`, 'notifications.event', { enabled }, event);
  }
  return records;
}
