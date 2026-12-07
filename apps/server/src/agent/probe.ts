// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { ClaudeModelEntry } from '@sigil-factory/shared';
import { buildAgentEnvironment, type ClaudeCredential } from './environment.js';
import { testModels } from './model-list.js';
import { PROBE_MODEL } from './models.js';
import type { QueryFunction } from './runner.js';

export { PROBE_MODEL };
const PROBE_TIMEOUT_MS = 60_000;

export interface ProbeResult {
  ok: boolean;
  /** A sentence for the person who asked. Never contains the credential. */
  message: string;
  /** The model the test ran on. */
  model: string;
  /** True when Claude said it has no such model, so the credential was not shown to be good or bad. */
  refusedModel: boolean;
}

export interface ProbeOptions {
  query?: QueryFunction;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  /** The model to run on; `PROBE_MODEL` without one. */
  model?: string;
}

/**
 * Checks a Claude credential the only way a subscription token can be checked: by
 * running the agent for one short turn with it. The agent gets no tools and an empty
 * folder, and is asked for a one-word answer, so the test uses as little as a request
 * can.
 */
export async function probeClaudeCredential(credential: ClaudeCredential, options: ProbeOptions = {}): Promise<ProbeResult> {
  const what = credential.kind === 'subscription-token' ? 'subscription token' : 'API key';
  const model = options.model ?? PROBE_MODEL;
  const said = (ok: boolean, message: string, refusedModel = false): ProbeResult => ({ ok, message, model, refusedModel });
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-probe-'));
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), timeoutMs);
  let apiError: string | undefined;
  try {
    const stream = (options.query ?? (query as QueryFunction))({
      prompt: 'Reply with the single word OK.',
      options: {
        cwd: folder,
        model,
        tools: [],
        allowedTools: [],
        permissionMode: 'dontAsk',
        maxTurns: 1,
        settingSources: [],
        strictMcpConfig: true,
        env: buildAgentEnvironment(options.env ?? process.env, credential),
        abortController,
      },
    });
    for await (const message of stream) {
      if (message.type === 'assistant') {
        apiError = message.error ?? apiError;
      } else if (message.type === 'result') {
        if (message.subtype === 'success' && !message.is_error && !apiError) {
          return said(true, `Claude accepted the ${what} and answered.`);
        }
        break;
      }
    }
    return said(false, explain(what, apiError, model), apiError === 'model_not_found');
  } catch (error) {
    if (abortController.signal.aborted) {
      return said(false, `Claude did not answer within ${Math.round(timeoutMs / 1000)} seconds, so the ${what} could not be checked.`);
    }
    // The SDK's own message can echo the environment; say only what kind of failure it was.
    const looksLikeAuth = /auth|401|unauthori[sz]ed|invalid.*(token|key)/i.test(String((error as Error).message));
    const kind = apiError ?? (looksLikeAuth ? 'authentication_failed' : undefined);
    return said(false, explain(what, kind, model), kind === 'model_not_found');
  } finally {
    clearTimeout(timer);
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Tests a credential on the cheapest model the stored list of models offers (`testModels`),
 * and if Claude says it has no such model, once more on the default model. With no list
 * stored, the first model is `PROBE_MODEL`. Each try is one short turn.
 */
export async function testClaudeCredential(credential: ClaudeCredential, options: Omit<ProbeOptions, 'model'> & { models: readonly ClaudeModelEntry[] | null }): Promise<ProbeResult> {
  const [first, ...then] = testModels(options.models);
  let result = await probeClaudeCredential(credential, { ...options, model: first });
  for (const model of then) {
    if (!result.refusedModel) {
      break;
    }
    result = await probeClaudeCredential(credential, { ...options, model });
  }
  return result;
}

function explain(what: string, kind: string | undefined, model: string): string {
  switch (kind) {
    case 'model_not_found':
      return `Claude has no model ${model} for the ${what}, so the ${what} could not be confirmed.`;
    case 'authentication_failed':
      return `Claude refused the ${what}. It may have expired or been revoked; create a new one and replace it.`;
    case 'billing_error':
      return `Claude accepted the ${what}, but the account cannot be billed. Check the subscription or the account's credit.`;
    case 'rate_limit':
      return `Claude accepted the ${what}, but the account is at its usage limit right now. Jobs will wait and retry.`;
    case 'overloaded':
    case 'server_error':
      return `Claude could not answer just now (${kind.replace('_', ' ')}), so the ${what} could not be checked. Try again in a minute.`;
    default:
      return `The test run did not finish, so the ${what} could not be confirmed${kind ? ` (${kind.replace(/_/g, ' ')})` : ''}.`;
  }
}
