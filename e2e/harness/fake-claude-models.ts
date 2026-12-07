// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ClaudeModelEntry } from '@sigil-factory/shared';
import type { QueryFunction } from '../../apps/server/dist/agent/runner.js';

/**
 * Claude's side of the list of models, for the browser tests: the list Claude gives, shaped as
 * it was seen live on 27 November 2026 and shortened, and a credential test that passes. Nothing
 * here reaches Claude.
 */

export const FAKE_CLAUDE_MODELS: ClaudeModelEntry[] = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'The default', supportsEffort: true, supportsAdaptiveThinking: true },
  { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', description: 'Opus', supportsEffort: true, supportsAdaptiveThinking: true },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', description: 'Sonnet', supportsEffort: true, supportsAdaptiveThinking: true },
  { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku 5.5', description: 'Haiku', supportsEffort: true, supportsAdaptiveThinking: true },
  { value: 'claude-opus-4-8', displayName: 'Opus 4.8', description: 'Opus 4.8' },
];

type Message = ReturnType<QueryFunction> extends AsyncIterable<infer T> ? T : never;

/** The credential's one-turn test, answered at once with success. */
export const passingCredentialTest: QueryFunction = () =>
  (async function* (): AsyncGenerator<Message> {
    yield { type: 'assistant', message: { content: [{ type: 'text', text: 'OK' }] } } as unknown as Message;
    yield { type: 'result', subtype: 'success', is_error: false } as unknown as Message;
  })();
