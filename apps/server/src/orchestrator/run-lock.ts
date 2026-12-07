// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * One holder at a time for each key, in this process: what a Feature run uses so that two
 * callers (the worker telling the run a job ended, the stuck-tag repair, a restart) never move
 * the same run on at once. A holder that calls itself again for the same key (a merge that moves
 * the run on, which merges the next story) goes straight in: the key is held by the call chain,
 * not by a caller, so it never waits on itself. The key is let go when the holder's work ends,
 * whether it returned or threw.
 *
 * Across processes this guards nothing: what must hold there is claimed in SQL as well.
 */
export class RunLock {
  /** For each key held or waited on, the end of the last holder in the queue. */
  private readonly tails = new Map<string, Promise<void>>();
  /** The keys the current call chain holds. */
  private readonly holding = new AsyncLocalStorage<ReadonlySet<string>>();

  /** Runs `work` once no other call chain holds `key`, holding it meanwhile. */
  async with<T>(key: string, work: () => Promise<T>): Promise<T> {
    const held = this.holding.getStore();
    if (held?.has(key)) {
      return work();
    }
    const before = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => (release = resolve));
    const tail = before.then(() => mine);
    this.tails.set(key, tail);
    await before;
    try {
      return await this.holding.run(new Set([...(held ?? []), key]), work);
    } finally {
      release();
      if (this.tails.get(key) === tail) {
        this.tails.delete(key);
      }
    }
  }

  /** Whether a call chain other than this one holds `key`, or waits for it, now. */
  busy(key: string): boolean {
    return this.tails.has(key) && !this.holding.getStore()?.has(key);
  }
}
