// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { RETENTION_LABELS, type RetentionApplied, type RetentionPreview, type RetentionView } from '@sigil-factory/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Accounts } from '../auth/accounts.js';
import type { AuditLog } from '../db/audit.js';
import type { OperationalState } from '../db/operational-state.js';
import type { SettingsRepository } from '../db/settings.js';
import { periodChangeDetail, RETENTION_CHANGED_ACTION } from '../retention/policy.js';
import type { RetentionRunner } from '../retention/runner.js';
import { afterPassword } from './route-context.js';
import { bodyOf, parseRetentionChange } from './validation.js';
import { retentionView } from './views.js';

/**
 * Routes for the retention policy. Both changes remove records for good, sooner or
 * later, so both ask for the password again, and both are for administrators only (the
 * default for a POST; see `auth/roles.ts`).
 */
export function registerRetentionRoutes(app: FastifyInstance, deps: { accounts: Accounts | null; settings: SettingsRepository; state: OperationalState; audit: AuditLog; retention: RetentionRunner }): void {
  const { settings, state, audit, retention } = deps;
  const view = async (): Promise<RetentionView> => retentionView(await settings.getRetentionPeriods(), await state.getRetentionLastRun());

  app.get('/api/retention', view);

  /** What applying the policy now would remove. It counts and changes nothing. */
  app.get('/api/retention/preview', async (): Promise<RetentionPreview> => ({ wouldRemove: await retention.preview(), auditHeldBack: await retention.auditHeldBack(), heldByHolds: await retention.heldByHolds() }));

  /** Sets how long one kind of record is kept. */
  app.post('/api/retention', async (request, reply): Promise<RetentionView | FastifyReply> => {
    const parsed = parseRetentionChange(bodyOf(request.body));
    if (!parsed.ok) {
      return reply.code(400).send({ error: parsed.error });
    }
    const { kind, days } = parsed.value;
    return afterPassword(deps.accounts, request, reply, async () => {
      // The period and its audit entry are written together, or neither is.
      await settings.transaction(async (changing, tx) => {
        const before = (await changing.getRetentionPeriods())[kind];
        await changing.setRetentionPeriod(kind, days);
        await audit.record({ actor: request.user!, action: RETENTION_CHANGED_ACTION, target: RETENTION_LABELS[kind], detail: periodChangeDetail(before, days) }, tx);
      });
      app.log.info({ user: request.user, kind, days }, 'retention period changed from the dashboard');
      return view();
    });
  });

  /** Applies the policy now instead of waiting for the daily run. What it removes is gone for good. */
  app.post('/api/retention/apply', (request, reply): Promise<RetentionApplied | FastifyReply> =>
    afterPassword(deps.accounts, request, reply, async () => {
      const removed = await retention.apply(request.user!);
      app.log.info({ user: request.user, removed }, 'retention policy applied from the dashboard');
      return { removed, retention: await view() };
    }),
  );
}
