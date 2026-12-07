// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeAdo } from '../ado/testing.js';
import { buildApp } from '../app.js';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import type { DbHandle } from '../db/client.js';
import { openTestDatabase } from '../db/testing.js';
import { FactoryHost, type Factory } from '../factory.js';
import { createLogger } from '../logger.js';
import { Poller } from '../orchestrator/poller.js';
import { createSubscriptions, ensureWebhookSecret, WEBHOOK_PATH, WEBHOOK_SECRET_NAME, webhookStatus } from './webhooks.js';

const basic = (password: string, username = 'sigil-factory') => `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;

describe('webhooks', () => {
  let handle: DbHandle;
  let store: CredentialStore;
  let app: FastifyInstance;
  let requested: number;
  let secret: string;

  const deliver = (authorization: string | undefined, payload: object = { eventType: 'workitem.updated', resource: { workItemId: 42 } }) =>
    app.inject({ method: 'POST', url: WEBHOOK_PATH, payload, headers: authorization ? { authorization } : {} });

  beforeEach(async () => {
    handle = await openTestDatabase();
    store = new CredentialStore(handle.db, generateKey());
    requested = 0;
    const factory = { poller: { lastResult: null, requestPoll: () => (requested += 1) }, discovery: { lastResult: null }, stop: async () => undefined } as unknown as Factory;
    app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: store, factory: new FactoryHost({ started: true, factory }) });
    secret = await ensureWebhookSecret(store);
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  it('makes a secret once and keeps it', async () => {
    expect(secret.length).toBeGreaterThanOrEqual(40);
    expect(await ensureWebhookSecret(store)).toBe(secret);
  });

  it('asks the poller to look at once when a work item changes', async () => {
    const response = await deliver(basic(secret));

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ result: 'poll requested' });
    expect(requested).toBe(1);
    expect(await webhookStatus(handle.db, store, Date.now())).toMatchObject({ configured: true, receivedLastDay: 1, lastReceivedAt: expect.any(Number) });
  });

  it('accepts any username with the right secret, and other events without polling', async () => {
    expect((await deliver(basic(secret, 'anyone'))).statusCode).toBe(200);
    expect((await deliver(basic(secret), { eventType: 'git.push' })).json()).toEqual({ result: 'ignored' });
    expect((await deliver(basic(secret), {})).json()).toEqual({ result: 'ignored' });
    expect(requested).toBe(1);
  });

  it('refuses a missing or wrong secret and records nothing', async () => {
    for (const authorization of [undefined, basic('wrong'), basic(''), `Bearer ${secret}`, 'Basic !!!', basic(`${secret}x`)]) {
      expect((await deliver(authorization)).statusCode, String(authorization)).toBe(401);
    }
    expect(requested).toBe(0);
    expect((await webhookStatus(handle.db, store, Date.now())).receivedLastDay).toBe(0);
  });

  it('is off until a secret exists', async () => {
    await store.delete(WEBHOOK_SECRET_NAME);

    expect((await deliver(basic(secret))).statusCode).toBe(503);
    expect((await deliver(basic(''))).statusCode).toBe(503);
    expect(requested).toBe(0);
    expect((await webhookStatus(handle.db, store, Date.now())).configured).toBe(false);
  });

  it('never trusts the notification: it carries no work item into the factory', async () => {
    await deliver(basic(secret), { eventType: 'workitem.updated', resource: { workItemId: 42, fields: { 'System.Tags': 'factory:implement' } }, extra: 'x'.repeat(5_000) });

    const rows = await handle.db.query.webhookDeliveries.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ eventType: 'workitem.updated', resource: '42', result: 'poll requested', payload: null });
  });

  it('says so when the factory is not running', async () => {
    const idle = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: store });

    expect((await idle.inject({ method: 'POST', url: WEBHOOK_PATH, payload: { eventType: 'workitem.updated' }, headers: { authorization: basic(secret) } })).json()).toEqual({ result: 'factory not running' });
    await idle.close();
  });
});

describe('createSubscriptions', () => {
  it('creates one subscription per project and leaves existing ones alone', async () => {
    const hookUrl = 'https://factory.example.com/hooks/azure-devops';
    const ado = fakeAdo((request) => {
      if (request.method === 'GET' && request.url.pathname.endsWith('/_apis/hooks/subscriptions')) {
        return { json: { value: [{ id: 's1', eventType: 'workitem.updated', consumerInputs: { url: hookUrl }, publisherInputs: { projectId: 'id-Old' } }] } };
      }
      if (request.method === 'GET') {
        return { json: { id: `id-${decodeURIComponent(request.url.pathname.split('/').pop()!)}` } };
      }
      return { json: { id: 'new' } };
    });

    const results = await createSubscriptions(ado.client, ['Old', 'New One'], hookUrl, 'the-secret');

    expect(results).toEqual([
      { project: 'Old', outcome: 'already there' },
      { project: 'New One', outcome: 'created' },
    ]);
    const posts = ado.requests.filter((request) => request.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toMatchObject({
      publisherId: 'tfs',
      eventType: 'workitem.updated',
      consumerId: 'webHooks',
      consumerActionId: 'httpRequest',
      publisherInputs: { projectId: 'id-New One' },
      consumerInputs: { url: hookUrl, basicAuthUsername: 'sigil-factory', basicAuthPassword: 'the-secret', resourceDetailsToSend: 'minimal' },
    });
  });
});

describe('Poller.requestPoll', () => {
  it('follows a running poll with exactly one more, however many requests arrive', async () => {
    let searches = 0;
    /** A promise with its resolve, for each of the first two searches: when it started, and its release. */
    const step = () => {
      let resolve: () => void = () => undefined;
      const promise = new Promise<void>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    };
    const started = [step(), step()];
    const held = [step(), step()];
    const source = {
      findTriggered: async () => {
        searches += 1;
        started[searches - 1]?.resolve();
        await held[searches - 1]?.promise;
        return [];
      },
    };
    const poller = new Poller(source, { consider: async () => ({ action: 'ignored' }) as never }, { intervalMs: 60_000, enabledProjects: () => ['Contoso Labs'] }, createLogger('silent'));

    poller.requestPoll();
    await started[0]!.promise;
    poller.requestPoll();
    poller.requestPoll();
    expect(searches).toBe(1);

    held[0]!.resolve();
    await started[1]!.promise;
    // The poll under way is the one that followed, held in its search. Once it is done, nothing follows it.
    const following = poller.pollOnce();
    held[1]!.resolve();
    await following;
    await poller.stop();
    expect(searches).toBe(2);
  });
});
