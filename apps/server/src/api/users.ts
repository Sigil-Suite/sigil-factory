// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { NewAccountView, UsersView } from '@sigil-factory/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Accounts } from '../auth/accounts.js';
import { passwordConfirmed } from '../auth/http.js';
import { bodyOf, parseNewPassword, parseNewUser, parseRole } from './validation.js';
import type { AuditLog } from '../db/audit.js';
import { answerError } from './http-errors.js';

/**
 * Routes for managing dashboard accounts. All of them need an administrator (see
 * `requiredRole`), and every change asks for the administrator's password again.
 */
export function registerUserRoutes(app: FastifyInstance, deps: { accounts: Accounts | null; audit: AuditLog }): void {
  const { accounts, audit } = deps;

  const view = async (request: FastifyRequest): Promise<UsersView> => ({ you: request.user!, users: accounts ? await accounts.listUsers() : [] });

  /** Answers the request itself when it may not go ahead; otherwise returns the accounts. */
  const guard = async (request: FastifyRequest, reply: FastifyReply): Promise<Accounts | null> => {
    if (!accounts) {
      void reply.code(409).send({ error: 'Accounts are unavailable: the server has no master key.' });
      return null;
    }
    return (await passwordConfirmed(request, reply, accounts)) ? accounts : null;
  };

  app.get('/api/users', view);

  /** Creates an account. The answer carries the authenticator secret, which is not shown again. */
  app.post('/api/users', async (request, reply): Promise<NewAccountView | FastifyReply> => {
    const parsed = parseNewUser(bodyOf(request.body));
    if (!parsed.ok) {
      return reply.code(400).send({ error: parsed.error });
    }
    const body = parsed.value;
    const target = await guard(request, reply);
    if (!target) {
      return reply;
    }
    try {
      const created = await target.create(body.username, body.password, body.role);
      await audit.record({ actor: request.user!, action: 'user.create', target: created.username, detail: { role: body.role } });
      return { username: created.username, totpSecret: created.totpSecret, otpauthUrl: created.otpauthUrl };
    } catch (error) {
      return answerError(reply, error);
    }
  });

  app.post('/api/users/:name/role', async (request, reply): Promise<UsersView | FastifyReply> => {
    const { name } = request.params as { name: string };
    const parsed = parseRole(bodyOf(request.body));
    if (!parsed.ok) {
      return reply.code(400).send({ error: parsed.error });
    }
    const role = parsed.value;
    const target = await guard(request, reply);
    if (!target) {
      return reply;
    }
    try {
      await target.setRole(name, role);
    } catch (error) {
      return answerError(reply, error);
    }
    await audit.record({ actor: request.user!, action: 'user.role', target: name.toLowerCase(), detail: { role } });
    return view(request);
  });

  /** Sets a new password for someone, which signs them out everywhere. */
  app.post('/api/users/:name/password', async (request, reply): Promise<UsersView | FastifyReply> => {
    const { name } = request.params as { name: string };
    const parsed = parseNewPassword(bodyOf(request.body));
    if (!parsed.ok) {
      return reply.code(400).send({ error: parsed.error });
    }
    const password = parsed.value;
    const target = await guard(request, reply);
    if (!target) {
      return reply;
    }
    try {
      await target.setPassword(name, password);
    } catch (error) {
      return answerError(reply, error);
    }
    await audit.record({ actor: request.user!, action: 'user.password', target: name.toLowerCase() });
    return view(request);
  });

  app.post('/api/users/:name/remove', async (request, reply): Promise<UsersView | FastifyReply> => {
    const { name } = request.params as { name: string };
    const target = await guard(request, reply);
    if (!target) {
      return reply;
    }
    if (name.trim().toLowerCase() === request.user) {
      return reply.code(400).send({ error: 'You cannot remove your own account. Ask another administrator to.' });
    }
    try {
      await target.removeUser(name);
    } catch (error) {
      return answerError(reply, error);
    }
    await audit.record({ actor: request.user!, action: 'user.remove', target: name.toLowerCase() });
    return view(request);
  });
}
