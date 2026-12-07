// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ReferenceSuiteLiveView, ReferenceSuitePlanView, ReferenceSuiteStart } from '@sigil-factory/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { SuiteRefusal, type ReferenceSuiteRunner } from '../reference/runner.js';
import { SuiteSetupError } from '../reference/setup.js';
import { afterPassword, type ApiContext } from './route-context.js';

/**
 * The reference suite run from the Validation screen: its plan for a repo, starting a run
 * (after the password is asked for again, since a run spends money and changes the repo),
 * cancelling it, and what it has said so far. Starting, planning and cancelling are an
 * administrator's, as every POST is unless `roles.ts` says otherwise.
 */
export function registerReferenceSuiteRoutes(app: FastifyInstance, api: Pick<ApiContext, 'accounts'>, runner: ReferenceSuiteRunner): void {
  app.get('/api/validation/current', async (): Promise<ReferenceSuiteLiveView> => runner.view());

  app.post('/api/validation/plan', async (request, reply): Promise<ReferenceSuitePlanView | FastifyReply> => {
    const asked = (request.body ?? {}) as ReferenceSuiteStart;
    return refused(reply, () => runner.plan(asked));
  });

  app.post('/api/validation/start', async (request, reply) =>
    afterPassword(api.accounts, request, reply, async () => {
      const asked = (request.body ?? {}) as ReferenceSuiteStart;
      return refused(reply, () => runner.start(asked, request.user!));
    }),
  );

  app.post('/api/validation/cancel', async (request, reply) => {
    if (!(await runner.cancel(request.user!))) {
      return reply.code(409).send({ error: 'No run of the reference suite is under way here.' });
    }
    return runner.view();
  });
}

const STATUS: Record<SuiteRefusal['kind'], number> = { invalid: 400, busy: 409, problems: 409, unavailable: 409 };

/** The answer, or the refusal as a message for the person who asked. */
async function refused<T>(reply: FastifyReply, then: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await then();
  } catch (error) {
    if (error instanceof SuiteRefusal) {
      return reply.code(STATUS[error.kind]).send({ error: error.message });
    }
    if (error instanceof SuiteSetupError) {
      return reply.code(409).send({ error: error.message });
    }
    throw error;
  }
}
