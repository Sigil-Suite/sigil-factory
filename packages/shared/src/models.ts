// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Stage } from './index.js';

/**
 * Whether a model ID names one exact version of a model, or an alias that can move to a new
 * model without anyone deciding it. The server refuses a job on an alias where the settings
 * require exact versions, and the dashboard and the admin command warn about one; all three
 * use this rule.
 */

/** Whether a model ID is an exact version, and if not, why not. */
export type ModelExactness = { exact: true } | { exact: false; why: string };

/** Claude Code's shorthands for a model, each of which it points at a newer model as one comes out. */
export const MODEL_SHORTHANDS = ['opus', 'sonnet', 'haiku', 'fable', 'mythos', 'best', 'default', 'opusplan'] as const;

/**
 * The first version whose undated ID is the version itself. Before it, an ID with no date,
 * such as `claude-sonnet-4-5`, is an alias of a dated snapshot.
 */
const FIRST_UNDATED: readonly [number, number] = [4, 6];

const EXACT: ModelExactness = { exact: true };

/** A model ID without the spaces around it or a bracketed suffix at its end, such as `[1m]`. */
const withoutSuffix = (model: string) => model.trim().replace(/\[[^\]]*\]$/, '');

/**
 * Whether `model` is an exact version. A bracketed suffix at its end, such as `[1m]`, is
 * left out first: it chooses how the model runs, not which model it is.
 *
 * - An ID ending in a date, `-YYYYMMDD`, is exact: `claude-haiku-4-5-20251001`,
 *   `claude-3-5-sonnet-20241022`.
 * - An ID ending in `-latest` is an alias.
 * - `claude-<family>-<major>` or `claude-<family>-<major>-<minor>` is exact from version 4.6
 *   on (`claude-opus-5-5`, `claude-opus-6`), a missing minor counting as 0, and an alias of a
 *   dated snapshot before it (`claude-sonnet-4-5`).
 * - A Claude Code shorthand (`opus`, `sonnet` and the rest) is an alias.
 * - Anything else is not recognised, and so not taken as exact.
 */
export function modelExactness(model: string): ModelExactness {
  const id = withoutSuffix(model);
  if ((MODEL_SHORTHANDS as readonly string[]).includes(id.toLowerCase())) {
    return { exact: false, why: 'it is a Claude Code shorthand, which moves to a newer model as one comes out' };
  }
  if (/-\d{8}$/.test(id)) {
    return EXACT;
  }
  if (id.endsWith('-latest')) {
    return { exact: false, why: 'an ID ending in -latest moves to each new snapshot' };
  }
  const named = /^claude-[a-z]+-(\d{1,2})(?:-(\d{1,2}))?$/.exec(id);
  if (named) {
    const major = Number(named[1]);
    const minor = Number(named[2] ?? 0);
    const [firstMajor, firstMinor] = FIRST_UNDATED;
    if (major > firstMajor || (major === firstMajor && minor >= firstMinor)) {
      return EXACT;
    }
    return { exact: false, why: `before version ${firstMajor}.${firstMinor} an ID with no date is an alias, which moves to each new dated snapshot` };
  }
  return { exact: false, why: 'it is not recognised as an exact version' };
}

/**
 * A model ID as two are compared to tell whether they are the same model: without a
 * bracketed suffix at its end, which chooses how the model runs and not which model it is,
 * and in lower case. `claude-opus-5-5[1m]` is `claude-opus-5-5`. An alias is not resolved:
 * `opus` is not `claude-opus-5-5`.
 */
export const modelIdentity = (model: string) => withoutSuffix(model).toLowerCase();

/** Whether two model IDs name the same model (`modelIdentity`). Independent checking refuses a check on the model that wrote the change, and the Settings screen warns of one. */
export const sameModel = (one: string, other: string) => modelIdentity(one) === modelIdentity(other);

/** The stages that check a change, which independent checking refuses on a model that wrote it: the review and the test stage. */
export const CHECKING_STAGES: readonly Stage[] = ['review', 'test'];

/** What the dashboard and the admin command say of a model that is not an exact version, or null when it is one. */
export function modelWarning(model: string): string | null {
  const found = modelExactness(model);
  return found.exact ? null : `${model} is not an exact version: ${found.why}. Choose an exact model ID, such as claude-opus-5-5, so that the model changes only when someone chooses it.`;
}
