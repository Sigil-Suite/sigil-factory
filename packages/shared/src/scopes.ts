// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { NOTIFY_DEFAULTS, NOTIFY_EVENTS, STAGES, type NotifyEvent, type Stage } from './index.js';
import { INHERIT, SIMPLE_KEYS, simpleSettings, type Inherit, type SimpleKey, type SimpleValues } from './settings-registry.js';

/**
 * Settings that can be set for the whole factory, for one project, or for one repo. The
 * most specific level that sets a value wins: a repo's value beats its project's, which
 * beats the factory's, which beats the built-in default. A level that sets nothing
 * inherits from the one above. The whole factory is the top level: what it sets is
 * applied to `builtInDefaults()`, and has nothing above it to inherit from.
 *
 * The simple ones (the spending limits, the switches, the choices and the lists) are declared
 * in `settings-registry.ts`, which every type and function here follows; the rest are written
 * out below. A simple setting marked `factoryOnly` is in the values of every level, but only
 * the whole factory sets it, so a project or a repo always has the factory's.
 */
export interface ScopeValues extends SimpleValues {
  /** True when a tag from anyone in the organization starts a job. */
  allowAnyone: boolean;
  /** People whose tags may start jobs, consulted when `allowAnyone` is false. */
  allowedUsers: string[];
  /** The model each stage runs on. Null for the default model. */
  models: Record<Stage, string | null>;
  /** Which events are sent to chat. */
  notifyEvents: Record<NotifyEvent, boolean>;
}

/**
 * What one level sets differently from the level above. A key that is absent is
 * inherited. A spending limit of null means "no limit here", and a model of null means
 * "the default model here", whatever the level above says. For the whole factory it is
 * also the shape of a change, since the factory has nothing to inherit.
 */
export interface ScopeOverrides extends Partial<SimpleValues> {
  allowAnyone?: boolean;
  allowedUsers?: string[];
  models?: Partial<Record<Stage, string | null>>;
  notifyEvents?: Partial<Record<NotifyEvent, boolean>>;
}

export { INHERIT, type Inherit };

/** A change to the simple settings of a project or a repo: a value, or "inherit", for each key given. */
export type SimplePatch = { [K in SimpleKey]?: SimpleValues[K] | Inherit };

/** A change to a project's or repo's overrides. Keys left out are not touched. */
export interface ScopeOverridesPatch extends SimplePatch {
  allowAnyone?: boolean | Inherit;
  allowedUsers?: string[] | Inherit;
  models?: Partial<Record<Stage, string | null | Inherit>>;
  notifyEvents?: Partial<Record<NotifyEvent, boolean | Inherit>>;
}

/** A project, or a repo in it when `repo` is given. */
export interface SettingsScope {
  project: string;
  repo?: string | null;
}

/** A level of the settings: the whole factory as null, or a project or a repo. */
export type SettingsLevel = SettingsScope | null;

/**
 * What every setting is when nobody has set it at any level, the factory included. The
 * one place these are written down: the factory's values are what it sets applied to
 * these. A new object each time, so that nobody can change them for everyone else.
 */
export function builtInDefaults(): ScopeValues {
  return {
    allowAnyone: false,
    allowedUsers: [],
    // A list's default is copied too, for the same reason.
    ...(Object.fromEntries(simpleSettings().map(([key, entry]) => [key, Array.isArray(entry.default) ? [...entry.default] : entry.default])) as SimpleValues),
    models: Object.fromEntries(STAGES.map((stage) => [stage, null])) as Record<Stage, string | null>,
    notifyEvents: { ...NOTIFY_DEFAULTS },
  };
}

/**
 * The values in force at a level, given the values of the level above and what this level
 * overrides. A simple setting the level sets is used, null included (no limit here);
 * one it does not set is the level above's.
 */
export function applyOverrides(base: ScopeValues, overrides: ScopeOverrides): ScopeValues {
  return {
    allowAnyone: overrides.allowAnyone ?? base.allowAnyone,
    allowedUsers: overrides.allowedUsers ?? base.allowedUsers,
    ...(Object.fromEntries(SIMPLE_KEYS.map((key) => [key, overrides[key] !== undefined ? overrides[key] : base[key]])) as SimpleValues),
    models: Object.fromEntries(
      STAGES.map((stage) => [stage, overrides.models?.[stage] !== undefined ? overrides.models[stage] : base.models[stage]]),
    ) as Record<Stage, string | null>,
    notifyEvents: Object.fromEntries(
      NOTIFY_EVENTS.map((event) => [event, overrides.notifyEvents?.[event] ?? base.notifyEvents[event]]),
    ) as Record<NotifyEvent, boolean>,
  };
}

/** How many settings a level overrides; who may start jobs counts once. */
export function countOverrides(overrides: ScopeOverrides): number {
  const single = SIMPLE_KEYS.filter((key) => overrides[key] !== undefined).length;
  return (
    single +
    (overrides.allowAnyone !== undefined || overrides.allowedUsers !== undefined ? 1 : 0) +
    Object.keys(overrides.models ?? {}).length +
    Object.keys(overrides.notifyEvents ?? {}).length
  );
}
