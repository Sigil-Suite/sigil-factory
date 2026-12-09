// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { createLogger } from '../logger.js';
import { SocketModeClient } from './socket-client.js';
import { HELLO_TIMEOUT_MS, LINK_DISABLED_DELAY_MS } from './socket-mode.js';
import { FakeSocket, FakeTimers } from './testing.js';

/** Lets the client's awaits run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A client whose addresses, sockets, clock and log are the test's. `open` answers each time with the next of `answers`. */
function client(answers: (string | Error)[] = []) {
  const sockets: FakeSocket[] = [];
  const timers = new FakeTimers();
  const presses: unknown[] = [];
  const lines: { msg: string; reason?: string; retryInMs?: number }[] = [];
  let opened = 0;
  const made = new SocketModeClient({
    open: async () => {
      opened += 1;
      const answer = answers.shift() ?? `wss://wss-primary.slack.com/link/?ticket=${opened}`;
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    },
    socket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    onInteractive: (payload) => void presses.push(payload),
    logger: createLogger('info', { write: (line: string) => void lines.push(JSON.parse(line)) }),
    timers: timers.timers,
    now: () => timers.now,
    random: () => 0,
  });
  return { made, sockets, timers, presses, lines, opened: () => opened };
}

const envelope = (id: string, type = 'interactive', payload: unknown = { type: 'block_actions', n: id }) => ({ envelope_id: id, type, payload, accepts_response_payload: false, retry_attempt: 0, retry_reason: '' });

describe('the Socket Mode client', () => {
  it('opens a connection, and is connected once Slack says hello', async () => {
    const { made, sockets, timers, lines } = client();
    expect(made.state).toEqual({ phase: 'connecting', since: 0, lastError: null, appId: null });
    made.start();
    await settle();
    expect(sockets.map((socket) => socket.url)).toEqual(['wss://wss-primary.slack.com/link/?ticket=1']);

    timers.run(2000);
    sockets[0]!.hello('A0FAKE');
    expect(made.state).toEqual({ phase: 'connected', since: 2000, lastError: null, appId: 'A0FAKE' });
    // Hello again is no news.
    sockets[0]!.hello('A0FAKE');
    expect(lines.filter((line) => line.msg === 'connected to Slack for button presses')).toHaveLength(1);
    // The hello timer is gone with the hello.
    expect(timers.waits).toEqual([]);
  });

  it('acknowledges every envelope at once, and hands on each button press after that, once', async () => {
    const { made, sockets, presses } = client();
    made.start();
    await settle();
    const socket = sockets[0]!;
    socket.hello();

    socket.frame(envelope('e1'));
    // Acknowledged before anything is done about it.
    expect(socket.acks).toEqual(['e1']);
    expect(presses).toEqual([]);
    await settle();
    expect(presses).toEqual([{ type: 'block_actions', n: 'e1' }]);

    // Slack sends it again when the acknowledgement was late: acknowledged again, not acted on twice.
    socket.frame({ ...envelope('e1'), retry_attempt: 1, retry_reason: 'timeout' });
    socket.frame(envelope('e2', 'events_api'));
    socket.frame('not json');
    socket.frame({ type: 'something_new' });
    await settle();
    expect(socket.acks).toEqual(['e1', 'e1', 'e2']);
    expect(presses).toHaveLength(1);
    expect(made.state.phase).toBe('connected');
  });

  it('remembers the last 200 envelopes it handed on, and no more', async () => {
    const { made, sockets, presses } = client();
    made.start();
    await settle();
    const socket = sockets[0]!;
    socket.hello();

    for (let index = 0; index <= 200; index += 1) {
      socket.frame(envelope(`e${index}`));
    }
    await settle();
    expect(presses).toHaveLength(201);

    // e200 is among the last 200, so a resend of it is not acted on; e0 has been forgotten, so its is.
    socket.frame({ ...envelope('e200'), retry_attempt: 1, retry_reason: 'timeout' });
    socket.frame({ ...envelope('e1'), retry_attempt: 1, retry_reason: 'timeout' });
    socket.frame({ ...envelope('e0'), retry_attempt: 1, retry_reason: 'timeout' });
    await settle();
    expect(presses.slice(201)).toEqual([{ type: 'block_actions', n: 'e0' }]);
  });

  it('reads a frame that comes as bytes, and ignores one that is neither', async () => {
    const { made, sockets, presses } = client();
    made.start();
    await settle();
    const socket = sockets[0]!;
    socket.hello();
    (socket as unknown as { emit(type: string, event: unknown): void }).emit('message', { data: Buffer.from(JSON.stringify(envelope('bytes'))) });
    (socket as unknown as { emit(type: string, event: unknown): void }).emit('message', { data: 42 });
    await settle();
    expect(socket.acks).toEqual(['bytes']);
    expect(presses).toHaveLength(1);
  });

  it('logs a press that could not be handled, and carries on', async () => {
    const lines: { msg: string; reason?: string }[] = [];
    const sockets: FakeSocket[] = [];
    const made = new SocketModeClient({
      open: async () => 'wss://wss-primary.slack.com/link/?ticket=1',
      socket: (url) => {
        sockets.push(new FakeSocket(url));
        return sockets.at(-1)!;
      },
      onInteractive: () => {
        throw new Error('the factory is not running');
      },
      logger: createLogger('info', { write: (line: string) => void lines.push(JSON.parse(line)) }),
      timers: new FakeTimers().timers,
    });
    made.start();
    await settle();
    sockets[0]!.hello();
    sockets[0]!.frame(envelope('e1'));
    await settle();
    expect(lines).toContainEqual(expect.objectContaining({ msg: 'a button press from Slack could not be handled', reason: 'the factory is not running' }));
    expect(made.state.phase).toBe('connected');
  });

  it('connects again at once, to a new address, when Slack asks', async () => {
    const { made, sockets, timers, opened } = client();
    made.start();
    await settle();
    sockets[0]!.hello();
    sockets[0]!.disconnect('refresh_requested');
    expect(sockets[0]!.closed).toEqual({ code: 1000, reason: 'reconnecting' });
    expect(made.state.phase).toBe('reconnecting');
    expect(timers.waits).toEqual([0]);

    timers.run(0);
    await settle();
    expect(opened()).toBe(2);
    expect(sockets).toHaveLength(2);
    // What the old connection still sends is not read.
    sockets[0]!.frame(envelope('late'));
    expect(sockets[0]!.acks).toEqual([]);
    sockets[1]!.hello();
    expect(made.state).toMatchObject({ phase: 'connected', lastError: null });
  });

  it('waits a long time when Slack turned Socket Mode off for the app, and says so', async () => {
    const { made, sockets, timers } = client();
    made.start();
    await settle();
    sockets[0]!.hello();
    sockets[0]!.disconnect('link_disabled');
    expect(made.state).toMatchObject({ phase: 'reconnecting', lastError: expect.stringContaining('turned Socket Mode off') });
    expect(timers.waits).toEqual([LINK_DISABLED_DELAY_MS]);
  });

  it('connects again after a drop, waiting longer after each failure in a row, and says why', async () => {
    const { made, sockets, timers, lines } = client([
      'wss://wss-primary.slack.com/link/?ticket=1',
      new Error('Slack answered apps.connections.open with invalid_auth'),
      'https://example.com/not-a-socket',
    ]);
    made.start();
    await settle();
    timers.run(500);
    sockets[0]!.drop(1006);
    expect(made.state).toEqual({ phase: 'reconnecting', since: 500, lastError: 'the connection closed (1006)', appId: null });
    expect(timers.waits).toEqual([1000]);

    timers.run(1000);
    await settle();
    expect(made.state.lastError).toBe('could not open a connection: Slack answered apps.connections.open with invalid_auth');
    expect(timers.waits).toEqual([2000]);

    timers.run(2000);
    await settle();
    expect(made.state.lastError).toBe('could not open a connection: Slack gave an address to connect to that is not a wss:// address on slack.com');
    expect(timers.waits).toEqual([4000]);
    // The phase has not changed since the first failure.
    expect(made.state.since).toBe(500);

    timers.run(4000);
    await settle();
    sockets.at(-1)!.hello();
    expect(made.state).toMatchObject({ phase: 'connected', lastError: null });
    expect(lines.filter((line) => line.msg === 'the connection to Slack for button presses is down; trying again').map((line) => line.retryInMs)).toEqual([1000, 2000, 4000]);

    // A failure after a hello starts from a second again.
    sockets.at(-1)!.close(1011, 'server error');
    expect(made.state.lastError).toBe('the connection closed (1011: server error)');
    expect(timers.waits).toEqual([1000]);
  });

  it('gives up on a connection that Slack does not say hello on, and opens another', async () => {
    const { made, sockets, timers } = client();
    made.start();
    await settle();
    timers.run(HELLO_TIMEOUT_MS);
    expect(sockets[0]!.closed).toEqual({ code: 4000, reason: 'no hello' });
    expect(made.state).toMatchObject({ phase: 'reconnecting', lastError: 'Slack did not say hello within 30 s' });
    timers.run(1000);
    await settle();
    expect(sockets).toHaveLength(2);
  });

  it('says so when the socket cannot even be made', async () => {
    const timers = new FakeTimers();
    const made = new SocketModeClient({
      open: async () => 'wss://wss-primary.slack.com/link/?ticket=1',
      socket: () => {
        throw new TypeError('WebSocket is not available');
      },
      onInteractive: () => undefined,
      logger: createLogger('silent'),
      timers: timers.timers,
    });
    made.start();
    await settle();
    expect(made.state).toMatchObject({ phase: 'reconnecting', lastError: 'could not connect: WebSocket is not available' });
  });

  it('closes the connection on stop, and tries no more', async () => {
    const { made, sockets, timers, opened } = client();
    made.start();
    await settle();
    sockets[0]!.hello();
    made.stop();
    expect(sockets[0]!.closed).toEqual({ code: 1000, reason: 'the factory is stopping' });
    expect(made.state.phase).toBe('stopped');
    expect(timers.waits).toEqual([]);
    sockets[0]!.drop();
    timers.run(MAX);
    await settle();
    expect(opened()).toBe(1);
  });

  it('does not connect when stopped while it asked for an address, nor after a failure then', async () => {
    let answer: (url: string) => void = () => undefined;
    const sockets: FakeSocket[] = [];
    const timers = new FakeTimers();
    const made = new SocketModeClient({
      open: () => new Promise<string>((resolve) => (answer = resolve)),
      socket: (url) => {
        sockets.push(new FakeSocket(url));
        return sockets.at(-1)!;
      },
      onInteractive: () => undefined,
      logger: createLogger('silent'),
      timers: timers.timers,
    });
    made.start();
    made.stop();
    answer('wss://wss-primary.slack.com/link/?ticket=1');
    await settle();
    expect(sockets).toEqual([]);

    const failing = new SocketModeClient({ open: async () => Promise.reject(new Error('down')), socket: () => new FakeSocket(''), onInteractive: () => undefined, logger: createLogger('silent'), timers: timers.timers });
    failing.stop();
    failing.start();
    await settle();
    expect(timers.waits).toEqual([]);
  });
});

const MAX = 10 * 60_000;
