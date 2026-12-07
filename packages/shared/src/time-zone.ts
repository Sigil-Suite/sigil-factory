// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * The factory's time zone and the days it counts. Every "day" the factory counts (the
 * Jobs screen's today, the daily cost cap, the Queue's spend today, the days of
 * Analytics) begins at midnight in one zone, an IANA name such as `America/New_York`,
 * set for the whole factory. Until it is set the zone is UTC.
 *
 * Everything here is a pure function over `Intl.DateTimeFormat`, shared so that the
 * server's counting and the dashboard's checks cannot disagree. A day is never found by
 * adding 24 hours: across a change to or from summer time a day lasts 23 or 25 hours (23½
 * or 24½ on Lord Howe Island), and where the clocks go forward at midnight, as in Havana or
 * Beirut, midnight does not happen at all and the day starts at 01:00.
 */

/** The zone the factory counts its days in until one is set. */
export const UTC = 'UTC';

export type ZoneParsed = { ok: true; value: string } | { ok: false; error: string };

/** Letters first, then letters, digits and the separators IANA names use. Refuses an offset such as `+05:30`, which is not a name. */
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9/_+-]*$/;

const ZONE_EXAMPLE = 'Give an IANA time zone name such as America/New_York or Europe/Paris, or UTC.';

/**
 * Zones that `Intl` in Node and Chrome still knows by an older name, which it gives for the current one: it reads
 * `Asia/Kolkata` as `Asia/Calcutta`. The factory stores and shows the current IANA name, so these are put back.
 */
const CURRENT_NAMES: Record<string, string> = {
  'Africa/Asmera': 'Africa/Asmara',
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Catamarca': 'America/Argentina/Catamarca',
  'America/Coral_Harbour': 'America/Atikokan',
  'America/Cordoba': 'America/Argentina/Cordoba',
  'America/Godthab': 'America/Nuuk',
  'America/Indianapolis': 'America/Indiana/Indianapolis',
  'America/Jujuy': 'America/Argentina/Jujuy',
  'America/Louisville': 'America/Kentucky/Louisville',
  'America/Mendoza': 'America/Argentina/Mendoza',
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
  'Europe/Kiev': 'Europe/Kyiv',
  'Pacific/Enderbury': 'Pacific/Kanton',
  'Pacific/Ponape': 'Pacific/Pohnpei',
  'Pacific/Truk': 'Pacific/Chuuk',
};
const current = (name: string) => CURRENT_NAMES[name] ?? name;

/**
 * A time zone name as typed, made ready to store: trimmed, and with the case of its IANA name, so
 * `america/new_york` is stored as `America/New_York` and `utc` as `UTC`. A name `Intl` knows by another is stored
 * under that one, `US/Eastern` as `America/New_York`, and an old name under the current one, `Asia/Calcutta` as
 * `Asia/Kolkata`.
 */
export function parseTimeZone(typed: unknown): ZoneParsed {
  const name = typeof typed === 'string' ? typed.trim() : '';
  if (name === '') {
    return { ok: false, error: `No time zone was given. ${ZONE_EXAMPLE}` };
  }
  if (name.length > 64 || !ZONE_NAME.test(name)) {
    return { ok: false, error: `"${name.slice(0, 64)}" is not a time zone name. ${ZONE_EXAMPLE}` };
  }
  let resolved: string;
  try {
    resolved = new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return { ok: false, error: `"${name}" is not a time zone this server knows. ${ZONE_EXAMPLE}` };
  }
  // A current name Intl reads as an old one is kept, in its own case.
  const kept = Object.values(CURRENT_NAMES).find((known) => known.toLowerCase() === name.toLowerCase());
  return { ok: true, value: kept ?? current(resolved) };
}

/** The zone a stored setting means: the stored name when it is still one, otherwise UTC. */
export function zoneInEffect(stored: string | null | undefined): string {
  if (!stored) {
    return UTC;
  }
  const parsed = parseTimeZone(stored);
  return parsed.ok ? parsed.value : UTC;
}

/** True when two names are the same zone as `Intl` reads them, such as `US/Eastern` and `America/New_York`. */
export function sameTimeZone(a: string, b: string): boolean {
  const first = parseTimeZone(a);
  const second = parseTimeZone(b);
  return first.ok && second.ok ? first.value === second.value : a === b;
}

/**
 * The zone of the machine this runs on: the server's clock, or the browser's. `resolve` is
 * replaceable for tests; a machine that names none is read as UTC.
 */
export function localTimeZone(resolve: () => string | undefined = () => Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  const parsed = parseTimeZone(resolve());
  return parsed.ok ? parsed.value : UTC;
}

/** The names to offer in a list: UTC first, then every zone `Intl` knows, which does not itself list UTC, each by its current name. */
export function timeZoneNames(known: readonly string[] = Intl.supportedValuesOf('timeZone')): string[] {
  return [UTC, ...known.filter((name) => name !== UTC).map(current)];
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** One formatter per zone, kept, since a range of days asks the same zone many times. */
function formatIn(zone: string): Intl.DateTimeFormat {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    formats.set(zone, format);
  }
  return format;
}

/** The wall clock in `zone` at an instant, as the instant that shows the same on a clock in UTC, to the second. */
function wallClock(at: number, zone: string): number {
  const parts: Record<string, number> = {};
  for (const part of formatIn(zone).formatToParts(at)) {
    parts[part.type] = Number(part.value);
  }
  return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
}

const DAY = 86_400_000;
const SECOND = 1_000;
/** Midnight in UTC of the day a wall clock shows. */
const dayOfWall = (wall: number) => wall - (((wall % DAY) + DAY) % DAY);
/** The date in `zone` at an instant, as midnight of that date in UTC. */
const dateAt = (at: number, zone: string) => dayOfWall(wallClock(at, zone));
const asText = (midnight: number) => new Date(midnight).toISOString().slice(0, 10);

/** The calendar date in `zone` at an instant, as `YYYY-MM-DD`. */
export const localDate = (at: number, zone: string): string => asText(dateAt(at, zone));

/** The time of day in `zone` at an instant, as `HH:MM` on a 24-hour clock. */
export const localTime = (at: number, zone: string): string => new Date(wallClock(at, zone)).toISOString().slice(11, 16);

/** A `YYYY-MM-DD` date as midnight UTC on it, or null when it is not a real date. */
function midnightOf(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return null;
  }
  const midnight = Date.parse(`${date}T00:00:00Z`);
  return Number.isNaN(midnight) || asText(midnight) !== date ? null : midnight;
}

/** The date `days` after a `YYYY-MM-DD` date (before it, for a negative number), on the calendar alone. */
export function addDays(date: string, days: number): string {
  const midnight = midnightOf(date);
  if (midnight === null) {
    throw new RangeError(`${date} is not a date`);
  }
  return asText(midnight + days * DAY);
}

/**
 * The first instant of a `YYYY-MM-DD` date in `zone`. That is local midnight, or, where the
 * clocks went forward over midnight, the first instant there is (01:00 in Havana on the day
 * summer time starts). Where midnight happens twice, it is the first. Null when the text is
 * not a real date.
 */
export function startOfDate(date: string, zone: string): number | null {
  const midnight = midnightOf(date);
  if (midnight === null) {
    return null;
  }
  const starts = (at: number) => dateAt(at, zone) === midnight && dateAt(at - SECOND, zone) < midnight;
  // Midnight less the zone's offset there, asked twice so that the offset is the one in force at that instant.
  let guess = midnight - (wallClock(midnight, zone) - midnight);
  guess = midnight - (wallClock(guess, zone) - guess);
  if (starts(guess)) {
    return guess;
  }
  // Midnight did not happen, or happened twice: search for the first second of the date.
  // A day starts within a day either side of midnight UTC on its date, since no zone is more than 14 hours off it.
  let before = midnight - DAY;
  let from = midnight + DAY;
  while (from - before > SECOND) {
    const middle = before + Math.floor((from - before) / 2 / SECOND) * SECOND;
    if (dateAt(middle, zone) >= midnight) {
      from = middle;
    } else {
      before = middle;
    }
  }
  return from;
}

/** The first instant of the day in `zone` that contains `at`. */
export const startOfDay = (at: number, zone: string): number => startOfDate(localDate(at, zone), zone)!;

/** One day in `zone`: its date, and the first instant of it. */
export interface ZoneDay {
  day: string;
  start: number;
}

/** The `count` days in `zone` that end with the one containing `at`, oldest first. */
export function daysUpTo(at: number, count: number, zone: string): ZoneDay[] {
  const today = localDate(at, zone);
  return Array.from({ length: count }, (_, index) => {
    const day = addDays(today, index - count + 1);
    return { day, start: startOfDate(day, zone)! };
  });
}

/** The date of the day an instant falls in, among days in order; null before the first. */
export function dayContaining(at: number, days: readonly ZoneDay[]): string | null {
  let found: string | null = null;
  for (const entry of days) {
    if (entry.start > at) {
      break;
    }
    found = entry.day;
  }
  return found;
}
