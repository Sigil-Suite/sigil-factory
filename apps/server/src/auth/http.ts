// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AccountError, SESSION_LIFETIME_MS, type Accounts } from './accounts.js';
import type { NewAccountView, SessionView, UserRole } from '@sigil-factory/shared';
import { WeakPasswordError } from './passwords.js';
import { decodedPath, isPublicRead, requiredRoleForRequest, ROLE_REFUSALS, roleAllows } from './roles.js';
import type { AuditLog } from '../db/audit.js';
import { SetupError, type FirstRunSetup } from './setup.js';

export const SESSION_COOKIE = 'sf_session';
/** Sent by the dashboard on every request that changes something. A form on another site cannot send it. */
export const CSRF_HEADER = 'x-sigil-factory';

declare module 'fastify' {
  interface FastifyRequest {
    /** The signed-in user, set for every `/api` route except the sign-in routes. */
    user?: string;
    /** What the signed-in user may do. */
    role?: UserRole;
    /** The session's token, for checking whether the password was given again recently. */
    sessionToken?: string;
  }
}

function cookieValue(request: FastifyRequest, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) {
      return rest.join('=');
    }
  }
  return undefined;
}

function sessionCookie(request: FastifyRequest, token: string, maxAgeSeconds: number): string {
  // Behind the HTTPS proxy the cookie is marked Secure; on plain localhost it cannot be.
  const secure = request.protocol === 'https' || request.headers['x-forwarded-proto'] === 'https';
  return [`${SESSION_COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSeconds}`, ...(secure ? ['Secure'] : [])].join('; ');
}

/**
 * Adds sign-in, sign-out and session routes, and puts every other `/api` route behind a
 * session. Requests that change something must also carry the dashboard's own header,
 * which stops another site from making them through the user's browser.
 *
 * `accounts` is null while no master key is available; then nobody can sign in.
 */
/** Sent with a 403 when a change needs the password again; the dashboard then asks for it and retries. */
export const CONFIRM_PASSWORD_CODE = 'confirm-password';

/**
 * Lets a sensitive change through only when the user gave their password again in the
 * last few minutes. Otherwise answers the request itself and returns false.
 */
export async function passwordConfirmed(request: FastifyRequest, reply: FastifyReply, accounts: Accounts | null): Promise<boolean> {
  // Without accounts nobody can be signed in, so there is no password to ask for.
  if (!accounts || (await accounts.recentlyConfirmed(request.sessionToken))) {
    return true;
  }
  void reply.code(403).send({ error: 'Give your password again to make this change.', code: CONFIRM_PASSWORD_CODE });
  return false;
}

export function registerAuth(app: FastifyInstance, accounts: Accounts | null, setup: FirstRunSetup | null = null, audit: AuditLog | null = null): void {
  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    const path = request.url.split('?')[0]!;
    if (!path.startsWith('/api/')) {
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.headers[CSRF_HEADER] === undefined) {
      return reply.code(403).send({ error: 'This request must come from the dashboard.' });
    }
    if (path === '/api/auth/sign-in' || path === '/api/auth/session' || path === '/api/setup/account') {
      return;
    }
    // The sign-in and first-run pages show the deployment's name, colour and logo, so those are read without a session.
    if (isPublicRead(request.method, path)) {
      return;
    }
    const token = cookieValue(request, SESSION_COOKIE);
    const account = await accounts?.sessionAccount(token);
    if (!account) {
      return reply.code(401).send({ error: 'Sign in to continue.' });
    }
    // The router decodes the path before it matches a route, so the role is judged on every way the
    // path can be read (as sent, decoded, and the matched route's pattern) and the strictest answer wins.
    const needed = requiredRoleForRequest(request.method, [path, decodedPath(path), request.routeOptions.url]);
    if (!roleAllows(account.role, needed)) {
      await audit?.record({ actor: account.username, action: 'access.refused', target: `${request.method} ${path}`, detail: { role: account.role, needed } });
      return reply.code(403).send({ error: ROLE_REFUSALS[needed] });
    }
    request.user = account.username;
    request.role = account.role;
    request.sessionToken = token;
  });

  app.post('/api/auth/sign-in', async (request, reply) => {
    if (!accounts) {
      return reply.code(503).send({ error: 'Sign-in is unavailable: the server has no master key configured.' });
    }
    const body = (request.body ?? {}) as Record<string, unknown>;
    const text = (value: unknown) => (typeof value === 'string' ? value : '');
    const session = await accounts.signIn(text(body.username), text(body.password), text(body.code));
    if (!session) {
      await audit?.record({ actor: text(body.username).trim().toLowerCase().slice(0, 64) || 'unknown', action: 'sign-in.refused' });
      return reply.code(401).send({ error: 'The username, password or code is not right, or the account is locked for a few minutes.' });
    }
    request.log.info({ user: session.username }, 'signed in');
    await audit?.record({ actor: session.username, action: 'sign-in' });
    return reply
      .header('set-cookie', sessionCookie(request, session.token, Math.floor(SESSION_LIFETIME_MS / 1000)))
      .send({ username: session.username, expiresAt: session.expiresAt });
  });

  app.get('/api/auth/session', async (request): Promise<SessionView> => {
    const account = (await accounts?.sessionAccount(cookieValue(request, SESSION_COOKIE))) ?? null;
    return { username: account?.username ?? null, role: account?.role ?? null, available: accounts !== null, setupNeeded: setup !== null && (await setup.needed()) };
  });

  /**
   * First-run setup: creates the first account for whoever holds the one-time code from
   * the server log. Open to callers who are not signed in, because nobody can be yet.
   */
  app.post('/api/setup/account', async (request, reply): Promise<NewAccountView | FastifyReply> => {
    if (!setup) {
      return reply.code(503).send({ error: 'Setup is unavailable: the server has no master key configured.' });
    }
    const body = (request.body ?? {}) as Record<string, unknown>;
    const text = (value: unknown) => (typeof value === 'string' ? value : '');
    try {
      const account = await setup.createAccount(text(body.code), text(body.username), text(body.password));
      request.log.info({ user: account.username }, 'first account created through setup');
      await audit?.record({ actor: 'setup', action: 'account.create', target: account.username });
      return { username: account.username, totpSecret: account.totpSecret, otpauthUrl: account.otpauthUrl };
    } catch (error) {
      if (error instanceof SetupError) {
        return reply.code(error.kind === 'not-needed' ? 409 : 403).send({ error: error.message });
      }
      if (error instanceof AccountError || error instanceof WeakPasswordError) {
        return reply.code(400).send({ error: `${error.message}.` });
      }
      throw error;
    }
  });

  /** Gives the password again, which unlocks sensitive changes for a few minutes. */
  app.post('/api/auth/confirm', async (request, reply) => {
    const password = ((request.body ?? {}) as Record<string, unknown>).password;
    const confirmed = typeof password === 'string' && (await accounts?.confirmSession(request.sessionToken, password)) === true;
    await audit?.record({ actor: request.user!, action: confirmed ? 'password.confirm' : 'password.refused' });
    if (!confirmed) {
      return reply.code(403).send({ error: 'Your password is not right, or the account is locked for a few minutes.' });
    }
    return { confirmed: true };
  });

  app.post('/api/auth/sign-out', async (request, reply) => {
    await accounts?.signOut(cookieValue(request, SESSION_COOKIE));
    return reply.header('set-cookie', sessionCookie(request, '', 0)).send({ ok: true });
  });
}
