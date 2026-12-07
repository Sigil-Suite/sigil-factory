// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/** How a try to start the factory went, as far as this needs it: a `FactoryStart`. */
export type StartOutcome = { started: true } | { started: false; reason: string };

/** Where the outcome is said: the service's logger. */
export interface StartLog {
  info(message: string): void;
  warn(fields: { reason: string }, message: string): void;
}

/** How often a factory that could not start tries again: storing what it lacked starts it within this, however it was stored. */
export const WAITING_RETRY_MS = 30_000;

/**
 * Says how each try to start the factory went, without saying the same thing twice: that it
 * runs, once, and why it does not, once for each reason, so that a factory that keeps waiting
 * for a credential does not fill the log every half minute.
 */
export function startReporter(logger: StartLog): (result: StartOutcome) => void {
  let said: string | null = null;
  return (result) => {
    const now = result.started ? 'running' : `waiting: ${result.reason}`;
    if (now === said) {
      return;
    }
    said = now;
    if (result.started) {
      logger.info('the factory is running');
    } else {
      logger.warn({ reason: result.reason }, 'the factory is not running: it will not look for work until what is missing is provided');
    }
  };
}

export interface WaitingTimers {
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

const REAL_TIMERS: WaitingTimers = {
  setInterval: (callback, ms) => {
    const handle = setInterval(callback, ms);
    // A factory that waits does not keep the process alive by itself.
    handle.unref();
    return handle;
  },
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

/**
 * While the factory has not started, tries to start it again every `intervalMs`. The
 * dashboard starts a waiting factory as soon as it stores what was missing; this covers what
 * the service cannot hear of, such as a credential stored with the admin command, which
 * writes from a process of its own. It stops trying once the factory runs, and on `stop`.
 */
export function retryWhileWaiting(
  host: { readonly current: StartOutcome; ensureStarted(): Promise<StartOutcome> },
  onError: (error: unknown) => void,
  { intervalMs = WAITING_RETRY_MS, timers = REAL_TIMERS }: { intervalMs?: number; timers?: WaitingTimers } = {},
): { stop(): void } {
  let handle: unknown = null;
  let trying = false;
  const stop = () => {
    if (handle !== null) {
      timers.clearInterval(handle);
      handle = null;
    }
  };
  if (host.current.started) {
    return { stop };
  }
  handle = timers.setInterval(() => {
    // One try at a time: a slow one is not overtaken by the next.
    if (trying) {
      return;
    }
    trying = true;
    host
      .ensureStarted()
      .then((result) => {
        if (result.started) {
          stop();
        }
      }, onError)
      .finally(() => {
        trying = false;
      });
  }, intervalMs);
  return { stop };
}
