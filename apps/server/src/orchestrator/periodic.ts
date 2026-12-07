// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * Runs a task on a timer, and on demand, never two at once: a run asked for while one is
 * under way gets that run instead. The poller, the pull request watcher, discovery and the
 * worker each keep one, so that a slow run is never overlapped by the next tick of its timer.
 */
export class Periodic<T> {
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<T> | null = null;
  /** Set when a run was requested while one was under way, so that another follows it. */
  private again = false;

  constructor(private readonly task: () => Promise<T>) {}

  /** True while a run is under way. */
  get running(): boolean {
    return this.inFlight !== null;
  }

  /** Starts the timer and runs the task at once. Starting it again while it runs does nothing. */
  start(intervalMs: number): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => void this.run(), intervalMs);
    void this.run();
  }

  /** Stops the timer and waits for a run that is under way. Nothing follows it. */
  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.again = false;
    await this.inFlight?.catch(() => undefined);
  }

  /** Runs the task now. If a run is under way, returns that one instead of starting another. */
  run(): Promise<T> {
    this.inFlight ??= this.task().finally(() => {
      this.inFlight = null;
      if (this.again) {
        this.again = false;
        void this.run();
      }
    });
    return this.inFlight;
  }

  /**
   * Asks for a run without waiting for it. Something that happened during a run may have
   * been missed by it, so one more run follows; any number of requests during a run lead
   * to a single extra one.
   */
  request(): void {
    if (this.inFlight) {
      this.again = true;
      return;
    }
    void this.run();
  }
}
