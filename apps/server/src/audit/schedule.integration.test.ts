// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditLog } from '../db/audit.js';
import type { DbHandle } from '../db/client.js';
import { openTestDatabase } from '../db/testing.js';
import { AuditIntegrity } from './integrity.js';
import { scheduleAuditExport, type AuditSchedule } from './schedule.js';

/** Timers a test fires by hand, in place of waiting a minute and then a day. */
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

describe('the audit check and export schedule', () => {
  let handle: DbHandle;
  let folder: string;
  let schedule: AuditSchedule | null;
  let errors: string[];
  const logger = { info: () => undefined, error: (_fields: unknown, message?: string) => void errors.push(message ?? '') };
  const jsonl = () => fs.readdirSync(folder).filter((name) => name.endsWith('.jsonl'));

  beforeEach(async () => {
    handle = await openTestDatabase();
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-audit-schedule-'));
    schedule = null;
    errors = [];
  });

  afterEach(async () => {
    await schedule?.stop();
    handle.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it('checks and exports a minute after start-up and then once a day, with no factory running', async () => {
    const { timers, later, every } = fakeTimers();
    const integrity = new AuditIntegrity({ db: handle.db, logger });
    await integrity.setExportFolder(folder, 'admin-command');
    schedule = scheduleAuditExport(integrity, { later, every });

    // A minute, so that it runs before the retention policy, which waits two.
    expect(timers.map((timer) => [timer.kind, timer.ms])).toEqual([
      ['later', 60_000],
      ['every', 24 * 60 * 60_000],
    ]);
    expect(jsonl()).toEqual([]);

    timers[0]!.task();
    await schedule.idle();
    expect(jsonl()).toHaveLength(1);
    expect((await integrity.status()).verification).toMatchObject({ ok: true, entries: 1 });

    // The daily run exports what has been written since, and nothing when nothing has.
    await new AuditLog(handle.db).record({ actor: 'ana', action: 'queue.pause' });
    timers[1]!.task();
    await schedule.idle();
    expect(jsonl()).toHaveLength(2);
    timers[1]!.task();
    await schedule.idle();
    expect(jsonl()).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  it('checks the chain even when nothing is exported', async () => {
    const { timers, later, every } = fakeTimers();
    const integrity = new AuditIntegrity({ db: handle.db, logger });
    schedule = scheduleAuditExport(integrity, { later, every });

    timers[0]!.task();
    await schedule.idle();
    expect((await integrity.status()).verification).toMatchObject({ ok: true, against: null });
    expect((await integrity.status()).export.folder).toBeNull();
  });

  it('logs a run that fails and runs again the next day', async () => {
    const { timers, later, every } = fakeTimers();
    const integrity = new AuditIntegrity({ db: handle.db, logger });
    await integrity.setExportFolder(folder, 'admin-command');
    fs.rmSync(folder, { recursive: true, force: true });
    schedule = scheduleAuditExport(integrity, { later, every });

    timers[0]!.task();
    await schedule.idle();
    expect(errors.some((message) => message.includes('the audit log could not be exported'))).toBe(true);
    expect((await integrity.status()).export.failure).not.toBeNull();

    fs.mkdirSync(folder);
    timers[1]!.task();
    await schedule.idle();
    expect(jsonl()).toHaveLength(1);
    expect((await integrity.status()).export.failure).toBeNull();
  });

  it('survives a run that throws something unexpected', async () => {
    const { timers, later, every } = fakeTimers();
    let runs = 0;
    schedule = scheduleAuditExport(
      {
        runScheduled: async () => {
          runs += 1;
          throw new Error('unexpected');
        },
      },
      { later, every },
    );

    timers[0]!.task();
    timers[1]!.task();
    await schedule.idle();
    expect(runs).toBe(2);
  });

  it('stops: the timers are cleared and a run under way ends at its next page', async () => {
    const { timers, later, every } = fakeTimers();
    const log = new AuditLog(handle.db);
    for (let index = 0; index < 6; index += 1) {
      await log.record({ actor: 'ana', action: 'queue.pause' });
    }
    let pages = 0;
    const integrity = new AuditIntegrity({ db: handle.db, logger, pageSize: 1, pause: async () => void (pages += 1) });
    schedule = scheduleAuditExport(integrity, { later, every });

    timers[0]!.task();
    await schedule.stop();

    expect(timers.every((timer) => timer.cancelled)).toBe(true);
    // Six entries a page at a time would be six pages; it stopped after the first.
    expect(pages).toBe(1);
    // The check that was cut short stored nothing, and logged nothing as a failure.
    expect((await integrity.status()).verification).toBeNull();
    expect(errors).toEqual([]);
  });

  it('runs on timers of its own a minute after start-up and then daily, which do not keep the process alive and end when it stops', async () => {
    vi.useFakeTimers();
    try {
      const timeout = vi.spyOn(globalThis, 'setTimeout');
      const interval = vi.spyOn(globalThis, 'setInterval');
      let runs = 0;
      schedule = scheduleAuditExport({ runScheduled: async () => void (runs += 1) });

      const timers = [...timeout.mock.results, ...interval.mock.results].map((result) => result.value as NodeJS.Timeout);
      expect(timers.map((timer) => timer.hasRef())).toEqual([false, false]);

      await vi.advanceTimersByTimeAsync(59_999);
      expect(runs).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(runs).toBe(1);
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000 - 60_000);
      expect(runs).toBe(2);

      await schedule.stop();
      schedule = null;
      await vi.advanceTimersByTimeAsync(3 * 24 * 60 * 60_000);
      expect(runs).toBe(2);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
});
