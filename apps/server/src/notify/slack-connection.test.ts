// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { CREDENTIAL_NAMES } from '@sigil-factory/shared';
import { describe, expect, it, vi } from 'vitest';
import type { SlackChannelLevel } from '../db/slack.js';
import { createLogger } from '../logger.js';
import { missingForConnection, SlackConnection } from './slack-connection.js';
import { FAKE_APP_TOKEN, FAKE_BOT_TOKEN, FakeSlack, FakeSocket, FakeTimers } from './testing.js';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const CHANNEL: SlackChannelLevel = { project: null, repo: null, channelId: 'C0FACTORY01', updatedAt: 0 };

/** A connection over credentials and channels the test changes, with Slack and its sockets faked. */
function setUp(stored: Record<string, string> = { [CREDENTIAL_NAMES.slackAppToken]: FAKE_APP_TOKEN, [CREDENTIAL_NAMES.slackBotToken]: FAKE_BOT_TOKEN }, channels: SlackChannelLevel[] = [CHANNEL]) {
  const slack = new FakeSlack();
  const sockets: FakeSocket[] = [];
  const timers = new FakeTimers();
  const presses: unknown[] = [];
  const lines: { msg: string; missing?: string[]; reason?: string }[] = [];
  const credentials = { get: async (name: string) => stored[name] ?? null };
  const store = { listChannels: async () => channels };
  const connection = new SlackConnection({
    credentials,
    slack: store,
    onInteractive: (payload) => void presses.push(payload),
    logger: createLogger('info', { write: (line: string) => void lines.push(JSON.parse(line)) }),
    fetch: slack.fetch,
    socket: (url) => {
      sockets.push(new FakeSocket(url));
      return sockets.at(-1)!;
    },
    timers: timers.timers,
    now: () => timers.now,
    random: () => 0,
  });
  return { slack, sockets, timers, presses, lines, stored, channels, connection, store };
}

describe("the service's connection to Slack for button presses", () => {
  it('is not set up until it is looked at, and names what is missing', async () => {
    const { connection, stored, channels } = setUp({}, []);
    expect(connection.status()).toEqual({ state: 'not-set-up', missing: ['not looked at yet'], since: null, lastError: null });
    await connection.refresh();
    expect(connection.status()).toEqual({ state: 'not-set-up', missing: ['the Slack app-level token', 'the Slack bot token', 'a Slack app channel'], since: null, lastError: null });
    stored[CREDENTIAL_NAMES.slackAppToken] = FAKE_APP_TOKEN;
    channels.push(CHANNEL);
    await connection.refresh();
    expect(connection.status().missing).toEqual(['the Slack bot token']);
  });

  it('opens with the app-level token once both tokens and a channel are stored, and hands each press on', async () => {
    const { connection, slack, sockets, presses, timers } = setUp();
    await connection.refresh();
    await settle();
    expect(slack.calls.map((call) => [call.method, call.token])).toEqual([['apps.connections.open', FAKE_APP_TOKEN]]);
    expect(connection.status()).toEqual({ state: 'connecting', missing: [], since: 0, lastError: null });

    timers.run(1000);
    sockets[0]!.hello('A0FAKE');
    expect(connection.status()).toEqual({ state: 'connected', missing: [], since: 1000, lastError: null });
    expect(connection.connectedApp).toBe('A0FAKE');
    sockets[0]!.frame({ envelope_id: 'e1', type: 'interactive', payload: { type: 'block_actions' } });
    await settle();
    expect(presses).toEqual([{ type: 'block_actions' }]);

    // Looked at again with nothing changed, it is left as it is.
    await connection.refresh();
    expect(sockets).toHaveLength(1);
  });

  it('says it is reconnecting, and why, when the connection drops', async () => {
    const { connection, sockets, timers } = setUp();
    await connection.refresh();
    await settle();
    sockets[0]!.hello();
    timers.run(5000);
    sockets[0]!.drop(1006);
    expect(connection.status()).toEqual({ state: 'reconnecting', missing: [], since: 5000, lastError: 'the connection closed (1006)' });
  });

  it('closes when a token or the last channel goes, and opens a new one with a new token', async () => {
    const { connection, sockets, stored, channels, lines, slack } = setUp();
    await connection.refresh();
    await settle();
    sockets[0]!.hello();

    slack.appToken = 'xapp-1-A0FAKE-4444-another-token';
    stored[CREDENTIAL_NAMES.slackAppToken] = slack.appToken;
    await connection.refresh();
    await settle();
    expect(sockets[0]!.closed).toEqual({ code: 1000, reason: 'the factory is stopping' });
    expect(sockets).toHaveLength(2);

    channels.splice(0);
    await connection.refresh();
    expect(sockets[1]!.closed).not.toBeNull();
    expect(connection.status()).toEqual({ state: 'not-set-up', missing: ['a Slack app channel'], since: null, lastError: null });
    expect(connection.connectedApp).toBeNull();
    expect(lines).toContainEqual(expect.objectContaining({ msg: 'closing the connection to Slack for button presses', missing: ['a Slack app channel'] }));
  });

  it('looks once for two refreshes at once', async () => {
    const { connection, sockets } = setUp();
    await Promise.all([connection.refresh(), connection.refresh()]);
    await settle();
    expect(sockets).toHaveLength(1);
  });

  it('starts by looking, looks no more once stopped, and closes the connection', async () => {
    const { connection, sockets } = setUp();
    await connection.start();
    await settle();
    expect(sockets).toHaveLength(1);
    connection.stop();
    expect(sockets[0]!.closed).not.toBeNull();
    await connection.refresh();
    expect(sockets).toHaveLength(1);
    expect(connection.status().state).toBe('not-set-up');
    // Stopping twice is stopping.
    connection.stop();
  });

  it('looks again every minute once started, for a change made with the admin command, and stops looking when stopped', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const { connection, sockets, channels } = setUp(undefined, []);
      await connection.start();
      channels.push(CHANNEL);
      await vi.advanceTimersByTimeAsync(59_999);
      await settle();
      expect(sockets).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      await settle();
      expect(sockets).toHaveLength(1);

      connection.stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('logs a failure to read what is stored, and leaves the connection as it was', async () => {
    const { connection, lines, store } = setUp();
    store.listChannels = async () => {
      throw new Error('the database is busy');
    };
    await connection.refresh();
    expect(lines).toContainEqual(expect.objectContaining({ msg: 'could not read whether the Slack connection is wanted', reason: 'the database is busy' }));
    expect(connection.status().missing).toEqual(['not looked at yet']);
  });
});

describe('what the connection needs', () => {
  it('is the credential store first, and a token that cannot be read counts as missing', async () => {
    expect(await missingForConnection({ credentials: null, slack: { listChannels: async () => [] } })).toEqual({ missing: ['the credential store (the server has no master key)'], appToken: null });
    const unreadable = {
      get: async (name: string) => {
        if (name === CREDENTIAL_NAMES.slackAppToken) {
          throw new Error('stored with another key');
        }
        return FAKE_BOT_TOKEN;
      },
    };
    expect(await missingForConnection({ credentials: unreadable, slack: { listChannels: async () => [CHANNEL] } })).toEqual({ missing: ['the Slack app-level token'], appToken: null });
  });
});
