// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { hasWarmUp, type Stage, type WarmUp } from '@sigil-factory/shared';
import { ALLOW_DEPENDENCIES_TAG, hasTag } from '../orchestrator/tags.js';
import { keyFilesColdReason } from '../warm-up/key.js';
import { withFactorySection } from './prompt-sections.js';
import type { StagePrompt } from './prompts.js';

/**
 * Whether a job starts warm, with its repo's warm cache, and what it is told of it, with no I/O
 * (story 667). A job reads the cache read-only, and a tool may read it offline (cargo, for build
 * reuse: story 653), so a job with the cache cannot fetch a dependency the cache lacks. A job
 * that may add one, a stage that changes code on a work item that allows new dependencies,
 * therefore starts cold, and a job with the cache is told to stop and say so when it finds it
 * needs one.
 */

/**
 * Whether a job starts cold because its work item allows new dependencies: it is tagged
 * `factory:allow-dependencies` (in any case), its stage is one that changes code and so may add
 * a dependency (`asksForWarmCache`), and its repo has a warm-up. Refine, plan, the story plan's
 * check and review change no code, and are given the cache as any job is (bug 708). A repo with
 * no warm-up starts every job cold for that reason, so the tag changes nothing there.
 */
export const coldForDependencies = (warmUp: WarmUp, tags: readonly string[], stage: Stage) => hasWarmUp(warmUp) && asksForWarmCache(stage) && hasTag(tags, ALLOW_DEPENDENCIES_TAG);

/** Why such a job started cold, as the job's record keeps it (`JobCacheRecord.cold`) and its page shows it. */
export const DEPENDENCIES_COLD_REASON = `the work item allows new dependencies (it is tagged ${ALLOW_DEPENDENCIES_TAG}), which a job reading the warm cache could not fetch`;

/** What the job's comment on the work item says of it, at the end of its body. */
export const DEPENDENCIES_COLD_NOTE = `This job started cold, without the repo's warm cache or its build output: the work item allows new dependencies (it is tagged \`${ALLOW_DEPENDENCIES_TAG}\`), which a job reading the warm cache could not fetch.`;

/**
 * What the job's comment on the work item says when it started cold because the branch it works
 * from has key files no cache matches (bug 701): a Feature branch after a story added a dependency,
 * or the default branch before the warm-up of its new key files has run. It gives the reason the
 * job's record keeps, so it never says the default branch differs from itself (bug 703).
 */
export const keyFilesColdNote = (files: readonly string[]) => `This job started cold, without the repo's warm cache or its build output: ${keyFilesColdReason(files)}.`;

/** The stages told what to do when a job with the cache needs a dependency it lacks: those that change code. */
export const asksForWarmCache = (stage: Stage) => stage === 'implement' || stage === 'fix' || stage === 'address' || stage === 'test';

/**
 * Adds the factory's instructions for a job with a warm cache, `text`, to the stage's prompt,
 * when the job was given the cache (`on`). They come after the factory's other sections and
 * before the guidance. The version gains `+warm-cache-` and a hash of the text, so a job's
 * record shows it was given them.
 */
export function withWarmCache(prompt: StagePrompt, on: boolean, text: string | null): StagePrompt {
  return on ? withFactorySection(prompt, 'warm-cache', text) : prompt;
}
