// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Logger } from '../logger.js';
import type { RetentionRunner } from './runner.js';

/** The actor the scheduled run's audit entries are recorded under: the factory itself. */
export const SCHEDULE_ACTOR = 'factory';

export interface RetentionScheduleOptions {
  /** How long after start-up the first run is. */
  firstDelayMs?: number;
  /** How often the policy is applied after that. */
  intervalMs?: number;
  /** Replaceable for tests: runs `task` once after `ms`, or every `ms`, and returns how to cancel it. */
  later?: (task: () => void, ms: number) => () => void;
  every?: (task: () => void, ms: number) => () => void;
}

export interface RetentionSchedule {
  /** Resolves once no run is under way. */
  idle(): Promise<void>;
  /** Clears the timers, stops a run that is under way at its next batch, and waits for it. */
  stop(): Promise<void>;
}

const unref = <T extends { unref(): unknown }>(timer: T) => {
  // The timer alone must not keep the process alive.
  timer.unref();
  return timer;
};

/**
 * Applies the retention policy shortly after start-up and then once a day, for as long as
 * the service runs. It belongs to the service, not to the factory: records age whether or
 * not the factory has what it needs to start. A run that fails is logged and never thrown.
 */
export function scheduleRetention(retention: Pick<RetentionRunner, 'apply'>, logger: Pick<Logger, 'info' | 'warn'>, options: RetentionScheduleOptions = {}): RetentionSchedule {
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
    current = retention
      .apply(SCHEDULE_ACTOR, { signal: stopping.signal })
      .then((removed) => logger.info({ removed }, 'retention policy applied'))
      .catch((error: unknown) => logger.warn({ err: error }, 'could not apply the retention policy'));
  };
  const cancelFirst = later(run, options.firstDelayMs ?? 2 * 60_000);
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
