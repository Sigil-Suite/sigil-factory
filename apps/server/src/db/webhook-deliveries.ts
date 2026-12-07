// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { desc, gte, lt, sql } from 'drizzle-orm';
import type { DbExecutor } from './client.js';
import { webhookDeliveries } from './schema.js';

/** How many deliveries are kept for the health screen. */
export const KEPT_DELIVERIES = 500;
/** Every this many deliveries, those older than the last `KEPT_DELIVERIES` are removed. */
const PRUNE_EVERY = 50;

/**
 * The Azure DevOps service-hook notifications the factory has received: what each was and
 * what it led to, never what it carried. Kept for the health screen and for debugging, up to
 * the last `KEPT_DELIVERIES`; the retention policy may remove older ones sooner.
 */
export class WebhookDeliveries {
  constructor(private readonly db: DbExecutor) {}

  /** Records a delivery, and now and then removes those beyond the ones kept. */
  async record(delivery: { eventType: string; resource: string | null; result: string; receivedAt: number }): Promise<void> {
    const [stored] = await this.db
      .insert(webhookDeliveries)
      .values({ ...delivery, payload: null })
      .returning({ id: webhookDeliveries.id });
    // An insert answers with the row it wrote.
    const { id } = stored!;
    if (id % PRUNE_EVERY === 0) {
      await this.db.delete(webhookDeliveries).where(lt(webhookDeliveries.id, id - KEPT_DELIVERIES));
    }
  }

  /** When the latest delivery was received, or null when none has been. */
  async lastReceivedAt(): Promise<number | null> {
    const [latest] = await this.db.select({ receivedAt: webhookDeliveries.receivedAt }).from(webhookDeliveries).orderBy(desc(webhookDeliveries.id)).limit(1);
    return latest?.receivedAt ?? null;
  }

  /** How many deliveries were received at `since` or later. */
  async countSince(since: number): Promise<number> {
    const [counted] = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(webhookDeliveries)
      .where(gte(webhookDeliveries.receivedAt, since));
    // A count answers with one row, whatever it counted.
    return Number(counted!.count);
  }
}
