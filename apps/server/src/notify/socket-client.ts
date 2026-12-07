// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import { ackFor, HELLO_TIMEOUT_MS, readFrame, reconnectDelay, socketUrlProblem, stepFor } from './socket-mode.js';

/** What the client needs of a WebSocket: Node's own (`globalThis.WebSocket`) has it, and the tests' fake. */
export interface SocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: { data?: unknown; code?: number; reason?: string }) => void): void;
}

/** Opens a WebSocket to an address. */
export type SocketFactory = (url: string) => SocketLike;

/** Node's own WebSocket. */
export const nodeSocket: SocketFactory = (url) => new WebSocket(url) as unknown as SocketLike;

/** The clock the client waits with; replaceable for tests. */
export interface Timers {
  setTimeout(work: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const REAL_TIMERS: Timers = {
  setTimeout: (work, ms) => {
    const handle = setTimeout(work, ms);
    handle.unref();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** Where the connection stands. */
export interface ClientState {
  phase: 'connecting' | 'connected' | 'reconnecting' | 'stopped';
  /** When it reached the phase. */
  since: number;
  /** Why it last dropped or could not be opened; null until it has. */
  lastError: string | null;
  /** The app Slack's hello named, for the identity check of a press. */
  appId: string | null;
}

/** How many envelope IDs are remembered, so that a resend is not acted on twice. */
const REMEMBERED = 200;

/**
 * One Socket Mode connection to Slack, kept open until `stop`: it asks for an address
 * (`open`, which calls `apps.connections.open` with the app-level token), connects to it,
 * acknowledges every envelope at once and hands each button press to `onInteractive` after
 * that, and connects again to a fresh address when Slack asks, when the connection drops, or
 * when no hello arrives in time, waiting longer after each failure in a row
 * (`reconnectDelay`). What to do with each frame is decided in `socket-mode.ts`.
 */
export class SocketModeClient {
  private socket: SocketLike | null = null;
  private timer: unknown = null;
  private helloTimer: unknown = null;
  private failures = 0;
  private stopped = false;
  private readonly seen: string[] = [];
  private current: ClientState;

  constructor(
    private readonly deps: {
      open: () => Promise<string>;
      socket: SocketFactory;
      onInteractive: (payload: unknown) => void | Promise<void>;
      logger: Pick<Logger, 'info' | 'warn'>;
      timers?: Timers;
      now?: () => number;
      random?: () => number;
    },
  ) {
    this.current = { phase: 'connecting', since: this.now(), lastError: null, appId: null };
  }

  get state(): ClientState {
    return this.current;
  }

  /** Opens the connection. Called once; it is kept open from then on. */
  start(): void {
    void this.connect();
  }

  /** Closes the connection and tries no more. */
  stop(): void {
    this.stopped = true;
    this.clear();
    this.drop(1000, 'the factory is stopping');
    this.move('stopped');
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private get timers(): Timers {
    return this.deps.timers ?? REAL_TIMERS;
  }

  private move(phase: ClientState['phase'], lastError: string | null = this.current.lastError): void {
    this.current = { ...this.current, phase, since: phase === this.current.phase ? this.current.since : this.now(), lastError };
  }

  private clear(): void {
    if (this.timer !== null) {
      this.timers.clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.helloTimer !== null) {
      this.timers.clearTimeout(this.helloTimer);
      this.helloTimer = null;
    }
  }

  /** Closes the socket in use, if there is one, so that nothing it still sends is read. */
  private drop(code: number, reason: string): void {
    const socket = this.socket;
    this.socket = null;
    try {
      socket?.close(code, reason);
    } catch {
      // Already closed.
    }
  }

  private async connect(): Promise<void> {
    if (this.stopped) {
      return;
    }
    let url: string;
    try {
      url = await this.deps.open();
      const problem = socketUrlProblem(url);
      if (problem) {
        throw new Error(problem);
      }
    } catch (error) {
      this.failed(`could not open a connection: ${messageOf(error)}`);
      return;
    }
    if (this.stopped) {
      return;
    }
    let socket: SocketLike;
    try {
      socket = this.deps.socket(url);
    } catch (error) {
      this.failed(`could not connect: ${messageOf(error)}`);
      return;
    }
    this.socket = socket;
    this.helloTimer = this.timers.setTimeout(() => {
      this.helloTimer = null;
      if (this.socket === socket) {
        this.drop(4000, 'no hello');
        this.failed(`Slack did not say hello within ${HELLO_TIMEOUT_MS / 1000} s`);
      }
    }, HELLO_TIMEOUT_MS);
    socket.addEventListener('message', (event) => this.received(socket, event.data));
    socket.addEventListener('close', (event) => {
      if (this.socket === socket) {
        this.socket = null;
        this.failed(`the connection closed (${event.code ?? 'no code'}${event.reason ? `: ${event.reason}` : ''})`);
      }
    });
    // An error is followed by a close, which is what connects again.
    socket.addEventListener('error', () => undefined);
  }

  private received(socket: SocketLike, data: unknown): void {
    if (this.socket !== socket) {
      return;
    }
    const step = stepFor(readFrame(typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : null), (id) => this.seen.includes(id));
    switch (step.do) {
      case 'ack':
        socket.send(ackFor(step.envelopeId));
        if (step.dispatch !== null) {
          this.seen.push(step.envelopeId);
          this.seen.splice(0, Math.max(0, this.seen.length - REMEMBERED));
          // After the acknowledgement: what a press does can take longer than Slack waits.
          void Promise.resolve()
            .then(() => this.deps.onInteractive(step.dispatch))
            .catch((error: unknown) => this.deps.logger.warn({ reason: messageOf(error) }, 'a button press from Slack could not be handled'));
        }
        return;
      case 'ready':
        if (this.helloTimer !== null) {
          this.timers.clearTimeout(this.helloTimer);
          this.helloTimer = null;
        }
        this.failures = 0;
        this.current = { ...this.current, appId: step.appId ?? this.current.appId };
        if (this.current.phase !== 'connected') {
          this.deps.logger.info({ appId: step.appId }, 'connected to Slack for button presses');
        }
        this.move('connected', null);
        return;
      case 'reconnect':
        this.deps.logger.info({ why: step.why }, 'connecting to Slack again');
        this.clear();
        this.drop(1000, 'reconnecting');
        this.move('reconnecting', step.delayMs > 0 ? step.why : this.current.lastError);
        this.schedule(step.delayMs);
        return;
      case 'ignore':
        return;
    }
  }

  private failed(why: string): void {
    if (this.stopped) {
      return;
    }
    this.failures += 1;
    if (this.helloTimer !== null) {
      this.timers.clearTimeout(this.helloTimer);
      this.helloTimer = null;
    }
    const delay = reconnectDelay(this.failures, (this.deps.random ?? Math.random)());
    this.deps.logger.warn({ reason: why, retryInMs: delay, failures: this.failures }, 'the connection to Slack for button presses is down; trying again');
    this.move('reconnecting', why);
    this.schedule(delay);
  }

  private schedule(delayMs: number): void {
    if (this.timer !== null) {
      this.timers.clearTimeout(this.timer);
    }
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      void this.connect();
    }, delayMs);
  }
}
