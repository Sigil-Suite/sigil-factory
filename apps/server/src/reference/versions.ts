// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { modelExactness, STAGES, type ReferenceRunView, type Stage, type ValidatedVersions, type ValidationView } from '@sigil-factory/shared';
import type { FactoryVersion } from '../records/record.js';

/**
 * Whether the versions in force are the ones the factory was last validated with: the
 * factory's commit, the agent SDK and Claude Code, each stage's prompt, and the model each
 * stage runs on at the factory, in each project and in each repo. Each difference is named
 * in words for the Health screen's Validation card, as is every model in force that is not
 * an exact version.
 */

/** The models of one level of the settings, as they are in force there. */
export interface ModelsAtLevel {
  /** Where: null for the whole factory, a project's name, or "project / repo". */
  where: string | null;
  /** The level above it, by its index in the list; null for the whole factory. */
  parent: number | null;
  /** Each stage's model in force there, the default model where none is chosen. */
  models: Record<Stage, string>;
}

export interface VersionsInForce {
  factory: FactoryVersion;
  agentSdk: string | null;
  /** The Claude Code version the agent SDK bundles. */
  claudeCode: string | null;
  /** Each stage's prompt version; null for a stage with no prompt. */
  prompts: Record<Stage, string | null>;
  /** The whole factory first, then each project and repo switched on, each after the level above it. */
  levels: ModelsAtLevel[];
}

const short = (commit: string) => commit.slice(0, 12);
const at = (level: ModelsAtLevel) => (level.where === null ? '' : ` in ${level.where}`);

/** The levels whose model for the stage is their own: the whole factory's, and each below it that differs from the level above. */
function ownModels(levels: ModelsAtLevel[], stage: Stage): ModelsAtLevel[] {
  return levels.filter((level) => level.parent === null || levels[level.parent]?.models[stage] !== level.models[stage]);
}

export function versionDifferences(validated: ValidatedVersions, now: VersionsInForce): string[] {
  const differences: string[] = [];
  const then = validated.factory;
  if (then.commit !== null && now.factory.commit !== null) {
    if (then.commit !== now.factory.commit) {
      differences.push(`The factory is at commit ${short(now.factory.commit)} but was validated at commit ${short(then.commit)}.`);
    }
  } else if (then.version !== now.factory.version) {
    differences.push(`The factory is version ${now.factory.version ?? 'unknown'} but was validated at version ${then.version ?? 'unknown'}.`);
  } else if (then.commit !== now.factory.commit) {
    differences.push(`The factory's commit ${now.factory.commit === null ? 'cannot be read now' : 'could not be read when it was validated'}, so only its version, ${now.factory.version ?? 'unknown'}, is compared.`);
  }
  if (validated.agentSdk !== now.agentSdk) {
    differences.push(`The agent SDK is ${now.agentSdk ?? 'unknown'} but was validated with ${validated.agentSdk ?? 'an unknown version'}.`);
  }
  if (validated.claudeCode !== now.claudeCode) {
    differences.push(`Claude Code is ${now.claudeCode ?? 'unknown'} but was validated with ${validated.claudeCode ?? 'an unknown version'}.`);
  }
  for (const stage of STAGES) {
    const was = validated.stages[stage];
    if (!was) {
      continue;
    }
    if (was.promptVersion !== now.prompts[stage]) {
      differences.push(`The ${stage} prompt is version ${now.prompts[stage] ?? 'none'} but was validated with version ${was.promptVersion ?? 'none'}.`);
    }
    for (const level of ownModels(now.levels, stage)) {
      if (level.models[stage] !== was.model) {
        differences.push(`${stage} runs on ${level.models[stage]}${at(level)} but was validated on ${was.model ?? 'no reported model'}.`);
      }
    }
  }
  return differences;
}

/** Every model in force that is not an exact version, named once at the level that chose it. */
export function inexactModels(now: VersionsInForce): string[] {
  const found: string[] = [];
  for (const stage of STAGES) {
    for (const level of ownModels(now.levels, stage)) {
      const exactness = modelExactness(level.models[stage]);
      if (!exactness.exact) {
        found.push(`${stage} runs on ${level.models[stage]}${at(level)}, which is not an exact version: ${exactness.why}.`);
      }
    }
  }
  return found;
}

export interface ValidationInput {
  /** The last run in which every case passed, with the versions it recorded and the stages it did not cover. */
  validated: { run: ReferenceRunView; versions: ValidatedVersions; notCovered: { stage: Stage; reason: string }[] } | null;
  lastRun: ReferenceRunView | null;
  now: VersionsInForce;
}

export function validationView(input: ValidationInput): ValidationView {
  return {
    validated: input.validated?.run ?? null,
    lastRun: input.lastRun,
    differences: input.validated ? versionDifferences(input.validated.versions, input.now) : [],
    notCovered: input.validated?.notCovered ?? [],
    inexactModels: inexactModels(input.now),
  };
}
