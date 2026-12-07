// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AuditIntegrity } from './integrity.js';

export interface AuditScheduleOptions {
  /** How long after start-up the first run is. */
  firstDelayMs?: number;
  /** How often the log is checked and exported after that. */
  intervalMs?: number;
  /** Replaceable for tests: runs `task` once after `ms`, or every `ms`, and returns how to cancel it. */
  later?: (task: () => void, ms: number) => () => void;
  every?: (task: () => void, ms: number) => () => void;
}

export interface AuditSchedule {
  /** Resolves once no run is under way. */
  idle(): Promise<void>;
  /** Clears the timers, stops a run that is under way at its next page, and waits for it. */
  stop(): Promise<void>;
}

const unref = <T extends { unref(): unknown }>(timer: T) => {
  // The timer alone must not keep the process alive.
  timer.unref();
  return timer;
};

/**
 * Checks the audit log's hash chain and exports what is new, shortly after start-up and
 * then once a day, for as long as the service runs. Like the retention policy it belongs
 * to the service, not to the factory, and it runs a minute before that policy does, so
 * that entries are exported before the policy looks for entries to remove. A run never
 * throws: what it finds is stored, logged and shown on the dashboard.
 */
export function scheduleAuditExport(integrity: Pick<AuditIntegrity, 'runScheduled'>, options: AuditScheduleOptions = {}): AuditSchedule {
  const later =
    options.later ??
    ((task, ms) => {
      const timer = unref(setTimeout(task, ms));
      return () => clearTimeout(timer);
    });
  const every =
    options.every ??
    ((task, ms) => {
      const timer = unref(setInterval(task, ms));
      return () => clearInterval(timer);
    });
  const stopping = new AbortController();
  let current: Promise<void> = Promise.resolve();

  const run = () => {
    current = current.then(() => integrity.runScheduled({ signal: stopping.signal })).catch(() => undefined);
  };
  const cancelFirst = later(run, options.firstDelayMs ?? 60_000);
  const cancelDaily = every(run, options.intervalMs ?? 24 * 60 * 60_000);

  return {
    idle: () => current,
    stop: async () => {
      cancelFirst();
      cancelDaily();
      stopping.abort();
      await current;
    },
  };
}
