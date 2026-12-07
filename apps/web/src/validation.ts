// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES, type ReferenceCaseStatus, type ValidatedVersions } from '@sigil-factory/shared';
import { stageLabel } from './format.js';

/**
 * What the Validation screen says of a run of the reference suite, in words: its versions in
 * short and in full, its case totals, and the start of its report's SHA-256.
 */

const CASE_STATUSES: ReferenceCaseStatus[] = ['passed', 'failed', 'not attempted', 'not covered'];

/** The start of a commit, enough to tell commits apart. */
const shortCommit = (commit: string) => commit.slice(0, 7);

/** The factory's version and commit, as far as they are known. */
export function factoryVersionText(factory: { version: string | null; commit: string | null }): string {
  if (factory.version && factory.commit) {
    return `${factory.version} (${shortCommit(factory.commit)})`;
  }
  return factory.version ?? (factory.commit ? `commit ${shortCommit(factory.commit)}` : 'unknown');
}

/** The versions a run ran with, in one short line: the factory, the agent SDK and Claude Code. */
export const versionsShort = (versions: ValidatedVersions): string =>
  `Factory ${factoryVersionText(versions.factory)}, SDK ${versions.agentSdk ?? 'unknown'}, Claude Code ${versions.claudeCode ?? 'unknown'}`;

/** The versions in full, a line each: the factory's version and whole commit, the agent SDK, Claude Code, and each stage's model and prompt. */
export function versionsInFull(versions: ValidatedVersions): string[] {
  const lines = [
    `Factory version ${versions.factory.version ?? 'unknown'}, commit ${versions.factory.commit ?? 'unknown'}`,
    `Agent SDK ${versions.agentSdk ?? 'unknown'}`,
    `Claude Code ${versions.claudeCode ?? 'unknown'}`,
  ];
  for (const stage of STAGES) {
    const ran = versions.stages[stage];
    if (ran) {
      lines.push(`${stageLabel(stage)}: ${ran.model ?? 'no model reported'}, prompt ${ran.promptVersion ?? 'none'}`);
    }
  }
  return lines;
}

/** How many cases ended each way, leaving out the ways none did: "4 passed, 1 not covered". */
export function caseTotalsText(cases: Record<ReferenceCaseStatus, number>): string {
  const parts = CASE_STATUSES.filter((status) => cases[status] > 0).map((status) => `${cases[status]} ${status}`);
  return parts.length > 0 ? parts.join(', ') : 'no cases';
}

/** The start of a SHA-256, enough to recognise it; the whole value is shown beside it to copy. */
export const shortSha = (sha256: string): string => sha256.slice(0, 12);
