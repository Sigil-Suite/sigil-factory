// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { parseDrainState, type DrainState, type RetentionRun } from '@sigil-factory/shared';
import { eq, inArray } from 'drizzle-orm';
import { parseLastRun, RETENTION_LAST_RUN_KEY } from '../retention/policy.js';
import type { DbExecutor } from './client.js';
import { operationalState } from './schema.js';

/** The key the queue's hold is kept under: `true` while new jobs are held. */
export const QUEUE_PAUSED_KEY = 'queue-paused';
/** The key the drain before a stop is kept under, as JSON (`DrainState`), while one is in force. */
export const DRAIN_KEY = 'drain';
/** The key the day a credential's coming expiry was last mentioned in chat is kept under. */
export const expiryNoticeKey = (credential: string) => `expiry-notice/${credential}`;

/** What holds the queue's jobs back: a pause, a drain, both or neither. */
export interface QueueHold {
  paused: boolean;
  drain: DrainState | null;
}

/**
 * What the factory keeps about its own running, as opposed to how it is configured: whether
 * the queue is held, whether a drain is in force, the day each credential's coming expiry was last mentioned, and when
 * the retention policy last ran. The audit export's progress and the last check of the
 * chain are kept here too, by `audit/store.ts`. It is the table `operational_state`, apart
 * from the settings, so that reading the settings (`SettingsRepository`) never reads it.
 */
export class OperationalState {
  constructor(
    private readonly db: DbExecutor,
    private readonly now: () => number = Date.now,
  ) {}

  /** The value kept under a key, or undefined when there is none. */
  async get(key: string): Promise<string | undefined> {
    const [row] = await this.db.select({ value: operationalState.value }).from(operationalState).where(eq(operationalState.key, key));
    return row?.value;
  }

  async put(key: string, value: string): Promise<void> {
    const updatedAt = this.now();
    await this.db.insert(operationalState).values({ key, value, updatedAt }).onConflictDoUpdate({ target: operationalState.key, set: { value, updatedAt } });
  }

  /** True while new jobs are held: tags are still queued, but no queued job starts. */
  async isQueuePaused(): Promise<boolean> {
    return (await this.get(QUEUE_PAUSED_KEY)) === 'true';
  }

  async setQueuePaused(paused: boolean): Promise<void> {
    await this.put(QUEUE_PAUSED_KEY, paused ? 'true' : 'false');
  }

  /** The drain in force, or null when there is none. */
  async getDrain(): Promise<DrainState | null> {
    return parseDrainState(await this.get(DRAIN_KEY));
  }

  async setDrain(drain: DrainState): Promise<void> {
    await this.put(DRAIN_KEY, JSON.stringify(drain));
  }

  /** Ends the drain in force, if there is one. */
  async clearDrain(): Promise<void> {
    await this.db.delete(operationalState).where(eq(operationalState.key, DRAIN_KEY));
  }

  /** Whether the queue is paused and the drain in force, read together in one statement, as the worker asks before it takes a job. */
  async queueHold(): Promise<QueueHold> {
    const rows = await this.db.select({ key: operationalState.key, value: operationalState.value }).from(operationalState).where(inArray(operationalState.key, [QUEUE_PAUSED_KEY, DRAIN_KEY]));
    const value = (key: string) => rows.find((row) => row.key === key)?.value;
    return { paused: value(QUEUE_PAUSED_KEY) === 'true', drain: parseDrainState(value(DRAIN_KEY)) };
  }

  /** The day (`YYYY-MM-DD`) a credential's coming expiry was last mentioned in chat. */
  async getExpiryNoticeDay(credential: string): Promise<string | null> {
    return (await this.get(expiryNoticeKey(credential))) ?? null;
  }

  async setExpiryNoticeDay(credential: string, day: string): Promise<void> {
    await this.put(expiryNoticeKey(credential), day);
  }

  /** When the retention policy was last applied and what that removed; null before the first time. */
  async getRetentionLastRun(): Promise<RetentionRun | null> {
    return parseLastRun(await this.get(RETENTION_LAST_RUN_KEY));
  }

  async setRetentionLastRun(run: RetentionRun): Promise<void> {
    await this.put(RETENTION_LAST_RUN_KEY, JSON.stringify(run));
  }
}
