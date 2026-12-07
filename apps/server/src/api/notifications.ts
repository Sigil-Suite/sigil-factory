// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { CREDENTIAL_NAMES, NOTIFY_CHANNELS, type NotificationsView, type NotifyChannel, type SettingsScope } from '@sigil-factory/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Accounts } from '../auth/accounts.js';
import type { CredentialStore } from '../credentials/store.js';
import type { AuditLog } from '../db/audit.js';
import type { OperationalState } from '../db/operational-state.js';
import type { SettingsRepository } from '../db/settings.js';
import type { SlackStore } from '../db/slack.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import { Notifier, scopeOfWebhookName, WEBHOOK_URL_NAMES, webhookUrlName } from '../notify/notifier.js';
import { afterPassword } from './route-context.js';
import { bodyOf, parseChannelTarget, parseScope } from './validation.js';

const isChannel = (value: string): value is NotifyChannel => (NOTIFY_CHANNELS as readonly string[]).includes(value);

/**
 * Routes for the notification settings. A webhook address is a secret: it is stored
 * encrypted, never sent back, and changing it asks for the password again. A level's Slack
 * channel may instead be a Slack app channel, given by its ID, which is not a secret and is
 * sent back; it is changed the same way, with the password, and replaces the level's Slack
 * webhook, as a webhook replaces it.
 */
export function registerNotificationRoutes(
  app: FastifyInstance,
  deps: {
    credentials: CredentialStore | null;
    accounts: Accounts | null;
    settings: SettingsRepository;
    state: OperationalState;
    slack: SlackStore;
    audit: AuditLog;
    logger: Logger;
    fetch?: typeof fetch;
    /** Told when a level's Slack app channel is set or removed, which may open or close the connection button presses arrive over. */
    slackChanged?: () => void;
  },
): void {
  const { credentials, settings, slack, audit } = deps;
  const notifier = credentials ? new Notifier({ credentials, settings, state: deps.state, slack, logger: deps.logger, fetch: deps.fetch }) : null;

  const view = async (): Promise<NotificationsView> => {
    const stored = credentials ? await credentials.list() : [];
    const apps = await slack.listChannels();
    const scopes: NotificationsView['scopes'] = [];
    const scopeEntry = (project: string, repo: string | null) => {
      let entry = scopes.find((scope) => scope.project === project && scope.repo === repo);
      if (!entry) {
        entry = { project, repo, channels: [], slackChannel: null };
        scopes.push(entry);
      }
      return entry;
    };
    for (const entry of stored) {
      const found = entry.readable ? scopeOfWebhookName(entry.name) : null;
      if (found) {
        scopeEntry(found.project, found.repo).channels.push(found.channel);
      }
    }
    for (const level of apps) {
      if (level.project !== null) {
        const entry = scopeEntry(level.project, level.repo);
        entry.slackChannel = level.channelId;
        if (!entry.channels.includes('slack')) {
          entry.channels.push('slack');
        }
      }
    }
    const factoryApp = apps.find((level) => level.project === null) ?? null;
    return {
      scopes,
      available: credentials !== null,
      slackBotToken: stored.some((entry) => entry.name === CREDENTIAL_NAMES.slackBotToken && entry.readable),
      channels: NOTIFY_CHANNELS.map((name) => {
        if (name === 'slack' && factoryApp) {
          return { name, configured: true, updatedAt: factoryApp.updatedAt, slackChannel: factoryApp.channelId };
        }
        const found = stored.find((entry) => entry.name === WEBHOOK_URL_NAMES[name]);
        return { name, configured: found !== undefined && found.readable, updatedAt: found?.updatedAt ?? null, slackChannel: null };
      }),
    };
  };

  const channelOf = (reply: FastifyReply, name: string): NotifyChannel | null => {
    if (!isChannel(name)) {
      void reply.code(404).send({ error: 'There is no such channel.' });
      return null;
    }
    if (!credentials || !notifier) {
      void reply.code(409).send({ error: 'The credential store is locked: the server has no master key.' });
      return null;
    }
    return name;
  };

  /**
   * The project or repo a request is about, from its body; undefined for the factory's
   * own channel. Answers the request itself and returns false when the level is unknown.
   */
  const scopeOf = async (reply: FastifyReply, body: Record<string, unknown>): Promise<SettingsScope | undefined | false> => {
    const scope = parseScope(body);
    if (!scope) {
      return undefined;
    }
    const known = (await settings.listProjects()).find((candidate) => candidate.name === scope.project);
    if (!known || (scope.repo && !known.repos.some((candidate) => candidate.name === scope.repo))) {
      void reply.code(404).send({ error: 'There is no such project or repo.' });
      return false;
    }
    return scope;
  };

  app.get('/api/notifications', view);

  /**
   * Stores where a level's channel posts: a webhook address (`url`), or for Slack a Slack
   * app channel (`channelId`). `url: null` removes whichever the level has.
   */
  app.post('/api/notifications/channels/:name', async (request, reply): Promise<NotificationsView | FastifyReply> => {
    const channel = channelOf(reply, (request.params as { name: string }).name);
    if (!channel) {
      return reply;
    }
    const parsed = parseChannelTarget(channel, bodyOf(request.body));
    if (!parsed.ok) {
      return reply.code(400).send({ error: parsed.error });
    }
    const target = parsed.value;
    const scope = await scopeOf(reply, (request.body ?? {}) as Record<string, unknown>);
    if (scope === false) {
      return reply;
    }
    return afterPassword(deps.accounts, request, reply, async () => {
      // A level posts to one place for each service: storing one kind removes the other.
      if (target?.kind === 'webhook') {
        await credentials!.set(webhookUrlName(channel, scope), target.url);
      } else {
        await credentials!.delete(webhookUrlName(channel, scope));
      }
      if (target?.kind === 'slack-app') {
        await slack.setChannel(scope, target.channelId);
      } else if (channel === 'slack') {
        await slack.removeChannel(scope);
      }
      const where = scope ? `${channel} for ${scope.project}${scope.repo ? `/${scope.repo}` : ''}` : channel;
      const detail = target === null ? undefined : target.kind === 'slack-app' ? { connection: 'slack-app', channelId: target.channelId } : { connection: 'webhook' };
      await audit.record({ actor: request.user!, action: target === null ? 'notifications.remove-channel' : 'notifications.set-channel', target: where, ...(detail ? { detail } : {}) });
      if (channel === 'slack') {
        deps.slackChanged?.();
      }
      return view();
    });
  });

  app.post('/api/notifications/channels/:name/test', async (request, reply) => {
    const channel = channelOf(reply, (request.params as { name: string }).name);
    if (!channel) {
      return reply;
    }
    const scope = await scopeOf(reply, (request.body ?? {}) as Record<string, unknown>);
    if (scope === false) {
      return reply;
    }
    try {
      await notifier!.sendTest(channel, scope);
    } catch (error) {
      return reply.code(502).send({ error: `The test message was not delivered: ${messageOf(error)}.` });
    }
    return { sent: true };
  });
}
