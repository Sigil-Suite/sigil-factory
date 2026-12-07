// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type { SlackConnectionView } from '@sigil-factory/shared';
import { CREDENTIAL_NAMES, type CredentialStore } from '../credentials/store.js';
import type { SlackStore } from '../db/slack.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import { SlackApi } from './slack-api.js';
import { nodeSocket, SocketModeClient, type SocketFactory, type Timers } from './socket-client.js';

/** How often the service looks again at whether the connection is wanted, for a change made with the admin command, which the service is not told of. */
export const RECHECK_MS = 60_000;

export interface SlackConnectionDependencies {
  /** Null while there is no master key: nothing is wanted then. */
  credentials: Pick<CredentialStore, 'get'> | null;
  slack: Pick<SlackStore, 'listChannels'>;
  /** Told each button press, once it has been acknowledged. */
  onInteractive: (payload: unknown) => void | Promise<void>;
  logger: Logger;
  fetch?: typeof fetch;
  socket?: SocketFactory;
  timers?: Timers;
  now?: () => number;
  random?: () => number;
}

/** What the connection needs that is missing, in words for the Health screen. */
export async function missingForConnection(deps: Pick<SlackConnectionDependencies, 'credentials' | 'slack'>): Promise<{ missing: string[]; appToken: string | null }> {
  if (!deps.credentials) {
    return { missing: ['the credential store (the server has no master key)'], appToken: null };
  }
  const appToken = await deps.credentials.get(CREDENTIAL_NAMES.slackAppToken).catch(() => null);
  const botToken = await deps.credentials.get(CREDENTIAL_NAMES.slackBotToken).catch(() => null);
  const channels = await deps.slack.listChannels();
  const missing = [...(appToken ? [] : ['the Slack app-level token']), ...(botToken ? [] : ['the Slack bot token']), ...(channels.length > 0 ? [] : ['a Slack app channel'])];
  return { missing, appToken };
}

/**
 * The service's Socket Mode connection, which button presses on the factory's Slack messages
 * arrive over. It is open only while both of the Slack app's tokens are stored and some level
 * posts to a Slack app channel: `refresh` opens or closes it to match, at once when the
 * dashboard changes a credential or a channel, and every minute for a change made with the
 * admin command. A new app-level token opens a new connection with it.
 */
export class SlackConnection {
  private client: SocketModeClient | null = null;
  /** A hash of the app-level token the open connection was made with. */
  private tokenKey: string | null = null;
  private missing: string[] = ['not looked at yet'];
  private timer: NodeJS.Timeout | null = null;
  private refreshing: Promise<void> | null = null;
  private stopped = false;

  constructor(private readonly deps: SlackConnectionDependencies) {}

  /** Looks now, then every minute, until `stop`. */
  start(): Promise<void> {
    this.timer = setInterval(() => void this.refresh(), RECHECK_MS);
    this.timer.unref();
    return this.refresh();
  }

  /** Opens or closes the connection to match what is stored. Two at once are one. */
  refresh(): Promise<void> {
    this.refreshing ??= this.look().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.close();
  }

  /** The app Slack's hello named on the open connection, for the check of a press. */
  get connectedApp(): string | null {
    return this.client?.state.appId ?? null;
  }

  /** Where the connection stands, for the Health screen. */
  status(): SlackConnectionView {
    if (!this.client) {
      return { state: 'not-set-up', missing: this.missing, since: null, lastError: null };
    }
    const { phase, since, lastError } = this.client.state;
    return { state: phase === 'stopped' ? 'not-set-up' : phase, missing: [], since, lastError };
  }

  private async look(): Promise<void> {
    if (this.stopped) {
      return;
    }
    let found;
    try {
      found = await missingForConnection(this.deps);
    } catch (error) {
      this.deps.logger.warn({ reason: messageOf(error) }, 'could not read whether the Slack connection is wanted');
      return;
    }
    if (found.missing.length > 0 || !found.appToken) {
      if (this.client) {
        this.deps.logger.info({ missing: found.missing }, 'closing the connection to Slack for button presses');
      }
      this.missing = found.missing;
      this.close();
      return;
    }
    const key = createHash('sha256').update(found.appToken).digest('hex');
    if (this.client && this.tokenKey === key) {
      return;
    }
    this.close();
    const token = found.appToken;
    this.tokenKey = key;
    this.client = new SocketModeClient({
      open: () => new SlackApi({ token, fetch: this.deps.fetch }).openConnection(),
      socket: this.deps.socket ?? nodeSocket,
      onInteractive: this.deps.onInteractive,
      logger: this.deps.logger,
      timers: this.deps.timers,
      now: this.deps.now,
      random: this.deps.random,
    });
    this.client.start();
  }

  private close(): void {
    this.client?.stop();
    this.client = null;
    this.tokenKey = null;
  }
}
