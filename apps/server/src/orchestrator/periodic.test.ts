// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Periodic } from './periodic.js';

/** A task that does not finish until the test lets it, and counts how often it started. */
function heldTask() {
  let starts = 0;
  const releases: (() => void)[] = [];
  const task = () => {
    starts += 1;
    return new Promise<number>((resolve) => releases.push(() => resolve(starts)));
  };
  return { task, starts: () => starts, release: () => releases.shift()?.() };
}

describe('Periodic', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs at once and then on every tick, but never starts a run while one is under way', async () => {
    const held = heldTask();
    const periodic = new Periodic(held.task);

    periodic.start(1_000);
    expect(held.starts()).toBe(1);
    expect(periodic.running).toBe(true);

    // Two ticks pass while the first run is still going: neither starts another.
    await vi.advanceTimersByTimeAsync(2_500);
    expect(held.starts()).toBe(1);

    held.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(periodic.running).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(held.starts()).toBe(2);

    held.release();
    await periodic.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(held.starts()).toBe(2);
  });

  it('gives a run asked for during another the run that is under way', async () => {
    const held = heldTask();
    const periodic = new Periodic(held.task);

    const first = periodic.run();
    const second = periodic.run();
    expect(second).toBe(first);
    expect(held.starts()).toBe(1);

    held.release();
    expect(await second).toBe(1);
  });

  it('follows a run with one more when runs were requested during it, however many', async () => {
    const held = heldTask();
    const periodic = new Periodic(held.task);

    periodic.request();
    periodic.request();
    periodic.request();
    expect(held.starts()).toBe(1);

    held.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(held.starts()).toBe(2);
    held.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(held.starts()).toBe(2);
  });

  it('waits on stop for the run under way, and starts nothing after it', async () => {
    const held = heldTask();
    const periodic = new Periodic(held.task);
    periodic.start(1_000);
    periodic.request();

    let stopped = false;
    const stopping = periodic.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);

    held.release();
    await stopping;
    expect(stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(held.starts()).toBe(1);
  });

  it('does not start a second timer, and stops cleanly when it never started', async () => {
    const held = heldTask();
    const periodic = new Periodic(held.task);
    await periodic.stop();

    periodic.start(1_000);
    periodic.start(1_000);
    expect(vi.getTimerCount()).toBe(1);
    held.release();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(held.starts()).toBe(2);
    held.release();
    await periodic.stop();

    // Nothing runs after the stop: a second timer left behind would start a third run.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(held.starts()).toBe(2);
  });

  it('is free again after a run that failed', async () => {
    let calls = 0;
    const periodic = new Periodic(async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error('the first run fails');
      }
      return calls;
    });

    await expect(periodic.run()).rejects.toThrow('the first run fails');
    expect(periodic.running).toBe(false);
    expect(await periodic.run()).toBe(2);
  });
});
