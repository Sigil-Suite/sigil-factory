// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STAGES, type ScopeValues, type Stage } from '@sigil-factory/shared';
import type { StageModelsAt } from '../agent/model-list.js';
import { DEFAULT_MODEL } from '../agent/models.js';
import type { SettingsRepository } from '../db/settings.js';
import { readFactoryVersion } from '../records/export.js';
import type { FactoryVersion } from '../records/record.js';
import { loadStagePrompt } from '../stages/prompts.js';
import type { ModelsAtLevel, VersionsInForce } from './versions.js';

/**
 * Reads the versions in force on this machine: the factory's version and commit, the agent
 * SDK installed with it and the Claude Code it bundles, each stage's prompt, and each
 * stage's model at the whole factory and at every project and repo switched on.
 */

/** The agent SDK's version and the Claude Code version it bundles, from its installed `package.json`; null for what cannot be read. */
export function readAgentPackage(resolve: (specifier: string) => string = (specifier) => import.meta.resolve(specifier)): { agentSdk: string | null; claudeCode: string | null } {
  try {
    // The package's exports do not include its package.json, so it is found beside the entry point.
    const entry = fileURLToPath(resolve('@anthropic-ai/claude-agent-sdk'));
    const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(entry), 'package.json'), 'utf8')) as { version?: unknown; claudeCodeVersion?: unknown };
    const text = (value: unknown) => (typeof value === 'string' && value.length > 0 ? value : null);
    return { agentSdk: text(manifest.version), claudeCode: text(manifest.claudeCodeVersion) };
  } catch {
    return { agentSdk: null, claudeCode: null };
  }
}

const modelsOf = (values: ScopeValues): Record<Stage, string | null> => Object.fromEntries(STAGES.map((stage) => [stage, values.models[stage] ?? null])) as Record<Stage, string | null>;

/**
 * Each stage's model in force at the whole factory and at every project and repo switched on,
 * each level after the one above it: null where the stage runs on the default model.
 */
export async function stageModelsInForce(settings: Pick<SettingsRepository, 'factoryValues' | 'listProjects' | 'effective'>): Promise<StageModelsAt[]> {
  const levels: StageModelsAt[] = [{ where: null, parent: null, models: modelsOf(await settings.factoryValues()) }];
  for (const project of (await settings.listProjects()).filter((each) => each.enabled)) {
    const parent = levels.length;
    levels.push({ where: project.name, parent: 0, models: modelsOf(await settings.effective({ project: project.name })) });
    for (const repo of project.repos.filter((each) => each.enabled)) {
      levels.push({ where: `${project.name} / ${repo.name}`, parent, models: modelsOf(await settings.effective({ project: project.name, repo: repo.name })) });
    }
  }
  return levels;
}

export interface InForceSources {
  factoryVersion?: () => FactoryVersion;
  agentPackage?: () => { agentSdk: string | null; claudeCode: string | null };
  promptVersion?: (stage: Stage) => string | null;
}

export async function versionsInForce(settings: SettingsRepository, sources: InForceSources = {}): Promise<VersionsInForce> {
  // The default model where a level has none chosen, since that is the model a stage runs on there.
  const levels: ModelsAtLevel[] = (await stageModelsInForce(settings)).map((level) => ({
    ...level,
    models: Object.fromEntries(STAGES.map((stage) => [stage, level.models[stage] ?? DEFAULT_MODEL])) as Record<Stage, string>,
  }));
  const promptVersion = sources.promptVersion ?? ((stage: Stage) => loadStagePrompt(stage)?.version ?? null);
  const agent = (sources.agentPackage ?? readAgentPackage)();
  return {
    factory: (sources.factoryVersion ?? readFactoryVersion)(),
    agentSdk: agent.agentSdk,
    claudeCode: agent.claudeCode,
    prompts: Object.fromEntries(STAGES.map((stage) => [stage, promptVersion(stage)])) as Record<Stage, string | null>,
    levels,
  };
}
