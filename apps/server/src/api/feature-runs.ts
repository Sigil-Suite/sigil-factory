// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FeatureRunView } from '@sigil-factory/shared';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply } from 'fastify';
import { FeatureRunStoryRepository } from '../db/feature-run-stories.js';
import { FeatureRunRepository } from '../db/feature-runs.js';
import type { ApiContext } from './route-context.js';
import type { WorkItemTypeState } from '../orchestrator/ports.js';
import { featureRunView, type StatesOf } from './feature-run-views.js';

/**
 * The States of the bugs' types, read from Azure DevOps through the running factory, so that the
 * page sorts the bugs by their States' categories as the run does. A type whose States cannot be
 * read, or any while the factory is not running, has none, and is judged by Agile's.
 */
async function bugStates(api: ApiContext, project: string, types: readonly string[], log: FastifyBaseLogger): Promise<StatesOf> {
  const states = new Map<string, WorkItemTypeState[]>();
  const gateway = api.host.factory?.workItemStates;
  for (const type of new Set(types)) {
    if (gateway) {
      states.set(type, await gateway.typeStates(project, type).catch((error: unknown) => (log.warn({ err: error, type }, "could not read a bug type's States; the run's page judges its bugs by Agile's"), [])));
    }
  }
  return (type) => states.get(type) ?? [];
}

/** The page of a Feature run: one for each Feature, by its project and ID. Reading only; the run is moved on by its Feature's tags. */
export function registerFeatureRunRoutes(app: FastifyInstance, api: ApiContext): void {
  const runs = new FeatureRunRepository(api.db);
  const stories = new FeatureRunStoryRepository(api.db);

  app.get('/api/feature-runs/:project/:featureId', async (request, reply): Promise<FeatureRunView | FastifyReply> => {
    const { project, featureId } = request.params as { project: string; featureId: string };
    const id = Number(featureId);
    const run = Number.isInteger(id) && id > 0 ? await runs.find(project, id) : undefined;
    if (!run) {
      return reply.code(404).send({ error: 'The factory has no run of this Feature. A Feature run starts when a phase tag, such as factory:refine, is added to the Feature.' });
    }
    const hold = await api.state.queueHold();
    const statesOf = await bugStates(api, run.project, run.children.filter((child) => child.kind === 'bug').map((child) => child.type), request.log);
    return featureRunView(run, await stories.forRun(run.id), await api.jobs.forFeatureRun(run.id), await api.organizationUrl(), hold.paused || hold.drain !== null, statesOf);
  });
}
