// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import type { Accounts, NewAccount } from './accounts.js';

/** Letters and digits that are hard to mistake for one another when read off a screen. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const GROUPS = 4;
const GROUP_LENGTH = 5;
/** After this many wrong codes the code is replaced and the new one is announced on the server. */
export const MAX_SETUP_ATTEMPTS = 5;

export class SetupError extends Error {
  constructor(
    readonly kind: 'not-needed' | 'wrong-code',
    message: string,
  ) {
    super(message);
    this.name = 'SetupError';
  }
}

export function generateSetupCode(): string {
  const group = () => Array.from({ length: GROUP_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return Array.from({ length: GROUPS }, group).join('-');
}

/** A code as typed: case, spaces and dashes do not matter. */
const digest = (code: string) => createHash('sha256').update(code.toUpperCase().replace(/[\s-]/g, '')).digest();

/**
 * First-run setup: while the factory has no dashboard account, whoever can read a
 * one-time code from the server's log may create the first one. The code exists only
 * while there are no accounts, is kept only as a hash in memory, and stops working the
 * moment an account exists.
 */
export class FirstRunSetup {
  private codeHash: Buffer | null = null;
  private failures = 0;
  /** One account creation at a time, so two requests cannot both spend the code. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    /** All that setup asks of the accounts: who exists, and to create one. */
    private readonly accounts: Pick<Accounts, 'list' | 'create'>,
    /** Shows the code to whoever runs the server, for example in its log. */
    private readonly announce: (code: string) => void,
    private readonly generate: () => string = generateSetupCode,
  ) {}

  /** True while there is no account, so the dashboard should offer setup. */
  async needed(): Promise<boolean> {
    return (await this.accounts.list()).length === 0;
  }

  /** Issues and announces a code if setup is needed. Call at start-up. */
  async begin(): Promise<void> {
    if (await this.needed()) {
      this.issue();
    }
  }

  private issue(): void {
    const code = this.generate();
    this.codeHash = digest(code);
    this.failures = 0;
    this.announce(code);
  }

  /** Creates the first account if the code is right. The code cannot be used again. */
  createAccount(code: string, username: string, password: string): Promise<NewAccount> {
    const run = this.queue.then(async () => {
      if (!(await this.needed())) {
        this.codeHash = null;
        throw new SetupError('not-needed', 'Setup is already done. Sign in, or ask for an account to be added on the server.');
      }
      if (!this.codeHash) {
        this.issue();
      }
      if (!timingSafeEqual(digest(code), this.codeHash!)) {
        this.failures += 1;
        if (this.failures >= MAX_SETUP_ATTEMPTS) {
          this.issue();
          throw new SetupError('wrong-code', 'That setup code is not right. After several wrong codes a new one was written to the server log; the old one no longer works.');
        }
        throw new SetupError('wrong-code', 'That setup code is not right. Read it from the server log.');
      }
      // A bad username or password throws here and leaves the code usable.
      const account = await this.accounts.create(username, password);
      this.codeHash = null;
      return account;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
