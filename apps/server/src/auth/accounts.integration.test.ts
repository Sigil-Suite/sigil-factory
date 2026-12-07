// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { generateKey } from '../credentials/crypto.js';
import type { DbHandle } from '../db/client.js';
import { users } from '../db/schema.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { AccountError, Accounts, LOCKOUT_MS, MAX_FAILED_ATTEMPTS, SESSION_LIFETIME_MS } from './accounts.js';
import { CSRF_HEADER, SESSION_COOKIE } from './http.js';
import { PASSWORD_COST, WeakPasswordError } from './passwords.js';
import { TEST_PASSWORD_COST } from './testing.js';
import { totpCode, totpStep } from './totp.js';

const PASSWORD = 'correct horse battery';

describe('Accounts', () => {
  let handle: DbHandle;
  let accounts: Accounts;
  let clock: number;
  let secret: string;
  const masterKey = generateKey();
  const code = (offsetSteps = 0) => totpCode(secret, totpStep(clock) + offsetSteps);

  beforeEach(async () => {
    handle = await openTestDatabase();
    clock = 1_800_000_000_000;
    accounts = new Accounts(handle.db, masterKey, () => clock, TEST_PASSWORD_COST);
    secret = (await accounts.create('Ana', PASSWORD)).totpSecret;
  });

  afterEach(() => handle.close());

  it("hashes a password at the factory's own cost unless a lower one is passed, and signs in with it", async () => {
    // As the factory makes its accounts: with no cost passed. The others in this file pass TEST_PASSWORD_COST.
    const factory = new Accounts(handle.db, masterKey, () => clock);
    const ben = (await factory.create('ben', PASSWORD)).totpSecret;

    const rows = await handle.db.select().from(users);
    expect(PASSWORD_COST).toEqual({ N: 16_384, r: 8, p: 1 });
    expect(rows.find((row) => row.username === 'ben')!.passwordHash).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(rows.find((row) => row.username === 'ana')!.passwordHash).toMatch(/^scrypt\$16\$1\$1\$/);
    expect(await factory.signIn('ben', PASSWORD, totpCode(ben, totpStep(clock)))).toMatchObject({ username: 'ben' });
    expect(await factory.signIn('nobody', PASSWORD, code())).toBeNull();
  });

  it('stores neither the password nor the authenticator secret in the clear', async () => {
    const [row] = await handle.db.select().from(users);

    expect(row!.username).toBe('ana');
    expect(JSON.stringify(row)).not.toContain(PASSWORD);
    expect(JSON.stringify(row)).not.toContain(secret);
  });

  it('refuses a duplicate, a bad username and a weak password', async () => {
    await expect(accounts.create('ANA', PASSWORD)).rejects.toBeInstanceOf(AccountError);
    await expect(accounts.create('a b', PASSWORD)).rejects.toBeInstanceOf(AccountError);
    await expect(accounts.create('ben', 'short')).rejects.toBeInstanceOf(WeakPasswordError);
    expect(await accounts.list()).toEqual(['ana']);
  });

  it('signs in with the password and a current code, and recognises the session', async () => {
    const session = await accounts.signIn(' ANA ', PASSWORD, code());

    expect(session).toMatchObject({ username: 'ana', expiresAt: clock + SESSION_LIFETIME_MS });
    expect(await accounts.sessionUser(session!.token)).toBe('ana');
    expect(await accounts.sessionUser('made-up-token')).toBeNull();
    expect(await accounts.sessionUser(undefined)).toBeNull();
  });

  it.each([
    ['a wrong password', () => ['ana', 'wrong password here', code()]],
    ['a wrong code', () => ['ana', PASSWORD, '000000']],
    ['an unknown user', () => ['nobody', PASSWORD, code()]],
  ])('refuses %s', async (_name, attempt) => {
    const [username, password, value] = attempt() as [string, string, string];

    expect(await accounts.signIn(username, password, value)).toBeNull();
  });

  it('does not accept the same code twice', async () => {
    const value = code();
    expect(await accounts.signIn('ana', PASSWORD, value)).not.toBeNull();

    expect(await accounts.signIn('ana', PASSWORD, value)).toBeNull();
  });

  it('locks the account after repeated failures, then lets it sign in again', async () => {
    for (let attempt = 0; attempt < MAX_FAILED_ATTEMPTS; attempt += 1) {
      expect(await accounts.signIn('ana', 'wrong password here', code())).toBeNull();
    }
    expect(await accounts.signIn('ana', PASSWORD, code())).toBeNull();

    clock += LOCKOUT_MS + 1_000;
    expect(await accounts.signIn('ana', PASSWORD, code())).not.toBeNull();
  });

  it('ends a session when it expires or the user signs out', async () => {
    const first = await accounts.signIn('ana', PASSWORD, code());
    await accounts.signOut(first!.token);
    expect(await accounts.sessionUser(first!.token)).toBeNull();

    clock += 60_000;
    const second = await accounts.signIn('ana', PASSWORD, code());
    clock += SESSION_LIFETIME_MS + 1;
    expect(await accounts.sessionUser(second!.token)).toBeNull();
  });

  it('signs the user out everywhere when the password changes or the user is removed', async () => {
    const session = await accounts.signIn('ana', PASSWORD, code());

    await accounts.setPassword('ana', 'a brand new password');
    expect(await accounts.sessionUser(session!.token)).toBeNull();
    clock += 60_000;
    expect(await accounts.signIn('ana', PASSWORD, code())).toBeNull();
    clock += 60_000;
    const again = await accounts.signIn('ana', 'a brand new password', code());
    expect(again).not.toBeNull();

    expect(await accounts.remove('ana')).toBe(true);
    expect(await accounts.sessionUser(again!.token)).toBeNull();
    expect(await accounts.remove('ana')).toBe(false);
    await expect(accounts.setPassword('ana', PASSWORD)).rejects.toBeInstanceOf(AccountError);
  });

  it('cannot read authenticator secrets with a different master key', async () => {
    const other = new Accounts(handle.db, generateKey(), () => clock, TEST_PASSWORD_COST);

    await expect(other.signIn('ana', PASSWORD, code())).rejects.toThrow();
  });

  describe('over HTTP', () => {
    const app = () => buildApp({ db: handle.db, logger: createLogger('silent'), accounts });
    const signIn = (server: ReturnType<typeof app>, body: object, headers: Record<string, string> = { [CSRF_HEADER]: '1' }) =>
      server.inject({ method: 'POST', url: '/api/auth/sign-in', payload: body, headers });
    const cookieOf = (response: { headers: Record<string, unknown> }) => String(response.headers['set-cookie']).split(';')[0]!;

    it('keeps the API closed without a session, and health open', async () => {
      const server = app();

      expect((await server.inject({ method: 'GET', url: '/api/anything' })).statusCode).toBe(401);
      expect((await server.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
      expect((await server.inject({ method: 'GET', url: '/api/auth/session' })).json()).toEqual({ username: null, role: null, available: true, setupNeeded: false });
      await server.close();
    });

    it('signs in with a cookie the browser keeps to itself', async () => {
      const server = app();

      const response = await signIn(server, { username: 'ana', password: PASSWORD, code: code() });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ username: 'ana' });
      const setCookie = String(response.headers['set-cookie']);
      expect(setCookie).toContain(`${SESSION_COOKIE}=`);
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Strict');
      expect(setCookie).not.toContain('Secure');
      const session = await server.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: cookieOf(response) } });
      expect(session.json()).toEqual({ username: 'ana', role: 'admin', available: true, setupNeeded: false });
      await server.close();
    });

    it('marks the cookie Secure behind the HTTPS proxy', async () => {
      const server = app();

      const response = await signIn(server, { username: 'ana', password: PASSWORD, code: code() }, { [CSRF_HEADER]: '1', 'x-forwarded-proto': 'https' });

      expect(String(response.headers['set-cookie'])).toContain('Secure');
      await server.close();
    });

    it('refuses a wrong sign-in without saying which part was wrong', async () => {
      const server = app();

      const response = await signIn(server, { username: 'ana', password: 'wrong password here', code: code() });

      expect(response.statusCode).toBe(401);
      expect(response.json().error).toContain('username, password or code');
      expect(response.headers['set-cookie']).toBeUndefined();
      await server.close();
    });

    it('refuses a request that changes something unless it comes from the dashboard', async () => {
      const server = app();

      const response = await signIn(server, { username: 'ana', password: PASSWORD, code: code() }, {});

      expect(response.statusCode).toBe(403);
      await server.close();
    });

    it('signs out', async () => {
      const server = app();
      const cookie = cookieOf(await signIn(server, { username: 'ana', password: PASSWORD, code: code() }));

      const out = await server.inject({ method: 'POST', url: '/api/auth/sign-out', headers: { cookie, [CSRF_HEADER]: '1' } });

      expect(out.statusCode).toBe(200);
      expect((await server.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } })).json().username).toBeNull();
      await server.close();
    });

    it('says sign-in is unavailable when the server has no master key', async () => {
      const server = buildApp({ db: handle.db, logger: createLogger('silent'), accounts: null });

      expect((await signIn(server, { username: 'ana', password: PASSWORD, code: code() })).statusCode).toBe(503);
      expect((await server.inject({ method: 'GET', url: '/api/auth/session' })).json()).toEqual({ username: null, role: null, available: false, setupNeeded: false });
      await server.close();
    });
  });
});
