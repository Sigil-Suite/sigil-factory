// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { AdoClient } from '../ado/client.js';
import type { CredentialStore } from '../credentials/store.js';
import type { Db } from '../db/client.js';
import { WebhookDeliveries } from '../db/webhook-deliveries.js';
import type { FactoryHost } from '../factory.js';
import { parseHookEvent } from './validation.js';

/** Where Azure DevOps sends its notifications. Outside `/api`, so it needs no session. */
export const WEBHOOK_PATH = '/hooks/azure-devops';
/** The secret's name in the credential store. The factory makes it; nobody types it. */
export const WEBHOOK_SECRET_NAME = 'webhook-secret';
export const WEBHOOK_USERNAME = 'sigil-factory';
/** The events worth waking the poller for: a tag can only change through one of these. */
const WORK_ITEM_EVENTS = new Set(['workitem.updated', 'workitem.created']);
const DAY_MS = 86_400_000;

export interface WebhookStatus {
  /** True when a secret exists, so notifications are accepted. */
  configured: boolean;
  lastReceivedAt: number | null;
  receivedLastDay: number;
}

const digest = (value: string) => createHash('sha256').update(value).digest();

/** The password from an HTTP Basic `Authorization` header, or null. */
function basicPassword(header: string | undefined): string | null {
  const match = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(header ?? '');
  if (!match) {
    return null;
  }
  const decoded = Buffer.from(match[1]!, 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  return colon < 0 ? null : decoded.slice(colon + 1);
}

export async function webhookStatus(db: Db, credentials: CredentialStore | null, now: number): Promise<WebhookStatus> {
  const configured = credentials ? (await credentials.info(WEBHOOK_SECRET_NAME)) !== null : false;
  const deliveries = new WebhookDeliveries(db);
  return { configured, lastReceivedAt: await deliveries.lastReceivedAt(), receivedLastDay: await deliveries.countSince(now - DAY_MS) };
}

/**
 * Receives Azure DevOps service-hook notifications. A notification is only a nudge: when
 * it carries the right secret, the poller looks for trigger tags straight away instead of
 * waiting for its next turn. Nothing in the notification's body is acted on or trusted,
 * so the rules for who may start a job stay exactly those of the poller.
 */
export function registerWebhooks(app: FastifyInstance, deps: { db: Db; credentials: CredentialStore | null; host: FactoryHost; now?: () => number }): void {
  const now = deps.now ?? Date.now;
  const deliveries = new WebhookDeliveries(deps.db);

  app.post(WEBHOOK_PATH, async (request, reply) => {
    // A secret sealed with another master key counts as none.
    const secret = (await deps.credentials?.get(WEBHOOK_SECRET_NAME).catch(() => null)) ?? null;
    if (!secret) {
      return reply.code(503).send({ error: 'Webhooks are not set up on this server.' });
    }
    const given = basicPassword(request.headers.authorization);
    if (given === null || !timingSafeEqual(digest(given), digest(secret))) {
      return reply.code(401).header('www-authenticate', 'Basic realm="Sigil Factory webhooks"').send({ error: 'The webhook secret is not right.' });
    }

    const { eventType, resource } = parseHookEvent(request.body);
    const relevant = WORK_ITEM_EVENTS.has(eventType);
    const poller = deps.host.factory?.poller;
    const result = !relevant ? 'ignored' : poller ? 'poll requested' : 'factory not running';

    await deliveries.record({ eventType, resource, result, receivedAt: now() });
    if (relevant) {
      poller?.requestPoll();
    }
    return { result };
  });
}

interface RawSubscription {
  id: string;
  eventType?: string;
  consumerInputs?: { url?: string };
  publisherInputs?: { projectId?: string };
}

export interface SubscriptionResult {
  project: string;
  outcome: 'created' | 'already there';
}

/** Returns the stored webhook secret, making and storing one first if there is none. */
export async function ensureWebhookSecret(credentials: CredentialStore): Promise<string> {
  const existing = await credentials.get(WEBHOOK_SECRET_NAME);
  if (existing) {
    return existing;
  }
  const secret = randomBytes(32).toString('base64url');
  await credentials.set(WEBHOOK_SECRET_NAME, secret);
  return secret;
}

/**
 * Creates an Azure DevOps service-hook subscription for work item updates in each
 * project, pointing at this server. Projects that already have one for the same address
 * are left alone, so it is safe to run again.
 */
export async function createSubscriptions(client: AdoClient, projects: string[], hookUrl: string, secret: string): Promise<SubscriptionResult[]> {
  const existing = await client.get<{ value: RawSubscription[] }>('hooks/subscriptions', { query: { 'api-version': '7.1' } });
  const results: SubscriptionResult[] = [];
  for (const project of projects) {
    const { id: projectId } = await client.get<{ id: string }>(`projects/${encodeURIComponent(project)}`, { query: { 'api-version': '7.1' } });
    const found = existing.value.some(
      (subscription) => subscription.eventType === 'workitem.updated' && subscription.consumerInputs?.url === hookUrl && subscription.publisherInputs?.projectId === projectId,
    );
    if (found) {
      results.push({ project, outcome: 'already there' });
      continue;
    }
    await client.post<unknown>('hooks/subscriptions', {
      query: { 'api-version': '7.1' },
      body: {
        publisherId: 'tfs',
        eventType: 'workitem.updated',
        resourceVersion: '1.0',
        consumerId: 'webHooks',
        consumerActionId: 'httpRequest',
        publisherInputs: { projectId },
        consumerInputs: {
          url: hookUrl,
          basicAuthUsername: WEBHOOK_USERNAME,
          basicAuthPassword: secret,
          // The factory reads nothing from the notification, so send as little as possible.
          resourceDetailsToSend: 'minimal',
          messagesToSend: 'none',
          detailedMessagesToSend: 'none',
        },
      },
    });
    results.push({ project, outcome: 'created' });
  }
  return results;
}
