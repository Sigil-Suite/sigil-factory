// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { UserRole } from '@sigil-factory/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Accounts, NewAccount } from './accounts.js';
import { FirstRunSetup, generateSetupCode, MAX_SETUP_ATTEMPTS, SetupError } from './setup.js';

/**
 * The decisions of first-run setup, against accounts kept in memory: when a code is issued,
 * which code is right, when it is replaced and when it is spent. That it works against the
 * real accounts and over HTTP is in `setup.integration.test.ts`.
 */

/** The two things setup asks of the accounts. */
class FakeAccounts implements Pick<Accounts, 'list' | 'create'> {
  names: string[] = [];
  /** What the next `create` fails with, as a refused username or password would. */
  refusal: Error | null = null;
  roles: (UserRole | undefined)[] = [];

  async list(): Promise<string[]> {
    return [...this.names];
  }

  async create(username: string, _password: string, role?: UserRole): Promise<NewAccount> {
    if (this.refusal) {
      throw this.refusal;
    }
    const name = username.trim().toLowerCase();
    this.names.push(name);
    this.roles.push(role);
    return { username: name, totpSecret: 'JBSWY3DPEHPK3PXP', otpauthUrl: `otpauth://totp/Sigil%20Factory:${name}` };
  }
}

const PASSWORD = 'correct horse battery';
const FIRST = 'ABCDE-FGHJK-MNPQR-STUVW';
const SECOND = 'XYZ23-45678-9ABCD-EFGHJ';
const WRONG = 'AAAAA-AAAAA-AAAAA-AAAAA';

describe('first-run setup', () => {
  let accounts: FakeAccounts;
  let announced: string[];
  let setup: FirstRunSetup;

  beforeEach(() => {
    accounts = new FakeAccounts();
    announced = [];
    const codes = [FIRST, SECOND];
    setup = new FirstRunSetup(
      accounts,
      (code) => announced.push(code),
      () => codes[Math.min(announced.length, codes.length - 1)]!,
    );
  });

  it('makes codes of four groups of five characters that are hard to misread', () => {
    const code = generateSetupCode();

    expect(code).toMatch(/^([A-HJ-NP-Z2-9]{5}-){3}[A-HJ-NP-Z2-9]{5}$/);
    expect(generateSetupCode()).not.toBe(code);
  });

  it('is needed, and announces a code, only while there is no account', async () => {
    expect(await setup.needed()).toBe(true);
    await setup.begin();
    expect(announced).toEqual([FIRST]);

    accounts.names = ['ana'];
    const later = new FirstRunSetup(accounts, (code) => announced.push(code));
    await later.begin();
    expect(await later.needed()).toBe(false);
    expect(announced).toEqual([FIRST]);
  });

  it('creates the first account with the code, whatever its case, spaces and dashes', async () => {
    await setup.begin();

    const account = await setup.createAccount(` ${FIRST.toLowerCase().replace(/-/g, ' ')} `, 'Ana', PASSWORD);

    expect(account).toEqual({ username: 'ana', totpSecret: 'JBSWY3DPEHPK3PXP', otpauthUrl: 'otpauth://totp/Sigil%20Factory:ana' });
    expect(accounts.names).toEqual(['ana']);
    // The role is left to the accounts, which make the first account an administrator.
    expect(accounts.roles).toEqual([undefined]);
  });

  it('refuses the code once an account exists, and says setup is done', async () => {
    await setup.begin();
    await setup.createAccount(FIRST, 'ana', PASSWORD);

    const again = await setup.createAccount(FIRST, 'bob', PASSWORD).catch((error: unknown) => error);

    expect(again).toBeInstanceOf(SetupError);
    expect(again).toMatchObject({ kind: 'not-needed', message: 'Setup is already done. Sign in, or ask for an account to be added on the server.' });
    expect(accounts.names).toEqual(['ana']);
  });

  it('refuses a wrong code, saying where the right one is, and creates nothing', async () => {
    await setup.begin();

    await expect(setup.createAccount(WRONG, 'ana', PASSWORD)).rejects.toMatchObject({ kind: 'wrong-code', message: 'That setup code is not right. Read it from the server log.' });
    await expect(setup.createAccount('', 'ana', PASSWORD)).rejects.toMatchObject({ kind: 'wrong-code' });

    expect(accounts.names).toEqual([]);
    expect(announced).toEqual([FIRST]);
    // The right code still works after wrong ones, short of the limit.
    expect((await setup.createAccount(FIRST, 'ana', PASSWORD)).username).toBe('ana');
  });

  it('replaces the code after the last wrong one allowed, announces the new one, and no longer takes the old', async () => {
    await setup.begin();

    for (let attempt = 1; attempt < MAX_SETUP_ATTEMPTS; attempt += 1) {
      await expect(setup.createAccount(WRONG, 'ana', PASSWORD)).rejects.toThrow('Read it from the server log.');
    }
    expect(announced).toEqual([FIRST]);
    await expect(setup.createAccount(WRONG, 'ana', PASSWORD)).rejects.toThrow('After several wrong codes a new one was written to the server log; the old one no longer works.');
    expect(announced).toEqual([FIRST, SECOND]);

    await expect(setup.createAccount(FIRST, 'ana', PASSWORD)).rejects.toMatchObject({ kind: 'wrong-code' });
    expect(accounts.names).toEqual([]);
    expect((await setup.createAccount(SECOND, 'ana', PASSWORD)).username).toBe('ana');
  });

  it('counts wrong codes afresh for a new code', async () => {
    await setup.begin();
    for (let attempt = 0; attempt < MAX_SETUP_ATTEMPTS; attempt += 1) {
      await setup.createAccount(WRONG, 'ana', PASSWORD).catch(() => undefined);
    }
    expect(announced).toHaveLength(2);

    for (let attempt = 1; attempt < MAX_SETUP_ATTEMPTS; attempt += 1) {
      await expect(setup.createAccount(WRONG, 'ana', PASSWORD)).rejects.toThrow('Read it from the server log.');
    }
    expect(announced).toHaveLength(2);
  });

  it('keeps the code usable when the username or password is refused', async () => {
    await setup.begin();
    accounts.refusal = new Error('A password must be at least 12 characters long');

    await expect(setup.createAccount(FIRST, 'ana', 'short')).rejects.toThrow('at least 12 characters');
    expect(announced).toEqual([FIRST]);

    accounts.refusal = null;
    expect((await setup.createAccount(FIRST, 'ana', PASSWORD)).username).toBe('ana');
  });

  it('issues and announces a code when one is asked about before any was issued, and refuses what was typed', async () => {
    // No `begin`: the service was started while an account existed, and the account has since been removed.
    await expect(setup.createAccount(WRONG, 'ana', PASSWORD)).rejects.toMatchObject({ kind: 'wrong-code' });

    expect(announced).toEqual([FIRST]);
    expect((await setup.createAccount(FIRST, 'ana', PASSWORD)).username).toBe('ana');
  });

  it('lets only one of two requests at once create the account', async () => {
    await setup.begin();

    const results = await Promise.allSettled([setup.createAccount(FIRST, 'ana', PASSWORD), setup.createAccount(FIRST, 'bob', PASSWORD)]);

    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(results[1]).toMatchObject({ reason: { kind: 'not-needed' } });
    expect(accounts.names).toEqual(['ana']);
  });

  it('carries on after a request that failed, instead of failing every one after it', async () => {
    await setup.begin();
    accounts.refusal = new Error('The database is busy');

    await expect(setup.createAccount(FIRST, 'ana', PASSWORD)).rejects.toThrow('The database is busy');
    accounts.refusal = null;

    expect((await setup.createAccount(FIRST, 'ana', PASSWORD)).username).toBe('ana');
  });
});
