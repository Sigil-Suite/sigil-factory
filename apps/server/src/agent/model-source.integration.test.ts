// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import type { Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import { listSupportedModels, ModelListError, sdkModelSource, type ListingQuery } from './model-source.js';
import { LIVE_LIST } from './testing.js';

const TOKEN = 'sk-ant-oat-0123456789abcdef-SUB1';
const credential = { kind: 'subscription-token' as const, value: TOKEN };

/**
 * A stand-in for the agent SDK's session: it reads the prompt stream until it ends, as the SDK
 * does, plays `messages` on its own stream, and answers `supportedModels()` as `answer` says.
 */
function fakeSession(answer: () => Promise<unknown>, messages: SDKMessage[] = []) {
  const seen: { options: Options | undefined; prompts: number; closed: boolean; promptEnded: boolean } = { options: undefined, prompts: 0, closed: false, promptEnded: false };
  const query: ListingQuery = ({ prompt, options }) => {
    seen.options = options;
    const readPrompt = (async () => {
      for await (const sent of prompt) {
        void (sent as SDKUserMessage);
        seen.prompts += 1;
      }
      seen.promptEnded = true;
    })();
    const stream = (async function* () {
      yield* messages;
      await readPrompt;
    })();
    return Object.assign(stream, {
      supportedModels: answer as never,
      close: () => {
        seen.closed = true;
      },
    });
  };
  return { query, seen };
}

describe('asking Claude for its models', () => {
  it('opens a session that sends nothing, reads the list, and closes it, in an empty folder that is removed', async () => {
    const { query, seen } = fakeSession(async () => [...LIVE_LIST, { displayName: 'No ID' }]);

    const listing = await listSupportedModels(credential, { query, env: { PATH: '/usr/bin', SIGIL_FACTORY_MASTER_KEY_FILE: '/secret' } });

    expect(listing).toEqual({ models: LIVE_LIST, listed: 15, messages: [] });
    expect(seen.options).toMatchObject({ tools: [], allowedTools: [], permissionMode: 'dontAsk', settingSources: [], strictMcpConfig: true });
    expect(seen.options?.model).toBeUndefined();
    expect(seen.options?.env).toMatchObject({ PATH: '/usr/bin', CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
    expect(seen.options?.env?.SIGIL_FACTORY_MASTER_KEY_FILE).toBeUndefined();
    expect(seen.options?.cwd).toContain('sigil-factory-models-');
    expect(fs.existsSync(seen.options!.cwd!)).toBe(false);
    expect(seen).toMatchObject({ prompts: 0, closed: true, promptEnded: true });
  });

  it('says which messages arrived on the stream while the list was read', async () => {
    const { query } = fakeSession(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return LIVE_LIST;
    }, [{ type: 'system', subtype: 'init' } as SDKMessage, { type: 'assistant' } as SDKMessage]);

    expect((await listSupportedModels(credential, { query, env: {} })).messages).toEqual(['system/init', 'assistant']);
  });

  it('fails in its own words when Claude gives no list, never in the SDK’s', async () => {
    const { query, seen } = fakeSession(async () => {
      throw new Error(`claude exited: CLAUDE_CODE_OAUTH_TOKEN=${TOKEN}`);
    });

    const failure = await listSupportedModels(credential, { query, env: {} }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ModelListError);
    expect((failure as Error).message).toBe('Claude did not give its list of models');
    expect(seen.closed).toBe(true);
  });

  it('gives up when Claude does not answer in time, and stops the session', async () => {
    const { query, seen } = fakeSession(() => new Promise(() => undefined));

    await expect(listSupportedModels(credential, { query, env: {}, timeoutMs: 20 })).rejects.toThrow('Claude did not list its models within 0 seconds');
    expect(seen.options?.abortController?.signal.aborted).toBe(true);
    expect(seen.closed).toBe(true);
  });

  it('is the source the factory asks through, giving the models alone', async () => {
    const { query } = fakeSession(async () => LIVE_LIST.slice(0, 2));

    expect(await sdkModelSource({ query, env: {} })({ kind: 'api-key', value: 'sk-ant-test-0123456789abcdef-KEY1' })).toEqual(LIVE_LIST.slice(0, 2));
    expect(await sdkModelSource({ query: fakeSession(async () => 'not a list').query, env: {} })(credential)).toEqual([]);
  });
});
