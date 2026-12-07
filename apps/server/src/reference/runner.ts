// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { LIVE_LINES, readReferenceFields, type ReferenceSuiteLiveView, type ReferenceSuitePlanView, type ReferenceSuiteStart } from '@sigil-factory/shared';
import type { CredentialStore } from '../credentials/store.js';
import { AuditLog } from '../db/audit.js';
import type { Db } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import { NOT_COVERED, REFERENCE_CASES } from './cases.js';
import { runningRuns } from './history.js';
import { dashboardProblems, DEFAULT_TIMEOUT_MINUTES, planSuite, planText, type SuiteOptions } from './plan.js';
import { setUpSuite, type SuiteSetup } from './setup.js';
import { ReferenceRuns } from './store.js';
import { gatherState, runReferenceSuite } from './suite.js';

/** A run the dashboard cannot start or plan, and why, for the person who asked. */
export class SuiteRefusal extends Error {
  constructor(
    message: string,
    /** `invalid` when the request itself cannot be; `busy` when another run is going; `problems` when the plan says it cannot run; `unavailable` without the master key. */
    readonly kind: 'invalid' | 'busy' | 'problems' | 'unavailable',
  ) {
    super(message);
    this.name = 'SuiteRefusal';
  }
}

/** The suite set up for one plan or one run: what it would do, the run itself, and the clean-up of its work folder. */
export interface OpenSuite {
  assess(options: SuiteOptions): Promise<{ text: string; problems: string[] }>;
  run(options: SuiteOptions): Promise<number>;
  dispose(): void;
}

/** The suite as the admin command runs it (`suite.ts`), set up as `setup.ts` sets it up, with the dashboard's one rule of its own. */
export async function openSuite(setup: SuiteSetup): Promise<OpenSuite> {
  const { deps, dispose } = await setUpSuite(setup);
  return {
    assess: async (options) => {
      const state = await gatherState(deps, options);
      const plan = planSuite(state, REFERENCE_CASES);
      return { text: planText(state, plan, NOT_COVERED), problems: [...plan.problems, ...dashboardProblems(state)] };
    },
    run: (options) => runReferenceSuite(deps, options),
    dispose,
  };
}

export interface ReferenceSuiteRunnerOptions {
  db: Db;
  /** The stored credentials; null while no master key is available, when nothing can be planned or run. */
  credentials: CredentialStore | null;
  /** Whether the factory's poller and worker are running here: the suite's jobs need them. */
  factoryRunning(): boolean;
  /** Cancels a job as Cancel on the Jobs screen does, in the name of `user`. */
  cancelJob(jobId: string, user: string): Promise<void>;
  logger?: Pick<Logger, 'info' | 'warn'>;
  now?: () => number;
  /** Replaceable for tests: sets the suite up. */
  open?: (setup: SuiteSetup) => Promise<OpenSuite>;
}

type LiveRun = NonNullable<ReferenceSuiteLiveView['run']>;

/**
 * The reference suite run from the dashboard, inside the service: the same suite as the admin
 * command's, one run at a time for the whole factory. A run keeps its report with the run only,
 * and its changes are recorded under the dashboard user who started it. It goes on whoever is
 * watching, and keeps what it says for the Validation screen. Cancel stops it: the case under
 * way stops, its jobs are cancelled, and the run cleans up as any run does. When the service
 * stops, `stop` cancels it the same way, as far as there is time; a run that could not finish
 * is shown as stopped (`runningRuns`).
 */
export class ReferenceSuiteRunner {
  private live: LiveRun | null = null;
  private controller: AbortController | null = null;
  private running: Promise<void> | null = null;
  private readonly now: () => number;

  constructor(private readonly options: ReferenceSuiteRunnerOptions) {
    this.now = options.now ?? Date.now;
  }

  /** The run under way, or the last to end since the service started. */
  view(): ReferenceSuiteLiveView {
    return { run: this.live ? { ...this.live, lines: [...this.live.lines] } : null };
  }

  /** What a run in this repo would do, changing nothing, and whether one can start now. */
  async plan(asked: Omit<ReferenceSuiteStart, 'keep'>): Promise<ReferenceSuitePlanView> {
    const options = suiteOptions(asked);
    const suite = await this.open('', () => undefined);
    try {
      const { text, problems } = await suite.assess(options);
      return { project: options.project, repo: options.repo, text, problems, blocked: await this.blocked(), timeoutMinutes: options.timeoutMinutes, fields: options.fields };
    } finally {
      suite.dispose();
    }
  }

  /**
   * Starts a run in the background and returns once it has started. Refused while another run
   * is going, here or from the admin command, and when the plan says it cannot run.
   */
  async start(asked: ReferenceSuiteStart, user: string): Promise<ReferenceSuiteLiveView> {
    const options = suiteOptions(asked);
    const before = await this.blocked();
    if (before) {
      throw new SuiteRefusal(before, 'busy');
    }
    const controller = new AbortController();
    const live: LiveRun = { project: options.project, repo: options.repo, startedBy: user, startedAt: this.now(), finishedAt: null, state: 'running', cancelledBy: null, exitCode: null, runId: null, lines: [] };
    const say = (text: string) => {
      live.lines.push(...text.split('\n'));
      if (live.lines.length > LIVE_LINES) {
        live.lines.splice(0, live.lines.length - LIVE_LINES);
      }
      live.runId ??= /Running, as run ([0-9a-z]+):/.exec(text)?.[1] ?? null;
    };
    const suite = await this.open(user, say, controller.signal);
    // The plan first: a run that cannot go is refused here, before anything is changed or recorded.
    try {
      const { problems } = await suite.assess(options);
      // Looked at again after the plan's reads, so that two starts at once cannot both go.
      const after = await this.blocked();
      if (after) {
        throw new SuiteRefusal(after, 'busy');
      }
      if (problems.length > 0) {
        throw new SuiteRefusal(`The suite cannot run as things are: ${problems.join(' ')}`, 'problems');
      }
    } catch (error) {
      suite.dispose();
      throw error;
    }
    this.live = live;
    this.controller = controller;
    this.running = suite
      .run(options)
      .then((exitCode) => {
        live.exitCode = exitCode;
      })
      .catch((error: unknown) => {
        say(`The run stopped: ${messageOf(error)}`);
        live.exitCode = 1;
        this.options.logger?.warn({ err: error }, 'the reference suite stopped');
      })
      .finally(() => {
        suite.dispose();
        live.state = 'finished';
        live.finishedAt = this.now();
        this.controller = null;
        this.running = null;
      });
    await new AuditLog(this.options.db).record({ actor: user, action: 'reference-suite.start', target: `${options.project}/${options.repo}`, detail: { timeoutMinutes: options.timeoutMinutes, keep: options.keep, fields: options.fields } });
    this.options.logger?.info({ project: options.project, repo: options.repo, user }, 'the reference suite was started from the dashboard');
    return this.view();
  }

  /** Cancels the run under way: the case under way stops and its jobs are cancelled, and the run cleans up. False when none is going. */
  async cancel(user: string): Promise<boolean> {
    const { live, controller } = this;
    if (!live || !controller || live.state !== 'running') {
      return false;
    }
    live.state = 'cancelling';
    live.cancelledBy = user;
    live.lines.push(`Cancelled by ${user}: stopping the case under way, then cleaning up.`);
    controller.abort();
    await new AuditLog(this.options.db).record({ actor: user, action: 'reference-suite.cancel', target: `${live.project}/${live.repo}`, detail: { runId: live.runId } });
    return true;
  }

  /** At shutdown: cancels the run under way and waits for it to clean up and be recorded, for at most `waitMs`. */
  async stop(waitMs = 20_000): Promise<void> {
    const { running, controller } = this;
    if (!running || !controller) {
      return;
    }
    this.live?.lines.push('The service is stopping, so the run is cancelled.');
    controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([running, new Promise((resolve) => (timer = setTimeout(resolve, waitMs)))]);
    clearTimeout(timer);
  }

  /** Why no run can start now, or null: one going here, or one going from the admin command. */
  private async blocked(): Promise<string | null> {
    if (this.live && this.running) {
      return `A run is under way in ${this.live.project}/${this.live.repo}, started by ${this.live.startedBy}. Only one runs at a time.`;
    }
    const unrecorded = await new ReferenceRuns(this.options.db).unrecordedItems();
    const jobs = await new JobRepository(this.options.db).forReferenceRuns([...new Set(unrecorded.map((item) => item.runId))]);
    const going = runningRuns(unrecorded, jobs, this.now()).find((run) => !run.stopped);
    return going ? `Run ${going.id} is under way in ${going.project}/${going.repo}. Only one runs at a time.` : null;
  }

  private async open(user: string, out: (line: string) => void, signal?: AbortSignal): Promise<OpenSuite> {
    const { credentials } = this.options;
    if (!credentials) {
      throw new SuiteRefusal("No master key is available, so the factory's Azure DevOps credential cannot be read.", 'unavailable');
    }
    const jobs = new JobRepository(this.options.db);
    return (this.options.open ?? openSuite)({
      db: this.options.db,
      credentials,
      // The suite's jobs are run by this service's poller and worker, when they have started.
      serviceUrl: async () => (this.options.factoryRunning() ? 'this service' : null),
      ranBy: user,
      actor: user,
      out,
      ...(signal ? { signal } : {}),
      cancelJobs: async (project, workItemId) => {
        for (const job of await jobs.listForWorkItem(project, workItemId)) {
          if (job.status === 'queued' || job.status === 'running') {
            await this.options.cancelJob(job.id, user);
          }
        }
      },
      cwd: process.cwd(),
    });
  }
}

/** The run asked for, as the suite takes it, or a refusal of what cannot be. */
function suiteOptions(asked: Partial<ReferenceSuiteStart>): SuiteOptions {
  const project = typeof asked.project === 'string' ? asked.project.trim() : '';
  const repo = typeof asked.repo === 'string' ? asked.repo.trim() : '';
  const timeoutMinutes = asked.timeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES;
  if (!project || !repo) {
    throw new SuiteRefusal('Choose the project and the repo to run the suite in.', 'invalid');
  }
  if (!Number.isInteger(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > 1440) {
    throw new SuiteRefusal('The time limit is a whole number of minutes, from 1 to 1440.', 'invalid');
  }
  const fields = readReferenceFields(asked.fields);
  if (!fields.ok) {
    throw new SuiteRefusal(fields.problem, 'invalid');
  }
  return { project, repo, out: null, timeoutMinutes, keep: asked.keep === true, fields: fields.fields, yes: true };
}
