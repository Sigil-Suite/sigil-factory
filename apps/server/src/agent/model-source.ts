// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { query, type Options, type Query, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ClaudeModelEntry } from '@sigil-factory/shared';
import { buildAgentEnvironment, type ClaudeCredential } from './environment.js';
import { modelEntries } from './model-list.js';

/**
 * Asks Claude which models a credential may use, without spending a turn: a session is opened
 * with a prompt that sends nothing, its list of models is read (`supportedModels()`), and it is
 * closed. Seen live on 27 November 2026: the list answers in under a second and no message
 * arrives on the stream. Claude answers an invalid credential with a short list built into
 * Claude Code and no error, so a list is trusted only after the credential has passed its
 * one-turn test (`ClaudeModels.refresh`).
 */

/** The port the factory asks through: the models a credential may use, as Claude lists them, or it throws. Tests give a fake. */
export type ModelSource = (credential: ClaudeCredential) => Promise<ClaudeModelEntry[]>;

/** The part of the agent SDK the listing uses: a session over a stream of prompts, with its list of models and a way to close it. */
export type ListingQuery = (params: { prompt: AsyncIterable<SDKUserMessage>; options?: Options }) => AsyncIterable<SDKMessage> & Pick<Query, 'supportedModels' | 'close'>;

const LISTING_TIMEOUT_MS = 30_000;

/** Why the list could not be read, in words that never hold what the SDK said, which can echo the environment. */
export class ModelListError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelListError';
  }
}

export interface ModelListing {
  /** The entries that name a model, each as Claude gave it. */
  models: ClaudeModelEntry[];
  /** How many entries Claude listed, those that name no model included. */
  listed: number;
  /** The messages that arrived on the session's stream, by type, while the list was read: none, when no turn was spent. */
  messages: string[];
}

export interface ListingOptions {
  query?: ListingQuery;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
}

/** The models a credential may use, and what arrived on the stream meanwhile. The session gets no tools, no settings and an empty folder, which is removed. */
export async function listSupportedModels(credential: ClaudeCredential, options: ListingOptions = {}): Promise<ModelListing> {
  const timeoutMs = options.timeoutMs ?? LISTING_TIMEOUT_MS;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-models-'));
  const abortController = new AbortController();
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The prompt: nothing is sent, and the stream ends once the list has been read.
  async function* nothing(): AsyncGenerator<SDKUserMessage> {
    await held;
    yield* [];
  }
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      abortController.abort();
      reject(new ModelListError(`Claude did not list its models within ${Math.round(timeoutMs / 1000)} seconds`));
    }, timeoutMs);
  });
  const session = (options.query ?? (query as ListingQuery))({
    prompt: nothing(),
    options: {
      cwd: folder,
      tools: [],
      allowedTools: [],
      permissionMode: 'dontAsk',
      settingSources: [],
      strictMcpConfig: true,
      env: buildAgentEnvironment(options.env ?? process.env, credential),
      abortController,
    },
  });
  const messages: string[] = [];
  const reading = (async () => {
    for await (const message of session) {
      messages.push('subtype' in message ? `${message.type}/${String(message.subtype)}` : message.type);
    }
  })().catch(() => undefined);
  try {
    let listed: unknown;
    try {
      listed = await Promise.race([session.supportedModels(), timedOut]);
    } catch (error) {
      throw error instanceof ModelListError ? error : new ModelListError('Claude did not give its list of models');
    }
    return { models: modelEntries(listed), listed: Array.isArray(listed) ? listed.length : 0, messages: [...messages] };
  } finally {
    clearTimeout(timer);
    release();
    session.close();
    await reading;
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/** The factory's own way to ask Claude: through the agent SDK, or through `listing` where a test gives one. */
export const sdkModelSource =
  (listing: ListingOptions = {}): ModelSource =>
  async (credential) =>
    (await listSupportedModels(credential, listing)).models;
