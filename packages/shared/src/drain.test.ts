// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { DRAIN_MINUTES, drainAbout, drainBanner, drainDeadlinePassed, MAX_DRAIN_REASON, newDrain, parseDrainMinutes, parseDrainReason, parseDrainRequest, parseDrainState, type DrainState } from './drain.js';
import { localTime } from './time-zone.js';

const at = (iso: string) => Date.parse(iso);
const START = at('2026-11-26T09:42:00Z');
const MINUTE = 60_000;
const drain = (over: Partial<DrainState> = {}): DrainState => ({ ...newDrain(START, 30, 'dana', 'Upgrading to 1.4'), ...over });

describe('the deadline in minutes', () => {
  it.each([
    [30, 30],
    ['1', 1],
    [' 240 ', 240],
  ])('takes %j', (value, minutes) => {
    expect(parseDrainMinutes(value)).toEqual({ ok: true, value: minutes });
  });

  it.each([0, 241, 2.5, -3, '', 'soon', '30m', null, undefined, true])('refuses %j', (value) => {
    expect(parseDrainMinutes(value)).toEqual({ ok: false, error: 'The deadline is a whole number of minutes from 1 to 240.' });
  });

  it('waits 30 minutes unless told otherwise', () => {
    expect(DRAIN_MINUTES.default).toBe(30);
  });
});

describe('the reason', () => {
  it('is trimmed, and none when it is left out or blank', () => {
    expect(parseDrainReason('  Upgrading  ')).toEqual({ ok: true, value: 'Upgrading' });
    expect(parseDrainReason('   ')).toEqual({ ok: true, value: null });
    expect(parseDrainReason(undefined)).toEqual({ ok: true, value: null });
    expect(parseDrainReason(null)).toEqual({ ok: true, value: null });
  });

  it('is text of at most 200 characters', () => {
    expect(parseDrainReason('x'.repeat(MAX_DRAIN_REASON))).toEqual({ ok: true, value: 'x'.repeat(200) });
    expect(parseDrainReason('x'.repeat(MAX_DRAIN_REASON + 1))).toEqual({ ok: false, error: 'The reason is at most 200 characters.' });
    expect(parseDrainReason(7)).toEqual({ ok: false, error: 'The reason is text.' });
  });
});

describe('a request to start a drain', () => {
  it('takes the deadline and the reason, with 30 minutes and no reason when they are left out', () => {
    expect(parseDrainRequest({ deadlineMinutes: 45, reason: 'Upgrade' })).toEqual({ ok: true, value: { minutes: 45, reason: 'Upgrade' } });
    expect(parseDrainRequest({})).toEqual({ ok: true, value: { minutes: 30, reason: null } });
    expect(parseDrainRequest(undefined)).toEqual({ ok: true, value: { minutes: 30, reason: null } });
    expect(parseDrainRequest([5])).toEqual({ ok: true, value: { minutes: 30, reason: null } });
  });

  it('says what is wrong with it', () => {
    expect(parseDrainRequest({ deadlineMinutes: 0 })).toEqual({ ok: false, error: 'The deadline is a whole number of minutes from 1 to 240.' });
    expect(parseDrainRequest({ reason: 3 })).toEqual({ ok: false, error: 'The reason is text.' });
  });
});

describe('a drain as stored', () => {
  it('is read back as it was written', () => {
    expect(parseDrainState(JSON.stringify(drain()))).toEqual(drain());
    expect(parseDrainState(JSON.stringify(drain({ reason: null })))).toEqual(drain({ reason: null }));
  });

  it.each([undefined, null, '', 'not json', 'null', '7', JSON.stringify({ startedAt: 1, deadline: 2, by: 'x' }), JSON.stringify({ startedAt: '1', deadline: 2, by: 'x', reason: null }), JSON.stringify({ startedAt: 1, deadline: 2, by: 3, reason: null })])(
    'is none for %j',
    (text) => {
      expect(parseDrainState(text)).toBeNull();
    },
  );

  it('ends its wait the given number of minutes after it starts', () => {
    expect(newDrain(START, 30, 'admin-command', null)).toEqual({ startedAt: START, deadline: START + 30 * MINUTE, by: 'admin-command', reason: null });
  });
});

describe('the deadline', () => {
  it('has passed from the minute it names on', () => {
    expect(drainDeadlinePassed(drain(), START + 30 * MINUTE - 1)).toBe(false);
    expect(drainDeadlinePassed(drain(), START + 30 * MINUTE)).toBe(true);
  });
});

describe('the words', () => {
  it('give the time of day in the factory’s time zone', () => {
    expect(localTime(at('2026-11-26T10:12:00Z'), 'UTC')).toBe('10:12');
    expect(localTime(at('2026-11-26T10:12:00Z'), 'America/New_York')).toBe('05:12');
    expect(localTime(at('2026-11-26T23:59:59Z'), 'Asia/Kolkata')).toBe('05:29');
  });

  it('say how many jobs are finishing, and by when', () => {
    expect(drainBanner(drain(), 2, START, 'America/New_York')).toBe('Draining: 2 jobs finishing before a stop (deadline 05:12)');
    expect(drainBanner(drain(), 1, START, 'UTC')).toBe('Draining: 1 job finishing before a stop (deadline 10:12)');
  });

  it('say when nothing is left running', () => {
    expect(drainBanner(drain(), 0, START, 'UTC')).toBe('Drained: no job is running, and none starts before a stop (deadline 10:12)');
  });

  it('say when the deadline has passed and what is left is being cancelled', () => {
    expect(drainBanner(drain(), 1, START + 30 * MINUTE, 'UTC')).toBe('Draining: the deadline (10:12) has passed, so 1 job still running is being cancelled');
    expect(drainBanner(drain(), 3, START + 31 * MINUTE, 'UTC')).toBe('Draining: the deadline (10:12) has passed, so 3 jobs still running are being cancelled');
  });

  it('say who started it, why, and what it does', () => {
    expect(drainAbout(drain(), 'UTC')).toBe(
      'Started by dana at 09:42. The reason given: "Upgrading to 1.4". No queued job starts; polling and webhooks still queue work, and running jobs carry on. At the deadline, 10:12, the factory cancels what is still running, as a stop does. The drain ends when the factory starts again, or when an administrator calls it off. Times are in UTC, the factory\'s time zone.',
    );
    expect(drainAbout(drain({ reason: null }), 'UTC')).toContain('Started by dana at 09:42. No reason was given.');
  });
});
