// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES, type Stage } from '@sigil-factory/shared';

/**
 * The tags the factory reads and writes on work items, and the label it puts on its pull
 * requests: how people ask it for a stage, and how it says where an item stands. Only the
 * server reads or writes them; the dashboard shows jobs, not tags.
 */

/** Tags a human adds to ask the factory to do something. */
export const TRIGGER_TAGS: Record<Stage, string> = {
  triage: 'factory:triage',
  refine: 'factory:refine',
  plan: 'factory:plan',
  implement: 'factory:implement',
  review: 'factory:review',
  fix: 'factory:fix',
  address: 'factory:address',
  test: 'factory:test',
  'release-notes': 'factory:release-notes',
};

/** Modifier tag: chain stages automatically, stopping at an open pull request. */
export const AUTO_TAG = 'factory:auto';

/**
 * Modifier tag: let a change that adds or upgrades a dependency through where the repo's
 * settings refuse one (`refuseNewDependencies`).
 */
export const ALLOW_DEPENDENCIES_TAG = 'factory:allow-dependencies';

/**
 * The tag the factory puts on a work item while its pull request conflicts with the branch it
 * targets, as Azure DevOps reports it. It says where the pull request stands and starts
 * nothing: claiming a job and a stage's result leave it, and it goes when the pull request
 * merges again, when a fix has merged the target branch in, or when the pull request is
 * finished.
 */
export const CONFLICT_TAG = 'factory:conflict';

/** True when the tags hold `tag`, whatever their case or the spaces around them. */
export const hasTag = (tags: readonly string[], tag: string) => tags.some((each) => each.trim().toLowerCase() === tag);

/**
 * The tag a work item carries while the factory works on it, one for each stage, from the
 * moment the stage's job is queued until it ends.
 */
export const RUNNING_TAGS: Record<Stage, string> = {
  triage: 'factory:triaging',
  refine: 'factory:refining',
  plan: 'factory:planning',
  implement: 'factory:implementing',
  review: 'factory:reviewing',
  fix: 'factory:fixing',
  address: 'factory:addressing',
  test: 'factory:testing',
  'release-notes': 'factory:writing-release-notes',
};

/**
 * The one tag every stage used to set while it ran. Nothing sets it any more, but a work
 * item left by an older version can still carry it: it still means the factory is working
 * on the item, and it is cleared wherever a stage's own tag is.
 */
export const LEGACY_RUNNING_TAG = 'factory:running';

/** Every tag that says the factory is working on a work item: each stage's, and the old one. */
export const ALL_RUNNING_TAGS: readonly string[] = [...Object.values(RUNNING_TAGS), LEGACY_RUNNING_TAG];

/** True for a tag that says the factory is working on the item, whatever its case or the spaces around it. */
export function isRunningTag(tag: string): boolean {
  return ALL_RUNNING_TAGS.includes(tag.trim().toLowerCase());
}

/**
 * Tags the factory sets to report where a work item stands once no job is running on it.
 * The last two are final: the factory sets one when the pull request it opened for the item
 * is completed or abandoned. A final tag does not stop later work; like the others it goes
 * when a job is next claimed, and a stage that comes after the pull request puts it back when
 * it succeeds (`keepsFinalTag` in `transitions.ts`).
 */
export const STATUS_TAGS = {
  awaitingReview: 'factory:awaiting-review',
  failed: 'factory:failed',
  done: 'factory:done',
  abandoned: 'factory:abandoned',
} as const;

/**
 * The label the factory puts on every pull request it opens, for people to see. It is never
 * read back: whether a pull request is the factory's is decided by the factory's own record.
 */
export const FACTORY_PULL_REQUEST_LABEL = 'sigil-factory';

/** Returns the stage a trigger tag asks for, or null if the tag is not a trigger. */
export function stageFromTag(tag: string): Stage | null {
  const normalised = tag.trim().toLowerCase();
  for (const stage of STAGES) {
    if (TRIGGER_TAGS[stage] === normalised) {
      return stage;
    }
  }
  return null;
}

/** Splits the semicolon-separated tag string Azure DevOps stores on a work item. */
export function parseTags(raw: string | null | undefined): string[] {
  if (!raw) {
    return [];
  }
  return raw
    .split(';')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}
