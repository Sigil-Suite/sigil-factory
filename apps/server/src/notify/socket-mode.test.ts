// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { ackFor, MAX_RECONNECT_MS, readFrame, reconnectDelay, socketUrlProblem, stepFor } from './socket-mode.js';

describe("Slack's Socket Mode frames", () => {
  it('reads hello, disconnect and an envelope as Slack documents them', () => {
    expect(readFrame('{"type":"hello","num_connections":2,"connection_info":{"app_id":"A1"},"debug_info":{}}')).toEqual({ kind: 'hello', appId: 'A1', connections: 2 });
    expect(readFrame('{"type":"hello"}')).toEqual({ kind: 'hello', appId: null, connections: null });
    expect(readFrame('{"type":"disconnect","reason":"refresh_requested"}')).toEqual({ kind: 'disconnect', reason: 'refresh_requested' });
    expect(readFrame('{"type":"disconnect"}')).toEqual({ kind: 'disconnect', reason: 'unknown' });
    expect(readFrame('{"envelope_id":"e1","type":"interactive","payload":{"type":"block_actions"},"retry_attempt":1}')).toEqual({ kind: 'envelope', envelopeId: 'e1', type: 'interactive', payload: { type: 'block_actions' }, retryAttempt: 1 });
    expect(readFrame('{"envelope_id":"e2"}')).toEqual({ kind: 'envelope', envelopeId: 'e2', type: '', payload: null, retryAttempt: 0 });
  });

  it('tells a frame of another type from one that cannot be read', () => {
    expect(readFrame('{"type":"something_new"}')).toEqual({ kind: 'unknown', type: 'something_new' });
    expect(readFrame('{}')).toEqual({ kind: 'unknown', type: null });
    for (const text of ['not json', '[1,2]', '"text"', 'null', 42]) {
      expect(readFrame(text), String(text)).toEqual({ kind: 'unreadable' });
    }
  });

  it('acknowledges an envelope by its ID', () => {
    expect(ackFor('e1')).toBe('{"envelope_id":"e1"}');
  });
});

describe('what the client does with each frame', () => {
  const never = () => false;

  it('acknowledges every envelope, and hands on only a button press it has not handed on before', () => {
    expect(stepFor({ kind: 'envelope', envelopeId: 'e1', type: 'interactive', payload: { a: 1 }, retryAttempt: 0 }, never)).toEqual({ do: 'ack', envelopeId: 'e1', dispatch: { a: 1 } });
    expect(stepFor({ kind: 'envelope', envelopeId: 'e1', type: 'interactive', payload: { a: 1 }, retryAttempt: 1 }, () => true)).toEqual({ do: 'ack', envelopeId: 'e1', dispatch: null });
    expect(stepFor({ kind: 'envelope', envelopeId: 'e2', type: 'events_api', payload: {}, retryAttempt: 0 }, never)).toEqual({ do: 'ack', envelopeId: 'e2', dispatch: null });
  });

  it('is ready on hello, connects again at once when Slack asks, and after a long wait when it turned Socket Mode off', () => {
    expect(stepFor({ kind: 'hello', appId: 'A1', connections: 1 }, never)).toEqual({ do: 'ready', appId: 'A1' });
    expect(stepFor({ kind: 'disconnect', reason: 'warning' }, never)).toEqual({ do: 'reconnect', delayMs: 0, why: 'Slack asked for a new connection (warning)' });
    expect(stepFor({ kind: 'disconnect', reason: 'link_disabled' }, never)).toEqual({ do: 'reconnect', delayMs: 300_000, why: "Slack turned Socket Mode off for the app (link_disabled): turn it on again on the app's Socket Mode page" });
  });

  it('ignores what it does not know', () => {
    expect(stepFor({ kind: 'unknown', type: 'x' }, never)).toEqual({ do: 'ignore', why: 'a frame of a type the factory does not know (x)' });
    expect(stepFor({ kind: 'unknown', type: null }, never)).toEqual({ do: 'ignore', why: 'a frame of a type the factory does not know (none)' });
    expect(stepFor({ kind: 'unreadable' }, never)).toEqual({ do: 'ignore', why: 'a frame that is not JSON' });
  });
});

describe('the wait before connecting again', () => {
  it('doubles from a second up to a minute, less up to a fifth at random', () => {
    expect([1, 2, 3, 4, 7, 8, 50].map((failures) => reconnectDelay(failures, 0))).toEqual([1000, 2000, 4000, 8000, 60_000, MAX_RECONNECT_MS, MAX_RECONNECT_MS]);
    expect(reconnectDelay(1, 1)).toBe(800);
    expect(reconnectDelay(2, 0.5)).toBe(1800);
    // Out of range: no failures counts as one, and a random number outside 0 to 1 is held to it.
    expect(reconnectDelay(0, -1)).toBe(1000);
    expect(reconnectDelay(1, 5)).toBe(800);
  });
});

describe("the address Slack gives to connect to", () => {
  it("is connected to only when it is wss:// on Slack's own hosts", () => {
    expect(socketUrlProblem('wss://wss-primary.slack.com/link/?ticket=abc&app_id=A1')).toBeNull();
    expect(socketUrlProblem('wss://slack.com/link')).toBeNull();
    for (const url of ['ws://wss-primary.slack.com/link', 'https://wss-primary.slack.com/link', 'wss://slack.com.example.com/link', 'wss://evil-slack.com/link', 'wss://u:p@wss-primary.slack.com/link', 'nonsense']) {
      expect(socketUrlProblem(url), url).toBe('Slack gave an address to connect to that is not a wss:// address on slack.com');
    }
  });
});
