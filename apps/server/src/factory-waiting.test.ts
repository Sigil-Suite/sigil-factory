// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { retryWhileWaiting, startReporter, WAITING_RETRY_MS, type StartLog, type StartOutcome, type WaitingTimers } from './factory-waiting.js';

/** Timers that fire only when told. */
class ManualTimers implements WaitingTimers {
  callbacks = new Map<number, { callback: () => void; ms: number }>();
  private next = 1;
  setInterval(callback: () => void, ms: number) {
    const handle = this.next++;
    this.callbacks.set(handle, { callback, ms });
    return handle;
  }
  clearInterval(handle: unknown) {
    this.callbacks.delete(handle as number);
  }
  fire() {
    for (const { callback } of [...this.callbacks.values()]) {
      callback();
    }
  }
}

const RUNNING: StartOutcome = { started: true };
const waiting = (reason: string): StartOutcome => ({ started: false, reason });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A host that answers each try with the next of `answers`, staying with the last. */
class FakeHost {
  tries = 0;
  constructor(
    public current: StartOutcome,
    private readonly answers: (StartOutcome | Error | Promise<StartOutcome>)[],
  ) {}
  async ensureStarted(): Promise<StartOutcome> {
    const answer = this.answers[Math.min(this.tries, this.answers.length - 1)]!;
    this.tries += 1;
    if (answer instanceof Error) {
      throw answer;
    }
    this.current = await answer;
    return this.current;
  }
}

describe('startReporter', () => {
  const recorder = () => {
    const said: [string, unknown, string?][] = [];
    const logger: StartLog = {
      info: (message) => void said.push(['info', message]),
      warn: (fields, message) => void said.push(['warn', fields, message]),
    };
    return { said, report: startReporter(logger) };
  };

  it('says why the factory waits once for each reason, and that it runs once', () => {
    const { said, report } = recorder();
    report(waiting('no Azure DevOps organization URL is set'));
    report(waiting('no Azure DevOps organization URL is set'));
    report(waiting('Azure DevOps is set to use the service principal, but none is stored'));
    report(waiting('Azure DevOps is set to use the service principal, but none is stored'));
    report(RUNNING);
    report(RUNNING);

    expect(said).toEqual([
      ['warn', { reason: 'no Azure DevOps organization URL is set' }, 'the factory is not running: it will not look for work until what is missing is provided'],
      ['warn', { reason: 'Azure DevOps is set to use the service principal, but none is stored' }, 'the factory is not running: it will not look for work until what is missing is provided'],
      ['info', 'the factory is running'],
    ]);
  });

  it('says the reason again when it comes back after another', () => {
    const { said, report } = recorder();
    report(waiting('a'));
    report(waiting('b'));
    report(waiting('a'));

    expect(said.map((entry) => (entry[1] as { reason: string }).reason)).toEqual(['a', 'b', 'a']);
  });
});

describe('retryWhileWaiting', () => {
  it('tries every 30 seconds while the factory waits, and stops once it runs', async () => {
    const timers = new ManualTimers();
    const host = new FakeHost(waiting('none stored'), [waiting('none stored'), RUNNING]);
    retryWhileWaiting(host, () => undefined, { timers });

    expect([...timers.callbacks.values()].map((each) => each.ms)).toEqual([WAITING_RETRY_MS]);
    timers.fire();
    await settle();
    expect(host.tries).toBe(1);
    expect(timers.callbacks.size).toBe(1);

    timers.fire();
    await settle();
    expect(host.tries).toBe(2);
    expect(timers.callbacks.size).toBe(0);
  });

  it('does nothing for a factory that is running', () => {
    const timers = new ManualTimers();
    const retry = retryWhileWaiting(new FakeHost(RUNNING, [RUNNING]), () => undefined, { timers });

    expect(timers.callbacks.size).toBe(0);
    retry.stop();
  });

  it('makes one try at a time', async () => {
    const timers = new ManualTimers();
    let finish!: (result: StartOutcome) => void;
    const slow = new Promise<StartOutcome>((resolve) => (finish = resolve));
    const host = new FakeHost(waiting('none stored'), [slow, waiting('none stored')]);
    retryWhileWaiting(host, () => undefined, { timers });

    timers.fire();
    timers.fire();
    expect(host.tries).toBe(1);
    finish(waiting('none stored'));
    await settle();
    timers.fire();
    expect(host.tries).toBe(2);
  });

  it('says what went wrong with a try, and keeps trying', async () => {
    const timers = new ManualTimers();
    const errors: unknown[] = [];
    const host = new FakeHost(waiting('none stored'), [new Error('the database is busy'), RUNNING]);
    retryWhileWaiting(host, (error) => errors.push(error), { timers });

    timers.fire();
    await settle();
    expect(errors).toEqual([new Error('the database is busy')]);
    timers.fire();
    await settle();
    expect(timers.callbacks.size).toBe(0);
  });

  it('stops when asked, as the service stops', () => {
    const timers = new ManualTimers();
    const retry = retryWhileWaiting(new FakeHost(waiting('none stored'), [waiting('none stored')]), () => undefined, { timers });

    retry.stop();
    retry.stop();
    expect(timers.callbacks.size).toBe(0);
  });

  it('does not keep the service alive by itself with the real timers', () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    try {
      const retry = retryWhileWaiting(new FakeHost(waiting('none stored'), [waiting('none stored')]), () => undefined, { intervalMs: 60_000 });

      expect(setIntervalSpy).toHaveBeenCalledTimes(1);
      expect(setIntervalSpy.mock.calls[0]![1]).toBe(60_000);
      expect((setIntervalSpy.mock.results[0]!.value as NodeJS.Timeout).hasRef()).toBe(false);
      retry.stop();
    } finally {
      setIntervalSpy.mockRestore();
    }
  });
});
