// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { addDays, dayContaining, daysUpTo, localDate, localTimeZone, parseTimeZone, sameTimeZone, startOfDate, startOfDay, timeZoneNames, UTC, zoneInEffect } from './time-zone.js';

const HOUR = 3_600_000;
const MINUTE = 60_000;
const at = (iso: string) => Date.parse(iso);
/** How long a date lasts in a zone: from its first instant to the next date's. */
const length = (date: string, zone: string) => startOfDate(addDays(date, 1), zone)! - startOfDate(date, zone)!;

describe('time zone names', () => {
  it('takes an IANA name or UTC, with the case of its IANA name', () => {
    expect(parseTimeZone('America/New_York')).toEqual({ ok: true, value: 'America/New_York' });
    expect(parseTimeZone('america/new_york')).toEqual({ ok: true, value: 'America/New_York' });
    expect(parseTimeZone('  utc ')).toEqual({ ok: true, value: 'UTC' });
    expect(parseTimeZone('Etc/UTC')).toEqual({ ok: true, value: 'UTC' });
    expect(parseTimeZone('Asia/Kathmandu')).toMatchObject({ ok: true });
    // A name Intl knows by another is stored under that one.
    expect(parseTimeZone('US/Eastern')).toEqual({ ok: true, value: 'America/New_York' });
  });

  it('keeps the current IANA name of a zone Intl knows by an older one, and puts an old name back to it', () => {
    // Node and Chrome read Asia/Kolkata as Asia/Calcutta, and Europe/Kyiv as Europe/Kiev.
    expect(parseTimeZone('Asia/Kolkata')).toEqual({ ok: true, value: 'Asia/Kolkata' });
    expect(parseTimeZone('asia/kolkata')).toEqual({ ok: true, value: 'Asia/Kolkata' });
    expect(parseTimeZone('Asia/Calcutta')).toEqual({ ok: true, value: 'Asia/Kolkata' });
    expect(parseTimeZone('America/Argentina/Buenos_Aires')).toEqual({ ok: true, value: 'America/Argentina/Buenos_Aires' });
    expect(parseTimeZone('Europe/Kiev')).toEqual({ ok: true, value: 'Europe/Kyiv' });
  });

  it('refuses nothing, an offset, a long text and a name no zone has, saying what to give', () => {
    for (const nothing of ['', '   ', undefined, null, 42]) {
      const parsed = parseTimeZone(nothing);
      expect(parsed.ok, String(nothing)).toBe(false);
      expect(parsed.ok ? '' : parsed.error).toBe('No time zone was given. Give an IANA time zone name such as America/New_York or Europe/Paris, or UTC.');
    }
    expect(parseTimeZone('+05:30')).toEqual({ ok: false, error: '"+05:30" is not a time zone name. Give an IANA time zone name such as America/New_York or Europe/Paris, or UTC.' });
    expect(parseTimeZone('Europe/<script>')).toMatchObject({ ok: false, error: expect.stringContaining('is not a time zone name') });
    const long = parseTimeZone(`Europe/${'x'.repeat(80)}`);
    expect(long.ok ? '' : long.error).toBe(`"Europe/${'x'.repeat(57)}" is not a time zone name. Give an IANA time zone name such as America/New_York or Europe/Paris, or UTC.`);
    expect(parseTimeZone('Mars/Olympus_Mons')).toEqual({ ok: false, error: '"Mars/Olympus_Mons" is not a time zone this server knows. Give an IANA time zone name such as America/New_York or Europe/Paris, or UTC.' });
  });

  it('reads a stored setting as its zone, and as UTC while there is none or it is no longer one', () => {
    expect(zoneInEffect(null)).toBe(UTC);
    expect(zoneInEffect(undefined)).toBe(UTC);
    expect(zoneInEffect('')).toBe(UTC);
    expect(zoneInEffect('asia/tokyo')).toBe('Asia/Tokyo');
    expect(zoneInEffect('Atlantis/Capital')).toBe(UTC);
  });

  it('knows two names of one zone for the same zone', () => {
    expect(sameTimeZone('US/Eastern', 'America/New_York')).toBe(true);
    expect(sameTimeZone('UTC', 'Etc/UTC')).toBe(true);
    expect(sameTimeZone('UTC', 'Asia/Tokyo')).toBe(false);
    // Names that are not zones are only the same when they are the same text.
    expect(sameTimeZone('Atlantis/Capital', 'Atlantis/Capital')).toBe(true);
    expect(sameTimeZone('Atlantis/Capital', 'UTC')).toBe(false);
  });

  it("reads the machine's own zone, and UTC when it names none or one that is not a zone", () => {
    expect(localTimeZone(() => 'Europe/Paris')).toBe('Europe/Paris');
    expect(localTimeZone(() => undefined)).toBe(UTC);
    expect(localTimeZone(() => 'not a zone')).toBe(UTC);
    expect(parseTimeZone(localTimeZone())).toEqual({ ok: true, value: localTimeZone() });
  });

  it('offers UTC first and then every zone Intl knows, UTC once', () => {
    const names = timeZoneNames();
    expect(names[0]).toBe(UTC);
    expect(names).toContain('America/New_York');
    expect(names.filter((name) => name === UTC)).toHaveLength(1);
    expect(timeZoneNames(['Asia/Tokyo', 'UTC'])).toEqual(['UTC', 'Asia/Tokyo']);
    // Each by its current name, where Intl lists an older one.
    expect(timeZoneNames(['Asia/Calcutta', 'Europe/Kiev'])).toEqual(['UTC', 'Asia/Kolkata', 'Europe/Kyiv']);
    expect(names).toContain('Asia/Kolkata');
    expect(names).not.toContain('Asia/Calcutta');
  });
});

describe('dates', () => {
  it("gives the date an instant falls on in a zone, which is not always UTC's", () => {
    // 23:30 in New York on 23 November is 04:30 UTC on the 24th.
    expect(localDate(at('2026-11-24T04:30:00Z'), 'America/New_York')).toBe('2026-11-23');
    expect(localDate(at('2026-11-24T04:30:00Z'), UTC)).toBe('2026-11-24');
    // India is 5½ hours ahead: 18:30 UTC is midnight there.
    expect(localDate(at('2026-11-23T18:29:59Z'), 'Asia/Kolkata')).toBe('2026-11-23');
    expect(localDate(at('2026-11-23T18:30:00Z'), 'Asia/Kolkata')).toBe('2026-11-24');
  });

  it('adds days on the calendar, across months, years and a leap day', () => {
    expect(addDays('2026-03-07', 1)).toBe('2026-03-08');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-11-24', -13)).toBe('2026-11-11');
    expect(() => addDays('2026-02-30', 1)).toThrow(RangeError);
  });

  it('refuses a date that is not a real one', () => {
    for (const text of ['today', '2026-13-01', '2026-02-30', '24/11/2026', '']) {
      expect(startOfDate(text, UTC), text).toBeNull();
    }
  });
});

describe('the start of a day', () => {
  it('is midnight UTC in UTC', () => {
    expect(startOfDate('2026-11-24', UTC)).toBe(Date.UTC(2026, 10, 24));
    expect(length('2026-11-24', UTC)).toBe(24 * HOUR);
  });

  it('is midnight in New York, and the day is 23 hours long when the clocks go forward and 25 when they go back', () => {
    // Summer time starts at 02:00 on 8 March 2026 and ends at 02:00 on 1 November.
    expect(startOfDate('2026-03-08', 'America/New_York')).toBe(at('2026-03-08T05:00:00Z'));
    expect(startOfDate('2026-03-09', 'America/New_York')).toBe(at('2026-03-09T04:00:00Z'));
    expect(length('2026-03-08', 'America/New_York')).toBe(23 * HOUR);
    expect(startOfDate('2026-11-01', 'America/New_York')).toBe(at('2026-11-01T04:00:00Z'));
    expect(length('2026-11-01', 'America/New_York')).toBe(25 * HOUR);
    expect(length('2026-11-02', 'America/New_York')).toBe(24 * HOUR);
  });

  it('is midnight in zones 30 and 45 minutes off the hour', () => {
    expect(startOfDate('2026-11-24', 'Asia/Kolkata')).toBe(at('2026-11-23T18:30:00Z'));
    expect(startOfDate('2026-11-24', 'Asia/Kathmandu')).toBe(at('2026-11-23T18:15:00Z'));
    expect(length('2026-11-24', 'Asia/Kathmandu')).toBe(24 * HOUR);
  });

  it('moves by half an hour on Lord Howe Island, where the clocks change by 30 minutes', () => {
    // Summer time (+11) ends on 5 April 2026 and starts again (from +10:30) on 4 October.
    expect(startOfDate('2026-04-05', 'Australia/Lord_Howe')).toBe(at('2026-04-04T13:00:00Z'));
    expect(length('2026-04-05', 'Australia/Lord_Howe')).toBe(24 * HOUR + 30 * MINUTE);
    expect(startOfDate('2026-10-04', 'Australia/Lord_Howe')).toBe(at('2026-10-03T13:30:00Z'));
    expect(length('2026-10-04', 'Australia/Lord_Howe')).toBe(23 * HOUR + 30 * MINUTE);
  });

  it('is 01:00 where the clocks go forward at midnight, so midnight does not happen', () => {
    // Havana goes from 23:59:59 on 7 March 2026 straight to 01:00 on the 8th; Beirut likewise on 29 March.
    const havana = startOfDate('2026-03-08', 'America/Havana')!;
    expect(havana).toBe(at('2026-03-08T05:00:00Z'));
    expect(localDate(havana - 1000, 'America/Havana')).toBe('2026-03-07');
    expect(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Havana', timeStyle: 'medium' }).format(havana)).toBe('01:00:00');
    expect(length('2026-03-08', 'America/Havana')).toBe(23 * HOUR);
    const beirut = startOfDate('2026-03-29', 'Asia/Beirut')!;
    expect(beirut).toBe(at('2026-03-28T22:00:00Z'));
    expect(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Beirut', timeStyle: 'medium' }).format(beirut)).toBe('01:00:00');
  });

  it('is the first midnight where the clocks go back over midnight, so midnight happens twice', () => {
    // Havana goes back from 01:00 to 00:00 on 1 November 2026: that day lasts 25 hours from the first midnight.
    expect(startOfDate('2026-11-01', 'America/Havana')).toBe(at('2026-11-01T04:00:00Z'));
    expect(length('2026-11-01', 'America/Havana')).toBe(25 * HOUR);
    // Beirut goes back from 00:00 on the 25th to 23:00 on the 24th: the 24th has two last hours.
    expect(length('2026-10-24', 'Asia/Beirut')).toBe(25 * HOUR);
    expect(startOfDate('2026-10-25', 'Asia/Beirut')).toBe(at('2026-10-24T22:00:00Z'));
  });

  it('is midnight after an hour lost just before it', () => {
    // Ittoqqortoormiit goes from 22:59:59 on 28 March 2026 to 00:00 on the 29th.
    expect(length('2026-03-28', 'America/Scoresbysund')).toBe(23 * HOUR);
    expect(startOfDate('2026-03-29', 'America/Scoresbysund')).toBe(at('2026-03-29T01:00:00Z'));
  });

  it('of the day containing an instant', () => {
    const lateEvening = at('2026-11-24T04:30:00Z');
    expect(startOfDay(lateEvening, 'America/New_York')).toBe(at('2026-11-23T05:00:00Z'));
    expect(startOfDay(lateEvening, UTC)).toBe(Date.UTC(2026, 10, 24));
    // An instant that starts a day is the start of its own day.
    expect(startOfDay(at('2026-11-23T05:00:00Z'), 'America/New_York')).toBe(at('2026-11-23T05:00:00Z'));
    // The day after a 23-hour one starts 23 hours after it.
    expect(startOfDay(at('2026-03-09T12:00:00Z'), 'America/New_York') - startOfDay(at('2026-03-08T12:00:00Z'), 'America/New_York')).toBe(23 * 3_600_000);
  });
});

describe('a range of days', () => {
  it('ends with the day containing the instant, oldest first, each from its own start', () => {
    expect(daysUpTo(at('2026-03-09T12:00:00Z'), 3, 'America/New_York')).toEqual([
      { day: '2026-03-07', start: at('2026-03-07T05:00:00Z') },
      { day: '2026-03-08', start: at('2026-03-08T05:00:00Z') },
      { day: '2026-03-09', start: at('2026-03-09T04:00:00Z') },
    ]);
    expect(daysUpTo(at('2026-11-24T12:00:00Z'), 1, UTC)).toEqual([{ day: '2026-11-24', start: Date.UTC(2026, 10, 24) }]);
  });

  it('puts an instant in the day it falls in, and nowhere before the first', () => {
    const days = daysUpTo(at('2026-11-02T12:00:00Z'), 2, 'America/New_York');
    expect(dayContaining(at('2026-11-01T03:59:59Z'), days)).toBeNull();
    expect(dayContaining(at('2026-11-01T04:00:00Z'), days)).toBe('2026-11-01');
    // The 25th hour of the day the clocks went back.
    expect(dayContaining(at('2026-11-02T04:59:59Z'), days)).toBe('2026-11-01');
    expect(dayContaining(at('2026-11-02T05:00:00Z'), days)).toBe('2026-11-02');
    expect(dayContaining(at('2026-11-02T23:00:00Z'), days)).toBe('2026-11-02');
  });
});
