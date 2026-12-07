// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { Accounts } from '../auth/accounts.js';
import { CSRF_HEADER } from '../auth/http.js';
import { requiredRole, roleAllows } from '../auth/roles.js';
import { TEST_PASSWORD_COST } from '../auth/testing.js';
import { totpCode, totpStep } from '../auth/totp.js';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import type { DbHandle } from '../db/client.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';

const PASSWORD = 'correct horse battery';

describe('roles', () => {
  it('lets each role do what the roles below it can', () => {
    expect(roleAllows('admin', 'operator')).toBe(true);
    expect(roleAllows('operator', 'viewer')).toBe(true);
    expect(roleAllows('operator', 'admin')).toBe(false);
    expect(roleAllows('viewer', 'operator')).toBe(false);
  });

  it('opens reading to everyone, day-to-day actions to operators, and the rest to administrators', () => {
    for (const path of ['/api/jobs', '/api/settings', '/api/credentials', '/api/audit', '/api/audit/export', '/api/jobs/abc/stream']) {
      expect(requiredRole('GET', path), path).toBe('viewer');
    }
    for (const path of ['/api/auth/confirm', '/api/auth/sign-out']) {
      expect(requiredRole('POST', path), path).toBe('viewer');
    }
    for (const path of ['/api/jobs/abc/cancel', '/api/jobs/abc/retry', '/api/work-items/start', '/api/work-items/start-many', '/api/queue/pause', '/api/settings/refresh', '/api/credentials/claude-api-key/test']) {
      expect(requiredRole('POST', path), path).toBe('operator');
    }
    for (const path of ['/api/settings/repos', '/api/settings/guidance', '/api/settings/allow-anyone', '/api/credentials/claude-api-key', '/api/credentials/claude-api-key/delete', '/api/notifications/events', '/api/something/new']) {
      expect(requiredRole('POST', path), path).toBe('admin');
    }
    expect(requiredRole('GET', '/api/users')).toBe('admin');
    expect(requiredRole('POST', '/api/users/ana/role')).toBe('admin');
  });
});

describe('users API', () => {
  let handle: DbHandle;
  let accounts: Accounts;
  let app: FastifyInstance;
  let cookies: Record<string, string>;

  const signIn = async (username: string, secret: string) => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-in',
      payload: { username, password: PASSWORD, code: totpCode(secret, totpStep(Date.now())) },
      headers: { [CSRF_HEADER]: '1' },
    });
    cookies[username] = String(response.headers['set-cookie']).split(';')[0]!;
  };
  const get = (url: string, as = 'ana') => app.inject({ method: 'GET', url, headers: { cookie: cookies[as]! } });
  const post = (url: string, payload: object = {}, as = 'ana') => app.inject({ method: 'POST', url, payload, headers: { cookie: cookies[as]!, [CSRF_HEADER]: '1' } });

  beforeEach(async () => {
    handle = await openTestDatabase();
    const masterKey = generateKey();
    accounts = new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST);
    cookies = {};
    app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: new CredentialStore(handle.db, masterKey), accounts });
    await signIn('ana', (await accounts.create('ana', PASSWORD)).totpSecret);
    await post('/api/auth/confirm', { password: PASSWORD });
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  it('says who is signed in and what they may do', async () => {
    expect((await get('/api/auth/session')).json()).toMatchObject({ username: 'ana', role: 'admin' });
  });

  it('creates an account with a role and hands back its authenticator secret once', async () => {
    const created = await post('/api/users', { username: 'Ben', password: PASSWORD, role: 'operator' });

    expect(created.statusCode).toBe(200);
    expect(created.json()).toMatchObject({ username: 'ben', totpSecret: expect.any(String), otpauthUrl: expect.stringContaining('otpauth://totp/') });
    const list = (await get('/api/users')).json();
    expect(list.you).toBe('ana');
    expect(list.users.map((user: { username: string; role: string }) => [user.username, user.role])).toEqual([['ana', 'admin'], ['ben', 'operator']]);
    expect(JSON.stringify(list)).not.toContain(created.json().totpSecret);
    expect((await get('/api/audit')).json().entries[0]).toMatchObject({ actor: 'ana', action: 'user.create', target: 'ben', detail: { role: 'operator' } });

    for (const body of [{ username: 'ben', password: PASSWORD, role: 'operator' }, { username: 'cy', password: 'short', role: 'viewer' }, { username: 'cy', password: PASSWORD, role: 'owner' }, { username: '!', password: PASSWORD, role: 'viewer' }]) {
      expect((await post('/api/users', body)).statusCode, JSON.stringify(body)).toBe(400);
    }
  });

  it('holds each role to what it may do', async () => {
    const ben = (await post('/api/users', { username: 'ben', password: PASSWORD, role: 'operator' })).json();
    const cy = (await post('/api/users', { username: 'cy', password: PASSWORD, role: 'viewer' })).json();
    await signIn('ben', ben.totpSecret);
    await signIn('cy', cy.totpSecret);

    // A viewer reads, and changes nothing.
    expect((await get('/api/jobs', 'cy')).statusCode).toBe(200);
    expect((await get('/api/settings', 'cy')).statusCode).toBe(200);
    expect((await get('/api/audit', 'cy')).statusCode).toBe(200);
    const refused = await post('/api/queue/pause', { paused: true }, 'cy');
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toContain('can only view');
    expect((await get('/api/users', 'cy')).statusCode).toBe(403);

    // An operator runs the factory, and cannot change how it is set up.
    expect((await post('/api/queue/pause', { paused: true }, 'ben')).statusCode).toBe(200);
    expect((await post('/api/settings/overrides', { overrides: { dailyCostCapUsd: 1 } }, 'ben')).json().error).toBe('Only an administrator can do this.');
    expect((await post('/api/credentials/claude-api-key', { value: 'sk-ant-test-0123456789abcdef-KEY1', password: PASSWORD }, 'ben')).statusCode).toBe(403);
    expect((await post('/api/users', { username: 'dee', password: PASSWORD, role: 'admin' }, 'ben')).statusCode).toBe(403);
    expect((await get('/api/users', 'ben')).statusCode).toBe(403);

    // An escaped path reaches the same route, and is held to the same rule (found by the repository scan of 25 November 2026).
    for (const path of ['/api/%75sers', '/api/user%73', '/api/%75%73%65%72%73', '/api/users%2F']) {
      expect((await get(path, 'cy')).statusCode, path).not.toBe(200);
      expect((await get(path, 'ben')).statusCode, path).not.toBe(200);
    }
    expect((await get('/api/%75sers', 'cy')).statusCode).toBe(403);
    expect((await get('/api/%75sers')).statusCode).toBe(200);

    // Refusals are recorded.
    const refusals = (await get('/api/audit?q=access.refused')).json().entries;
    expect(refusals.length).toBeGreaterThanOrEqual(5);
    expect(refusals.at(-1)).toMatchObject({ actor: 'cy', target: 'POST /api/queue/pause', detail: { role: 'viewer', needed: 'operator' } });
  });

  it('changes a role, resets a password and removes an account', async () => {
    const ben = (await post('/api/users', { username: 'ben', password: PASSWORD, role: 'viewer' })).json();
    await signIn('ben', ben.totpSecret);

    expect((await post('/api/users/ben/role', { role: 'operator' })).json().users[1]).toMatchObject({ username: 'ben', role: 'operator' });
    expect((await post('/api/queue/pause', { paused: false }, 'ben')).statusCode).toBe(200);

    // A new password signs them out everywhere.
    expect((await post('/api/users/ben/password', { password: 'short' })).statusCode).toBe(400);
    expect((await post('/api/users/ben/password', { password: 'another long password' })).statusCode).toBe(200);
    expect((await get('/api/jobs', 'ben')).statusCode).toBe(401);

    expect((await post('/api/users/ben/remove')).json().users.map((user: { username: string }) => user.username)).toEqual(['ana']);
    expect((await post('/api/users/ben/remove')).statusCode).toBe(400);
    expect((await post('/api/users/nobody/role', { role: 'admin' })).statusCode).toBe(400);
  });

  it('never leaves the factory without an administrator', async () => {
    expect((await post('/api/users/ana/role', { role: 'operator' })).json().error).toContain('only administrator');
    expect((await post('/api/users/ana/remove')).json().error).toContain('cannot remove your own account');

    await post('/api/users', { username: 'ben', password: PASSWORD, role: 'admin' });
    expect((await post('/api/users/ana/role', { role: 'operator' })).statusCode).toBe(200);
    expect(await accounts.roleOf('ana')).toBe('operator');
    expect(await accounts.roleOf('ben')).toBe('admin');
    // Now an operator, ana can no longer manage accounts.
    expect((await get('/api/users')).statusCode).toBe(403);
  });

  it('asks for the password again before changing accounts', async () => {
    await accounts.create('ben', PASSWORD, 'viewer');
    await post('/api/auth/sign-out');
    const fresh = await accounts.create('zed', PASSWORD, 'admin');
    await signIn('zed', fresh.totpSecret);

    for (const [url, body] of [['/api/users', { username: 'cy', password: PASSWORD, role: 'viewer' }], ['/api/users/ben/role', { role: 'admin' }], ['/api/users/ben/password', { password: PASSWORD }], ['/api/users/ben/remove', {}]] as const) {
      expect((await post(url, body, 'zed')).json().code, url).toBe('confirm-password');
    }
    expect(await accounts.list()).toEqual(['ana', 'ben', 'zed']);
  });
});
