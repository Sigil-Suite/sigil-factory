// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { responseUrlProblem, type SlackBlock } from './buttons.js';
import { retryWait } from './messages.js';

/** Where Slack's Web API is. A method is posted to `<base>/<method>`. */
export const SLACK_API_URL = 'https://slack.com/api';
const TIMEOUT_MS = 10_000;

/**
 * Slack refused a call. `code` is Slack's own error (`channel_not_found`, `not_in_channel`,
 * `invalid_auth`, `ratelimited`, …), or `http-<status>` when the answer was not one of
 * Slack's. The message names the method and the error, never the token.
 */
export class SlackApiError extends Error {
  constructor(
    readonly method: string,
    readonly code: string,
    /** For `ratelimited`: how many seconds Slack asked to wait, when it said. */
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(`Slack answered ${method} with ${code}${retryAfterSeconds !== null ? `; it asks to wait ${retryAfterSeconds} s` : ''}`);
    this.name = 'SlackApiError';
  }
}

/** A message Slack has posted. `threadTs` is the thread it is in, as Slack says: absent for a message that starts one or is in none. */
export interface PostedMessage {
  channel: string;
  ts: string;
  threadTs: string | null;
}

export interface PostMessage {
  channel: string;
  text: string;
  /** Block Kit blocks: the message as it is shown, with its buttons. `text` is then what a notification shows. */
  blocks?: readonly SlackBlock[];
  unfurl_links?: boolean;
  unfurl_media?: boolean;
  /** The `ts` of the thread's first message, to post the message as a reply in it. */
  threadTs?: string;
  /** With `threadTs`: show the reply in the channel too. */
  replyBroadcast?: boolean;
}

/** Who a Slack user is, as `users.info` answers with the scopes `users:read` and `users:read.email`. */
export interface SlackUser {
  id: string;
  /** Their name as Slack shows it: the real name, else the display name, else the user name. */
  name: string;
  /** Their email address; null when Slack gave none, as for a bot. */
  email: string | null;
  /** Whether Slack says the address is confirmed; null when it did not say. */
  emailConfirmed: boolean | null;
  isBot: boolean;
  deleted: boolean;
  /** The workspace the user belongs to (`team_id`), which is another organisation's for someone in a Slack Connect channel; null when Slack did not say. */
  teamId: string | null;
  /** Whether they are a guest (`is_restricted`, and `is_ultra_restricted` for a single-channel guest); null when Slack did not say. */
  restricted: boolean | null;
  ultraRestricted: boolean | null;
  /** Whether Slack calls them a stranger (`is_stranger`, given only when true): someone of another workspace in no shared channel the app can see. */
  stranger: boolean;
}

/** A user as `users.info` answers it, read into what the factory uses. */
export function readSlackUser(user: Record<string, unknown> & { id: string }): SlackUser {
  const profile = (user.profile ?? {}) as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
  const flag = (value: unknown) => (typeof value === 'boolean' ? value : null);
  return {
    id: user.id,
    name: text(user.real_name) ?? text(profile.real_name) ?? text(profile.display_name) ?? text(user.name) ?? user.id,
    email: text(profile.email),
    emailConfirmed: flag(user.is_email_confirmed),
    isBot: user.is_bot === true,
    deleted: user.deleted === true,
    teamId: text(user.team_id),
    restricted: flag(user.is_restricted),
    ultraRestricted: flag(user.is_ultra_restricted),
    stranger: user.is_stranger === true,
  };
}

/**
 * The few Web API methods the factory calls, with one of the Slack app's tokens, over
 * `fetch`: nothing else is done here. Slack answers an error with HTTP 200 and `ok: false`,
 * which is thrown as a `SlackApiError`; a rate limit is HTTP 429 with `Retry-After`, after
 * which a call is made once more when the wait is short (`retryWait`). A method that changes
 * something is sent as JSON; one that reads is sent as a form, which every method takes.
 */
export class SlackApi {
  constructor(
    private readonly deps: {
      token: string;
      fetch?: typeof fetch;
      /** Waits; replaceable for tests. */
      sleep?: (ms: number) => Promise<void>;
    },
  ) {}

  /** Posts a message, or a reply in a thread. */
  async postMessage(message: PostMessage): Promise<PostedMessage> {
    const { threadTs, replyBroadcast, ...rest } = message;
    const answer = await this.call<{ channel?: unknown; ts?: unknown; message?: { thread_ts?: unknown } }>('chat.postMessage', {
      ...rest,
      ...(threadTs ? { thread_ts: threadTs, reply_broadcast: replyBroadcast === true } : {}),
    });
    if (typeof answer.ts !== 'string' || typeof answer.channel !== 'string') {
      throw new SlackApiError('chat.postMessage', 'an answer without the message');
    }
    const thread = answer.message?.thread_ts;
    return { channel: answer.channel, ts: answer.ts, threadTs: typeof thread === 'string' ? thread : null };
  }

  /** Replaces a message the app posted: its text and its blocks. Returns the blocks Slack now holds. */
  async updateMessage(update: { channel: string; ts: string; text: string; blocks: readonly SlackBlock[] }): Promise<unknown[]> {
    const answer = await this.call<{ message?: { blocks?: unknown } }>('chat.update', update);
    return Array.isArray(answer.message?.blocks) ? answer.message.blocks : [];
  }

  /** The address of a message, to link to it (`chat.getPermalink`, which needs no scope of its own). */
  async permalink(channel: string, ts: string): Promise<string> {
    const answer = await this.call<{ permalink?: unknown }>('chat.getPermalink', { channel, message_ts: ts }, 'form');
    if (typeof answer.permalink !== 'string' || !answer.permalink.startsWith('https://')) {
      throw new SlackApiError('chat.getPermalink', 'an answer without the link');
    }
    return answer.permalink;
  }

  /** Who the token belongs to: the workspace, its ID, and the app's bot user. */
  async authTest(): Promise<{ team: string; teamId: string; user: string; userId: string; botId: string | null }> {
    const answer = await this.call<{ team?: unknown; team_id?: unknown; user?: unknown; user_id?: unknown; bot_id?: unknown }>('auth.test', {});
    return {
      team: String(answer.team ?? ''),
      teamId: String(answer.team_id ?? ''),
      user: String(answer.user ?? ''),
      userId: String(answer.user_id ?? ''),
      botId: typeof answer.bot_id === 'string' ? answer.bot_id : null,
    };
  }

  /** The app a bot belongs to (`bots.info`, scope `users:read`): its ID, which every button press names. */
  async botApp(botId: string): Promise<string> {
    const answer = await this.call<{ bot?: { app_id?: unknown } }>('bots.info', { bot: botId }, 'form');
    if (typeof answer.bot?.app_id !== 'string' || answer.bot.app_id === '') {
      throw new SlackApiError('bots.info', 'an answer without the app');
    }
    return answer.bot.app_id;
  }

  /** A Slack user (`users.info`), with their email when the token has `users:read.email`. */
  async userInfo(userId: string): Promise<SlackUser> {
    return readSlackUser(await this.userAnswer(userId));
  }

  /**
   * The Slack user with this email address (`users.lookupByEmail`, which needs
   * `users:read.email`), or null when Slack knows nobody by it (`users_not_found`).
   */
  async userByEmail(email: string): Promise<SlackUser | null> {
    try {
      const answer = await this.call<{ user?: Record<string, unknown> }>('users.lookupByEmail', { email }, 'form');
      const user = answer.user;
      if (!user || typeof user.id !== 'string') {
        throw new SlackApiError('users.lookupByEmail', 'an answer without the user');
      }
      return readSlackUser(user as Record<string, unknown> & { id: string });
    } catch (error) {
      if (error instanceof SlackApiError && error.code === 'users_not_found') {
        return null;
      }
      throw error;
    }
  }

  /** The user object `users.info` answers, as Slack gave it: what the live check asserts the fields of. */
  async userAnswer(userId: string): Promise<Record<string, unknown> & { id: string }> {
    const answer = await this.call<{ user?: Record<string, unknown> }>('users.info', { user: userId }, 'form');
    const user = answer.user;
    if (!user || typeof user.id !== 'string') {
      throw new SlackApiError('users.info', 'an answer without the user');
    }
    return user as Record<string, unknown> & { id: string };
  }

  /**
   * Opens a Socket Mode connection (`apps.connections.open`), which needs the app-level token:
   * the `wss://` address to connect to, good for one connection, shortly.
   */
  async openConnection(): Promise<string> {
    const answer = await this.call<{ url?: unknown }>('apps.connections.open', {}, 'form');
    if (typeof answer.url !== 'string') {
      throw new SlackApiError('apps.connections.open', 'an answer without the address');
    }
    return answer.url;
  }

  /** Deletes a message the app posted. Used by the live checks to clean up after themselves. */
  async deleteMessage(channel: string, ts: string): Promise<void> {
    await this.call('chat.delete', { channel, ts });
  }

  private async call<T>(method: string, body: Record<string, unknown>, as: 'json' | 'form' = 'json'): Promise<T> {
    const fetcher = this.deps.fetch ?? fetch;
    const encoded =
      as === 'json'
        ? { type: 'application/json; charset=utf-8', body: JSON.stringify(body) }
        : { type: 'application/x-www-form-urlencoded', body: new URLSearchParams(Object.entries(body).map(([key, value]) => [key, String(value)])).toString() };
    for (let attempt = 0; ; attempt += 1) {
      const response = await fetcher(`${SLACK_API_URL}/${method}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.deps.token}`, 'content-type': encoded.type },
        body: encoded.body,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 429) {
        const retryAfter = response.headers.get('retry-after');
        const wait = retryWait(retryAfter, attempt);
        if (wait !== null) {
          await (this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))))(wait);
          continue;
        }
        const seconds = Number(retryAfter);
        throw new SlackApiError(method, 'ratelimited', retryAfter !== null && Number.isFinite(seconds) ? seconds : null);
      }
      const answer = response.ok ? ((await response.json().catch(() => null)) as ({ ok?: unknown; error?: unknown } & T) | null) : null;
      if (!answer) {
        throw new SlackApiError(method, `http-${response.status}`);
      }
      if (answer.ok !== true) {
        throw new SlackApiError(method, typeof answer.error === 'string' ? answer.error : 'an error it did not name');
      }
      return answer;
    }
  }
}

/**
 * Answers a button press to the person who pressed it alone, through the press's
 * `response_url`: an ephemeral message, which leaves the message pressed as it is. It needs
 * no token, and works in a channel the app was never added to. Only an address on
 * `hooks.slack.com` is posted to. Slack answers `ok` as text, or an error as text or JSON with
 * a status that is not 200; that is thrown, without the address, which is a secret for a while.
 */
export async function answerPrivately(responseUrl: string, text: string, fetcher: typeof fetch = fetch): Promise<void> {
  const problem = responseUrlProblem(responseUrl);
  if (problem) {
    throw new Error(problem);
  }
  const response = await fetcher(responseUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ response_type: 'ephemeral', replace_original: false, text }),
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Slack answered the press's response address with ${response.status}`);
  }
}
