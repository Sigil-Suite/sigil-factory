// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type { ReferenceRunDetailView, ReferenceRunsView, ValidationView } from '@sigil-factory/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { runDetailView, runsView } from '../reference/history.js';
import { versionsInForce, type InForceSources } from '../reference/in-force.js';
import { readReport, storedReportJson } from '../reference/report.js';
import { ReferenceRuns } from '../reference/store.js';
import { validationView } from '../reference/versions.js';
import { sendFile } from './export.js';
import type { ApiContext } from './route-context.js';

const NO_SUCH_RUN = 'There is no run of the reference suite with that ID.';

/**
 * The reference suite's runs, for the Health screen's Validation card and the Validation
 * screen: when the suite last passed and whether the versions in force are still the ones it
 * validated; every run, with the runs still going; one run with its cases and jobs; and a run's
 * report as its JSON file held it. All of it is read only: the suite itself runs from the admin
 * command, never from here.
 */
export function registerReferenceRoutes(app: FastifyInstance, api: Pick<ApiContext, 'db' | 'settings' | 'jobs'>, sources: InForceSources = {}): void {
  app.get('/api/validation', async (): Promise<ValidationView> => {
    const runs = new ReferenceRuns(api.db);
    const [passed, last, now] = await Promise.all([runs.lastPassed(), runs.last(), versionsInForce(api.settings, sources)]);
    return validationView({
      validated: passed ? { run: passed.view, versions: passed.versions, notCovered: passed.report?.notCovered ?? [] } : null,
      lastRun: last?.view ?? null,
      now,
    });
  });

  app.get('/api/validation/runs', async (): Promise<ReferenceRunsView> => {
    const runs = new ReferenceRuns(api.db);
    const [rows, unrecorded] = await Promise.all([runs.list(), runs.unrecordedItems()]);
    const going = await api.jobs.forReferenceRuns([...new Set(unrecorded.map((item) => item.runId))]);
    return runsView(rows, unrecorded, going, Date.now());
  });

  app.get('/api/validation/runs/:id', async (request, reply): Promise<ReferenceRunDetailView | FastifyReply> => {
    const runs = new ReferenceRuns(api.db);
    const { id } = request.params as { id: string };
    const row = await runs.get(id);
    if (!row) {
      return reply.code(404).send({ error: NO_SUCH_RUN });
    }
    // The run's jobs by its ID, and by its cases' work items for a run from before jobs carried it.
    const items = (readReport(row.report)?.cases ?? []).flatMap((each) => (each.workItem ? [{ project: row.project, workItemId: each.workItem.id }] : []));
    const [all, byRun, byItem] = await Promise.all([runs.list(), api.jobs.forReferenceRuns([id]), api.jobs.listForWorkItems(items)]);
    const jobs = [...new Map([...byRun, ...byItem].map((job) => [job.id, job])).values()].sort((a, b) => a.createdAt - b.createdAt);
    return runDetailView(row, all, jobs, sha256(storedReportJson(row.report)) === row.reportSha256);
  });

  /** The report as its JSON file held it, whose SHA-256 the run recorded. */
  app.get('/api/validation/runs/:id/report', async (request, reply) => {
    const { id } = request.params as { id: string };
    const row = await new ReferenceRuns(api.db).get(id);
    if (!row) {
      return reply.code(404).send({ error: NO_SUCH_RUN });
    }
    const bytes = storedReportJson(row.report);
    return sendFile(reply.header('x-sigil-report-sha256', sha256(bytes)), `reference-suite-${row.id}`, 'json', bytes);
  });
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
