// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { RunLock } from './run-lock.js';

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
};

describe('RunLock', () => {
  it('lets one call chain hold a key at a time, in the order they asked', async () => {
    const lock = new RunLock();
    const order: string[] = [];
    const first = gate();
    const a = lock.with('run', async () => {
      order.push('a in');
      await first.opened;
      order.push('a out');
    });
    const b = lock.with('run', async () => void order.push('b'));
    const other = lock.with('other run', async () => void order.push('other'));
    await other;
    expect(order).toEqual(['a in', 'other']);
    expect(lock.busy('run')).toBe(true);
    first.open();
    await Promise.all([a, b]);
    expect(order).toEqual(['a in', 'other', 'a out', 'b']);
    expect(lock.busy('run')).toBe(false);
  });

  it('lets a holder in again for the key it holds, without waiting on itself', async () => {
    const lock = new RunLock();
    const seen: boolean[] = [];
    const result = await lock.with('run', async () => {
      seen.push(lock.busy('run'));
      return lock.with('run', async () => lock.with('run', async () => 7));
    });
    expect(result).toBe(7);
    expect(seen).toEqual([false]);
  });

  it('lets the key go when the holder throws', async () => {
    const lock = new RunLock();
    await expect(lock.with('run', async () => Promise.reject(new Error('it broke')))).rejects.toThrow('it broke');
    expect(lock.busy('run')).toBe(false);
    expect(await lock.with('run', async () => 'next')).toBe('next');
  });
});
