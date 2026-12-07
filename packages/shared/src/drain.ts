// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { localTime } from './time-zone.js';

/**
 * A drain: the factory takes no new job, lets the running ones finish, and cancels what is
 * still running at the deadline, ahead of a stop or an upgrade. Polling, webhooks and the
 * dashboard still queue work. It is kept in the operational state (the key `drain`), so the
 * admin command, the dashboard and the installers can start it and the service sees it. A
 * start of the factory clears it, since a drain always ends in a stop; so does calling it off.
 *
 * A pause is something else: it is open-ended, a person ends it, and nothing is cancelled.
 */
export interface DrainState {
  /** When it was started, in Unix milliseconds. */
  startedAt: number;
  /** When the service cancels the jobs still running, in Unix milliseconds. */
  deadline: number;
  /** Who started it: a dashboard user, or `admin-command` for someone at a terminal on the server. */
  by: string;
  /** Why, in the words of whoever started it; null when they gave no reason. */
  reason: string | null;
}

/** How long a drain may wait for the running jobs, in minutes: 30 unless it is given, from 1 to 240. */
export const DRAIN_MINUTES = { default: 30, min: 1, max: 240 } as const;

/** The longest reason a drain keeps. */
export const MAX_DRAIN_REASON = 200;

export type DrainParsed<T> = { ok: true; value: T } | { ok: false; error: string };

const MINUTES_PROBLEM = `The deadline is a whole number of minutes from ${DRAIN_MINUTES.min} to ${DRAIN_MINUTES.max}.`;

/** The minutes a drain may wait, as a number or as typed; an integer from 1 to 240. */
export function parseDrainMinutes(value: unknown): DrainParsed<number> {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!/^\d+$/.test(text)) {
    return { ok: false, error: MINUTES_PROBLEM };
  }
  const minutes = Number(text);
  return minutes >= DRAIN_MINUTES.min && minutes <= DRAIN_MINUTES.max ? { ok: true, value: minutes } : { ok: false, error: MINUTES_PROBLEM };
}

/** Why a drain is started, trimmed; null when none is given. */
export function parseDrainReason(value: unknown): DrainParsed<string | null> {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== 'string') {
    return { ok: false, error: 'The reason is text.' };
  }
  const reason = value.trim();
  if (reason.length > MAX_DRAIN_REASON) {
    return { ok: false, error: `The reason is at most ${MAX_DRAIN_REASON} characters.` };
  }
  return { ok: true, value: reason === '' ? null : reason };
}

/** What starting a drain asks for: `{ deadlineMinutes?, reason? }`, as the dashboard sends it. */
export function parseDrainRequest(body: unknown): DrainParsed<{ minutes: number; reason: string | null }> {
  const fields = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const minutes = fields.deadlineMinutes === undefined ? { ok: true as const, value: DRAIN_MINUTES.default } : parseDrainMinutes(fields.deadlineMinutes);
  if (!minutes.ok) {
    return minutes;
  }
  const reason = parseDrainReason(fields.reason);
  return reason.ok ? { ok: true, value: { minutes: minutes.value, reason: reason.value } } : reason;
}

/** A drain as it is stored, or null for none or for anything that is not one. */
export function parseDrainState(text: string | null | undefined): DrainState | null {
  if (!text) {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { startedAt, deadline, by, reason } = value as Record<string, unknown>;
  if (typeof startedAt !== 'number' || typeof deadline !== 'number' || typeof by !== 'string' || (reason !== null && typeof reason !== 'string')) {
    return null;
  }
  return { startedAt, deadline, by, reason };
}

/** A drain that starts now and waits `minutes`. */
export const newDrain = (now: number, minutes: number, by: string, reason: string | null): DrainState => ({ startedAt: now, deadline: now + minutes * 60_000, by, reason });

/** True once the drain's deadline has come: the service then cancels what is still running. */
export const drainDeadlinePassed = (drain: DrainState, now: number) => now >= drain.deadline;

const jobs = (count: number) => `${count} ${count === 1 ? 'job' : 'jobs'}`;

/**
 * The line every signed-in screen shows while a drain is in force, with the deadline in the
 * factory's time zone: "Draining: 2 jobs finishing before a stop (deadline 05:12)".
 */
export function drainBanner(drain: DrainState, running: number, now: number, zone: string): string {
  const deadline = localTime(drain.deadline, zone);
  if (running === 0) {
    return `Drained: no job is running, and none starts before a stop (deadline ${deadline})`;
  }
  return drainDeadlinePassed(drain, now) ? `Draining: the deadline (${deadline}) has passed, so ${jobs(running)} still running ${running === 1 ? 'is' : 'are'} being cancelled` : `Draining: ${jobs(running)} finishing before a stop (deadline ${deadline})`;
}

/** Who started the drain, when and why, and what it does: what the banner's Info button says. */
export function drainAbout(drain: DrainState, zone: string): string {
  const why = drain.reason ? `The reason given: "${drain.reason}".` : 'No reason was given.';
  return [
    `Started by ${drain.by} at ${localTime(drain.startedAt, zone)}. ${why}`,
    'No queued job starts; polling and webhooks still queue work, and running jobs carry on.',
    `At the deadline, ${localTime(drain.deadline, zone)}, the factory cancels what is still running, as a stop does.`,
    'The drain ends when the factory starts again, or when an administrator calls it off.',
    `Times are in ${zone}, the factory's time zone.`,
  ].join(' ');
}
