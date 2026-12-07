// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { CREDENTIAL_NAMES, type CredentialStore } from '../credentials/store.js';
import type { SlackStore } from '../db/slack.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import type { ChatActions, ChatPresser, PlanOffer } from '../orchestrator/chat-actions.js';
import { approveButtons, blocksWithout, planOfferedAgain, readBlockActions, readButton, slackPerson, type BlockActionsPress, type ButtonValue, type PressAction } from './buttons.js';
import type { Notifier } from './notifier.js';
import { answerPrivately, SlackApi } from './slack-api.js';

/** Who the factory's Slack app is: its workspace and its app, which every press it acts on must name. */
interface OwnApp {
  key: string;
  teamId: string;
  /** The workspace's name, as refusals name it. */
  teamName: string;
  appId: string;
}

export interface SlackPressesDependencies {
  credentials: Pick<CredentialStore, 'get'>;
  slack: Pick<SlackStore, 'messageAt' | 'setNote'>;
  /** The running factory's chat actions; null while the factory is not running. */
  chat: () => Pick<ChatActions, 'press'> | null;
  /** Posts a plan offered again in its work item's thread. */
  poster: Pick<Notifier, 'postToSlackApp'>;
  /** The app the Socket Mode connection's hello named, when it named one. */
  connectedApp?: () => string | null;
  logger: Logger;
  fetch?: typeof fetch;
}

/**
 * Handles a button press that arrived over Socket Mode, once it has been acknowledged. A press
 * is acted on only when it comes from the factory's own Slack app in its own workspace (as
 * `auth.test` and `bots.info` name them with the bot token) and is on a message the factory
 * posted and recorded; anything else is ignored and logged. Who pressed is read with
 * `users.info`, and a guest or someone of another organisation is refused (`slackPerson`),
 * since the workspace a press names is the one it came through. What the press does is decided and done by the factory (`ChatActions`); here
 * the message's buttons are replaced by what was done (`chat.update`), and a refusal or a
 * failure is said to the presser alone, through the press's `response_url`. Presses on one
 * message are handled one after another.
 */
export class SlackPresses {
  private own: OwnApp | null = null;
  private readonly turns = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: SlackPressesDependencies) {}

  async handle(payload: unknown): Promise<void> {
    const press = readBlockActions(payload);
    if (!press) {
      this.deps.logger.info({ type: typeof payload === 'object' && payload !== null ? (payload as { type?: unknown }).type : null }, 'ignored an interaction from Slack that is not a button press');
      return;
    }
    const button = readButton(press.actionId, press.value);
    if (!button) {
      this.deps.logger.info({ actionId: press.actionId }, "ignored a press of a button that is not the factory's");
      return;
    }
    const token = await this.deps.credentials.get(CREDENTIAL_NAMES.slackBotToken);
    if (!token) {
      this.deps.logger.warn('ignored a button press from Slack: no Slack bot token is stored');
      return;
    }
    const api = new SlackApi({ token, fetch: this.deps.fetch });
    const own = await this.ownApp(api, token);
    const connected = this.deps.connectedApp?.() ?? null;
    if (connected !== null && connected !== own.appId) {
      this.deps.logger.error({ connectedApp: connected, botApp: own.appId }, 'ignored a button press: the app-level token and the bot token are of different Slack apps');
      return;
    }
    if (press.teamId !== own.teamId || press.appId !== own.appId) {
      this.deps.logger.warn({ team: press.teamId, app: press.appId }, 'ignored a button press from another Slack workspace or app');
      return;
    }
    if (button.action === 'open-plan') {
      return;
    }
    const action = button.action;
    await this.inTurn(`${press.channelId}\n${press.messageTs}`, () => this.pressed(api, own, press, action, button.value));
  }

  private async pressed(api: SlackApi, own: OwnApp, press: BlockActionsPress, action: PressAction, value: ButtonValue | null): Promise<void> {
    const message = await this.deps.slack.messageAt(press.channelId, press.messageTs);
    if (!message) {
      this.deps.logger.warn({ channel: press.channelId, ts: press.messageTs }, 'ignored a button press on a message the factory has no record of');
      return;
    }
    const say = (text: string) => this.answer(press, text);
    if (!value || value.job !== message.jobId) {
      await say('This button is not one the factory can act on, so nothing was done.');
      return;
    }
    const chat = this.deps.chat();
    if (!chat) {
      await say('The factory is not running, so nothing was done. Try again once it is, or use the dashboard.');
      return;
    }
    let who: ChatPresser;
    try {
      const user = await api.userInfo(press.userId);
      const found = slackPerson({ id: own.teamId, name: own.teamName }, user);
      // A refusal is audited with the presser's own workspace, which for someone of another organisation is not the one the press came through.
      who = 'person' in found ? found : { problem: found.problem, slack: { teamId: user.teamId ?? press.teamId, userId: press.userId, name: user.name } };
    } catch (error) {
      who = { problem: `The factory could not read who you are from Slack (${messageOf(error)}), so nothing was done.`, slack: { teamId: press.teamId, userId: press.userId, name: '' } };
    }
    try {
      const outcome = await chat.press({ action, value, who });
      if (outcome.kind === 'done') {
        await this.retire(api, press, outcome.line);
        return;
      }
      await say(outcome.reason);
      if (outcome.retire) {
        await this.retire(api, press, outcome.retire);
      }
      if (outcome.plan) {
        await this.offerAgain(press.channelId, outcome.plan);
      }
    } catch (error) {
      this.deps.logger.warn({ jobId: value.job, button: action, reason: messageOf(error) }, 'a button press from Slack failed');
      await say(`Something went wrong, and it may not have been done: ${messageOf(error)}. See the dashboard for where the job stands.`);
    }
  }

  /** Says something to the presser alone. A failure is logged: there is no one else to tell. */
  private async answer(press: BlockActionsPress, text: string): Promise<void> {
    if (!press.responseUrl) {
      this.deps.logger.warn({ channel: press.channelId, ts: press.messageTs }, 'could not answer a button press: Slack gave no response address');
      return;
    }
    await answerPrivately(press.responseUrl, text, this.deps.fetch).catch((error: unknown) => this.deps.logger.warn({ reason: messageOf(error) }, 'could not answer a button press in Slack'));
  }

  /** Replaces the message's buttons with `line`, which is kept for a later change to the message. A failure is logged. */
  private async retire(api: SlackApi, press: BlockActionsPress, line: string): Promise<void> {
    try {
      await this.deps.slack.setNote(press.channelId, press.messageTs, line);
      await api.updateMessage({ channel: press.channelId, ts: press.messageTs, text: `${press.text}\n${line}`, blocks: blocksWithout(press.blocks, press.text, [line]) });
    } catch (error) {
      this.deps.logger.warn({ channel: press.channelId, ts: press.messageTs, reason: messageOf(error) }, "could not replace the pressed message's buttons");
    }
  }

  /** Posts a plan edited since it was offered in the work item's thread, with Approve for the revision it is at now. A failure is logged. */
  private async offerAgain(channelId: string, plan: PlanOffer): Promise<void> {
    const { job } = plan;
    await this.deps.poster
      .postToSlackApp(channelId, planOfferedAgain(plan), { event: 'plan-changed', project: job.project, workItemId: job.workItemId, jobId: job.id }, { buttons: approveButtons(job, plan) })
      .catch((error: unknown) => this.deps.logger.warn({ jobId: job.id, planId: plan.id, reason: messageOf(error) }, 'could not offer the edited plan again in Slack'));
  }

  /** The factory's app and workspace, asked of Slack once for each bot token. */
  private async ownApp(api: SlackApi, token: string): Promise<OwnApp> {
    const key = createHash('sha256').update(token).digest('hex');
    if (this.own?.key !== key) {
      const who = await api.authTest();
      if (!who.botId) {
        throw new Error('Slack did not say which bot the bot token is of');
      }
      this.own = { key, teamId: who.teamId, teamName: who.team, appId: await api.botApp(who.botId) };
    }
    return this.own;
  }

  /** Runs `work` after the last one given the same key has settled. */
  private inTurn(key: string, work: () => Promise<void>): Promise<void> {
    const mine = (this.turns.get(key) ?? Promise.resolve()).then(work);
    const settled = mine.catch(() => undefined);
    this.turns.set(key, settled);
    void settled.then(() => {
      if (this.turns.get(key) === settled) {
        this.turns.delete(key);
      }
    });
    return mine;
  }
}
