// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { daysUpTo, isReferenceSuiteJob, newDrain, parseDrainRequest, startOfDay, zoneInEffect, type AnalyticsView, type FactoryVersionView, type HealthView, type Overview } from '@sigil-factory/shared';
import type { FastifyInstance } from 'fastify';
import { OperationalState } from '../db/operational-state.js';
import { callOffDrain, startDrain } from '../drain/actions.js';
import { factoryVersion } from '../records/export.js';
import { credentialViews } from './credentials.js';
import { qualityOf } from './quality.js';
import { bad, type ApiContext } from './route-context.js';
import { bodyOf, FLAG_MESSAGES, parseAnalyticsDays, parseFlag } from './validation.js';
import { analyticsByDay, healthView, overviewView } from './views.js';
import { webhookStatus } from './webhooks.js';

/**
 * Routes for how the factory is doing: the overview on the Jobs screen, the queue, its hold
 * and the drain before a stop, the Queue screen's health, and Analytics. Every day they count is a day of the
 * factory's time zone, read on each request so that a change applies at once.
 */
export function registerOverviewRoutes(app: FastifyInstance, api: ApiContext): void {
  const { db, jobs, settings, state, audit, integrity, now } = api;

  app.get('/api/overview', async (): Promise<Overview> => {
    const timeZone = await settings.getTimeZone();
    const today = startOfDay(now(), zoneInEffect(timeZone));
    const [running, waiting, queued, statistics, referenceSuite, hold] = await Promise.all([jobs.countByStatus('running'), jobs.countWaiting(), jobs.countByStatus('queued'), jobs.statistics(today), jobs.referenceSuiteSince(today), state.queueHold()]);
    return overviewView({ running, waiting, queued, today: statistics.totals, referenceSuiteToday: referenceSuite.costUsd, ...hold, factory: await api.snapshot(), timeZone });
  });

  /** The version and the commit of the running factory, which the dashboard shows in its shell: the same the record export names. Open to every signed-in user. */
  app.get('/api/version', (): FactoryVersionView => factoryVersion());

  /** Holds or releases the queue. Tagged work items are still queued while it is held. */
  app.post('/api/queue/pause', async (request, reply) => {
    const parsed = parseFlag(bodyOf(request.body), 'paused', FLAG_MESSAGES.paused);
    if (!parsed.ok) {
      return bad(reply, parsed.error);
    }
    const paused = parsed.value;
    // The hold and its audit entry are written together, or neither is.
    await db.transaction(async (tx) => {
      await new OperationalState(tx).setQueuePaused(paused);
      await audit.record({ actor: request.user!, action: paused ? 'queue.pause' : 'queue.resume' }, tx);
    });
    app.log.info({ user: request.user, paused }, 'queue pause changed from the dashboard');
    return { paused };
  });

  /**
   * Starts a drain before a stop: no queued job starts, running jobs carry on, and at the
   * deadline (`deadlineMinutes`, 30 unless given) what is still running is cancelled. It
   * replaces a drain already in force. The factory does not stop by itself.
   */
  app.post('/api/drain', async (request, reply) => {
    const parsed = parseDrainRequest(request.body);
    if (!parsed.ok) {
      return bad(reply, parsed.error);
    }
    const drain = newDrain(now(), parsed.value.minutes, request.user!, parsed.value.reason);
    const replaced = await startDrain(db, audit, drain);
    app.log.info({ user: request.user, deadline: drain.deadline, reason: drain.reason, replaced: replaced !== null }, 'drain started from the dashboard');
    return { drain };
  });

  /** Calls off the drain in force: the factory takes queued jobs again, at once. */
  app.post('/api/drain/cancel', async (request, reply) => {
    const cancelled = await callOffDrain(db, audit, request.user!);
    if (!cancelled) {
      return reply.code(409).send({ error: 'No drain is in force.' });
    }
    app.log.info({ user: request.user }, 'drain called off from the dashboard');
    void api.host.factory?.worker.pump().catch((error: unknown) => app.log.warn({ err: error }, 'could not look at the queue after the drain was called off'));
    return { drain: null };
  });

  app.get('/api/health', async (): Promise<HealthView> => {
    const credentials = await credentialViews(api.credentials);
    const timeZone = await settings.dayZone();
    const [queue, problems, { maxCostPerJobUsd, dailyCostCapUsd }, spendTodayUsd] = await Promise.all([
      jobs.queue(),
      jobs.search({ status: ['failed'], limit: 5 }),
      settings.factoryValues(),
      jobs.costSince(startOfDay(now(), timeZone)),
    ]);
    const limits = { maxCostPerJobUsd, dailyCostCapUsd };
    return healthView({
      factory: await api.snapshot(),
      capacity: await api.capacity(),
      ...(await state.queueHold()),
      webhooks: await webhookStatus(db, api.credentials, now()),
      credentialStoreUnlocked: api.credentials !== null,
      credentials,
      limits,
      spendTodayUsd,
      timeZone,
      queue,
      problems: problems.jobs,
      audit: await integrity.status(),
      // Checked when the factory starts, and again once that is older than a few minutes; none while it is not running.
      planTypes: (await api.host.factory?.planTypes.fresh()) ?? { checkedAt: null, projects: [] },
      slack: api.slack.status(),
    });
  });

  app.get('/api/analytics', async (request): Promise<AnalyticsView> => {
    const days = parseAnalyticsDays(request.query as { days?: string });
    // The last `days` days of the factory's time zone, today among them.
    const timeZone = await settings.dayZone();
    const range = daysUpTo(now(), days, timeZone);
    const since = range[0]!.start;
    const [statistics, finished, referenceSuite] = await Promise.all([jobs.statistics(since), jobs.finishedSince(since), jobs.referenceSuiteSince(since)]);
    // Real work's figures, with the reference suite's jobs counted apart.
    return { days, timeZone, ...statistics, referenceSuite, byDay: analyticsByDay(range, finished), quality: qualityOf(finished.filter((job) => !isReferenceSuiteJob(job))) };
  });
}
