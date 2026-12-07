// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { JobStatus } from '@sigil-factory/shared';
import type { JobRepository } from '../db/jobs.js';
import type { JobRow } from '../db/schema.js';
import type { Logger } from '../logger.js';
import { isStage } from '../stages/definitions.js';
import { automaticReviewCancelledComment, isAutomaticReview } from './automatic-review.js';
import { TERMINAL_JOB_STATUSES } from './job-statuses.js';
import { cancelledBeforeStartComment, factoryNameFrom, type FactoryName } from './notices.js';
import { RevisionConflictError, type FeatureRunJobs, type WorkItemGateway } from './ports.js';
import { tagsAfterAutomaticReview, tagsOnCancel, tagsOnClaim } from './transitions.js';
import type { Worker } from './worker.js';

export class ActionError extends Error {
  constructor(
    message: string,
    /** `not-found` when there is no such job; `conflict` when the job's state does not allow the action. */
    readonly kind: 'not-found' | 'conflict',
  ) {
    super(message);
    this.name = 'ActionError';
  }
}

/** Where a person acted from: the dashboard, by their username, or Slack, by the email their account was matched by. */
export type ActedFrom = 'dashboard' | 'slack';

/** What a person can do to a job from the dashboard, or from a button in Slack: stop it, or run it again. */
export class JobActions {
  constructor(
    private readonly jobs: JobRepository,
    private readonly gateway: WorkItemGateway,
    private readonly worker: Pick<Worker, 'cancel'>,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
    /** What the deployment calls the factory, read for each comment an action posts. Without it, Sigil Factory. */
    private readonly factoryName?: FactoryName,
    /** The Feature runs, told when a queued job of a run is cancelled, as the worker tells them of one that ran. Without it, a run's job is dealt with as any other. */
    private readonly featureRuns?: FeatureRunJobs,
    /**
     * Resumes the Feature run a failed or cancelled job was part of, in the phase it stopped in, as
     * putting the phase's tag back on the Feature does (`Intake.retryFeatureRun`), and gives the job
     * it queued; `startedBy` is who the run records as asking. Without it, Retry refuses a run's job.
     */
    private readonly resumeRun?: (job: JobRow, startedBy: string) => Promise<JobRow>,
  ) {}

  /**
   * Stops a job. A running job is asked to stop and reports itself cancelled shortly
   * after; a queued job is cancelled at once and the work item is released.
   */
  async cancel(jobId: string, user: string, from: ActedFrom = 'dashboard'): Promise<'cancelling' | 'cancelled'> {
    const job = await this.require(jobId);
    if (TERMINAL_JOB_STATUSES.includes(job.status as JobStatus)) {
      throw new ActionError(`The job has already ${job.status === 'succeeded' ? 'finished' : `ended (${job.status})`}.`, 'conflict');
    }
    this.logger.info({ jobId, user }, from === 'slack' ? 'job cancelled from Slack' : 'job cancelled from the dashboard');
    if (job.status === 'running' && this.worker.cancel(jobId)) {
      return 'cancelling';
    }
    // Queued, or left marked as running by a process that is gone: nothing is executing it.
    await this.jobs.finish(jobId, { status: 'cancelled' });
    // An automatic review that never ran leaves the implementation as it was: awaiting review.
    const automaticReview = isAutomaticReview(job);
    const name = await factoryNameFrom(this.factoryName, (error) => this.logger.warn({ err: error, jobId }, "could not read the factory's name; using the default"));
    if (this.featureRuns && job.featureRunId !== null) {
      // A job of a Feature run: its work item keeps its tags, and the run says what there is to say.
      await this.featureRuns.jobEnded(job, { status: 'cancelled', comment: cancelledBeforeStartComment(name, job.stage, user) }).catch((error: unknown) => this.logger.error({ err: error, jobId }, 'could not tell the Feature run that its job was cancelled'));
      return 'cancelled';
    }
    await this.gateway
      .addComment(job.project, job.workItemId, automaticReview ? automaticReviewCancelledComment(name, user) : cancelledBeforeStartComment(name, job.stage, user))
      .catch((error: unknown) => this.logger.error({ err: error, jobId }, 'could not post the cancel comment'));
    await this.retag(job, automaticReview ? tagsAfterAutomaticReview : tagsOnCancel).catch((error: unknown) => this.logger.error({ err: error, jobId }, 'could not release the work item'));
    return 'cancelled';
  }

  /**
   * Queues the same stage again for a job that failed or was cancelled, and claims the work
   * item. The new job records who retried it as `dashboard:<user>` or `slack:<email>`. For a job
   * of a Feature run, the run is resumed instead (`resumeRun`), and the job it queued is given.
   */
  async retry(jobId: string, user: string, from: ActedFrom = 'dashboard'): Promise<JobRow> {
    const job = await this.require(jobId);
    if (job.status !== 'failed' && job.status !== 'cancelled') {
      throw new ActionError('Only a job that failed or was cancelled can be retried.', 'conflict');
    }
    if (!isStage(job.stage)) {
      throw new ActionError(`The job has an unknown stage "${job.stage}".`, 'conflict');
    }
    const stage = job.stage;
    if (this.featureRuns && job.featureRunId !== null) {
      // A job alone would not be part of the run: Retry resumes the run that stopped at it, where that makes sense.
      if (!this.resumeRun) {
        throw new ActionError(`A job of a Feature run is not retried by itself. Re-add the \`${job.triggerTag}\` tag to the Feature to run the phase again.`, 'conflict');
      }
      const resumed = await this.resumeRun(job, from === 'slack' ? `${user} (Slack)` : `${user} (dashboard)`);
      this.logger.info({ jobId: resumed.id, retryOf: jobId, runId: job.featureRunId, user }, from === 'slack' ? 'Feature run resumed from Slack' : 'Feature run resumed from the dashboard');
      return resumed;
    }
    if (await this.jobs.hasActiveJob(job.project, job.workItemId)) {
      throw new ActionError('The work item already has a job queued or running.', 'conflict');
    }
    try {
      await this.retag(job, (tags) => tagsOnClaim(tags, stage));
    } catch (error) {
      if (error instanceof RevisionConflictError) {
        throw new ActionError('The work item was being edited at the same time. Try again.', 'conflict');
      }
      throw error;
    }
    const retried = await this.jobs.create({
      project: job.project,
      workItemId: job.workItemId,
      workItemTitle: job.workItemTitle ?? undefined,
      workItemType: job.workItemType ?? undefined,
      repo: job.repo,
      stage,
      triggeredBy: `${from}:${user}`,
      triggerTag: job.triggerTag,
      triggeredAt: this.now(),
      // A retried automatic review is the same review again: only high-severity findings, or every finding for a safety-critical repo.
      automatic: job.automatic,
    });
    this.logger.info({ jobId: retried.id, retryOf: jobId, user }, from === 'slack' ? 'job retried from Slack' : 'job retried from the dashboard');
    return retried;
  }

  private async retag(job: JobRow, next: (tags: string[]) => string[]): Promise<void> {
    const current = await this.gateway.getWorkItem(job.project, job.workItemId);
    await this.gateway.setTags(job.project, job.workItemId, current.rev, next(current.tags));
  }

  private async require(jobId: string): Promise<JobRow> {
    const job = await this.jobs.get(jobId);
    if (!job) {
      throw new ActionError('There is no such job.', 'not-found');
    }
    return job;
  }
}
