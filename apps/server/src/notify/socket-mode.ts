// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0

/**
 * Slack's Socket Mode, as functions with no I/O: what each frame Slack sends is, what the
 * factory answers, how long it waits before connecting again, and whether an address to
 * connect to is one of Slack's. The socket is opened in `socket-client.ts`.
 *
 * Slack documents the frames as JSON text:
 * - `{ type: 'hello', connection_info: { app_id }, num_connections, debug_info }` once a
 *   connection is ready;
 * - `{ type: 'disconnect', reason }` before Slack closes it: `refresh_requested` or `warning`
 *   (it is about to be refreshed; connect again at once, to a new address), `link_disabled`
 *   (Socket Mode was turned off for the app);
 * - an envelope, `{ envelope_id, type, payload, accepts_response_payload, retry_attempt }`,
 *   for `interactive` (a button press), `events_api` or `slash_commands`. Each must be
 *   acknowledged with `{ envelope_id }` within 3 seconds, or Slack sends it again and tells
 *   the person it failed.
 */

export type Frame =
  | { kind: 'hello'; appId: string | null; connections: number | null }
  | { kind: 'disconnect'; reason: string }
  | { kind: 'envelope'; envelopeId: string; type: string; payload: unknown; retryAttempt: number }
  | { kind: 'unknown'; type: string | null }
  | { kind: 'unreadable' };

/** What a frame is. A frame that is not JSON, or JSON that is not an object, is unreadable. */
export function readFrame(text: unknown): Frame {
  let parsed: unknown;
  try {
    parsed = typeof text === 'string' ? JSON.parse(text) : null;
  } catch {
    return { kind: 'unreadable' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { kind: 'unreadable' };
  }
  const frame = parsed as Record<string, unknown>;
  const type = typeof frame.type === 'string' ? frame.type : null;
  if (typeof frame.envelope_id === 'string' && frame.envelope_id !== '') {
    return { kind: 'envelope', envelopeId: frame.envelope_id, type: type ?? '', payload: frame.payload ?? null, retryAttempt: typeof frame.retry_attempt === 'number' ? frame.retry_attempt : 0 };
  }
  if (type === 'hello') {
    const info = (frame.connection_info ?? {}) as Record<string, unknown>;
    return { kind: 'hello', appId: typeof info.app_id === 'string' ? info.app_id : null, connections: typeof frame.num_connections === 'number' ? frame.num_connections : null };
  }
  if (type === 'disconnect') {
    return { kind: 'disconnect', reason: typeof frame.reason === 'string' ? frame.reason : 'unknown' };
  }
  return { kind: 'unknown', type };
}

/** The acknowledgement of an envelope, sent as soon as it arrives, before anything is done about it. */
export const ackFor = (envelopeId: string): string => JSON.stringify({ envelope_id: envelopeId });

/** What the client does with a frame. */
export type FrameStep =
  /** Acknowledge it; hand the payload of an `interactive` one on, unless it is a resend of one already handed on. */
  | { do: 'ack'; envelopeId: string; dispatch: unknown | null }
  /** The connection is ready. */
  | { do: 'ready'; appId: string | null }
  /** Close this connection and open a new one, after `delayMs`. */
  | { do: 'reconnect'; delayMs: number; why: string }
  | { do: 'ignore'; why: string };

/** How long to wait before connecting again after Slack turned Socket Mode off for the app: someone has to turn it on again. */
export const LINK_DISABLED_DELAY_MS = 5 * 60_000;

/**
 * What to do with a frame. `seen` says whether an envelope was handed on already: Slack sends
 * one again when its acknowledgement did not arrive in time, and it is acknowledged again but
 * not acted on twice.
 */
export function stepFor(frame: Frame, seen: (envelopeId: string) => boolean): FrameStep {
  switch (frame.kind) {
    case 'envelope':
      return { do: 'ack', envelopeId: frame.envelopeId, dispatch: frame.type === 'interactive' && !seen(frame.envelopeId) ? frame.payload : null };
    case 'hello':
      return { do: 'ready', appId: frame.appId };
    case 'disconnect':
      return frame.reason === 'link_disabled'
        ? { do: 'reconnect', delayMs: LINK_DISABLED_DELAY_MS, why: 'Slack turned Socket Mode off for the app (link_disabled): turn it on again on the app\'s Socket Mode page' }
        : { do: 'reconnect', delayMs: 0, why: `Slack asked for a new connection (${frame.reason})` };
    case 'unknown':
      return { do: 'ignore', why: `a frame of a type the factory does not know (${frame.type ?? 'none'})` };
    case 'unreadable':
      return { do: 'ignore', why: 'a frame that is not JSON' };
  }
}

/** The first wait before connecting again after a failure, and the longest. */
export const FIRST_RECONNECT_MS = 1000;
export const MAX_RECONNECT_MS = 60_000;

/**
 * How long to wait before connecting again after `failures` failures in a row (1 for the
 * first): 1, 2, 4, 8 … seconds, up to a minute, less up to a fifth of it at random (`random`,
 * from 0 to 1) so that two factories do not keep trying at the same moment.
 */
export function reconnectDelay(failures: number, random: number): number {
  const base = Math.min(MAX_RECONNECT_MS, FIRST_RECONNECT_MS * 2 ** Math.max(0, Math.min(failures, 20) - 1));
  return Math.round(base * (1 - 0.2 * Math.min(1, Math.max(0, random))));
}

/** How long a connection may go without Slack's hello before it is given up and opened again. */
export const HELLO_TIMEOUT_MS = 30_000;

/** Why an address from `apps.connections.open` is not connected to, or null when it is a `wss://` one on Slack's own hosts. */
export function socketUrlProblem(value: string): string | null {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url && url.protocol === 'wss:' && (url.hostname === 'slack.com' || url.hostname.endsWith('.slack.com')) && !url.username && !url.password
    ? null
    : 'Slack gave an address to connect to that is not a wss:// address on slack.com';
}
