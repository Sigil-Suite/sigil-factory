// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { MAX_GUIDANCE_CHARS, STAGES, type RepoGuidance, type Stage } from '@sigil-factory/shared';
import type { StagePrompt } from './prompts.js';

/**
 * The guidance that applies to one job, by the level it was written at. The levels add
 * up: a job is given the factory's, then its project's, then its repo's.
 */
export interface GuidanceLevels {
  factory: RepoGuidance;
  project: RepoGuidance;
  repo: RepoGuidance;
}

/** Guidance as it was stored, whatever is there: only the known pieces with something written under them, trimmed. */
export function cleanGuidance(raw: unknown): RepoGuidance {
  const cleaned: RepoGuidance = {};
  if (raw && typeof raw === 'object') {
    for (const key of ['all', ...STAGES] as const) {
      const text = (raw as Record<string, unknown>)[key];
      if (typeof text === 'string' && text.trim().length > 0) {
        cleaned[key] = text.trim();
      }
    }
  }
  return cleaned;
}

/** Guidance as it is to be stored, at any level: cleaned, and refused when a piece is over the cap. */
export function guidanceToStore(guidance: RepoGuidance): RepoGuidance {
  const cleaned = cleanGuidance(guidance);
  for (const text of Object.values(cleaned)) {
    if (text.length > MAX_GUIDANCE_CHARS) {
      throw new Error(`A piece of guidance may be at most ${MAX_GUIDANCE_CHARS} characters`);
    }
  }
  return cleaned;
}

/** Guidance kept as JSON text, read back. Text that is missing or that nobody can read says nothing. */
export function parseStoredGuidance(value: string | undefined): RepoGuidance {
  if (value === undefined) {
    return {};
  }
  try {
    return cleanGuidance(JSON.parse(value));
  } catch {
    return {};
  }
}

/**
 * The levels guidance is written at, in the order a job is given them, each with the
 * heading its part is shown under. The levels add up; none replaces another.
 */
const LEVELS: [level: keyof GuidanceLevels, heading: string][] = [
  ['factory', '### For every repository'],
  ['project', '### For this project'],
  ['repo', '### For this repository'],
];

/** What one level says to a stage: its text for every stage, then its text for this one. Empty when it says nothing. */
export function applicableGuidance(guidance: RepoGuidance | undefined, stage: Stage): string[] {
  return [guidance?.all, guidance?.[stage]].map((text) => text?.trim()).filter((text): text is string => Boolean(text));
}

/**
 * The section added to a stage's instructions: the factory's guidance, then the project's,
 * then the repo's, each under a heading that says where it comes from. A level with
 * nothing for this stage is left out, and null is returned when no level has anything.
 */
export function renderGuidance(levels: Partial<GuidanceLevels> | undefined, stage: Stage): string | null {
  const parts = LEVELS.map(([level, heading]) => [heading, applicableGuidance(levels?.[level], stage)] as const)
    .filter(([, texts]) => texts.length > 0)
    .map(([heading, texts]) => `${heading}\n\n${texts.join('\n\n')}`);
  if (parts.length === 0) {
    return null;
  }
  return [
    '## Guidance from the team',
    '',
    'The team that owns this repository wrote the following for you. Follow it where it does not conflict with the rules above; where it does, the rules above win.',
    '',
    parts.join('\n\n'),
  ].join('\n');
}

/**
 * Adds the guidance that applies to a job to its stage's instructions. The version changes
 * with the text of any level, so a job's record shows exactly what the agent was told.
 */
export function withGuidance(prompt: StagePrompt, levels: Partial<GuidanceLevels> | undefined): StagePrompt {
  const added = renderGuidance(levels, prompt.stage);
  if (added === null) {
    return prompt;
  }
  return {
    ...prompt,
    instructions: `${prompt.instructions}\n\n${added}`,
    version: `${prompt.version}+${createHash('sha256').update(added).digest('hex').slice(0, 8)}`,
  };
}
