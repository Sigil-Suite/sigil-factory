// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * The model a stage runs on when none is chosen, and what counts as a model ID. The
 * dashboard is told the default with the settings, and offers the known models from the
 * shared package.
 */

/** The model a stage runs on when none has been chosen for it. It changes only with the factory's code, never by itself. */
export const DEFAULT_MODEL = 'claude-opus-5-5';

/**
 * The model a credential's one-turn test runs on while no list of models has been fetched
 * from Claude, or the list names no cheaper one (see `cheapestModel` in `model-list.ts`).
 */
export const PROBE_MODEL = 'claude-haiku-5-5';

/** A model ID as Anthropic writes them: letters, digits, dots, dashes and a few separators. */
export const isModelId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@[\]-]{1,99}$/.test(value);
