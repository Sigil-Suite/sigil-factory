// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { CREDENTIAL_NAMES } from '@sigil-factory/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import type { SlackMessageRow } from '../db/schema.js';
import { createLogger } from '../logger.js';
import type { ChatPress, PressOutcome } from '../orchestrator/chat-actions.js';
import { messageBlocks, type Button } from './buttons.js';
import type { NoticeAbout, SlackExtras } from './notifier.js';
import type { Notice } from './messages.js';
import { SlackPresses } from './slack-presses.js';
import { ANA, FAKE_BOT_TOKEN, FakeSlack, type FakeSlackMessage } from './testing.js';

const CHANNEL = 'C0FACTORY01';
const retry: Button = { action: 'retry', label: 'Retry Implement', value: { job: 'job-1', item: 42 } };

describe('a button press from Slack', () => {
  let slack: FakeSlack;
  let rows: SlackMessageRow[];
  let presses: ChatPress[];
  let outcome: PressOutcome | (() => Promise<PressOutcome>);
  let running: boolean;
  let offered: { channelId: string; notice: Notice; about?: NoticeAbout; extras?: SlackExtras }[];
  let lines: { level: number; msg: string; reason?: string; team?: string; app?: string }[];
  let stored: Record<string, string>;
  let connectedApp: string | null;
  let handler: SlackPresses;

  /** Posts a message the factory records, as the notifier would, and returns it as Slack holds it. */
  const posted = (buttons: Button[] = [retry], jobId: string | null = 'job-1'): FakeSlackMessage => {
    const ts = `${1_764_000_000 + slack.messages.length + 1}.000100`;
    const message: FakeSlackMessage = { channel: CHANNEL, ts, threadTs: null, text: 'Implement failed', blocks: messageBlocks('Implement failed', buttons), replyBroadcast: false, deleted: false };
    slack.messages.push(message);
    rows.push({ channelId: CHANNEL, ts, threadTs: ts, project: 'Contoso Labs', workItemId: 42, jobId, event: 'job-failed', postedAt: 0, note: null });
    return message;
  };
  const press = (message: FakeSlackMessage, actionId = 'factory.retry', over: Record<string, unknown> = {}) => handler.handle(slack.pressEnvelope(message, actionId, ANA, over).payload);
  const said = () => slack.private.map((entry) => entry.body.text);
  const updates = () => slack.calls.filter((call) => call.method === 'chat.update').map((call) => call.body);

  beforeEach(() => {
    slack = new FakeSlack();
    rows = [];
    presses = [];
    outcome = { kind: 'done', line: 'Ana Lima (ana@example.com) retried it from Slack, 2026-11-27 10:05 UTC.' };
    running = true;
    offered = [];
    lines = [];
    stored = { [CREDENTIAL_NAMES.slackBotToken]: FAKE_BOT_TOKEN };
    connectedApp = 'A0FAKE';
    handler = new SlackPresses({
      credentials: { get: async (name) => stored[name] ?? null },
      slack: {
        messageAt: async (channelId, ts) => rows.find((row) => row.channelId === channelId && row.ts === ts) ?? null,
        setNote: async (channelId, ts, note) => {
          rows.find((row) => row.channelId === channelId && row.ts === ts)!.note = note;
        },
      },
      chat: () =>
        running
          ? {
              press: async (request) => {
                presses.push(request);
                return typeof outcome === 'function' ? outcome() : outcome;
              },
            }
          : null,
      poster: { postToSlackApp: async (channelId, notice, about, extras) => void offered.push({ channelId, notice, about, extras }) },
      connectedApp: () => connectedApp,
      logger: createLogger('info', { write: (line: string) => void lines.push(JSON.parse(line)) }),
      fetch: slack.fetch,
    });
  });

  it('is done by the factory as the person matched by email, and its buttons give way to what was done', async () => {
    const message = posted();
    await press(message);

    expect(presses).toEqual([{ action: 'retry', value: { job: 'job-1', item: 42 }, who: { person: { teamId: 'T0FAKE', userId: ANA.id, name: 'Ana Lima', email: 'ana@example.com' } } }]);
    expect(updates()).toEqual([
      {
        channel: CHANNEL,
        ts: message.ts,
        text: 'Implement failed\nAna Lima (ana@example.com) retried it from Slack, 2026-11-27 10:05 UTC.',
        blocks: [
          { type: 'section', text: { type: 'mrkdwn', text: 'Implement failed' } },
          { type: 'context', elements: [{ type: 'mrkdwn', text: 'Ana Lima (ana@example.com) retried it from Slack, 2026-11-27 10:05 UTC.' }] },
        ],
      },
    ]);
    expect(rows[0]!.note).toBe('Ana Lima (ana@example.com) retried it from Slack, 2026-11-27 10:05 UTC.');
    expect(said()).toEqual([]);
    // Who the app is, read with the bot token, as Slack names it.
    expect(slack.calls.map((call) => call.method)).toEqual(['auth.test', 'bots.info', 'users.info', 'chat.update']);
  });

  it('asks who the app is once for each bot token', async () => {
    await press(posted());
    await press(posted());
    expect(slack.calls.filter((call) => call.method === 'auth.test')).toHaveLength(1);
  });

  it('tells the presser alone why it was refused, and leaves the buttons for others', async () => {
    outcome = { kind: 'refused', reason: 'Your Slack account is not on the list.' };
    await press(posted());
    expect(said()).toEqual(['Your Slack account is not on the list.']);
    expect(slack.private[0]!.body).toMatchObject({ response_type: 'ephemeral', replace_original: false });
    expect(updates()).toEqual([]);
  });

  it('retires buttons that stand for nothing any more, for everyone', async () => {
    outcome = { kind: 'refused', reason: 'The job has already finished.', retire: 'The job has finished.' };
    await press(posted());
    expect(said()).toEqual(['The job has already finished.']);
    expect(updates()[0]!.blocks).toEqual([{ type: 'section', text: { type: 'mrkdwn', text: 'Implement failed' } }, { type: 'context', elements: [{ type: 'mrkdwn', text: 'The job has finished.' }] }]);
  });

  it('offers a plan edited since again in its thread, with Approve for the revision it is at now', async () => {
    const plan = { id: 901, type: 'Plan', rev: 5, url: 'https://dev.azure.com/example/Contoso%20Labs/_workitems/edit/901', editedAt: 4, job: { id: 'job-1', project: 'Contoso Labs', repo: 'Contoso Web', workItemId: 42 } };
    outcome = { kind: 'refused', reason: 'Plan #901 was edited.', retire: 'Plan #901 was edited at revision 4.', plan };
    const message = posted([{ action: 'approve-plan', label: 'Approve plan', value: { job: 'job-1', item: 42, plan: 901, rev: 3 } }]);
    await press(message, 'factory.approve-plan');

    expect(presses[0]).toMatchObject({ action: 'approve-plan', value: { job: 'job-1', item: 42, plan: 901, rev: 3 } });
    expect(offered).toEqual([
      {
        channelId: CHANNEL,
        notice: expect.objectContaining({ title: 'Plan #901 was edited after it was offered for approval' }),
        about: { event: 'plan-changed', project: 'Contoso Labs', workItemId: 42, jobId: 'job-1' },
        extras: { buttons: [expect.objectContaining({ action: 'approve-plan', value: { job: 'job-1', item: 42, plan: 901, rev: 5 } }), expect.objectContaining({ action: 'open-plan', url: plan.url })] },
      },
    ]);
  });

  it('logs a plan that could not be offered again', async () => {
    handler = new SlackPresses({
      credentials: { get: async () => FAKE_BOT_TOKEN },
      slack: { messageAt: async () => rows[0]!, setNote: async () => undefined },
      chat: () => ({ press: async () => ({ kind: 'refused', reason: 'Edited.', plan: { id: 901, type: 'Plan', rev: 5, url: 'https://x', editedAt: 4, job: { id: 'job-1', project: 'Contoso Labs', repo: 'R', workItemId: 42 } } }) }),
      poster: { postToSlackApp: async () => Promise.reject(new Error('channel_not_found')) },
      logger: createLogger('info', { write: (line: string) => void lines.push(JSON.parse(line)) }),
      fetch: slack.fetch,
    });
    await press(posted());
    expect(lines).toContainEqual(expect.objectContaining({ msg: 'could not offer the edited plan again in Slack', reason: 'channel_not_found' }));
  });

  it('hands on who pressed as a problem when Slack gives no confirmed email, or cannot say who they are', async () => {
    slack.users.set(ANA.id, { ...ANA, is_email_confirmed: false });
    await press(posted());
    expect(presses[0]!.who).toEqual({ problem: expect.stringContaining('it says the address is not confirmed'), slack: { teamId: 'T0FAKE', userId: ANA.id, name: 'Ana Lima' } });

    slack.users.delete(ANA.id);
    await press(posted());
    expect(presses[1]!.who).toEqual({ problem: 'The factory could not read who you are from Slack (Slack answered users.info with user_not_found), so nothing was done.', slack: { teamId: 'T0FAKE', userId: ANA.id, name: '' } });
  });

  it('hands on a guest, or someone of another organisation in a shared channel, as a problem naming the workspace', async () => {
    const members = "Only full members of Example may use the factory's buttons; nothing was done.";
    slack.users.set(ANA.id, { ...ANA, is_restricted: true });
    await press(posted());
    expect(presses[0]!.who).toEqual({ problem: members, slack: { teamId: 'T0FAKE', userId: ANA.id, name: 'Ana Lima' } });

    // A press in a Slack Connect channel names the workspace it came through, which is the factory's; the presser's own is another.
    slack.users.set(ANA.id, { ...ANA, team_id: 'T0OTHER' });
    await press(posted());
    expect(presses[1]!.who).toEqual({ problem: members, slack: { teamId: 'T0OTHER', userId: ANA.id, name: 'Ana Lima' } });
  });

  it('says to the presser that the factory is not running, and does nothing', async () => {
    running = false;
    await press(posted());
    expect(said()).toEqual(['The factory is not running, so nothing was done. Try again once it is, or use the dashboard.']);
    expect(presses).toEqual([]);
  });

  it('refuses a button whose value is not of its job', async () => {
    await press(posted([{ action: 'retry', label: 'Retry', value: { job: 'job-9', item: 42 } }]));
    await press(posted([{ action: 'retry', label: 'Retry' }]));
    expect(said()).toEqual(['This button is not one the factory can act on, so nothing was done.', 'This button is not one the factory can act on, so nothing was done.']);
    expect(presses).toEqual([]);
  });

  it('says something went wrong when the press fails, and logs it', async () => {
    outcome = () => Promise.reject(new Error('Azure DevOps answered 503'));
    await press(posted());
    expect(said()).toEqual(['Something went wrong, and it may not have been done: Azure DevOps answered 503. See the dashboard for where the job stands.']);
    expect(lines).toContainEqual(expect.objectContaining({ msg: 'a button press from Slack failed', reason: 'Azure DevOps answered 503' }));
  });

  it('logs what it cannot say or change in Slack', async () => {
    outcome = { kind: 'refused', reason: 'No.', retire: 'Gone.' };
    const message = posted();
    slack.channels.delete(CHANNEL);
    await press(message, 'factory.retry', { response_url: undefined });
    expect(lines.map((line) => line.msg)).toEqual(expect.arrayContaining(['could not answer a button press: Slack gave no response address', "could not replace the pressed message's buttons"]));

    slack.channels.add(CHANNEL);
    await handler.handle({ ...slack.pressEnvelope(message, 'factory.retry').payload, response_url: 'https://hooks.slack.com/actions/T0FAKE/0/unknown' });
    expect(lines).toContainEqual(expect.objectContaining({ msg: 'could not answer a button press in Slack', reason: "Slack answered the press's response address with 404" }));
  });

  describe('that is ignored', () => {
    it('is not a button press, or not one of the factory’s buttons', async () => {
      await handler.handle({ type: 'view_submission' });
      await handler.handle(null);
      await press(posted(), 'someone-else.button');
      expect(lines.map((line) => line.msg)).toEqual(['ignored an interaction from Slack that is not a button press', 'ignored an interaction from Slack that is not a button press', "ignored a press of a button that is not the factory's"]);
      expect(slack.calls).toEqual([]);
    });

    it('comes from another workspace or another app', async () => {
      const message = posted();
      await press(message, 'factory.retry', { team: { id: 'T0OTHER' }, user: { id: ANA.id, team_id: 'T0OTHER' } });
      await press(message, 'factory.retry', { api_app_id: 'A0OTHER' });
      expect(lines.filter((line) => line.msg === 'ignored a button press from another Slack workspace or app').map((line) => [line.team, line.app])).toEqual([
        ['T0OTHER', 'A0FAKE'],
        ['T0FAKE', 'A0OTHER'],
      ]);
      expect(presses).toEqual([]);
      expect(said()).toEqual([]);
    });

    it('arrives over a connection of another app than the bot token’s', async () => {
      connectedApp = 'A0ELSE';
      await press(posted());
      expect(lines).toContainEqual(expect.objectContaining({ level: 50, msg: 'ignored a button press: the app-level token and the bot token are of different Slack apps' }));
      expect(presses).toEqual([]);
    });

    it('is on a message the factory has no record of', async () => {
      const message = posted();
      rows.splice(0);
      await press(message);
      expect(lines).toContainEqual(expect.objectContaining({ msg: 'ignored a button press on a message the factory has no record of' }));
      expect(said()).toEqual([]);
    });

    it('opens the plan, which the factory has nothing to do for', async () => {
      await press(posted([{ action: 'open-plan', label: 'Open Plan #901', url: 'https://x' }]), 'factory.open-plan');
      expect(presses).toEqual([]);
      expect(lines).toEqual([]);
    });

    it('comes while no bot token is stored', async () => {
      delete stored[CREDENTIAL_NAMES.slackBotToken];
      await press(posted());
      expect(lines).toContainEqual(expect.objectContaining({ msg: 'ignored a button press from Slack: no Slack bot token is stored' }));
    });
  });

  it('fails when Slack does not say which bot the token is of', async () => {
    const bare = new SlackPresses({
      credentials: { get: async () => FAKE_BOT_TOKEN },
      slack: { messageAt: async () => null, setNote: async () => undefined },
      chat: () => null,
      poster: { postToSlackApp: async () => undefined },
      logger: createLogger('silent'),
      fetch: (async () => Response.json({ ok: true, team_id: 'T0FAKE' })) as typeof fetch,
    });
    await expect(bare.handle(slack.pressEnvelope(posted(), 'factory.retry').payload)).rejects.toThrow('Slack did not say which bot the bot token is of');
  });

  it('handles presses on one message one after the other', async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    let first = true;
    outcome = async () => {
      if (first) {
        first = false;
        order.push('first started');
        await new Promise<void>((resolve) => (release = resolve));
        order.push('first done');
      } else {
        order.push('second started');
      }
      return { kind: 'refused', reason: 'x' };
    };
    const message = posted();
    const one = press(message);
    const two = press(message);
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    await Promise.all([one, two]);
    expect(order).toEqual(['first started', 'first done', 'second started']);
  });
});
