// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from 'vitest';
import { answerPrivately, SlackApi, SlackApiError } from './slack-api.js';
import { ANA, FAKE_APP, FAKE_APP_TOKEN, FAKE_BOT_TOKEN, FAKE_TEAM, FakeSlack } from './testing.js';

const CHANNEL = 'C0FACTORY01';

describe("the Slack Web API client, against a fake that answers as Slack's documentation says", () => {
  let slack: FakeSlack;
  let waits: number[];
  let api: SlackApi;

  beforeEach(() => {
    slack = new FakeSlack();
    waits = [];
    api = new SlackApi({ token: FAKE_BOT_TOKEN, fetch: slack.fetch, sleep: async (ms) => void waits.push(ms) });
  });

  it('posts a message with the bot token in the header, and a reply in its thread', async () => {
    const first = await api.postMessage({ channel: CHANNEL, text: 'Plan finished', unfurl_links: false });
    expect(first).toEqual({ channel: CHANNEL, ts: expect.stringMatching(/^\d+\.\d+$/), threadTs: null });
    const reply = await api.postMessage({ channel: CHANNEL, text: 'Implement failed', threadTs: first.ts, replyBroadcast: true });

    expect(reply.threadTs).toBe(first.ts);
    expect(slack.thread(CHANNEL, first.ts).map((message) => [message.text, message.replyBroadcast])).toEqual([
      ['Plan finished', false],
      ['Implement failed', true],
    ]);
    expect(slack.calls.map((call) => [call.method, call.token])).toEqual([
      ['chat.postMessage', FAKE_BOT_TOKEN],
      ['chat.postMessage', FAKE_BOT_TOKEN],
    ]);
    // Slack's own names for the thread, and nothing about one for a message in the channel.
    expect(slack.calls[0]!.body).toEqual({ channel: CHANNEL, text: 'Plan finished', unfurl_links: false });
    expect(slack.calls[1]!.body).toEqual({ channel: CHANNEL, text: 'Implement failed', thread_ts: first.ts, reply_broadcast: true });
    await api.postMessage({ channel: CHANNEL, text: 'Cancelled', threadTs: first.ts });
    expect(slack.calls[2]!.body).toMatchObject({ thread_ts: first.ts, reply_broadcast: false });
  });

  it("throws Slack's own error, which names the method and never the token", async () => {
    const refused = await api.postMessage({ channel: 'C0ELSEWHERE', text: 'x' }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(SlackApiError);
    expect(refused).toMatchObject({ method: 'chat.postMessage', code: 'channel_not_found', message: 'Slack answered chat.postMessage with channel_not_found' });

    const wrong = new SlackApi({ token: 'xoxb-not-the-token', fetch: slack.fetch });
    const error = (await wrong.authTest().catch((caught: unknown) => caught)) as SlackApiError;
    expect(error.code).toBe('invalid_auth');
    expect(error.message).not.toContain('xoxb');
    await expect(new SlackApi({ token: '', fetch: slack.fetch }).authTest()).rejects.toMatchObject({ code: 'not_authed' });
    await expect(api.postMessage({ channel: CHANNEL, text: 'x', threadTs: '1.000001' })).rejects.toMatchObject({ code: 'thread_not_found' });
    slack.failNext = 'is_archived';
    await expect(api.postMessage({ channel: CHANNEL, text: 'x' })).rejects.toMatchObject({ code: 'is_archived' });
  });

  it('says so when the answer is not one of Slack\'s', async () => {
    slack.statusNext = 503;
    await expect(api.postMessage({ channel: CHANNEL, text: 'x' })).rejects.toMatchObject({ code: 'http-503' });
    const unnamed = new SlackApi({ token: FAKE_BOT_TOKEN, fetch: (async () => Response.json({ ok: false })) as typeof fetch });
    await expect(unnamed.authTest()).rejects.toMatchObject({ code: 'an error it did not name' });
    const notJson = new SlackApi({ token: FAKE_BOT_TOKEN, fetch: (async () => new Response('ok')) as typeof fetch });
    await expect(notJson.authTest()).rejects.toMatchObject({ code: 'http-200' });
    const noMessage = new SlackApi({ token: FAKE_BOT_TOKEN, fetch: (async () => Response.json({ ok: true })) as typeof fetch });
    await expect(noMessage.postMessage({ channel: CHANNEL, text: 'x' })).rejects.toMatchObject({ code: 'an answer without the message' });
  });

  it('waits once for a short rate limit and asks again, and gives up on a long one or a second', async () => {
    slack.rateLimited = 1;
    slack.retryAfter = '2';
    await api.postMessage({ channel: CHANNEL, text: 'after a wait' });
    expect(waits).toEqual([2000]);
    expect(slack.messages).toHaveLength(1);

    slack.rateLimited = 2;
    await expect(api.postMessage({ channel: CHANNEL, text: 'twice' })).rejects.toMatchObject({ code: 'ratelimited', retryAfterSeconds: 2, message: 'Slack answered chat.postMessage with ratelimited; it asks to wait 2 s' });
    slack.rateLimited = 1;
    slack.retryAfter = '60';
    await expect(api.postMessage({ channel: CHANNEL, text: 'long' })).rejects.toMatchObject({ code: 'ratelimited', retryAfterSeconds: 60 });
    slack.rateLimited = 2;
    slack.retryAfter = null;
    await expect(api.postMessage({ channel: CHANNEL, text: 'unsaid' })).rejects.toMatchObject({ code: 'ratelimited', retryAfterSeconds: null });
    expect(waits).toEqual([2000, 2000, 1000]);
  });

  it('says who the token belongs to, and deletes a message it posted', async () => {
    expect(await api.authTest()).toEqual({ team: 'Example', teamId: FAKE_TEAM, user: 'sigil_factory', userId: 'U0FAKE', botId: 'B0FAKE' });
    const posted = await api.postMessage({ channel: CHANNEL, text: 'to delete' });
    await api.deleteMessage(CHANNEL, posted.ts);
    expect(slack.thread(CHANNEL, posted.ts)).toEqual([]);
    await expect(api.deleteMessage(CHANNEL, posted.ts)).rejects.toMatchObject({ code: 'message_not_found' });
    const sparse = new SlackApi({ token: FAKE_BOT_TOKEN, fetch: (async () => Response.json({ ok: true })) as typeof fetch });
    expect(await sparse.authTest()).toEqual({ team: '', teamId: '', user: '', userId: '', botId: null });
  });

  it('posts a message with its blocks, and replaces them with chat.update', async () => {
    const blocks = [{ type: 'section', text: { type: 'mrkdwn', text: 'Plan finished' } }, { type: 'actions', block_id: 'factory-actions', elements: [] }];
    const posted = await api.postMessage({ channel: CHANNEL, text: 'Plan finished', blocks });
    expect(slack.calls[0]!.body).toEqual({ channel: CHANNEL, text: 'Plan finished', blocks });

    const now = await api.updateMessage({ channel: CHANNEL, ts: posted.ts, text: 'Plan finished\nApproved', blocks: [blocks[0]!] });
    expect(now).toEqual([blocks[0]]);
    expect(slack.messages[0]).toMatchObject({ text: 'Plan finished\nApproved', blocks: [blocks[0]] });
    await expect(api.updateMessage({ channel: CHANNEL, ts: '1.000001', text: 'x', blocks: [] })).rejects.toMatchObject({ method: 'chat.update', code: 'message_not_found' });
    const bare = new SlackApi({ token: FAKE_BOT_TOKEN, fetch: (async () => Response.json({ ok: true })) as typeof fetch });
    expect(await bare.updateMessage({ channel: CHANNEL, ts: posted.ts, text: 'x', blocks: [] })).toEqual([]);
  });

  it('reads a user with their email, and the app a bot is of, as forms', async () => {
    const member = { teamId: FAKE_TEAM, restricted: false, ultraRestricted: false, stranger: false };
    expect(await api.userInfo(ANA.id)).toEqual({ id: ANA.id, name: 'Ana Lima', email: 'Ana@Example.com', emailConfirmed: true, isBot: false, deleted: false, ...member });
    expect(slack.calls[0]).toEqual({ method: 'users.info', token: FAKE_BOT_TOKEN, body: { user: ANA.id } });
    // A bot has no email; one Slack says nothing of is not taken as confirmed.
    expect(await api.userInfo('U0FAKE')).toEqual({ id: 'U0FAKE', name: 'Sigil Factory', email: null, emailConfirmed: null, isBot: true, deleted: false, ...member });
    slack.users.set('U0PLAIN', { id: 'U0PLAIN', name: 'plain', deleted: true, profile: { display_name: ' ' } });
    expect(await api.userInfo('U0PLAIN')).toMatchObject({ name: 'plain', deleted: true });
    slack.users.set('U0NONE', { id: 'U0NONE', name: '', profile: {} });
    expect((await api.userInfo('U0NONE')).name).toBe('U0NONE');
    // A guest of one channel, and someone of another organisation in a Slack Connect channel.
    slack.users.set('U0GUEST', { ...ANA, id: 'U0GUEST', is_restricted: true, is_ultra_restricted: true });
    expect(await api.userInfo('U0GUEST')).toMatchObject({ restricted: true, ultraRestricted: true, teamId: FAKE_TEAM });
    slack.users.set('U0OTHER', { ...ANA, id: 'U0OTHER', team_id: 'T0OTHER', is_stranger: true });
    expect(await api.userInfo('U0OTHER')).toMatchObject({ teamId: 'T0OTHER', restricted: false, stranger: true });
    // What Slack does not say is not taken as membership.
    const sparse = new SlackApi({ token: FAKE_BOT_TOKEN, fetch: (async () => Response.json({ ok: true, user: { id: 'U1', team_id: 7, is_restricted: 'no' } })) as typeof fetch });
    expect(await sparse.userInfo('U1')).toMatchObject({ teamId: null, restricted: null, ultraRestricted: null, stranger: false });
    expect(await sparse.userAnswer('U1')).toEqual({ id: 'U1', team_id: 7, is_restricted: 'no' });    await expect(api.userInfo('U0NOBODY')).rejects.toMatchObject({ method: 'users.info', code: 'user_not_found' });
    const empty = new SlackApi({ token: FAKE_BOT_TOKEN, fetch: (async () => Response.json({ ok: true })) as typeof fetch });
    await expect(empty.userInfo('U1')).rejects.toMatchObject({ code: 'an answer without the user' });

    expect(await api.botApp('B0FAKE')).toBe(FAKE_APP);
    await expect(api.botApp('B0OTHER')).rejects.toMatchObject({ code: 'bot_not_found' });
    await expect(empty.botApp('B0FAKE')).rejects.toMatchObject({ code: 'an answer without the app' });
  });

  it('finds a user by their email address as a form, and nobody for an address Slack does not know', async () => {
    expect(await api.userByEmail('ana@example.com')).toMatchObject({ id: ANA.id, email: 'Ana@Example.com', isBot: false, deleted: false });
    expect(slack.calls[0]).toEqual({ method: 'users.lookupByEmail', token: FAKE_BOT_TOKEN, body: { email: 'ana@example.com' } });
    expect(await api.userByEmail('nobody@example.com')).toBeNull();

    slack.failNext = 'missing_scope';
    await expect(api.userByEmail('ana@example.com')).rejects.toMatchObject({ method: 'users.lookupByEmail', code: 'missing_scope' });
    const empty = new SlackApi({ token: FAKE_BOT_TOKEN, fetch: (async () => Response.json({ ok: true })) as typeof fetch });
    await expect(empty.userByEmail('ana@example.com')).rejects.toMatchObject({ code: 'an answer without the user' });
  });

  it('opens a Socket Mode connection with the app-level token alone', async () => {
    const app = new SlackApi({ token: FAKE_APP_TOKEN, fetch: slack.fetch });
    expect(await app.openConnection()).toMatch(/^wss:\/\/wss-primary\.slack\.com\/link\/\?ticket=/);
    expect(slack.calls[0]).toEqual({ method: 'apps.connections.open', token: FAKE_APP_TOKEN, body: {} });
    // Each token is refused for what the other is for.
    await expect(api.openConnection()).rejects.toMatchObject({ code: 'not_allowed_token_type' });
    await expect(app.authTest()).rejects.toMatchObject({ code: 'not_allowed_token_type' });
    const empty = new SlackApi({ token: FAKE_APP_TOKEN, fetch: (async () => Response.json({ ok: true })) as typeof fetch });
    await expect(empty.openConnection()).rejects.toMatchObject({ code: 'an answer without the address' });
  });
});

describe("answering a press to the presser alone, through its response address", () => {
  it('posts an ephemeral message that leaves the pressed one as it is', async () => {
    const slack = new FakeSlack();
    const press = slack.pressEnvelope({ channel: CHANNEL, ts: '1.000100', threadTs: null, text: 'x', blocks: null, replyBroadcast: false, deleted: false }, 'factory.retry');
    const url = press.payload.response_url as string;

    await answerPrivately(url, 'You may not.', slack.fetch);
    expect(slack.private).toEqual([{ url, body: { response_type: 'ephemeral', replace_original: false, text: 'You may not.' } }]);
  });

  it('says so, without the address, when Slack refuses it, and never posts anywhere but Slack', async () => {
    const slack = new FakeSlack();
    const unknown = 'https://hooks.slack.com/actions/T0FAKE/9/secret-part';
    const refused = (await answerPrivately(unknown, 'x', slack.fetch).catch((error: unknown) => error)) as Error;
    expect(refused.message).toBe("Slack answered the press's response address with 404");
    expect(refused.message).not.toContain('secret-part');
    await expect(answerPrivately('https://example.com/actions/x', 'x', slack.fetch)).rejects.toThrow("the press's response address is not one of Slack's");
    expect(slack.private).toEqual([]);
  });
});
