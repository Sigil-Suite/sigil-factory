// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { SLACK_API_URL } from './slack-api.js';
import type { SocketLike } from './socket-client.js';

/**
 * A fake of the part of Slack the factory calls, as a `fetch` and a WebSocket, for tests. It
 * answers as Slack documents:
 *
 * - every answer that the Web API gives is HTTP 200 with JSON: `{ ok: true, … }`, or
 *   `{ ok: false, error }` for a refusal, such as `invalid_auth`, `channel_not_found`,
 *   `not_in_channel`, `no_text`, `message_not_found`, `cant_update_message`, `user_not_found`
 *   or `not_allowed_token_type`;
 * - a rate limit is HTTP 429 with a `Retry-After` header in seconds, and
 *   `{ ok: false, error: 'ratelimited' }`;
 * - `chat.postMessage` answers `{ ok, channel, ts, message }`, where `message` is the message
 *   as Slack stored it, with `thread_ts` only on a reply; given a user's ID as the channel, it
 *   posts in the app's direct message with them, whose ID (`D…`) it answers with;
 *   `chat.getPermalink` answers `{ ok, channel, permalink }` for a message it holds; `chat.update` answers
 *   `{ ok, channel, ts, text, message }` with the message as it now is;
 * - `users.info` answers `{ ok, user }`, the user with `profile.email` and
 *   `is_email_confirmed` as a token with `users:read.email` is given them, their own
 *   workspace as `team_id` (another organisation's for someone in a Slack Connect channel),
 *   `is_restricted` and `is_ultra_restricted` for a guest (both true for a single-channel
 *   guest), and `is_stranger: true` only for someone of another workspace in no channel the
 *   app shares with them; `users.lookupByEmail` answers `{ ok, user }` in the same shape for
 *   the user whose `profile.email` is the address, and `users_not_found` when nobody's is (the
 *   fake compares addresses without regard to case, which Slack does not document); `bots.info`
 *   answers `{ ok, bot: { id, app_id, user_id, … } }`. Both are read methods, which the
 *   factory sends as a form;
 * - `apps.connections.open` takes the app-level token only, and answers
 *   `{ ok, url: 'wss://…' }`; any other token is `not_allowed_token_type`;
 * - a press's `response_url` (`https://hooks.slack.com/actions/…`) answers 200 to a message it
 *   was given for, and 404 to an address it does not know;
 * - over Socket Mode (`FakeSocket`), Slack sends `hello` once a connection is ready, then
 *   envelopes, each to be acknowledged with `{ envelope_id }`, and `disconnect` before it
 *   closes a connection. A press is an `interactive` envelope whose payload is a
 *   `block_actions` payload (`pressEnvelope`).
 *
 * What Slack answers to a reply whose thread's first message was deleted is not documented.
 * This fake refuses it with `thread_not_found` (`goneThreadError`), which is the factory's
 * assumption: the live check `chat-slack-app-thread-gone` tests it against Slack.
 */
export interface FakeSlackMessage {
  channel: string;
  ts: string;
  /** The thread's first message, for a reply; null for a message in the channel. */
  threadTs: string | null;
  text: string;
  /** The message's blocks, as it was posted or last updated; null for a message of text alone. */
  blocks: unknown[] | null;
  replyBroadcast: boolean;
  deleted: boolean;
}

/** A Slack user as `users.info` gives it. */
export interface FakeSlackUser {
  id: string;
  name: string;
  real_name?: string;
  deleted?: boolean;
  is_bot?: boolean;
  is_email_confirmed?: boolean;
  /** The user's own workspace; the fake's workspace when left out. */
  team_id?: string;
  is_restricted?: boolean;
  is_ultra_restricted?: boolean;
  /** Given by Slack only when true. */
  is_stranger?: true;
  profile: { real_name?: string; display_name?: string; email?: string };
}

export const FAKE_BOT_TOKEN = 'xoxb-1111-2222-fake-bot-token';
export const FAKE_APP_TOKEN = 'xapp-1-A0FAKE-3333-fake-app-level-token';
export const FAKE_TEAM = 'T0FAKE';
export const FAKE_APP = 'A0FAKE';
/** Someone in the workspace, with a confirmed email. */
export const ANA: FakeSlackUser = { id: 'U0ANA', name: 'ana', real_name: 'Ana Lima', is_email_confirmed: true, profile: { real_name: 'Ana Lima', display_name: 'ana', email: 'Ana@Example.com' } };

export class FakeSlack {
  /** The channels the app may post in. */
  readonly channels = new Set<string>(['C0FACTORY01']);
  readonly messages: FakeSlackMessage[] = [];
  readonly users = new Map<string, FakeSlackUser>([
    [ANA.id, ANA],
    ['U0FAKE', { id: 'U0FAKE', name: 'sigil_factory', is_bot: true, profile: { real_name: 'Sigil Factory' } }],
  ]);
  /** Every call, with the token it was made with. */
  readonly calls: { method: string; token: string | null; body: Record<string, unknown> }[] = [];
  /** What was said to whoever pressed, through each response address, in order. */
  readonly private: { url: string; body: Record<string, unknown> }[] = [];
  /** The response addresses of the presses made, which are the ones answered. */
  readonly responseUrls = new Set<string>();
  token = FAKE_BOT_TOKEN;
  appToken = FAKE_APP_TOKEN;
  team = FAKE_TEAM;
  app = FAKE_APP;
  /** How many calls in a row to answer with 429 from now on. */
  rateLimited = 0;
  retryAfter: string | null = '1';
  /** An error to answer the next call with, once. */
  failNext: string | null = null;
  /** An HTTP status to answer the next call with, once, with a body that is not Slack's. */
  statusNext: number | null = null;
  goneThreadError = 'thread_not_found';
  /** How many connections `apps.connections.open` has given. */
  connectionsOpened = 0;
  private clock = 1_764_000_000;
  private presses = 0;

  /** The messages in a channel's thread, the first one with them, as Slack would list them. */
  thread(channel: string, ts: string): FakeSlackMessage[] {
    return this.messages.filter((message) => message.channel === channel && !message.deleted && (message.ts === ts || message.threadTs === ts));
  }

  /**
   * The envelope Slack sends over Socket Mode when `user` presses the button `actionId` of a
   * message: an `interactive` envelope with a `block_actions` payload, as Slack documents it.
   * `over` replaces any part of the payload.
   */
  pressEnvelope(message: FakeSlackMessage, actionId: string, user: Pick<FakeSlackUser, 'id' | 'name'> = ANA, over: Record<string, unknown> = {}): { envelope_id: string; type: 'interactive'; accepts_response_payload: false; retry_attempt: number; retry_reason: string; payload: Record<string, unknown> } {
    const elements = ((message.blocks ?? []) as { type?: string; elements?: { action_id?: string; value?: string; text?: unknown; type?: string }[] }[]).flatMap((block) => (block.type === 'actions' ? (block.elements ?? []) : []));
    const element = elements.find((each) => each.action_id === actionId);
    this.presses += 1;
    const responseUrl = `https://hooks.slack.com/actions/${this.team}/${this.presses}/fake-response-${this.presses}`;
    this.responseUrls.add(responseUrl);
    return {
      envelope_id: `envelope-${this.presses}`,
      type: 'interactive',
      accepts_response_payload: false,
      retry_attempt: 0,
      retry_reason: '',
      payload: {
        type: 'block_actions',
        user: { id: user.id, username: user.name, name: user.name, team_id: this.team },
        api_app_id: this.app,
        token: 'a-verification-token-the-factory-does-not-use',
        container: { type: 'message', message_ts: message.ts, channel_id: message.channel, is_ephemeral: false, ...(message.threadTs ? { thread_ts: message.threadTs } : {}) },
        trigger_id: `trigger-${this.presses}`,
        team: { id: this.team, domain: 'example' },
        enterprise: null,
        is_enterprise_install: false,
        channel: { id: message.channel, name: 'factory' },
        message: { type: 'message', subtype: 'bot_message', text: message.text, ts: message.ts, bot_id: 'B0FAKE', ...(message.blocks ? { blocks: message.blocks } : {}), ...(message.threadTs ? { thread_ts: message.threadTs } : {}) },
        state: { values: {} },
        response_url: responseUrl,
        actions: [{ action_id: actionId, block_id: 'factory-actions', text: element?.text ?? { type: 'plain_text', text: 'A button' }, value: element?.value, type: 'button', action_ts: `${this.clock}.000200` }],
        ...over,
      },
    };
  }

  readonly fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.startsWith('https://hooks.slack.com/actions/')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (!this.responseUrls.has(url)) {
        return new Response('expired_url', { status: 404 });
      }
      this.private.push({ url, body });
      return Response.json({ ok: true });
    }
    if (!url.startsWith(`${SLACK_API_URL}/`)) {
      throw new TypeError(`The fake Slack does not answer ${url}`);
    }
    const method = url.slice(SLACK_API_URL.length + 1);
    const headers = new Headers(init?.headers);
    const header = headers.get('authorization');
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
    const raw = init?.body ? String(init.body) : '';
    const body = (headers.get('content-type') ?? '').startsWith('application/x-www-form-urlencoded') ? Object.fromEntries(new URLSearchParams(raw)) : raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    this.calls.push({ method, token, body });

    if (this.rateLimited > 0) {
      this.rateLimited -= 1;
      return Response.json({ ok: false, error: 'ratelimited' }, { status: 429, headers: this.retryAfter === null ? {} : { 'retry-after': this.retryAfter } });
    }
    if (this.statusNext !== null) {
      const status = this.statusNext;
      this.statusNext = null;
      return new Response('<html>Service Unavailable</html>', { status });
    }
    if (!token) {
      return refuse('not_authed');
    }
    if (method === 'apps.connections.open') {
      if (token !== this.appToken) {
        return refuse(token === this.token ? 'not_allowed_token_type' : 'invalid_auth');
      }
    } else if (token !== this.token) {
      return refuse(token === this.appToken ? 'not_allowed_token_type' : 'invalid_auth');
    }
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      return refuse(error);
    }
    switch (method) {
      case 'auth.test':
        return Response.json({ ok: true, url: 'https://example.slack.com/', team: 'Example', user: 'sigil_factory', team_id: this.team, user_id: 'U0FAKE', bot_id: 'B0FAKE', is_enterprise_install: false });
      case 'bots.info':
        return body.bot === 'B0FAKE'
          ? Response.json({ ok: true, bot: { id: 'B0FAKE', deleted: false, name: 'Sigil Factory', updated: this.clock, app_id: this.app, user_id: 'U0FAKE', icons: {} } })
          : refuse('bot_not_found');
      case 'users.info': {
        const user = this.users.get(String(body.user ?? ''));
        return user ? Response.json({ ok: true, user: { team_id: this.team, deleted: false, is_bot: false, is_restricted: false, is_ultra_restricted: false, ...user } }) : refuse('user_not_found');
      }
      case 'users.lookupByEmail': {
        const wanted = String(body.email ?? '').toLowerCase();
        const user = [...this.users.values()].find((each) => each.profile.email?.toLowerCase() === wanted);
        return user && wanted ? Response.json({ ok: true, user: { team_id: this.team, deleted: false, is_bot: false, is_restricted: false, is_ultra_restricted: false, ...user } }) : refuse('users_not_found');
      }
      case 'apps.connections.open':
        this.connectionsOpened += 1;
        return Response.json({ ok: true, url: `wss://wss-primary.slack.com/link/?ticket=fake-ticket-${this.connectionsOpened}&app_id=${this.app}` });
      case 'chat.postMessage':
        return this.post(body);
      case 'chat.getPermalink': {
        const found = this.messages.find((message) => message.channel === body.channel && message.ts === body.message_ts && !message.deleted);
        return found ? Response.json({ ok: true, channel: found.channel, permalink: `https://example.slack.com/archives/${found.channel}/p${found.ts.replace('.', '')}` }) : refuse('message_not_found');
      }
      case 'chat.update':
        return this.update(body);
      case 'chat.delete': {
        const found = this.messages.find((message) => message.channel === body.channel && message.ts === body.ts && !message.deleted);
        if (!found) {
          return refuse('message_not_found');
        }
        found.deleted = true;
        return Response.json({ ok: true, channel: found.channel, ts: found.ts });
      }
      default:
        return refuse('unknown_method');
    }
  }) as typeof fetch;

  private post(body: Record<string, unknown>): Response {
    const to = this.users.get(String(body.channel ?? ''));
    // Given a user's ID, Slack posts in the app's direct message with them; to a bot, it refuses.
    const channel = to ? (to.is_bot ? '' : `D${to.id.slice(1)}`) : String(body.channel ?? '');
    if (to && channel) {
      this.channels.add(channel);
    }
    if (!this.channels.has(channel)) {
      return refuse('channel_not_found');
    }
    if (typeof body.text !== 'string' || body.text === '') {
      return refuse('no_text');
    }
    let threadTs: string | null = null;
    if (typeof body.thread_ts === 'string') {
      const parent = this.messages.find((message) => message.channel === channel && message.ts === body.thread_ts);
      if (!parent || parent.deleted) {
        return refuse(this.goneThreadError);
      }
      // A reply's own ts names its thread's first message, as Slack takes it.
      threadTs = parent.threadTs ?? parent.ts;
    }
    this.clock += 1;
    const ts = `${this.clock}.000100`;
    const blocks = Array.isArray(body.blocks) ? (body.blocks as unknown[]) : null;
    this.messages.push({ channel, ts, threadTs, text: body.text, blocks, replyBroadcast: body.reply_broadcast === true, deleted: false });
    return Response.json({
      ok: true,
      channel,
      ts,
      message: { type: 'message', subtype: 'bot_message', text: body.text, ts, bot_id: 'B0FAKE', ...(blocks ? { blocks } : {}), ...(threadTs ? { thread_ts: threadTs, parent_user_id: 'U0FAKE' } : {}) },
    });
  }

  private update(body: Record<string, unknown>): Response {
    if (!this.channels.has(String(body.channel ?? ''))) {
      return refuse('channel_not_found');
    }
    const found = this.messages.find((message) => message.channel === body.channel && message.ts === body.ts);
    if (!found || found.deleted) {
      return refuse('message_not_found');
    }
    if (typeof body.text !== 'string' && !Array.isArray(body.blocks)) {
      return refuse('no_text');
    }
    if (typeof body.text === 'string') {
      found.text = body.text;
    }
    if (Array.isArray(body.blocks)) {
      found.blocks = body.blocks as unknown[];
    }
    return Response.json({ ok: true, channel: found.channel, ts: found.ts, text: found.text, message: { type: 'message', text: found.text, ...(found.blocks ? { blocks: found.blocks } : {}), edited: { user: 'U0FAKE', ts: `${this.clock}.000300` } } });
  }
}

const refuse = (error: string) => Response.json({ ok: false, error });

type Listener = (event: { data?: unknown; code?: number; reason?: string }) => void;

/**
 * A fake of a Socket Mode WebSocket, as the client sees one: Slack's side is driven by the
 * test, frame by frame (`hello`, `send`, `disconnect`, `drop`), and what the client sent is in
 * `sent`.
 */
export class FakeSocket implements SocketLike {
  readonly sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  private readonly listeners = new Map<string, Listener[]>();

  constructor(readonly url: string) {}

  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    if (this.closed) {
      return;
    }
    this.closed = { code, reason };
    this.emit('close', { code: code ?? 1005, reason: reason ?? '' });
  }

  /** Sends a frame from Slack: text as it is, anything else as JSON. */
  frame(data: unknown): void {
    this.emit('message', { data: typeof data === 'string' ? data : JSON.stringify(data) });
  }

  /** Slack's hello, once the connection is ready. */
  hello(appId = FAKE_APP): void {
    this.frame({ type: 'hello', num_connections: 1, debug_info: { host: 'applink-fake', build_number: 1, approximate_connection_time: 18060 }, connection_info: { app_id: appId } });
  }

  /** Slack's notice that it closes the connection, and why. */
  disconnect(reason: 'refresh_requested' | 'warning' | 'link_disabled'): void {
    this.frame({ type: 'disconnect', reason, debug_info: { host: 'applink-fake' } });
  }

  /** The connection drops without a word from Slack. */
  drop(code = 1006): void {
    if (!this.closed) {
      this.closed = { code };
      this.emit('error', {});
      this.emit('close', { code, reason: '' });
    }
  }

  /** The envelope IDs the client acknowledged, in order. */
  get acks(): string[] {
    return this.sent.map((frame) => (JSON.parse(frame) as { envelope_id?: string }).envelope_id ?? '');
  }

  private emit(type: string, event: { data?: unknown; code?: number; reason?: string }): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

/** Timers a test moves by hand: `run` fires every timer due within `ms` from now, in order. */
export class FakeTimers {
  private time = 0;
  private next = 1;
  private readonly pending = new Map<number, { at: number; work: () => void }>();

  readonly timers = {
    setTimeout: (work: () => void, ms: number): unknown => {
      const id = this.next++;
      this.pending.set(id, { at: this.time + ms, work });
      return id;
    },
    clearTimeout: (handle: unknown): void => void this.pending.delete(handle as number),
  };

  get now(): number {
    return this.time;
  }

  /** The waits still set, from now. */
  get waits(): number[] {
    return [...this.pending.values()].map((entry) => entry.at - this.time).sort((a, b) => a - b);
  }

  run(ms: number): void {
    const until = this.time + ms;
    for (;;) {
      const due = [...this.pending.entries()].filter(([, entry]) => entry.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) {
        break;
      }
      this.pending.delete(due[0]);
      this.time = due[1].at;
      due[1].work();
    }
    this.time = until;
  }
}
