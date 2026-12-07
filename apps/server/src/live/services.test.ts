// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { LIVE_LIST } from '../agent/testing.js';
import { describeBotUser, describeDirectMessage, describeGoneThread, describeHello, describePermalink, describeListing, describeSlackThread, describeThinking, describeUpdated, type ThinkingRun } from './services.js';

/** What the `claude-models` live checks assert of the list Claude gives, and the note they pass with. */
describe('the claude-models live check', () => {
  const listing = (over: Partial<Parameters<typeof describeListing>[0]> = {}) => ({ models: LIVE_LIST, listed: LIVE_LIST.length, messages: [], ...over });

  it('passes on a list with an ID on every entry, the default model among them, and no message on the stream, naming the count and the exact IDs', () => {
    const note = describeListing(listing());

    expect(note).toMatch(/^14 entries, 13 models, no message on the stream; exact IDs: claude-opus-5-5, claude-fable-5-2, claude-sonnet-5-5, claude-haiku-5-5, /);
    expect(note.endsWith('claude-sonnet-4-6')).toBe(true);
  });

  it('passes on a newer Opus in place of the default model', () => {
    expect(describeListing(listing({ models: [{ value: 'claude-opus-6' }, { value: 'claude-opus-5-6' }], listed: 2 }))).toContain('claude-opus-6');
    expect(describeListing(listing({ models: [{ value: 'claude-opus-5-6' }], listed: 1 }))).toContain('claude-opus-5-6');
  });

  it('fails on an empty list, an entry with no ID, a message on the stream, or a list with neither the default model nor a newer Opus', () => {
    expect(() => describeListing(listing({ models: [], listed: 0 }))).toThrow('Claude listed no models.');
    expect(() => describeListing(listing({ listed: LIVE_LIST.length + 1 }))).toThrow('1 of the 15 models Claude listed have no ID.');
    expect(() => describeListing(listing({ messages: ['system/init'] }))).toThrow('Messages arrived on the stream while the list was read, so a turn may have been spent: system/init.');
    expect(() => describeListing(listing({ models: [{ value: 'claude-opus-5' }, { value: 'claude-opus-4-8' }, { value: 'claude-sonnet-6' }, { value: 'sonnet' }], listed: 4 }))).toThrow(
      'Neither the default model, claude-opus-5-5, nor a newer Opus is among them: claude-opus-5, claude-opus-4-8, claude-sonnet-6, sonnet.',
    );
  });
});

/** What the `claude-thinking` live checks assert of a session's stored transcript, and the note they pass with. */
describe('the claude-thinking live check', () => {
  const usage = { costUsd: 0.0058, inputTokens: 10, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0, numTurns: 1 };
  const succeeded: ThinkingRun['result'] = { status: 'succeeded', text: '12:42', model: 'claude-opus-5-5', usage, durationMs: 4_000 };
  const assistant = (...content: unknown[]) => ({ type: 'assistant', payload: { content, parentToolUseId: null } });
  const run = (events: ThinkingRun['events'], result: ThinkingRun['result'] = succeeded): ThinkingRun => ({ events, result });

  it('passes on a thinking block with text, giving how many had text, their length, the model and the cost', () => {
    const events = [{ type: 'init', payload: { model: 'claude-opus-5-5' } }, assistant({ type: 'thinking', thinking: 'Adding 2:38 to 9:47 gives 12:25.' }), assistant({ type: 'text', text: '12:42' })];

    expect(describeThinking(run(events))).toBe('1 of 1 thinking block with text, 32 characters in all, no signature stored, on claude-opus-5-5; the session cost $0.0058');
    expect(describeThinking(run([...events, assistant({ type: 'thinking', thinking: '' }, { type: 'thinking', thinking: 'Then the stop.' })], { ...succeeded, model: undefined }))).toBe(
      '2 of 3 thinking blocks with text, 46 characters in all, no signature stored, on an unnamed model; the session cost $0.0058',
    );
  });

  it('fails when no thinking block has text, saying what came back', () => {
    expect(() => describeThinking(run([assistant({ type: 'text', text: '12:42' })]))).toThrow('No thinking block with text came back: 1 assistant message, 0 thinking blocks without text.');
    expect(() => describeThinking(run([assistant({ type: 'thinking', thinking: ' ' }), { type: 'assistant', payload: null }]))).toThrow('No thinking block with text came back: 2 assistant messages, 1 thinking block without text.');
  });

  it('fails when a signature was stored, or the session failed', () => {
    expect(() => describeThinking(run([assistant({ type: 'thinking', thinking: 'Adding.', signature: 'opaque' })]))).toThrow('A thinking block was stored with its signature, which the transcript leaves out.');
    expect(() => describeThinking(run([], { status: 'failed', error: 'Claude did not accept the stored credential.', usage, durationMs: 1_000 }))).toThrow('The session failed: Claude did not accept the stored credential.');
  });
});

/** What the Slack app's thread checks assert of what the factory recorded, and the notes they pass with. */
describe('the chat-slack-app-thread live checks', () => {
  const root = { ts: '100.000100', threadTs: '100.000100' };

  it('pass when the first message started a thread and Slack put the reply in it', () => {
    expect(describeSlackThread([root, { ts: '101.000100', threadTs: '100.000100' }])).toBe('the first message (100.000100) started the thread, and Slack answered the reply (101.000100) with thread_ts 100.000100');
  });

  it('fail when there are not two messages, the first is in another thread, or the reply is not in the thread', () => {
    expect(() => describeSlackThread([root])).toThrow('The factory recorded 1 message, not 2.');
    expect(() => describeSlackThread([])).toThrow('The factory recorded 0 messages, not 2.');
    expect(() => describeSlackThread([{ ts: '100.000100', threadTs: '99.000100' }, root])).toThrow('The first message (100.000100) did not start a thread of its own: it was recorded in 99.000100.');
    expect(() => describeSlackThread([root, { ts: '101.000100', threadTs: '101.000100' }])).toThrow('Slack did not put the reply (101.000100) in the thread 100.000100: it said the reply is in 101.000100.');
    expect(() => describeSlackThread([root, root])).toThrow('Slack did not put the reply (100.000100) in the thread 100.000100');
  });

  it("pass when a deleted thread's work item has a new thread, naming Slack's error from the log", () => {
    const logged = [JSON.stringify({ level: 30, code: 'thread_not_found', msg: 'gone' }), 'not json', JSON.stringify({ level: 40 })];
    expect(describeGoneThread('100.000100', '102.000100', logged)).toBe('Slack refused the reply to the deleted message 100.000100 with thread_not_found, and the factory started the new thread 102.000100');
    expect(describeGoneThread('100.000100', '102.000100', [])).toBe('Slack refused the reply to the deleted message 100.000100, and the factory started the new thread 102.000100');
  });

  it('fail when Slack took the reply to the deleted message', () => {
    expect(() => describeGoneThread('100.000100', '100.000100', [])).toThrow(/^Slack took a reply to the deleted message 100\.000100/);
    expect(() => describeGoneThread('100.000100', undefined, [])).toThrow('Slack took a reply');
  });
});

/** What the live checks of the buttons' calls assert, and the notes they pass with. */
describe("the live checks of what the Slack app's buttons need", () => {
  it('pass when Slack says hello over Socket Mode naming the bot token’s app, and fail otherwise', () => {
    expect(describeHello({ appId: 'A1', after: 320 }, { teamId: 'T1', appId: 'A1' })).toBe("Slack said hello after 320 ms, naming the app A1, the bot token's, in the workspace T1");
    expect(describeHello({ appId: 'A1', after: 1 }, { teamId: '', appId: 'A1' })).toContain('in the workspace it did not name');
    expect(() => describeHello({ appId: null, after: 1 }, { teamId: 'T1', appId: 'A1' })).toThrow(/without naming the app/);
    expect(() => describeHello({ appId: 'A1', after: 1 }, { teamId: 'T1', appId: null })).toThrow(/bots\.info/);
    expect(() => describeHello({ appId: 'A1', after: 1 }, { teamId: 'T1', appId: 'A2' })).toThrow("The app-level token is of the app A1, and the bot token of the app A2: both must be of the factory's one Slack app");
  });

  it('pass when the updated message has the line in place of its buttons', () => {
    const line = 'The button gave way.';
    expect(describeUpdated([{ type: 'section', text: { text: 'x' } }, { type: 'context', elements: [{ text: line }] }], line)).toBe('Slack answered with the blocks section, context: the buttons gone, the line in their place');
    expect(() => describeUpdated([{ type: 'section' }, { type: 'actions' }], line)).toThrow('chat.update left the buttons on the message: its blocks are section, actions');
    expect(() => describeUpdated([{ type: 'section' }, 'odd'], line)).toThrow('chat.update did not put the line in the message: its blocks are section, string');
  });

  it('pass when Slack links a message by an https address naming its channel, and posts to a user in a direct message', () => {
    expect(describePermalink('https://example.slack.com/archives/C0FACTORY01/p1764000001000100', 'C0FACTORY01')).toBe('Slack gave an https link that names the channel C0FACTORY01');
    expect(() => describePermalink('http://example.slack.com/archives/C0FACTORY01/p1', 'C0FACTORY01')).toThrow('chat.getPermalink gave a link that is not an https address naming the channel C0FACTORY01');
    expect(() => describePermalink('https://example.slack.com/archives/C0OTHER/p1', 'C0FACTORY01')).toThrow('naming the channel C0FACTORY01');
    expect(describeDirectMessage('D0ANA', 'U0ANA')).toBe("Slack posted it in the app's direct message D0ANA with U0ANA");
    expect(() => describeDirectMessage('C0FACTORY01', 'U0ANA')).toThrow('Slack posted the message to U0ANA in C0FACTORY01, which is not a direct message');
  });

  it('pass when users.info answers for the bot user, as a bot of the workspace, with the membership fields', () => {
    const bot = { id: 'U1', name: 'sigil_factory', real_name: 'Sigil Factory', is_bot: true, deleted: false, team_id: 'T1', is_restricted: false, is_ultra_restricted: false, profile: {} };
    expect(describeBotUser(bot, 'U1', 'T1')).toBe(
      "users.info answered for the bot user U1 (Sigil Factory) as a bot of the workspace T1, with is_restricted false, is_ultra_restricted false, is_stranger not given, no email, as a bot has none and is_email_confirmed not given; a person's email is checked by pressing a button",
    );
    expect(describeBotUser({ ...bot, is_stranger: false, is_email_confirmed: true, profile: { email: 'bot@example.com' } }, 'U1', 'T1')).toContain('is_stranger false, an email and is_email_confirmed true');
    expect(() => describeBotUser(bot, 'U2', 'T1')).toThrow('users.info answered for U1, not U2');
    expect(() => describeBotUser({ ...bot, is_bot: false }, 'U1', 'T1')).toThrow("users.info says U1, the bot token's own user, is not a bot");
    expect(() => describeBotUser(bot, 'U1', 'T2')).toThrow('users.info says the bot user is of the workspace T1, and auth.test says the bot token is of T2');
  });

  it('fail when users.info gives a membership field of another type, or leaves one out', () => {
    const bot = { id: 'U1', name: 'sigil_factory', is_bot: true, team_id: 'T1', is_restricted: false, is_ultra_restricted: false };
    expect(() => describeBotUser({ ...bot, team_id: undefined }, 'U1', 'T1')).toThrow('team_id is undefined, not a string');
    expect(() => describeBotUser({ ...bot, is_restricted: 'false', is_ultra_restricted: 0 }, 'U1', 'T1')).toThrow('is_restricted is string, not a boolean; is_ultra_restricted is number, not a boolean');
    expect(() => describeBotUser({ ...bot, is_stranger: 'no' }, 'U1', 'T1')).toThrow('is_stranger is string, not a boolean');
  });
});
