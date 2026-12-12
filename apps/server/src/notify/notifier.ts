// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { brandName, NOTIFY_CHANNELS, type NotifyChannel, type NotifyEvent, type SettingsScope } from '@sigil-factory/shared';
import { readerExpiringLabel } from '../credentials/reader.js';
import { expiringPartLabel } from '../credentials/service-principal.js';
import { CREDENTIAL_NAMES, type CredentialInfo, type CredentialStore } from '../credentials/store.js';
import type { OperationalState } from '../db/operational-state.js';
import type { JobRow } from '../db/schema.js';
import type { SettingsRepository } from '../db/settings.js';
import type { SlackStore } from '../db/slack.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import type { FinishedAfter } from '../orchestrator/ports.js';
import { blocksWithout, cancelButton, endedLine, featureRunButtons, jobButtons, messageBlocks, planLine, startedNotice, type Button } from './buttons.js';
import { directMessageText, lookableEmail, mentionsOwner, noticeForFeatureRun, noticeForJob, ownerLine, payloadFor, slackAppMessage, threadGone, webhookUrlProblem, type FeatureRunNotice, type Notice, type NoticeAddresses } from './messages.js';
import { SlackApi, SlackApiError } from './slack-api.js';

export type { Notice } from './messages.js';

/** Where each channel's webhook address is kept in the credential store. It is a secret: anyone who has it can post. */
export const WEBHOOK_URL_NAMES: Record<NotifyChannel, string> = {
  slack: 'slack-webhook-url',
  teams: 'teams-webhook-url',
};

/**
 * Where a channel's webhook address is kept: the factory's own, or the one a project or
 * repo posts to instead. Names are encoded so that no project or repo name can collide
 * with another level's.
 */
export function webhookUrlName(channel: NotifyChannel, scope?: SettingsScope | null): string {
  if (!scope) {
    return WEBHOOK_URL_NAMES[channel];
  }
  return `${WEBHOOK_URL_NAMES[channel]}@${encodeURIComponent(scope.project)}${scope.repo ? `/${encodeURIComponent(scope.repo)}` : ''}`;
}

/** The level a stored webhook name belongs to, or null when the name is not a project's or repo's. */
export function scopeOfWebhookName(name: string): { channel: NotifyChannel; project: string; repo: string | null } | null {
  for (const channel of NOTIFY_CHANNELS) {
    const prefix = `${WEBHOOK_URL_NAMES[channel]}@`;
    if (name.startsWith(prefix)) {
      const [project, repo] = name.slice(prefix.length).split('/');
      try {
        return { channel, project: decodeURIComponent(project ?? ''), repo: repo ? decodeURIComponent(repo) : null };
      } catch {
        return null;
      }
    }
  }
  return null;
}

const DAY_MS = 86_400_000;
/** How long before a credential expires the factory starts saying so, once a day. */
export const EXPIRY_NOTICE_DAYS = 14;
const SEND_TIMEOUT_MS = 10_000;
/** How long who has which Slack user ID, or that nobody has an email, is kept before Slack is asked again. */
export const OWNER_LOOKUP_MS = 60 * 60_000;

const CREDENTIAL_LABELS: Record<string, string> = {
  [CREDENTIAL_NAMES.azureDevOpsPat]: 'Azure DevOps token',
  [CREDENTIAL_NAMES.claudeSubscriptionToken]: 'Claude subscription token',
  [CREDENTIAL_NAMES.claudeApiKey]: 'Claude API key',
};

/**
 * What an expiring credential is called in a notice, or undefined for one that is never
 * said to expire (a webhook address, the Slack bot token). A service principal expires by
 * its certificate's end date, or by the day the admin gave for its client secret, and is
 * named by that part.
 */
export function expiringCredentialLabel(credential: Pick<CredentialInfo, 'name' | 'details'>): string | undefined {
  if (credential.name === CREDENTIAL_NAMES.azureDevOpsReader) {
    return readerExpiringLabel(credential.details);
  }
  return credential.name === CREDENTIAL_NAMES.azureDevOpsServicePrincipal ? expiringPartLabel(credential.details) : CREDENTIAL_LABELS[credential.name];
}

/**
 * The work item a notice is about, which on a Slack app channel decides the thread it goes in.
 * `event` is the notification event, or what else the message is: `job-started` for the
 * message a running job has, `plan-changed` for a plan offered again for approval.
 */
export interface NoticeAbout {
  event: NotifyEvent | 'job-started' | 'plan-changed';
  project: string;
  workItemId: number;
  jobId: string | null;
}

/** What a message on a Slack app channel carries besides the notice: its buttons, and lines of Slack markup under its text. */
export interface SlackExtras {
  buttons?: readonly Button[];
  lines?: readonly string[];
  /** Whether a message that mentions the work item's owner is also sent to them in a direct message (the setting `directMessageOwner`). */
  directMessage?: boolean;
}

/** What the notifier keeps about the Slack app: `SlackStore`, or something that keeps the same in memory. */
export type SlackThreads = Pick<SlackStore, 'channelAt' | 'thread' | 'startThread' | 'touchThread' | 'recordMessage' | 'messagesForJob'>;

/** Where a level posts to one chat service: a webhook, or for Slack a Slack app channel. */
type Destination = { kind: 'webhook'; url: string } | { kind: 'slack-app'; channelId: string };

/**
 * Sends short messages to Slack and Teams: through their webhooks, or for Slack through the
 * factory's Slack app, which keeps each work item's messages in one thread per channel.
 * Which events go out is a setting. Sending never throws into the caller: a chat service
 * being down must not fail a job.
 */
export class Notifier {
  /** The last post in each work item's thread of each channel, so that two are never started at once for one. */
  private readonly turns = new Map<string, Promise<unknown>>();

  constructor(
    private readonly deps: {
      credentials: CredentialStore;
      settings: SettingsRepository;
      /** Where the day each credential's coming expiry was last mentioned is kept. */
      state: Pick<OperationalState, 'getExpiryNoticeDay' | 'setExpiryNoticeDay'>;
      /** Which levels post to a Slack app channel, and each work item's thread in it. */
      slack: SlackThreads;
      logger: Logger;
      fetch?: typeof fetch;
      now?: () => number;
      /** Waits for Slack's rate limit to pass; replaceable for tests. */
      sleep?: (ms: number) => Promise<void>;
      /**
       * The sign-in name of the person a work item is assigned to, or null when nobody is: read
       * from Azure DevOps, for the mention a message that needs them carries. Without it, no
       * message mentions anyone.
       */
      ownerOf?: (project: string, workItemId: number) => Promise<string | null>;
    },
  ) {}

  /** Each email address looked up in Slack lately: the user it belongs to, or null for nobody, and when it was asked. */
  private readonly slackUsers = new Map<string, { id: string | null; at: number }>();

  /**
   * Sends the notice to every channel that has somewhere to post, if the event is switched
   * on. With a scope, the project's or repo's own choice of events and channels is used
   * wherever it has made one. With `about`, a Slack app channel posts it in the work item's
   * thread.
   */
  async notify(event: NotifyEvent, notice: Notice, scope?: SettingsScope, about?: NoticeAbout, extras?: SlackExtras): Promise<void> {
    try {
      const values = await this.deps.settings.effective(scope ?? null);
      if (!values.notifyEvents[event]) {
        return;
      }
      const slackExtras = { ...extras, directMessage: values.directMessageOwner };
      for (const channel of NOTIFY_CHANNELS) {
        await this.send(channel, notice, scope, false, about, slackExtras).catch((error: unknown) => this.deps.logger.warn({ channel, event, reason: messageOf(error) }, 'could not send a notification'));
      }
    } catch (error) {
      this.deps.logger.warn({ event, err: error }, 'could not send a notification');
    }
  }

  /**
   * Says that a job has finished, where its event is switched on. With `after`, the worker's
   * word on what follows, its message on a Slack app channel carries the buttons that move the
   * work item on (`jobButtons`). Whatever the event, the message the job was given in Slack when
   * it started loses its Cancel button and says how the job ended.
   */
  async notifyJob(job: JobRow | undefined, after?: FinishedAfter): Promise<void> {
    if (!job) {
      return;
    }
    const addresses = await this.addresses();
    await this.endStarted(job, addresses).catch((error: unknown) => this.deps.logger.warn({ jobId: job.id, reason: messageOf(error) }, "could not update the Slack message of the job's start"));
    const found = noticeForJob(job, addresses, after?.chained === true);
    if (found) {
      const buttons = jobButtons(job, after);
      const plan = buttons.some((button) => button.action === 'approve-plan') ? after?.plan : null;
      await this.notify(found.event, found.notice, { project: job.project, repo: job.repo }, { event: found.event, project: job.project, workItemId: job.workItemId, jobId: job.id }, { buttons, lines: plan ? [planLine(plan)] : [] });
    }
  }

  /**
   * Tells the owner of a Feature what its run needs of them (`noticeForFeatureRun`): that it
   * stopped, at a story or with none to blame, or parked one. It goes where its event is notified:
   * in the Feature's thread on a Slack app channel, mentioning whoever the Feature is assigned to,
   * with the Retry button where the run can be resumed from a job (`featureRunButtons`), and
   * through the webhooks. Never throws.
   */
  async notifyFeatureRun(about: FeatureRunNotice): Promise<void> {
    try {
      const { event, notice } = noticeForFeatureRun(about, await this.addresses());
      await this.notify(event, notice, { project: about.project, repo: about.repo }, { event, project: about.project, workItemId: about.feature.id, jobId: null }, { buttons: featureRunButtons(about) });
    } catch (error) {
      this.deps.logger.warn({ project: about.project, workItemId: about.feature.id, reason: messageOf(error) }, 'could not notify the owner of the Feature run');
    }
  }

  /**
   * Says in the work item's thread that a job has started, with a Cancel button: on a Slack app
   * channel only, the one its job's message would go to, and as a reply that is not shown in the
   * channel. A webhook and Teams are told nothing of a start.
   */
  async notifyStarted(job: JobRow): Promise<void> {
    try {
      const destination = await this.nearest('slack', { project: job.project, repo: job.repo });
      if (destination?.kind !== 'slack-app') {
        return;
      }
      await this.postToSlackApp(destination.channelId, startedNotice(job, await this.addresses()), { event: 'job-started', project: job.project, workItemId: job.workItemId, jobId: job.id }, { buttons: [cancelButton(job)] });
    } catch (error) {
      this.deps.logger.warn({ jobId: job.id, reason: messageOf(error) }, "could not say in Slack that the job started");
    }
  }

  /** Where a notice's links point, read for each message, so that a change of either shows at once. */
  private async addresses(): Promise<NoticeAddresses> {
    return { dashboardUrl: await this.deps.settings.getDashboardUrl(), organizationUrl: await this.deps.settings.getOrganizationUrl() };
  }

  /** Replaces the Cancel button of each message the job was given when it started with how it ended, keeping the line of a press. */
  private async endStarted(job: JobRow, addresses: NoticeAddresses): Promise<void> {
    const ended = endedLine(job);
    const started = ended ? (await this.deps.slack.messagesForJob(job.id)).filter((message) => message.event === 'job-started') : [];
    if (!ended || started.length === 0) {
      return;
    }
    const token = await this.deps.credentials.get(CREDENTIAL_NAMES.slackBotToken);
    if (!token) {
      return;
    }
    const api = new SlackApi({ token, fetch: this.deps.fetch, sleep: this.deps.sleep });
    const { text } = slackAppMessage(startedNotice(job, addresses), brandName(await this.deps.settings.getBrandName()));
    for (const message of started) {
      const lines = [...(message.note ? [message.note] : []), ended];
      await api.updateMessage({ channel: message.channelId, ts: message.ts, text: `${text}\n${ended}`, blocks: blocksWithout(null, text, lines) });
    }
  }

  /** Sends a test message to one channel. Unlike `notify`, it reports failure to the caller. */
  async sendTest(channel: NotifyChannel, scope?: SettingsScope): Promise<void> {
    const where = scope ? ` for ${scope.project}${scope.repo ? ` / ${scope.repo}` : ''}` : '';
    const sent = await this.send(channel, { title: `${brandName(await this.deps.settings.getBrandName())} test message`, text: `Notifications from the factory${where} will appear here.` }, scope, true);
    if (!sent) {
      throw new Error(channel === 'slack' ? 'No webhook address or Slack app channel is stored for this channel.' : 'No webhook address is stored for this channel.');
    }
  }

  /**
   * Says, once a day per credential, that a stored credential expires within two weeks
   * or already has. Returns the credentials it spoke about.
   */
  async checkCredentialExpiry(): Promise<string[]> {
    const now = (this.deps.now ?? Date.now)();
    const today = new Date(now).toISOString().slice(0, 10);
    const dashboardUrl = await this.deps.settings.getDashboardUrl();
    const mentioned: string[] = [];
    for (const credential of await this.deps.credentials.list()) {
      const label = expiringCredentialLabel(credential);
      if (!label || credential.expiresAt === null || credential.expiresAt - now > EXPIRY_NOTICE_DAYS * DAY_MS) {
        continue;
      }
      if ((await this.deps.state.getExpiryNoticeDay(credential.name)) === today) {
        continue;
      }
      const days = Math.ceil((credential.expiresAt - now) / DAY_MS);
      const when = days <= 0 ? 'has expired' : days === 1 ? 'expires within a day' : `expires in ${days} days`;
      await this.notify('credential-expiring', {
        title: `The ${label} ${when}`,
        text: days <= 0 ? 'Jobs that need it will fail until it is replaced.' : 'Replace it on the Credentials screen before then.',
        url: dashboardUrl ? `${dashboardUrl}/#/credentials` : undefined,
      });
      await this.deps.state.setExpiryNoticeDay(credential.name, today);
      mentioned.push(credential.name);
    }
    return mentioned;
  }

  /**
   * Posts a notice to a Slack app channel with the bot token, and throws when Slack refuses.
   * With `about`, the notice goes in the work item's thread in the channel: the first one for
   * the work item there starts it, and each later one is a reply that stays in the thread,
   * never also sent to the channel. When Slack says the thread is gone, a new one
   * is started. Every message about a work item is recorded with its `ts`. One that mentions
   * the work item's owner is, with `extras.directMessage`, also sent to them in a direct
   * message (`directMessageOwner`), which is not recorded: it has no buttons.
   */
  async postToSlackApp(channelId: string, notice: Notice, about?: NoticeAbout, extras: SlackExtras = {}): Promise<void> {
    const token = await this.deps.credentials.get(CREDENTIAL_NAMES.slackBotToken);
    if (!token) {
      throw new Error('no Slack bot token is stored, which a Slack app channel is posted to with');
    }
    const api = new SlackApi({ token, fetch: this.deps.fetch, sleep: this.deps.sleep });
    const plain = slackAppMessage(notice, brandName(await this.deps.settings.getBrandName()));
    const owner = about && mentionsOwner(about.event) ? await this.ownerOnSlack(api, about) : null;
    const text = [plain.text, ...(extras.lines ?? []), ...(owner ? [ownerLine(owner)] : [])].join('\n');
    // Blocks only for a message with buttons: one without is the text alone, as before there were buttons.
    const buttons = extras.buttons ?? [];
    const message = { channel: channelId, ...plain, text, ...(buttons.length > 0 ? { blocks: messageBlocks(text, buttons) } : {}) };
    if (!about) {
      await api.postMessage(message);
      return;
    }
    const { project, workItemId, jobId, event } = about;
    const posted = await this.inTurn(`${channelId}\n${project}\n${workItemId}`, async () => {
      const thread = await this.deps.slack.thread(project, workItemId, channelId);
      if (thread) {
        try {
          const reply = await api.postMessage({ ...message, threadTs: thread.threadTs, replyBroadcast: false });
          await this.deps.slack.touchThread(project, workItemId, channelId);
          // Where Slack says the reply is: in the thread, or in the channel if it did not take it as a reply.
          await this.deps.slack.recordMessage({ channelId, ts: reply.ts, threadTs: reply.threadTs ?? reply.ts, project, workItemId, jobId, event });
          return reply;
        } catch (error) {
          if (!(error instanceof SlackApiError && threadGone(error.code))) {
            throw error;
          }
          this.deps.logger.info({ channel: channelId, project, workItemId, code: error.code }, "the work item's Slack thread is gone; starting a new one");
        }
      }
      const first = await api.postMessage(message);
      await this.deps.slack.startThread(project, workItemId, channelId, first.ts);
      await this.deps.slack.recordMessage({ channelId, ts: first.ts, threadTs: first.ts, project, workItemId, jobId, event });
      return first;
    });
    if (owner && extras.directMessage) {
      await this.directMessage(api, owner, plain.text, extras.lines ?? [], posted, about);
    }
  }

  /**
   * Sends a message to the work item's owner in a direct message from the app, with a link to
   * the message in the thread when Slack gives one. A failure is logged and goes no further:
   * the thread has the message already.
   */
  private async directMessage(api: SlackApi, owner: string, text: string, lines: readonly string[], posted: { channel: string; ts: string }, about: NoticeAbout): Promise<void> {
    const link = await api.permalink(posted.channel, posted.ts).catch((error: unknown) => {
      this.deps.logger.warn({ channel: posted.channel, ts: posted.ts, reason: messageOf(error) }, 'could not find the link to the Slack message; the direct message goes without it');
      return null;
    });
    try {
      // Given a user's ID, Slack posts in the app's direct message with them.
      await api.postMessage({ channel: owner, text: directMessageText(text, lines, link), unfurl_links: false, unfurl_media: false });
    } catch (error) {
      this.deps.logger.warn({ project: about.project, workItemId: about.workItemId, reason: messageOf(error) }, "could not send the work item's owner a direct message in Slack");
    }
  }

  /**
   * The Slack user ID of the work item's owner, or null: when nobody is assigned, their sign-in
   * name is not an email address, Slack knows nobody by it (or only a bot or a deactivated
   * user), or either service could not be asked. A message is never held back for want of its
   * mention.
   */
  private async ownerOnSlack(api: SlackApi, about: NoticeAbout): Promise<string | null> {
    if (!this.deps.ownerOf) {
      return null;
    }
    try {
      const signIn = await this.deps.ownerOf(about.project, about.workItemId);
      if (!signIn || !lookableEmail(signIn)) {
        return null;
      }
      const email = signIn.trim().toLowerCase();
      const now = (this.deps.now ?? Date.now)();
      const known = this.slackUsers.get(email);
      if (known && now - known.at < OWNER_LOOKUP_MS) {
        return known.id;
      }
      const user = await api.userByEmail(email);
      const id = user && !user.isBot && !user.deleted ? user.id : null;
      this.slackUsers.set(email, { id, at: now });
      return id;
    } catch (error) {
      this.deps.logger.warn({ project: about.project, workItemId: about.workItemId, reason: messageOf(error) }, "could not find the work item's owner in Slack; the message mentions nobody");
      return null;
    }
  }

  /** Runs `work` after the last one given the same key has settled, whether or not it succeeded. */
  private inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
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

  /** Where a level posts to a channel by its own choice: its Slack app channel, or its webhook. Null when it has neither. */
  private async destinationAt(channel: NotifyChannel, level: SettingsScope | null): Promise<Destination | null> {
    const channelId = channel === 'slack' ? await this.deps.slack.channelAt(level) : null;
    if (channelId) {
      return { kind: 'slack-app', channelId };
    }
    const url = await this.deps.credentials.get(webhookUrlName(channel, level));
    return url ? { kind: 'webhook', url } : null;
  }

  /** Where a channel posts for a level: the most specific level with somewhere of its own, or with `exact` the level itself. Null when it has nowhere. */
  private async nearest(channel: NotifyChannel, scope: SettingsScope | undefined, exact = false): Promise<Destination | null> {
    const levels: (SettingsScope | null)[] = scope ? [...(scope.repo ? [scope] : []), { project: scope.project }, null] : [null];
    for (const level of exact ? [scope ?? null] : levels) {
      const destination = await this.destinationAt(channel, level);
      if (destination) {
        return destination;
      }
    }
    return null;
  }

  /** Posts to one channel. Returns false when the channel has nowhere to post; throws when the service refuses. */
  private async send(channel: NotifyChannel, notice: Notice, scope?: SettingsScope, exact = false, about?: NoticeAbout, extras?: SlackExtras): Promise<boolean> {
    const destination = await this.nearest(channel, scope, exact);
    if (!destination) {
      return false;
    }
    if (destination.kind === 'slack-app') {
      await this.postToSlackApp(destination.channelId, notice, about, extras);
      return true;
    }
    // Checked again here, so an address stored before a rule changed is not trusted.
    if (webhookUrlProblem(channel, destination.url)) {
      throw new Error('the stored webhook address is not one this channel accepts');
    }
    const response = await (this.deps.fetch ?? fetch)(destination.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payloadFor(channel, notice, brandName(await this.deps.settings.getBrandName()))),
      redirect: 'error',
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (!response.ok) {
      // The address is a secret, so only the status is reported.
      throw new Error(`the ${channel} webhook answered ${response.status}`);
    }
    return true;
  }
}
