// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DbHandle } from '../db/client.js';
import { auditLog, webhookDeliveries } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { RetentionRunner } from './runner.js';
import { scheduleRetention, type RetentionSchedule } from './schedule.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 24, 12);

/** Timers a test fires by hand, in place of waiting two minutes and then a day. */
function fakeTimers() {
  const timers: { kind: 'later' | 'every'; ms: number; task: () => void; cancelled: boolean }[] = [];
  const add = (kind: 'later' | 'every') => (task: () => void, ms: number) => {
    const timer = { kind, ms, task, cancelled: false };
    timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  };
  return { timers, later: add('later'), every: add('every') };
}

describe('the retention schedule', () => {
  let handle: DbHandle;
  let schedule: RetentionSchedule | null;
  let warnings: unknown[];
  let applied: unknown[];
  const logger = { info: (fields: unknown) => void applied.push(fields), warn: (fields: unknown) => void warnings.push(fields) };
  const oldDelivery = () => handle.db.insert(webhookDeliveries).values({ eventType: 'workitem.updated', resource: '42', result: 'accepted', payload: null, receivedAt: NOW - 8 * DAY });

  beforeEach(async () => {
    handle = await openTestDatabase();
    schedule = null;
    warnings = [];
    applied = [];
    await new SettingsRepository(handle.db).setRetentionPeriod('webhooks', 7);
  });

  afterEach(async () => {
    await schedule?.stop();
    handle.close();
  });

  it('applies the policy shortly after start-up and then once a day, as the factory, with no factory running', async () => {
    const { timers, later, every } = fakeTimers();
    await oldDelivery();
    // Nothing here starts a factory: the schedule needs only the database.
    schedule = scheduleRetention(new RetentionRunner({ db: handle.db, now: () => NOW }), logger as never, { later, every });

    expect(timers.map((timer) => [timer.kind, timer.ms])).toEqual([
      ['later', 2 * 60_000],
      ['every', 24 * 60 * 60_000],
    ]);
    expect(await handle.db.select().from(webhookDeliveries)).toHaveLength(1);

    timers[0]!.task();
    await schedule.idle();
    expect(await handle.db.select().from(webhookDeliveries)).toHaveLength(0);
    expect(await handle.db.select().from(auditLog)).toMatchObject([{ actor: 'factory', action: 'retention.apply', detail: { webhooks: 1 } }]);
    expect(applied).toEqual([{ removed: { transcripts: 0, jobs: 0, webhooks: 1, audit: 0, workspaces: 0 } }]);

    // The daily run finds what has aged since.
    await oldDelivery();
    timers[1]!.task();
    await schedule.idle();
    expect(await handle.db.select().from(webhookDeliveries)).toHaveLength(0);
    expect(await handle.db.select().from(auditLog)).toHaveLength(2);
    expect(warnings).toEqual([]);
  });

  it('stops a run that is under way when the service stops, and waits for it', async () => {
    const { timers, later, every } = fakeTimers();
    let signal: AbortSignal | undefined;
    let finish: () => void = () => undefined;
    const slow = {
      apply: (_actor: string, options?: { signal?: AbortSignal }) => {
        signal = options?.signal;
        return new Promise<never>((_resolve, reject) => {
          finish = () => reject(new Error('stopped'));
        });
      },
    };
    schedule = scheduleRetention(slow, logger as never, { later, every });
    timers[0]!.task();
    expect(signal?.aborted).toBe(false);

    let stopped = false;
    const stopping = schedule.stop().then(() => {
      stopped = true;
    });
    expect(signal?.aborted).toBe(true);
    await Promise.resolve();
    expect(stopped).toBe(false);
    finish();
    await stopping;
    expect(stopped).toBe(true);
  });

  it('clears both timers when the service stops', async () => {
    const { timers, later, every } = fakeTimers();
    schedule = scheduleRetention(new RetentionRunner({ db: handle.db }), logger as never, { later, every });

    await schedule.stop();
    expect(timers.map((timer) => timer.cancelled)).toEqual([true, true]);
    expect(applied).toEqual([]);
  });

  it('logs a run that fails and never throws into the service', async () => {
    const { timers, later, every } = fakeTimers();
    const failing = { apply: async () => Promise.reject(new Error('the database is locked')) };
    schedule = scheduleRetention(failing, logger as never, { later, every });

    expect(() => timers[0]!.task()).not.toThrow();
    await schedule.idle();
    expect(warnings).toHaveLength(1);
    expect((warnings[0] as { err: Error }).err.message).toBe('the database is locked');
  });

  it('runs on timers of its own two minutes after start-up and then daily, which do not keep the process alive and end when it stops', async () => {
    vi.useFakeTimers();
    try {
      const timeout = vi.spyOn(globalThis, 'setTimeout');
      const interval = vi.spyOn(globalThis, 'setInterval');
      const actors: string[] = [];
      schedule = scheduleRetention({ apply: async (actor) => (actors.push(actor), { transcripts: 0, jobs: 0, webhooks: 0, audit: 0, workspaces: 0 }) }, logger as never);

      const timers = [...timeout.mock.results, ...interval.mock.results].map((result) => result.value as NodeJS.Timeout);
      expect(timers.map((timer) => timer.hasRef())).toEqual([false, false]);

      await vi.advanceTimersByTimeAsync(2 * 60_000 - 1);
      expect(actors).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(actors).toEqual(['factory']);
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000 - 2 * 60_000);
      expect(actors).toEqual(['factory', 'factory']);

      await schedule.stop();
      schedule = null;
      await vi.advanceTimersByTimeAsync(3 * 24 * 60 * 60_000);
      expect(actors).toHaveLength(2);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
});
