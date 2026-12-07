// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { BulkStartResult, JobView, WorkItemDetailView, WorkItemList } from '@sigil-factory/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { StartError } from '../orchestrator/intake.js';
import { answerError } from './http-errors.js';
import { afterPassword, bad, notRunning, type ApiContext } from './route-context.js';
import { bodyOf, parseStartMany, parseStartStage } from './validation.js';
import { jobView, workItemDetailView, workItemListView } from './views.js';

/**
 * Routes for work items: the ones the factory has worked on, and starting a stage for one or
 * for many from the dashboard. Starting does what adding the tag in Azure DevOps does, but on
 * the word of the signed-in user instead of the list of people allowed to tag, so it asks for
 * the password again.
 */
export function registerWorkItemRoutes(app: FastifyInstance, api: ApiContext): void {
  const { jobs, audit, host, accounts } = api;

  app.get('/api/work-items', async (): Promise<WorkItemList> => {
    const rows = await jobs.workItems();
    return workItemListView(rows, await jobs.listForWorkItems(rows), await jobs.countWorkItems());
  });

  app.get('/api/work-items/:project/:id', async (request, reply): Promise<WorkItemDetailView | FastifyReply> => {
    const { project, id } = request.params as { project: string; id: string };
    const view = workItemDetailView(project, await jobs.listForWorkItem(project, Number(id)), await api.organizationUrl());
    return view ?? reply.code(404).send({ error: 'The factory has no jobs for that work item.' });
  });

  /** Starts a stage for a work item from the dashboard. */
  app.post('/api/work-items/start', async (request, reply): Promise<{ job: JobView } | FastifyReply> => {
    const parsed = parseStartStage(bodyOf(request.body));
    if (!parsed.ok) {
      return bad(reply, parsed.error);
    }
    const { project, workItemId, stage } = parsed.value;
    const factory = host.factory;
    if (!factory) {
      return notRunning(api, reply, 'it cannot start a job');
    }
    return afterPassword(accounts, request, reply, async () => {
      try {
        const job = jobView(await factory.intake.startStage(project, workItemId, stage, request.user!));
        await audit.record({ actor: request.user!, action: 'job.start', target: job.id, detail: { project, workItemId, stage } });
        return { job };
      } catch (error) {
        return answerError(reply, error);
      }
    });
  });

  /**
   * Starts triage, refine or plan for many work items at once. Each item is started on its own:
   * one that cannot be started is reported with the reason and does not stop the rest.
   */
  app.post('/api/work-items/start-many', async (request, reply): Promise<BulkStartResult | FastifyReply> => {
    const parsed = parseStartMany(bodyOf(request.body));
    if (!parsed.ok) {
      return bad(reply, parsed.error);
    }
    const { project, workItemIds: ids, stage } = parsed.value;
    const factory = host.factory;
    if (!factory) {
      return notRunning(api, reply, 'it cannot start jobs');
    }
    return afterPassword(accounts, request, reply, async () => {
      const results: BulkStartResult['results'] = [];
      for (const workItemId of ids) {
        try {
          const job = await factory.intake.startStage(project, workItemId, stage, request.user!);
          results.push({ workItemId, workItemType: job.workItemType, started: true, jobId: job.id, reason: null });
        } catch (error) {
          // A missing or unreadable work item is that item's problem, not the batch's.
          results.push({ workItemId, workItemType: null, started: false, jobId: null, reason: error instanceof StartError ? error.message : 'The work item could not be read from Azure DevOps.' });
          if (!(error instanceof StartError)) {
            app.log.warn({ err: error, workItemId }, 'could not start a work item in a bulk start');
          }
        }
      }
      await audit.record({ actor: request.user!, action: 'job.start-many', target: project, detail: { stage, started: results.filter((result) => result.started).length, asked: ids.length } });
      return { results };
    });
  });
}
