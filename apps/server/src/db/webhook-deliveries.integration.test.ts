// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { asc, count } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from './client.js';
import { webhookDeliveries } from './schema.js';
import { openTestDatabase } from './testing.js';
import { KEPT_DELIVERIES, WebhookDeliveries } from './webhook-deliveries.js';

describe('WebhookDeliveries', () => {
  let handle: DbHandle;
  let deliveries: WebhookDeliveries;

  beforeEach(async () => {
    handle = await openTestDatabase();
    deliveries = new WebhookDeliveries(handle.db);
  });

  afterEach(() => handle.close());

  it('records what a delivery was and what it led to, never what it carried, and says when the last came and how many since a time', async () => {
    expect(await deliveries.lastReceivedAt()).toBeNull();
    expect(await deliveries.countSince(0)).toBe(0);

    await deliveries.record({ eventType: 'workitem.updated', resource: '42', result: 'poll requested', receivedAt: 1_000 });
    await deliveries.record({ eventType: 'git.push', resource: null, result: 'ignored', receivedAt: 2_000 });

    expect(await handle.db.select().from(webhookDeliveries).orderBy(asc(webhookDeliveries.id))).toEqual([
      { id: 1, eventType: 'workitem.updated', resource: '42', result: 'poll requested', payload: null, receivedAt: 1_000 },
      { id: 2, eventType: 'git.push', resource: null, result: 'ignored', payload: null, receivedAt: 2_000 },
    ]);
    expect(await deliveries.lastReceivedAt()).toBe(2_000);
    expect(await deliveries.countSince(1_500)).toBe(1);
    expect(await deliveries.countSince(1_000)).toBe(2);
  });

  it('keeps only the newest deliveries, removing the older ones every fifty', async () => {
    const total = KEPT_DELIVERIES + 100;
    for (let received = 1; received <= total; received += 1) {
      await deliveries.record({ eventType: 'workitem.updated', resource: null, result: 'poll requested', receivedAt: received });
    }

    const [kept] = await handle.db.select({ rows: count() }).from(webhookDeliveries);
    const [oldest] = await handle.db.select({ receivedAt: webhookDeliveries.receivedAt }).from(webhookDeliveries).orderBy(asc(webhookDeliveries.id)).limit(1);
    // The last delivery made it the 600th: every one older than the newest 500 before it went.
    expect(kept?.rows).toBe(KEPT_DELIVERIES + 1);
    expect(oldest?.receivedAt).toBe(total - KEPT_DELIVERIES);
    expect(await deliveries.lastReceivedAt()).toBe(total);
  });
});
