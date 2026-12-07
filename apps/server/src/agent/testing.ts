// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ClaudeModelEntry } from '@sigil-factory/shared';
import type { QueryFunction } from './runner.js';

/**
 * Lists of models as Claude gives them, for tests. `LIVE_LIST` is the list a valid subscription
 * token was given on 27 November 2026, with each entry's ID and exact ID as seen; the names and
 * descriptions not recorded that day are written as Claude Code writes the others.
 * `BUILT_IN_LIST` is what an invalid token was given the same day, with no error: Claude Code's
 * own list, which must never be stored.
 */

const entry = (value: string, resolvedModel: string | undefined, displayName: string, more: Partial<ClaudeModelEntry> = { supportsEffort: true, supportsAdaptiveThinking: true }): ClaudeModelEntry => ({
  value,
  ...(resolvedModel ? { resolvedModel } : {}),
  displayName,
  description: `${displayName} for the tests`,
  ...more,
});

export const LIVE_LIST: ClaudeModelEntry[] = [
  entry('default', 'claude-opus-5-5', 'Default (recommended)'),
  entry('opus', 'claude-opus-5-5', 'Opus 5.5'),
  entry('fable', 'claude-fable-5-2', 'Fable 5.2'),
  entry('sonnet', 'claude-sonnet-5-5', 'Sonnet 5.5'),
  entry('haiku', 'claude-haiku-5-5', 'Haiku 5.5'),
  entry('claude-fable-5-1', undefined, 'Fable 5.1'),
  entry('claude-haiku-4-5-20251001', undefined, 'Haiku 4.5', {}),
  entry('claude-sonnet-5', undefined, 'Sonnet 5'),
  entry('claude-opus-5', undefined, 'Opus 5'),
  entry('claude-fable-5', undefined, 'Fable 5'),
  entry('claude-opus-4-8', undefined, 'Opus 4.8'),
  entry('claude-opus-4-7', undefined, 'Opus 4.7'),
  entry('claude-opus-4-6', undefined, 'Opus 4.6'),
  entry('claude-sonnet-4-6', undefined, 'Sonnet 4.6'),
];

export const BUILT_IN_LIST: ClaudeModelEntry[] = [
  entry('default', 'claude-sonnet-5-5', 'Default (recommended)'),
  entry('sonnet', undefined, 'Sonnet'),
  entry('claude-fable-5-2[1m]', 'claude-fable-5-2', 'Fable'),
  entry('opus', undefined, 'Opus'),
  entry('haiku', undefined, 'Haiku'),
];

/** What one credential test asked for: the model, and the credential in its environment. */
export interface ProbeCall {
  model: string | undefined;
  env: Record<string, string | undefined>;
}

/**
 * A stand-in for the agent SDK's `query` in a credential's one-turn test: `answer` says, for
 * the model asked for, whether Claude answers (`ok`) or which error it gives, as the SDK's
 * assistant message carries it (`authentication_failed`, `model_not_found` and the rest).
 * Every test is recorded.
 */
export function scriptedProbe(answer: (model: string | undefined) => string = () => 'ok') {
  const calls: ProbeCall[] = [];
  const query = ((params: { options?: { model?: string; env?: Record<string, string | undefined> } }) => {
    const model = params.options?.model;
    calls.push({ model, env: params.options?.env ?? {} });
    const said = answer(model);
    return (async function* () {
      yield said === 'ok' ? { type: 'assistant', message: { content: [{ type: 'text', text: 'OK' }] } } : { type: 'assistant', error: said, message: { content: [] } };
      yield { type: 'result', subtype: 'success', is_error: said !== 'ok' };
    })();
  }) as unknown as QueryFunction;
  return { calls, query };
}
