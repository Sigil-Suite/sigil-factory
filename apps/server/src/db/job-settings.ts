// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { applyOverrides, builtInDefaults, NO_WARM_UP, parseTimeZone, zoneInEffect, type ScopeOverrides, type ScopeValues, type SettingsLevel, type SettingsScope, type WarmUp } from '@sigil-factory/shared';
import { cleanGuidance, parseStoredGuidance, type GuidanceLevels } from '../stages/guidance.js';
import { FACTORY_KEYS, readFactoryOverrides, readStoredOverrides } from './stored-settings.js';

/**
 * A job's settings, read once, as functions with no I/O. The worker reads them when it
 * considers a queued job, decides from them whether the job may start, and hands the same
 * read to the job, which runs with it to the end: a setting changed while it runs applies
 * from the next job. `SettingsRepository.jobSettings` does the reading; what is still read
 * live, and why, is in docs/internals.md ("A job's settings").
 */

/** Where a job's daily spending cap comes from: the amount, and the level whose jobs count toward it. */
export interface DailyCap {
  usd: number;
  /** Null for the factory's own cap, which counts every job. */
  scope: SettingsScope | null;
}

/** Everything a job runs with. */
export interface JobSettings {
  /** The scoped settings in force at the job's repo: its limit, its models, plan approval, the pull request options, the follow-ups. */
  values: ScopeValues;
  /** The guidance the agent is given, by level. */
  guidance: GuidanceLevels;
  /** The repo's setup and verification commands, in order; empty when none are set. */
  setupCommands: string[];
  verifyCommands: string[];
  /** The repo's holdout commands, run after verification passes (`stages/holdout.ts`); empty when it has none, which leaves the holdout off. */
  holdoutCommands: string[];
  /** The folder that holds the repo's holdout suite, or null when none is set. */
  holdoutFolder: string | null;
  /** The repo's environment variables for its jobs, one `NAME=value` line each, as stored; empty when none are set. `jobEnvironment` reads them. */
  jobEnvironment: string[];
  /** The repo's warm-up (`WarmUp`); no commands when it has none. */
  warmUp: WarmUp;
  /** Every repo's holdout folder, the job's own among them: the job's agent, and its setup and verification commands, may read none of them. */
  holdoutFolders: string[];
  /** The daily spending cap the job counts toward, or null when none applies. */
  dailyCap: DailyCap | null;
  /** The zone the cap's day is counted in: the factory's, or UTC while none is set. */
  dayZone: string;
}

type Row = { key: string; value: string };

/** The rows a job's settings are made from, one read of each table. */
export interface StoredJobSettings {
  /** Every row of `settings`: the whole factory's level, its guidance and its time zone among them. */
  factoryRows: Row[];
  /** The factory's list of people, from its own table. */
  allowedUsers: string[];
  /** The rows of `setting_overrides` for the job's project (`repo` empty) and its repo. */
  overrideRows: (Row & { repo: string })[];
  /** The job's project's row and its repo's, or undefined when the factory does not know them. */
  project: { guidance: unknown } | undefined;
  repo: { guidance: unknown; verifyCommands: string[] | null; setupCommands: string[] | null; holdoutCommands: string[] | null; holdoutDir: string | null; jobEnvironment: string[] | null; warmUp: WarmUp | null } | undefined;
  /** The holdout folder of every repo that has one. */
  holdoutFolders: string[];
}

/** One level's overrides, with the level they belong to: null for the whole factory. */
export interface LevelOverrides {
  level: SettingsLevel;
  overrides: ScopeOverrides;
}

/**
 * The values in force at the last of the given levels, from the top: what the whole
 * factory sets, then a project's, then a repo's, each applied in turn to the built-in
 * defaults. With the factory alone it gives the factory's own values.
 */
export function valuesAt(levels: ScopeOverrides[]): ScopeValues {
  return levels.reduce(applyOverrides, builtInDefaults());
}

/**
 * The daily spending cap that applies at the last of the given levels, given from the top:
 * the most specific level that sets one decides, and none at all is no cap. A cap counts
 * the jobs of the level that sets it: a repo's cap counts that repo's jobs, a project's the
 * project's, the factory's every job.
 */
export function dailyCapFrom(levels: LevelOverrides[]): DailyCap | null {
  for (const { level, overrides } of [...levels].reverse()) {
    const usd = overrides.dailyCostCapUsd;
    if (usd !== undefined) {
      return usd === null ? null : { usd, scope: level };
    }
  }
  return null;
}

/** The settings a job in this project and repo runs with, from what is stored. */
export function jobSettingsFrom(stored: StoredJobSettings, scope: SettingsScope): JobSettings {
  const project = { project: scope.project };
  const levels: LevelOverrides[] = [
    { level: null, overrides: readFactoryOverrides(stored.factoryRows, stored.allowedUsers) },
    { level: project, overrides: readStoredOverrides(stored.overrideRows.filter((row) => row.repo === '')) },
  ];
  if (scope.repo) {
    const repo = scope.repo;
    levels.push({ level: { ...project, repo }, overrides: readStoredOverrides(stored.overrideRows.filter((row) => row.repo === repo), 'repo') });
  }
  const factoryValue = (key: string) => stored.factoryRows.find((row) => row.key === key)?.value;
  const zone = parseTimeZone(factoryValue(FACTORY_KEYS.timeZone));
  return {
    values: valuesAt(levels.map((entry) => entry.overrides)),
    guidance: { factory: parseStoredGuidance(factoryValue(FACTORY_KEYS.guidance)), project: cleanGuidance(stored.project?.guidance), repo: cleanGuidance(stored.repo?.guidance) },
    setupCommands: stored.repo?.setupCommands ?? [],
    verifyCommands: stored.repo?.verifyCommands ?? [],
    holdoutCommands: stored.repo?.holdoutCommands ?? [],
    holdoutFolder: stored.repo?.holdoutDir ?? null,
    jobEnvironment: stored.repo?.jobEnvironment ?? [],
    warmUp: stored.repo?.warmUp ?? NO_WARM_UP,
    holdoutFolders: [...new Set(stored.holdoutFolders)],
    dailyCap: dailyCapFrom(levels),
    dayZone: zoneInEffect(zone.ok ? zone.value : null),
  };
}

/** A job's settings when nothing is stored: the built-in defaults, no guidance, no commands, no holdout and no cap, in UTC. */
export function defaultJobSettings(): JobSettings {
  return jobSettingsFrom({ factoryRows: [], allowedUsers: [], overrideRows: [], project: undefined, repo: undefined, holdoutFolders: [] }, { project: '' });
}
