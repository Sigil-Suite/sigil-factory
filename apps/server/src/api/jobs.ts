// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { JobDetailView, JobEventView, JobHoldoutView, JobList, JobStatus, JobView } from '@sigil-factory/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { FeatureRunRepository } from '../db/feature-runs.js';
import type { JobRow } from '../db/schema.js';
import { TERMINAL_JOB_STATUSES } from '../orchestrator/job-statuses.js';
import { answerError } from './http-errors.js';
import { EXPORT_LIMIT, JOB_EXPORT_COLUMNS, sendFile, toCsv } from './export.js';
import { bad, notRunning, type ApiContext } from './route-context.js';
import { parseAfter, parseExportQuery, parseJobsQuery } from './validation.js';
import { jobFeatureRun } from './feature-run-views.js';
import { jobDetailView, jobEventView, jobExportEvents, jobExportRows, jobStreamState, jobView, jobViewIn } from './views.js';

const isTerminal = (status: string) => TERMINAL_JOB_STATUSES.includes(status as JobStatus);
const isoOrNull = (time: number | null) => (time === null ? null : new Date(time).toISOString());

/**
 * Routes for jobs: the list, one job with its transcript, a live stream of it, the exports,
 * and cancelling and retrying, which only a running factory can do.
 */
export function registerJobRoutes(app: FastifyInstance, api: ApiContext, options: { streamIntervalMs?: number }): void {
  const { jobs, settings, audit, host } = api;
  const featureRuns = new FeatureRunRepository(api.db);
  /** The Feature runs the jobs are part of, by ID, as a job's line names its run. */
  const runsOf = async (rows: readonly JobRow[]) => {
    const ids = [...new Set(rows.flatMap((row) => (row.featureRunId === null ? [] : [row.featureRunId])))];
    return new Map((await featureRuns.byIds(ids)).map((run) => [run.id, jobFeatureRun(run)]));
  };

  app.get('/api/jobs', async (request, reply): Promise<JobList | FastifyReply> => {
    const parsed = parseJobsQuery(request.query as Record<string, string | undefined>);
    if (!parsed.ok) {
      return bad(reply, parsed.error);
    }
    const found = await jobs.search(parsed.value);
    const runs = await runsOf(found.jobs);
    return { jobs: found.jobs.map((job) => jobViewIn(job, runs)), total: found.total };
  });

  /** Job records created in a range of days, as a file. Transcripts are not included; see the per-job export. */
  app.get('/api/jobs/export', async (request, reply) => {
    const query = parseExportQuery(request.query as Record<string, string | undefined>, await settings.dayZone());
    const rows: JobView[] = [];
    for (let offset = 0; offset < EXPORT_LIMIT; offset += 200) {
      const page = await jobs.search({ createdFrom: query.createdFrom, createdTo: query.createdTo, limit: 200, offset });
      rows.push(...page.jobs.map(jobView));
      if (page.jobs.length < 200) {
        break;
      }
    }
    await audit.record({ actor: request.user!, action: 'export.jobs', detail: { format: query.format, jobs: rows.length, from: query.from, to: query.to } });
    const readable = jobExportRows(rows);
    return sendFile(reply, 'sigil-factory-jobs', query.format, query.format === 'json' ? JSON.stringify(readable, null, 2) : toCsv(JOB_EXPORT_COLUMNS, readable));
  });

  /** One job's full record: the job, its provenance and every stored event of its transcript. */
  app.get('/api/jobs/:id/export', async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = await jobs.get(id);
    if (!job) {
      return reply.code(404).send({ error: 'There is no such job.' });
    }
    const events = jobExportEvents(await jobs.listEvents(id));
    await audit.record({ actor: request.user!, action: 'export.job', target: id });
    return sendFile(reply, `sigil-factory-job-${id.slice(0, 8)}`, 'json', JSON.stringify({ job: jobView(job), transcriptRemovedAt: isoOrNull(job.transcriptRemovedAt), events }, null, 2));
  });

  app.get('/api/jobs/:id', async (request, reply): Promise<JobDetailView | FastifyReply> => {
    const job = await jobs.get((request.params as { id: string }).id);
    if (!job) {
      // An old link, from the audit log say, may be to a job the retention policy has removed.
      return reply.code(404).send({ error: 'There is no such job. If it finished long ago, its record may have been removed under the retention policy.' });
    }
    // The job a rerun revised may have been removed under the retention policy since.
    // What the agent was told is shown with the job, to anyone who can see it.
    const texts = await jobs.texts([job.instructionsSha256, job.taskSha256]);
    // A job that has not started yet is shown the turn limit in force for its repo now; one that has, the limit kept with it.
    const inForce = job.status === 'queued' ? await settings.effective({ project: job.project, repo: job.repo }) : null;
    const detail = jobDetailView(job, await api.organizationUrl(), (await settings.factoryValues()).maxCostPerJobUsd, job.previousJobId !== null && (await jobs.get(job.previousJobId)) !== undefined, texts, inForce);
    return { ...detail, featureRun: jobViewIn(job, await runsOf([job])).featureRun };
  });

  /**
   * The whole output of the job's holdout suite, which failed its change. Only operators and
   * administrators may read it (`requiredRole`): it holds what the suite checks, and the job's
   * error, which anyone may read, says only that the suite failed.
   */
  app.get('/api/jobs/:id/holdout', async (request, reply): Promise<JobHoldoutView | FastifyReply> => {
    const job = await jobs.get((request.params as { id: string }).id);
    if (!job) {
      return reply.code(404).send({ error: 'There is no such job.' });
    }
    if (job.holdoutOutput === null) {
      return reply.code(404).send({ error: 'This job keeps no holdout output: its change did not fail a holdout suite, or the output was removed with its transcript under the retention policy.' });
    }
    return { output: job.holdoutOutput };
  });

  app.get('/api/jobs/:id/events', async (request, reply): Promise<{ events: JobEventView[] } | FastifyReply> => {
    const { id } = request.params as { id: string };
    if (!(await jobs.get(id))) {
      return reply.code(404).send({ error: 'There is no such job.' });
    }
    const events = await jobs.listEvents(id, parseAfter(request.query as { after?: string }));
    return { events: events.map(jobEventView) };
  });

  /**
   * A live stream of a job as server-sent events: `event` messages carry transcript
   * events as they are stored, and `job` messages carry the job whenever it changes.
   * The stream ends once the job has finished and everything has been sent.
   */
  app.get('/api/jobs/:id/stream', async (request, reply) => {
    const { id } = request.params as { id: string };
    let job = await jobs.get(id);
    if (!job) {
      return reply.code(404).send({ error: 'There is no such job.' });
    }
    reply.hijack();
    const stream = reply.raw;
    // A proxy in front must pass each message on as it is written. `no-transform` and `x-accel-buffering` ask for
    // that, but Caddy before 2.7 compresses the stream all the same and holds it until it closes (bug 689). Naming
    // the encoding the stream already has, none, is what keeps it out of a proxy's compression.
    stream.writeHead(200, {
      'content-type': 'text/event-stream',
      'content-encoding': 'identity',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    const send = (event: string, data: unknown) => stream.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    let open = true;
    request.raw.on('close', () => {
      open = false;
    });
    let lastSeq = parseAfter(request.query as { after?: string });
    let lastState = '';
    const interval = options.streamIntervalMs ?? 1_000;
    let idle = 0;
    while (open) {
      job = (await jobs.get(id)) ?? job;
      const state = jobStreamState(job);
      if (state !== lastState) {
        lastState = state;
        send('job', jobView(job));
      }
      const events = await jobs.listEvents(id, lastSeq);
      for (const event of events) {
        lastSeq = event.seq;
        send('event', jobEventView(event));
      }
      if (isTerminal(job.status) && events.length === 0) {
        send('end', { status: job.status });
        break;
      }
      // A comment line every so often keeps proxies from closing a quiet connection.
      idle = events.length === 0 ? idle + interval : 0;
      if (idle >= 15_000) {
        idle = 0;
        stream.write(': keep-alive\n\n');
      }
      await new Promise((resolve) => setTimeout(resolve, interval));
    }
    stream.end();
  });

  /** Runs an action on a job of the running factory. One the job's state does not allow is refused with the reason. */
  const act = async (reply: FastifyReply, action: () => Promise<unknown>) => {
    if (!host.factory) {
      return notRunning(api, reply, 'jobs cannot be changed');
    }
    try {
      return await action();
    } catch (error) {
      return answerError(reply, error);
    }
  };

  app.post('/api/jobs/:id/cancel', (request, reply) =>
    act(reply, async () => {
      const { id } = request.params as { id: string };
      const result = await host.factory!.actions.cancel(id, request.user!);
      await audit.record({ actor: request.user!, action: 'job.cancel', target: id });
      return { result };
    }),
  );

  app.post('/api/jobs/:id/retry', (request, reply) =>
    act(reply, async (): Promise<{ job: JobView }> => {
      const { id } = request.params as { id: string };
      const job = jobView(await host.factory!.actions.retry(id, request.user!));
      await audit.record({ actor: request.user!, action: 'job.retry', target: id, detail: { newJob: job.id } });
      return { job };
    }),
  );
}
