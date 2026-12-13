// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { drainDeadlinePassed, type Stage } from '@sigil-factory/shared';
import { defaultJobSettings, type JobSettings } from '../db/job-settings.js';
import type { JobRepository, JobResult } from '../db/jobs.js';
import type { JobRow, JobWaitingFor } from '../db/schema.js';
import { HOLD_LOG, placesTaken, takeDecision, type Hold, type Take } from '../drain/decide.js';
import { messageOf } from '../errors.js';
import type { JobMeter } from '../host/job-meter.js';
import { jobLogger, type Logger } from '../logger.js';
import { isStage } from '../stages/definitions.js';
import { planApprovalNote } from '../stages/plan-items.js';
import {
  automaticReviewCancelledComment,
  automaticReviewFailedComment,
  automaticReviewFollows,
  automaticReviewJob,
  automaticReviewNotQueuedComment,
  automaticReviewQueuedNote,
  isAutomaticReview,
} from './automatic-review.js';
import { isFeature } from './feature-runs.js';
import { decideInterrupted, INTERRUPTED_EVENT } from './interruption.js';
import {
  DRAIN_DEADLINE_ERROR,
  factoryNameFrom,
  stageCancelledComment,
  stageDrainDeadlineComment,
  stageFailedComment,
  stageStoppedComment,
  STOPPED_ERROR,
  usageLimitComment,
  withJobLink,
  type FactoryName,
} from './notices.js';
import { Periodic } from './periodic.js';
import { RevisionConflictError, type FeatureJobEnd, type FeatureRunJobs, type FinishedAfter, type StageOutcome, type StageProgress, type StageRunner, type WorkItemGateway } from './ports.js';
import { AUTO_TAG } from './tags.js';
import { chainedStage, keepsFinalTag, tagsAfterAutomaticReview, tagsOnAutomaticReviewQueued, tagsOnCancel, tagsOnFailure, tagsOnSuccess } from './transitions.js';

/** How a job ended, as `report` is told it: with what a story's refine in a Feature run has for the story, and the plan's work item a plan wrote, when the stage gave them. */
type Succeeded = Extract<StageOutcome, { status: 'succeeded' }>;
type Ended =
  | { status: 'succeeded'; refinement?: Succeeded['refinement']; plan?: FinishedAfter['plan']; story?: Succeeded['story']; pullRequestId?: number; repoCommit?: string }
  | { status: 'failed' | 'cancelled'; reason?: string };

/** What follows a job that did not succeed: nothing for a person to move on, and no plan. */
const NOTHING_AFTER: FinishedAfter = { awaitingPerson: false, plan: null };

export interface WorkerOptions {
  /**
   * How many jobs may run at once, when `limit` is not given or cannot be read. A job that waits
   * for something outside the factory with nothing heavy to do after it (a review, for its pull
   * request's pipeline run) is not counted from when it starts to wait (`placesTaken`).
   */
  concurrency: number;
  /**
   * How many jobs may run at once, read each time the worker decides whether to start one, so
   * that a change applies at the next look at the queue. A lower number stops no job that is
   * running: no new one starts until there is room. When it fails, `concurrency` is used.
   */
  limit?: () => number | Promise<number>;
  /** Measures what each job's own processes use while it runs, kept with the job when it ends. Without it, nothing is measured. */
  meter?: JobMeter;
  /** How often to look for queued jobs, in milliseconds. */
  pollIntervalMs: number;
  /**
   * How long to wait before each retry after Claude's usage limit is hit, in milliseconds.
   * Its length is the number of retries; after the last one the job fails. Defaults to
   * 5, 15, 30, 60 and 60 minutes.
   */
  usageLimitBackoffMs?: number[];
  /**
   * What holds queued jobs back: whether the queue is paused and the drain in force. Asked
   * before each job is taken from the queue while there is room for one, and so read live,
   * never from a job's settings; a pause or a drain leaves jobs queued. A full worker asks it
   * once a look too, while jobs run, for the drain's deadline: once that has passed, the
   * running jobs are cancelled. Without it, nothing holds the queue.
   */
  hold?: () => Hold | Promise<Hold>;
  /** Told the jobs it has just cancelled because a drain's deadline passed, for the audit log. Its failure is logged. */
  onDrainDeadline?: (jobIds: string[]) => void | Promise<void>;
  /**
   * Reads everything a job runs with (see `JobSettings`). It is asked once for each queued
   * job the worker considers, and the job it starts runs with that same read to the end: a
   * setting changed meanwhile applies from the next job. Without it, every job runs with
   * the built-in defaults.
   */
  settingsFor?: (job: JobRow) => JobSettings | Promise<JobSettings>;
  /**
   * Asked about each queued job in turn, with the settings just read for it. A job it
   * refuses stays queued and the next one is considered, for example while its project's
   * daily spend cap is reached.
   */
  canRun?: (job: JobRow, settings: JobSettings) => boolean | Promise<boolean>;
  /**
   * Told about every job once it has finished and been reported, for notifications, with what
   * the worker knows of what follows (`after`): whether the work item now waits for a person,
   * and the plan a plan job wrote. Its failure is ignored.
   */
  onFinished?: (job: JobRow | undefined, after: FinishedAfter) => void | Promise<void>;
  /**
   * The final tag (`factory:done` or `factory:abandoned`) of a job's work item whose newest
   * pull request from the factory is finished, or null; asked when a stage that keeps it
   * (`keepsFinalTag`) succeeds, so that the item is given it back instead of
   * `factory:awaiting-review`. Its failure counts as none. Without it, no item keeps one.
   */
  finalTagFor?: (job: JobRow) => string | null | Promise<string | null>;
  /** Told about every job as it starts, for the message a running job has in Slack. It is not waited for, and its failure is ignored. */
  onStarted?: (job: JobRow) => void | Promise<void>;
  /**
   * The Feature runs' part in a job that a run's phase queued (`jobs.feature_run_id`). Such a
   * job runs as any other does, and how it ended is told to the run in place of what follows a
   * job otherwise: the run decides what is posted and where, moves the Feature's tags when its
   * phase ends, and notifies then (`FeatureRefiner`). The work item's tags are not moved for
   * the job, and `onFinished` is not called; `onStarted` is called for the Feature's own job
   * alone, so that a Feature with a hundred stories starts one message. Without it, a job
   * marked with a run is reported as any other.
   */
  featureRuns?: FeatureRunJobs;
  /** The job's page in the dashboard, added to its comment on the work item; null for no link. */
  jobUrl?: (job: JobRow) => string | null | Promise<string | null>;
  /** What the deployment calls the factory, read once for each job and used in its comments on the work item. Without it, Sigil Factory. */
  factoryName?: FactoryName;
  /**
   * How long `stop` gives the jobs it cancels to say so on their work items, in
   * milliseconds. A job still going after it is recorded as cancelled all the same. It must
   * stay well inside the service manager's stop timeout. Defaults to 20 seconds.
   */
  stopDeadlineMs?: number;
  /**
   * The warm-ups of repos' caches (story 651), which run in the room the jobs leave: one is taken
   * only when no queued job can start, and while it runs it counts as a job does towards how many
   * may run at once. The queue's pause and a drain hold them as they hold jobs; a stop and a
   * drain's deadline stop them. Without it, none runs.
   */
  warmUps?: { claim(): Promise<{ id: string; run(signal: AbortSignal): Promise<void> } | null> };
  now?: () => number;
}

/** The default of `stopDeadlineMs`: inside the 30 seconds the service definitions give a stop. */
export const DEFAULT_STOP_DEADLINE_MS = 20_000;

/** The reason a job is aborted with when the worker stops, which its comment then gives. */
const STOPPING = Symbol('the factory is stopping');
/** The reason a job is aborted with when a drain's deadline passes before it has finished. */
const DRAIN_DEADLINE = Symbol("the drain's deadline passed");

/** Resolves true when `work` settles within `ms`, and false when it has not by then. */
function settlesWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
    timer.unref();
  });
  return Promise.race([work.then(() => true, () => true), deadline]).finally(() => clearTimeout(timer));
}

/** `14:05 UTC`, for a comment read by people in any time zone. */
const formatTime = (timestamp: number) => `${new Date(timestamp).toISOString().slice(11, 16)} UTC`;

const TAG_UPDATE_ATTEMPTS = 3;
/** Added to a plan's comment whenever the plan waits for a person, when the plan is in the comment; see `planApprovalNote` for one kept in a work item of its own. */
export const PLAN_APPROVAL_NOTE = planApprovalNote(null);
const MINUTE = 60_000;
export const DEFAULT_USAGE_LIMIT_BACKOFF_MS = [5 * MINUTE, 15 * MINUTE, 30 * MINUTE, 60 * MINUTE, 60 * MINUTE];
/** Failure reasons that mean "Claude is out of capacity for now", not "this job cannot work". */
const USAGE_LIMIT_REASONS = new Set(['rate_limit', 'overloaded']);

/**
 * Takes queued jobs, runs their stage, and writes the outcome back to the work item
 * and the database. Talks to the queue only through JobRepository, so it can later
 * run as its own process.
 */
export class Worker {
  private readonly running = new Map<string, { controller: AbortController; done: Promise<void> }>();
  /**
   * The running jobs that have given their place up, by their id: each told the worker it waits
   * for something outside the factory (`StageProgress`). Another job may have its place since,
   * and it takes none back: only cheap work follows such a wait. It is a running job in every
   * other way: a stop, a drain's deadline and a cancel reach it through `running`.
   */
  private readonly released = new Set<string>();
  /** The warm-ups running, by their id: each takes a place a job could have. */
  private readonly warming = new Map<string, { controller: AbortController; done: Promise<void> }>();
  /** One pump at a time: two at once could both pass the concurrency check. */
  private readonly pumps = new Periodic(() => this.fill());
  private stopping = false;
  /** What the worker last did about a job it had room for, so that it logs only a change. */
  private lastTake: Take = 'take';

  constructor(
    private readonly jobs: JobRepository,
    private readonly gateway: WorkItemGateway,
    private readonly runner: StageRunner,
    private readonly logger: Logger,
    private readonly options: WorkerOptions,
  ) {}

  /** How many jobs are running, those that wait without a place among them. */
  get activeCount(): number {
    return this.running.size;
  }

  /** How many of the running jobs take a place: all but those that gave theirs up to wait (`released`). */
  get busyCount(): number {
    return placesTaken({ running: this.running.size, released: this.released.size, warming: 0 });
  }

  start(): void {
    this.stopping = false;
    this.pumps.start(this.options.pollIntervalMs);
  }

  /**
   * Stops taking new jobs and cancels the running ones, as a person's cancel does: each
   * ends as cancelled, says why on its work item, and gives the item its tags back. A stop
   * is an upgrade or a restart, and an agent's run can take far longer than a service
   * manager waits, so waiting for jobs to finish would only get them killed. A job that has
   * not said so by the deadline is recorded as cancelled anyway, so that the next start does
   * not take it for an interrupted one; its tags are then left to the stuck-tag repair.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    await this.pumps.stop();
    for (const entry of [...this.running.values(), ...this.warming.values()]) {
      entry.controller.abort(STOPPING);
    }
    const warmUpsDone = Promise.all([...this.warming.values()].map((entry) => entry.done));
    if (await settlesWithin(Promise.all([this.drain(), warmUpsDone]), this.options.stopDeadlineMs ?? DEFAULT_STOP_DEADLINE_MS)) {
      return;
    }
    const left = [...this.running.keys()];
    this.logger.warn({ jobs: left }, 'jobs were still stopping at the deadline; they are recorded as cancelled');
    for (const jobId of left) {
      await this.jobs.finish(jobId, { status: 'cancelled', error: STOPPED_ERROR }).catch((error: unknown) => this.logger.error({ err: error, jobId }, 'could not record the job as cancelled'));
    }
  }

  /**
   * Deals with the jobs a previous run of the service left marked as running, before this
   * worker takes any: it stopped without cancelling them, so it crashed or was killed. Each
   * is counted, then put back in the queue or failed, as `decideInterrupted` says. Call it
   * once, before `start`. Returns how many were put back and how many failed.
   */
  async recoverInterrupted(): Promise<{ requeued: number; failed: number }> {
    const counts = { requeued: 0, failed: 0 };
    for (const found of await this.jobs.list({ status: ['running'], limit: 1_000 })) {
      // A job this worker is running is not interrupted; none is, before `start`.
      if (this.running.has(found.id)) {
        continue;
      }
      const log = jobLogger(this.logger, { jobId: found.id, workItemId: found.workItemId, stage: found.stage, project: found.project, repo: found.repo });
      try {
        const job = await this.jobs.countInterruption(found.id);
        if (!job) {
          continue;
        }
        const decision = decideInterrupted(job);
        if (decision.action === 'requeue') {
          await this.jobs.appendEvent(job.id, INTERRUPTED_EVENT, { message: decision.note, interruptions: job.interruptions });
          await this.jobs.requeue(job.id);
          counts.requeued += 1;
          log.warn({ interruptions: job.interruptions }, 'job interrupted by a stop that did not cancel it; it starts again');
          continue;
        }
        await this.jobs.finish(job.id, { status: 'failed', error: decision.error });
        counts.failed += 1;
        log.warn({ interruptions: job.interruptions }, 'job interrupted too often; it failed');
        const name = await factoryNameFrom(this.options.factoryName, (error) => log.warn({ err: error }, "could not read the factory's name; using the default"));
        const automaticReview = isAutomaticReview(job);
        await this.report(
          job,
          log,
          name,
          automaticReview ? tagsAfterAutomaticReview : tagsOnFailure,
          automaticReview ? automaticReviewFailedComment(name, decision.error) : stageFailedComment(name, job.stage, decision.error, job.triggerTag),
          NOTHING_AFTER,
          { status: 'failed' },
        );
      } catch (error) {
        log.error({ err: error }, 'could not deal with the interrupted job');
      }
    }
    return counts;
  }

  /**
   * Starts queued jobs until the concurrency limit is reached. Returns how many it started.
   * While a pump is under way, another is not started: the one under way is returned.
   */
  pump(): Promise<number> {
    return this.pumps.run();
  }

  /** How many jobs may run at once now: the live limit, or `concurrency` when there is none or it cannot be read. */
  async limit(): Promise<number> {
    if (!this.options.limit) {
      return this.options.concurrency;
    }
    try {
      return await this.options.limit();
    } catch (error) {
      this.logger.warn({ err: error, concurrency: this.options.concurrency }, 'could not read how many jobs may run at once; using the default');
      return this.options.concurrency;
    }
  }

  private async fill(): Promise<number> {
    let started = 0;
    let looked = false;
    while (!this.stopping) {
      const limit = await this.limit();
      const busy = placesTaken({ running: this.running.size, released: this.released.size, warming: this.warming.size });
      // The hold is read only when there is room: a full worker takes nothing, whatever it says.
      const hold = busy < limit ? await this.readHold() : null;
      looked ||= hold !== null;
      this.cancelPastDeadline(hold);
      const decision = takeDecision({ running: busy, limit, hold });
      if (decision === 'full') {
        break;
      }
      if (decision !== this.lastTake) {
        this.lastTake = decision;
        this.logger[decision === 'take' ? 'info' : 'warn'](HOLD_LOG[decision]);
      }
      if (decision !== 'take') {
        break;
      }
      // The settings are read for each job considered; the one that is claimed keeps its read, and runs with it.
      const chosen: { settings?: JobSettings } = {};
      const job = await this.jobs.claimNext(async (candidate) => {
        const read = await this.settingsOf(candidate);
        if (!read) {
          return false;
        }
        if (this.options.canRun && !(await this.options.canRun(candidate, read))) {
          return false;
        }
        chosen.settings = read;
        return true;
      });
      if (!job || !chosen.settings) {
        // No job can start: the room left is for a warm-up, if one is queued.
        if (await this.startWarmUp()) {
          continue;
        }
        break;
      }
      const controller = new AbortController();
      const done = this.execute(job, chosen.settings, controller.signal)
        .catch((error: unknown) => this.logger.error({ jobId: job.id, err: error }, 'job crashed outside its handler'))
        .finally(() => {
          this.running.delete(job.id);
          this.released.delete(job.id);
        });
      this.running.set(job.id, { controller, done });
      started += 1;
    }
    // A full worker still looks at the drain, whose deadline cancels what it runs, the jobs that wait without a place too.
    if (!looked && !this.stopping && this.running.size + this.warming.size > 0) {
      this.cancelPastDeadline(await this.readHold());
    }
    return started;
  }

  /** Starts the oldest queued warm-up, if there is one; whether it started one. Its failure is logged and starts none. */
  private async startWarmUp(): Promise<boolean> {
    if (!this.options.warmUps) {
      return false;
    }
    let claimed: { id: string; run(signal: AbortSignal): Promise<void> } | null;
    try {
      claimed = await this.options.warmUps.claim();
    } catch (error) {
      this.logger.error({ err: error }, 'could not take a queued warm-up');
      return false;
    }
    if (!claimed) {
      return false;
    }
    const { id } = claimed;
    const controller = new AbortController();
    const done = Promise.resolve()
      .then(() => claimed.run(controller.signal))
      .catch((error: unknown) => this.logger.error({ warmUp: id, err: error }, 'warm-up crashed outside its handler'))
      .finally(() => {
        this.warming.delete(id);
        // Its place is free: a job, or another warm-up, may take it.
        if (!this.stopping) {
          void this.pump().catch((error: unknown) => this.logger.warn({ err: error }, 'could not look at the queue after a warm-up'));
        }
      });
    this.warming.set(id, { controller, done });
    return true;
  }

  private async readHold(): Promise<Hold> {
    return (await this.options.hold?.()) ?? { paused: false, drain: null };
  }

  /**
   * Once a drain's deadline has passed, cancels the jobs still running, as a stop does, with
   * the drain as their reason; each is cancelled once. The factory does not stop: what follows a
   * drain is for whoever started it.
   */
  private cancelPastDeadline(hold: Hold | null): void {
    if (!hold?.drain || !drainDeadlinePassed(hold.drain, (this.options.now ?? Date.now)())) {
      return;
    }
    for (const entry of this.warming.values()) {
      entry.controller.abort(DRAIN_DEADLINE);
    }
    const cancelled = [...this.running.entries()].filter(([, entry]) => !entry.controller.signal.aborted).map(([jobId, entry]) => {
      entry.controller.abort(DRAIN_DEADLINE);
      return jobId;
    });
    if (cancelled.length === 0) {
      return;
    }
    this.logger.warn({ jobs: cancelled, deadline: hold.drain.deadline }, "the drain's deadline passed; the jobs still running are cancelled");
    void Promise.resolve()
      .then(() => this.options.onDrainDeadline?.(cancelled))
      .catch((error: unknown) => this.logger.error({ err: error, jobs: cancelled }, "could not record the jobs cancelled at the drain's deadline"));
  }

  /**
   * The settings a queued job would run with, or null when they cannot be read: a job is
   * never started with settings it does not have, so it stays queued and is considered
   * again at the next look at the queue.
   */
  private async settingsOf(job: JobRow): Promise<JobSettings | null> {
    try {
      return (await this.options.settingsFor?.(job)) ?? defaultJobSettings();
    } catch (error) {
      this.logger.error({ jobId: job.id, err: error }, "could not read the job's settings; it stays queued");
      return null;
    }
  }

  /** Waits for every job that is running now. */
  async drain(): Promise<void> {
    await Promise.all([...this.running.values()].map((entry) => entry.done));
  }

  /** Asks a running job to stop. Returns false if the job is not running in this worker. */
  cancel(jobId: string): boolean {
    const entry = this.running.get(jobId);
    if (!entry) {
      return false;
    }
    entry.controller.abort();
    return true;
  }

  private async execute(job: JobRow, settings: JobSettings, signal: AbortSignal): Promise<void> {
    const log = jobLogger(this.logger, {
      jobId: job.id,
      workItemId: job.workItemId,
      stage: job.stage,
      project: job.project,
      repo: job.repo,
    });
    if (!isStage(job.stage)) {
      await this.jobs.finish(job.id, { status: 'failed', error: `Unknown stage "${job.stage}"` });
      return;
    }
    const stage: Stage = job.stage;
    log.info('job started');
    if (this.options.onStarted && !this.isRunStory(job)) {
      void Promise.resolve()
        .then(() => this.options.onStarted!(job))
        .catch((error: unknown) => log.warn({ err: error }, 'the started-job hook failed'));
    }
    const metered = this.options.meter?.start(job.id);
    // What the job runs with, kept with it for its record, while the stage starts: the job runs whether or not it could be stored.
    const settingsStored = this.jobs.recordSettings(job.id, settings).catch((error: unknown) => log.warn({ err: error }, "could not store the job's settings with it"));

    // A review the factory queued by itself after implement. However it ends, the
    // implementation stands, so the item goes back to awaiting review.
    const automaticReview = isAutomaticReview(job);
    let outcome: StageOutcome;
    // Whether the item carried `factory:auto` when the job started.
    let autoTagged = false;
    try {
      const workItem = await this.gateway.getWorkItem(job.project, job.workItemId);
      autoTagged = workItem.tags.some((tag) => tag.trim().toLowerCase() === AUTO_TAG);
      outcome = await this.runner.run(job, workItem, signal, settings, this.progressOf(job, log));
    } catch (error) {
      outcome = { status: 'failed', error: messageOf(error) };
    }
    await settingsStored;
    // What the job's processes used, kept with it however it ends; nothing when it could not be measured.
    const measured = await (metered?.stop() ?? Promise.resolve(null)).catch((error: unknown) => {
      log.warn({ err: error }, "could not measure the job's processes");
      return null;
    });
    const figures = measured ? { peakMemoryMb: measured.peakMemoryMb, cpuSeconds: measured.cpuSeconds } : {};
    // What the deployment calls the factory, read once the stage has run, for whatever is now said on the work item.
    const name = await factoryNameFrom(this.options.factoryName, (error) => log.warn({ err: error }, "could not read the factory's name; using the default"));

    const usage = outcome.usage ?? {};
    // Provenance of the run, recorded whatever its outcome.
    const provenance = {
      sessionId: outcome.sessionId,
      repoCommit: outcome.repoCommit,
      promptVersion: outcome.promptVersion,
      model: outcome.model,
      ...figures,
    };
    if (signal.aborted) {
      // Cancelled by a person, because the service is stopping, or at a drain's deadline; the comment says which.
      const stopping = signal.reason === STOPPING;
      const drained = signal.reason === DRAIN_DEADLINE;
      const error = stopping ? STOPPED_ERROR : drained ? DRAIN_DEADLINE_ERROR : null;
      await this.jobs.finish(job.id, { status: 'cancelled', ...(error ? { error } : {}), ...provenance, ...usage });
      const comment = automaticReview
        ? automaticReviewCancelledComment(name)
        : stopping
          ? stageStoppedComment(name, stage, job.triggerTag)
          : drained
            ? stageDrainDeadlineComment(name, stage, job.triggerTag)
            : stageCancelledComment(name, stage);
      await this.report(job, log, name, automaticReview ? tagsAfterAutomaticReview : tagsOnCancel, comment, NOTHING_AFTER, { status: 'cancelled' });
      log.warn({ stopping, drainDeadline: drained }, 'job cancelled');
      return;
    }

    if (outcome.status === 'succeeded') {
      const result: JobResult = {
        status: 'succeeded',
        ...provenance,
        branch: outcome.branch,
        pullRequestId: outcome.pullRequestId,
        // A plan job's plan is in a work item of its own, or only in the comment it posted: the record says which.
        ...(outcome.plan?.state ? { plan: { role: 'wrote', id: outcome.plan.id, type: outcome.plan.type, rev: outcome.plan.rev, state: outcome.plan.state, superseded: outcome.plan.superseded ?? null } } : stage === 'plan' ? { plan: { role: 'comment' } } : {}),
        ...usage,
      };
      await this.jobs.finish(job.id, result);
      // A plan always waits for a person, unless the item is tagged `factory:auto`. The
      // override makes `factory:auto` items wait as well.
      // Both are the job's own settings, as read when it started.
      const holdAfterPlan = stage === 'plan' && settings.values.planApproval;
      // A story's job in a Feature run's implement waits for nobody and is followed by nothing here: its run queues what comes next.
      const runStory = this.isRunStory(job);
      const waits = stage === 'plan' && !runStory && (!autoTagged || holdAfterPlan);
      // With automatic review on, a review of the pull request follows implement by itself.
      const reviewFollows = automaticReviewFollows({
        stage,
        pullRequestId: outcome.pullRequestId,
        autoTagged,
        enabled: stage === 'implement' && settings.values.autoReview && !runStory,
      });
      // A fix that merged the pull request's target branch in takes the conflict tag off.
      const mergedTarget = outcome.mergedTarget === true;
      const summary = waits ? `${outcome.summary}\n\n${planApprovalNote(outcome.plan)}` : reviewFollows ? `${outcome.summary}\n\n${automaticReviewQueuedNote(settings.values.reviewPostSeverity, settings.values.safetyCritical)}` : outcome.summary;
      // A stage run after the item's pull request was completed or abandoned, such as release notes after the merge, leaves the item done or abandoned.
      const finalTag = !reviewFollows && !automaticReview && keepsFinalTag(stage) ? await this.finalTag(job, log) : null;
      // Left for a person, as the tags say once they are moved: not while a review follows by itself, nor where factory:auto
      // carries on, nor once the item has its final tag back.
      const awaitingPerson = !reviewFollows && finalTag === null && (automaticReview || chainedStage(stage, autoTagged, holdAfterPlan) === null);
      await this.report(
        job,
        log,
        name,
        (tags) => (reviewFollows ? tagsOnAutomaticReviewQueued(tags) : automaticReview ? tagsAfterAutomaticReview(tags) : tagsOnSuccess(tags, stage, { holdAfterPlan, mergedTarget, finalTag })),
        summary,
        { awaitingPerson, plan: outcome.plan ?? null },
        { status: 'succeeded', refinement: outcome.refinement, plan: outcome.plan ?? null, story: outcome.story, pullRequestId: outcome.pullRequestId, repoCommit: outcome.repoCommit },
      );
      log.info('job succeeded');
      if (reviewFollows) {
        await this.queueAutomaticReview(job, log, name);
      }
      return;
    }

    // A usage limit is not the job's fault: put it back and try again later.
    const backoff = this.options.usageLimitBackoffMs ?? DEFAULT_USAGE_LIMIT_BACKOFF_MS;
    if (outcome.reason !== undefined && USAGE_LIMIT_REASONS.has(outcome.reason)) {
      if (job.attempts < backoff.length) {
        const retryAt = (this.options.now ?? Date.now)() + backoff[job.attempts]!;
        await this.jobs.postpone(job.id, retryAt, usage);
        log.warn({ reason: outcome.reason, retryAt, attempt: job.attempts + 1 }, 'usage limit reached; job postponed');
        if (job.attempts === 0 && !this.isRunStory(job)) {
          // Say it once; the work item keeps its stage's running tag while the job waits. A story of a Feature run is told nothing: its Feature's job says it.
          await this.gateway
            .addComment(job.project, job.workItemId, usageLimitComment(name, stage, formatTime(retryAt), backoff.length))
            .catch((error: unknown) => log.error({ err: error }, 'could not post the usage limit comment'));
        }
        return;
      }
      outcome = {
        ...outcome,
        error: `Claude's usage limit was still reached after ${backoff.length} retries. Last error: ${outcome.error}`,
      };
    }

    // A failed holdout's output is kept with the job for people; the comment and the error say only that it failed.
    await this.jobs.finish(job.id, { status: 'failed', error: outcome.error, holdoutOutput: outcome.holdoutOutput, ...provenance, ...usage });
    await this.report(
      job,
      log,
      name,
      automaticReview ? tagsAfterAutomaticReview : tagsOnFailure,
      automaticReview ? automaticReviewFailedComment(name, outcome.error) : stageFailedComment(name, stage, outcome.error, job.triggerTag),
      NOTHING_AFTER,
      { status: 'failed', ...(outcome.reason ? { reason: outcome.reason } : {}) },
    );
    log.warn({ error: outcome.error }, 'job failed');
  }

  /**
   * What a job's stage tells the worker with (`StageProgress`). A job that says it waits gives its
   * place up at once, and the queue is looked at, so that a queued job, or a warm-up, starts in it.
   * What it waits for is kept with the job while it waits, for its page; a record that cannot be
   * written is logged, and the place is given up all the same. When the wait is over the record is
   * cleared, and the job goes on without a place.
   */
  private progressOf(job: JobRow, log: Logger): StageProgress {
    return {
      waiting: async (waitingFor: JobWaitingFor | null) => {
        if (waitingFor === null) {
          await this.jobs.stopWaiting(job.id).catch((error: unknown) => log.warn({ err: error }, 'could not record that the job waits no more'));
          return;
        }
        const first = !this.released.has(job.id);
        this.released.add(job.id);
        await this.jobs.startWaiting(job.id, waitingFor).catch((error: unknown) => log.warn({ err: error }, 'could not record what the job waits for'));
        if (first) {
          log.info({ waitingFor }, 'the job waits and takes no place among the jobs running at once; another may start');
          if (!this.stopping) {
            void this.pump().catch((error: unknown) => log.warn({ err: error }, 'could not look at the queue once the job gave its place up'));
          }
        }
      },
    };
  }

  /**
   * Puts the review that follows an implement job in the queue. The work item already
   * says `factory:reviewing` and its comment already announces the review, so if the job cannot be
   * queued the item is released and a second comment says so.
   */
  private async queueAutomaticReview(job: JobRow, log: Logger, name: string): Promise<void> {
    try {
      const review = await this.jobs.create(automaticReviewJob(job, (this.options.now ?? Date.now)()));
      log.info({ reviewJobId: review.id }, 'automatic review queued');
    } catch (error) {
      log.error({ err: error }, 'could not queue the automatic review');
      await this.gateway
        .addComment(job.project, job.workItemId, automaticReviewNotQueuedComment(name, messageOf(error)))
        .catch((commentError: unknown) => log.error({ err: commentError }, 'could not post the automatic review comment'));
      await this.moveTags(job, log, tagsAfterAutomaticReview);
    }
  }

  /**
   * Posts the stage's comment and moves the work item's tags. The job's result is already
   * stored, so a failure here is logged and does not change the outcome.
   */
  /** The final tag the job's work item keeps, from `finalTagFor`; none without it, or when it fails. */
  private async finalTag(job: JobRow, log: Logger): Promise<string | null> {
    if (!this.options.finalTagFor) {
      return null;
    }
    try {
      return await this.options.finalTagFor(job);
    } catch (error) {
      log.warn({ err: error }, "could not read whether the work item's pull request is finished; it is marked as awaiting review");
      return null;
    }
  }

  private async report(job: JobRow, log: Logger, name: string, nextTags: (tags: string[]) => string[], comment: string, after: FinishedAfter, ended: Ended): Promise<void> {
    if (this.options.featureRuns && job.featureRunId !== null) {
      // A job of a Feature run: what is said, the tags and the notice are the run's.
      const url = await Promise.resolve(this.options.jobUrl?.(job)).catch(() => null);
      const posted = withJobLink(comment, url ?? null, name);
      const end: FeatureJobEnd =
        ended.status === 'succeeded'
          ? {
              status: 'succeeded',
              comment: ended.refinement?.comment === false ? null : posted,
              proposal: ended.refinement?.proposal ?? null,
              ...(ended.plan ? { plan: ended.plan } : {}),
              ...(ended.story ? { story: ended.story } : {}),
              ...(ended.pullRequestId !== undefined ? { pullRequestId: ended.pullRequestId } : {}),
              ...(ended.repoCommit ? { repoCommit: ended.repoCommit } : {}),
            }
          : { status: ended.status, comment: posted, ...(ended.reason ? { reason: ended.reason } : {}) };
      await this.options.featureRuns.jobEnded(job, end).catch((error: unknown) => log.error({ err: error }, "could not tell the Feature run that its job ended"));
      return;
    }
    try {
      const url = await Promise.resolve(this.options.jobUrl?.(job)).catch(() => null);
      const posted = withJobLink(comment, url ?? null, name);
      await this.gateway.addComment(job.project, job.workItemId, posted);
      // What was said as the job's result, kept with the job for its record.
      await this.jobs.recordResultComment(job.id, posted).catch((error: unknown) => log.warn({ err: error }, 'could not store the posted comment with the job'));
    } catch (error) {
      log.error({ err: error }, 'could not post the stage comment');
    }
    await this.moveTags(job, log, nextTags);
    // Whatever became of the comment and the tags, the job is finished: say so.
    if (this.options.onFinished) {
      await Promise.resolve(this.jobs.get(job.id))
        .then((finished) => this.options.onFinished!(finished, after))
        .catch((error: unknown) => log.warn({ err: error }, 'the finished-job hook failed'));
    }
  }

  /** Whether the job is a story's in a Feature run, which says nothing by itself as it starts: the Feature's own job speaks for the run. */
  private isRunStory(job: JobRow): boolean {
    return this.options.featureRuns !== undefined && job.featureRunId !== null && !isFeature(job.workItemType ?? '');
  }

  /** Moves the work item's tags, trying again when someone edited the item in between. A failure is logged. */
  private async moveTags(job: JobRow, log: Logger, nextTags: (tags: string[]) => string[]): Promise<void> {
    for (let attempt = 1; attempt <= TAG_UPDATE_ATTEMPTS; attempt += 1) {
      try {
        const current = await this.gateway.getWorkItem(job.project, job.workItemId);
        await this.gateway.setTags(job.project, job.workItemId, current.rev, nextTags(current.tags));
        break;
      } catch (error) {
        if (error instanceof RevisionConflictError && attempt < TAG_UPDATE_ATTEMPTS) {
          continue;
        }
        log.error({ err: error }, 'could not update the work item tags');
        break;
      }
    }
  }
}
