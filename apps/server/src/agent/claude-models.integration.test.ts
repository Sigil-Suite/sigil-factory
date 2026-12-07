// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ClaudeModelEntry } from '@sigil-factory/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import type { DbHandle } from '../db/client.js';
import { OperationalState } from '../db/operational-state.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { ClaudeModels, MODEL_LIST_KEY, MODEL_REFRESH_KEY, NO_SOURCE, scheduleModelRefresh } from './claude-models.js';
import type { ClaudeCredential } from './environment.js';
import { REFRESH_INTERVAL_MS } from './model-list.js';
import { ModelListError, type ModelSource } from './model-source.js';
import { DEFAULT_MODEL, PROBE_MODEL } from './models.js';
import { BUILT_IN_LIST, LIVE_LIST, scriptedProbe } from './testing.js';

const TOKEN = 'sk-ant-oat-0123456789abcdef-SUB1';
const API_KEY = 'sk-ant-test-0123456789abcdef-KEY1';
const START = Date.UTC(2026, 10, 27, 12, 0);

describe('the list of Claude models', () => {
  let handle: DbHandle;
  let store: CredentialStore;
  let now: number;
  /** What the fake Claude lists, by the credential it is asked with. */
  let listFor: (credential: ClaudeCredential) => ClaudeModelEntry[] | Error;
  let asked: ClaudeCredential[];
  let probe: ReturnType<typeof scriptedProbe>;
  let probeAnswer: (model: string | undefined) => string;

  const source: ModelSource = async (credential) => {
    asked.push(credential);
    const listed = listFor(credential);
    if (listed instanceof Error) {
      throw listed;
    }
    return listed;
  };
  const models = (over: { source?: ModelSource | null; credentials?: CredentialStore | null } = {}) =>
    new ClaudeModels({ db: handle.db, credentials: over.credentials === undefined ? store : over.credentials, source: over.source === null ? undefined : (over.source ?? source), query: probe.query, env: {}, now: () => now });

  beforeEach(async () => {
    handle = await openTestDatabase();
    store = new CredentialStore(handle.db, generateKey());
    now = START;
    asked = [];
    listFor = () => LIVE_LIST;
    probeAnswer = () => 'ok';
    probe = scriptedProbe((model) => probeAnswer(model));
  });

  afterEach(() => handle.close());

  it('is fetched when the service starts, after the credential passes its test, and kept with when and with what', async () => {
    await store.set('claude-subscription-token', TOKEN);
    const list = models();
    const tasks: (() => void)[] = [];
    const schedule = scheduleModelRefresh(list, { warn: () => undefined }, { later: (task) => (tasks.push(task), () => undefined), every: () => () => undefined });

    tasks.forEach((task) => task());
    await list.idle();

    expect(probe.calls.map((call) => call.model)).toEqual([PROBE_MODEL]);
    expect(probe.calls[0]!.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
    expect(asked).toEqual([{ kind: 'subscription-token', value: TOKEN }]);
    expect(await list.stored()).toEqual({ fetchedAt: START, credentialKind: 'subscription-token', models: LIVE_LIST });
    expect(await list.lastRefresh()).toEqual({ at: START, outcome: 'fetched', message: 'Claude listed 13 models for the Claude subscription token.', credentialKind: 'subscription-token' });
    // Kept with the factory's own running, as the retention policy's last run is, and never with a credential.
    const kept = [await new OperationalState(handle.db).get(MODEL_LIST_KEY), await new OperationalState(handle.db).get(MODEL_REFRESH_KEY)].join('\n');
    expect(kept).not.toContain(TOKEN);
    schedule.stop();
  });

  it('is fetched again once a day, by a timer of its own', async () => {
    await store.set('claude-api-key', API_KEY);
    const list = models();
    const daily: { task: () => void; ms: number }[] = [];
    const cancelled: string[] = [];
    const schedule = scheduleModelRefresh(list, { warn: () => undefined }, { later: () => () => cancelled.push('first'), every: (task, ms) => (daily.push({ task, ms }), () => cancelled.push('daily')) });

    expect(daily.map((entry) => entry.ms)).toEqual([24 * 60 * 60_000]);
    daily[0]!.task();
    await list.idle();
    expect((await list.stored())?.credentialKind).toBe('api-key');

    schedule.stop();
    expect(cancelled).toEqual(['first', 'daily']);
  });

  it('tests the credential on the cheapest model on the stored list, and on the default once if Claude has no such model', async () => {
    await store.set('claude-subscription-token', TOKEN);
    const list = models();
    await list.refresh('start-up');
    probe.calls.length = 0;

    now += REFRESH_INTERVAL_MS;
    probeAnswer = (model) => (model === 'claude-haiku-5-5' ? 'model_not_found' : 'ok');
    const result = await list.refresh('daily');

    expect(probe.calls.map((call) => call.model)).toEqual(['claude-haiku-5-5', DEFAULT_MODEL]);
    expect(result).toMatchObject({ ran: true, record: { outcome: 'fetched' } });

    now += REFRESH_INTERVAL_MS;
    probe.calls.length = 0;
    probeAnswer = () => 'model_not_found';
    expect(await list.refresh('daily')).toMatchObject({ ran: true, record: { outcome: 'refused', message: expect.stringContaining(`Claude has no model ${DEFAULT_MODEL} for the subscription token`) } });
    expect(probe.calls.map((call) => call.model)).toEqual(['claude-haiku-5-5', DEFAULT_MODEL]);
  });

  it('keeps the stored list as it is when the credential does not pass its test, never asking for a list with it, and records why', async () => {
    await store.set('claude-subscription-token', TOKEN);
    const list = models();
    await list.refresh('start-up');
    const before = await list.stored();

    // The credential is replaced by one Claude refuses; Claude would still list its own built-in models for it.
    await store.set('claude-subscription-token', 'sk-ant-oat-not-a-real-token-0000');
    listFor = () => BUILT_IN_LIST;
    probeAnswer = () => 'authentication_failed';
    asked.length = 0;
    now += 60_000;
    const result = await list.refresh('credential');

    expect(result).toMatchObject({ ran: true, record: { outcome: 'refused', at: START + 60_000, credentialKind: 'subscription-token' } });
    expect((await list.lastRefresh())?.message).toBe(
      'The Claude subscription token did not pass its test, so the list of models was kept as it was. Claude refused the subscription token. It may have expired or been revoked; create a new one and replace it.',
    );
    expect(asked).toEqual([]);
    expect(await list.stored()).toEqual(before);
  });

  it('keeps the stored list when the list cannot be read, or is empty, and says so in its own words', async () => {
    await store.set('claude-api-key', API_KEY);
    const list = models();

    listFor = () => new ModelListError('Claude did not list its models within 30 seconds');
    expect(await list.refresh('start-up')).toMatchObject({ ran: true, record: { outcome: 'failed', message: 'The Claude API key passed its test, but claude did not list its models within 30 seconds, so the list of models was kept as it was.' } });

    now += REFRESH_INTERVAL_MS;
    listFor = () => new Error(`spawn failed with ANTHROPIC_API_KEY=${API_KEY}`);
    const failed = await list.refresh('daily');
    expect(failed).toMatchObject({ ran: true, record: { outcome: 'failed', message: 'The Claude API key passed its test, but its list of models could not be read, so the list of models was kept as it was.' } });
    expect(JSON.stringify(failed)).not.toContain(API_KEY);

    now += REFRESH_INTERVAL_MS;
    listFor = () => [];
    expect(await list.refresh('daily')).toMatchObject({ ran: true, record: { outcome: 'failed', message: expect.stringContaining('but Claude listed no models') } });
    expect(await list.stored()).toBeNull();
  });

  it('asks nothing while no Claude credential can be read, and does not count that against the 10 minutes', async () => {
    const list = models();
    expect(await list.refresh('start-up')).toMatchObject({ ran: true, record: { outcome: 'no-credential', credentialKind: null, message: 'No Claude credential has been stored yet, so the list of models was not fetched.' } });

    await new SettingsRepository(handle.db).setClaudeChoice('api-key');
    await store.set('claude-subscription-token', TOKEN);
    expect((await list.refresh('asked')) as { record: { message: string } }).toMatchObject({ record: { outcome: 'no-credential', message: 'Jobs are set to use the Claude API key, but no API key is stored, so the list of models was not fetched.' } });

    expect(await models({ credentials: null }).refresh('asked')).toMatchObject({ record: { outcome: 'no-credential', message: 'The credential store is locked: the server has no master key, so the list of models was not fetched.' } });
    // A value sealed with another master key cannot be read.
    await new CredentialStore(handle.db, generateKey()).set('claude-api-key', API_KEY);
    expect(await list.refresh('asked')).toMatchObject({ record: { outcome: 'no-credential', message: expect.stringContaining('stored with a different master key') } });
    expect(probe.calls).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('is refreshed at most once every 10 minutes, except when the Claude credential changes', async () => {
    await store.set('claude-api-key', API_KEY);
    const list = models();
    await list.refresh('start-up');

    now += REFRESH_INTERVAL_MS - 60_000;
    const tooSoon = await list.refresh('asked');
    expect(tooSoon).toEqual({ ran: false, why: expect.stringContaining('Try again in a minute.') });
    expect(await list.refresh('daily')).toMatchObject({ ran: false });
    expect(asked).toHaveLength(1);

    // A credential change refreshes at once, and starts the 10 minutes again.
    expect(await list.refresh('credential')).toMatchObject({ ran: true, record: { outcome: 'fetched' } });
    expect(asked).toHaveLength(2);
    now += REFRESH_INTERVAL_MS - 1;
    expect(await list.refresh('asked')).toMatchObject({ ran: false });

    now += 1;
    expect(await list.refresh('asked')).toMatchObject({ ran: true });
    expect(asked).toHaveLength(3);
  });

  it('runs one refresh at a time, and another after a credential change made during one', async () => {
    await store.set('claude-api-key', API_KEY);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached: () => void = () => undefined;
    const asking = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const list = models({ source: async (credential) => (asked.push(credential), reached(), await held, LIVE_LIST) });

    const first = list.refresh('start-up');
    const same = list.refresh('asked');
    // The first run is asking Claude with the key it read when the key is replaced.
    await asking;
    await store.set('claude-api-key', 'sk-ant-test-0123456789abcdef-KEY2');
    const after = list.refresh('credential');
    release();
    await list.idle();

    expect(await same).toBe(await first);
    expect(await after).toMatchObject({ ran: true, record: { outcome: 'fetched' } });
    expect(asked.map((credential) => credential.value)).toEqual([API_KEY, 'sk-ant-test-0123456789abcdef-KEY2']);
  });

  it('is never refreshed where the service was given no way to ask Claude', async () => {
    await store.set('claude-api-key', API_KEY);
    const list = models({ source: null });

    expect(await list.refresh('credential')).toEqual({ ran: false, why: NO_SOURCE });
    expect(await list.lastRefresh()).toBeNull();
    expect(probe.calls).toEqual([]);
  });

  it('logs a refresh that throws from the schedule, and does not throw', async () => {
    const warned: string[] = [];
    const tasks: (() => void)[] = [];
    scheduleModelRefresh({ refresh: () => Promise.reject(new Error('the database is gone')) }, { warn: (_detail: unknown, message: string) => void warned.push(message) } as never, { later: (task) => (tasks.push(task), () => undefined), every: () => () => undefined });

    tasks.forEach((task) => task());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warned).toEqual(['could not refresh the list of Claude models']);
  });
});
