// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { FACTORY_TRIGGER, type PrReviewerMode, type ReviewSeverity, type Stage } from '@sigil-factory/shared';
import type { FeatureRunStoryRepository } from '../db/feature-run-stories.js';
import type { FeatureRunRepository } from '../db/feature-runs.js';
import type { JobRepository } from '../db/jobs.js';
import type { FeatureRunRow, FeatureRunStoryRow, JobRow } from '../db/schema.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import { reviewerFor } from '../stages/publish.js';
import type { FeatureRunRoundsNotice } from '../notify/messages.js';
import { addressLeftComment, afterFeatureJob, autoRoundComment, reviewBar, roundsOutComment, roundsOutFindings } from './feature-auto.js';
import type { FeaturePhaseHandler, FeaturePhaseStart } from './feature-phases.js';
import {
  closingMove,
  completionRefusal,
  featureAbandonedComment,
  featureCompletedComment,
  featurePullRequestDescription,
  featurePullRequestOutcome,
  featurePullRequestTitle,
  featureReviewIsAutomatic,
  lateBug,
  lateBugComment,
  noFeatureBranchError,
  noFeaturePullRequestError,
  pullRequestOpenedComment,
  undecidedBugs,
  type BranchAfter,
  type CategorisedChild,
  type ClosedItem,
  type FeatureResolved,
  type FeatureReviewAskedBy,
} from './feature-review.js';
import { namesOtherRepo, planEdited } from './feature-run-changes.js';
import { moveFeatureTags, type FeaturePhaseJobs, type FeaturePhaseRoute } from './feature-run-jobs.js';
import { planSha256 } from '../stages/plan-items.js';
import { runChildren, type FeaturePhase, type FeatureRunChild } from './feature-runs.js';
import { stillParked } from './feature-stuck.js';
import { TERMINAL_JOB_STATUSES } from './job-statuses.js';
import { factoryNameFrom, stageFailedComment, type FactoryName } from './notices.js';
import {
  RevisionConflictError,
  type ChildWorkItemSource,
  type FeatureJobEnd,
  type FeatureRunPart,
  type PlanItemGateway,
  type PullRequestCompletion,
  type PullRequestGateway,
  type PullRequestLocation,
  type PullRequestState,
  type WorkItemGateway,
  type WorkItemStateGateway,
  type WorkItemTypeState,
} from './ports.js';
import { AUTO_TAG, FACTORY_PULL_REQUEST_LABEL, hasTag, STATUS_TAGS, TRIGGER_TAGS } from './tags.js';
import { tagsOnPullRequestFinished } from './transitions.js';
import { categoryOf, moveWorkItem, resolvedStateOf, stateToward, type StateGoal } from './work-item-states.js';

/** The phases of a run whose jobs are the Feature's own, on its pull request into the default branch. */
export const PULL_REQUEST_PHASES = ['review', 'address', 'fix', 'release-notes'] as const satisfies readonly FeaturePhase[];
type PullRequestPhase = (typeof PULL_REQUEST_PHASES)[number];
const isPullRequestPhase = (phase: FeaturePhase): phase is PullRequestPhase => (PULL_REQUEST_PHASES as readonly string[]).includes(phase);
/** The phases a conflict of the Feature's pull request is fixed from: those that work on the pull request's code. */
const CONFLICT_FIX_PHASES: readonly FeaturePhase[] = ['review', 'address', 'fix'];

/**
 * The routes of the phases on the Feature's pull request, for `FeatureRunJobRouter`: each phase
 * runs the Feature's job of its own stage. A review job goes here while the run is in review, and
 * to implement while a story's review is one of its steps.
 */
export const featurePullRequestRoutes = (jobs: FeaturePhaseJobs): FeaturePhaseRoute[] => PULL_REQUEST_PHASES.map((phase) => ({ phase, stages: [phase], jobs }));

/** What the run reads of the remote with git: the default branch and the Feature branch's head, and the Feature branch deleted once its pull request is completed. */
export interface FeatureRemote {
  remoteHeads(project: string, repo: string, branch: string): Promise<{ defaultBranch: string | null; head: string | null }>;
  deleteBranch(project: string, repo: string, branch: string, commit: string): Promise<boolean>;
}

export interface FeatureReviewerDependencies {
  /** The Feature, its children and their States, its Plan, and the comments and tags the run posts. */
  workItems: Pick<WorkItemGateway, 'getWorkItem' | 'setTags' | 'addComment'> & ChildWorkItemSource & Pick<WorkItemStateGateway, 'typeStates' | 'setWorkItemState'> & Pick<PlanItemGateway, 'childrenOfType'>;
  jobs: Pick<JobRepository, 'create' | 'forFeatureRun' | 'hasActiveFeatureRunJob' | 'markReportedToFeatureRun' | 'recordResultComment'>;
  runs: Pick<FeatureRunRepository, 'get' | 'find' | 'endPhase' | 'setPhaseJobs' | 'enterPhase' | 'recordPullRequest' | 'recordResolvedState' | 'recordChildren' | 'setState' | 'byPullRequest' | 'setAutoRounds'>;
  stories: Pick<FeatureRunStoryRepository, 'forRun' | 'begin'>;
  /** The Feature's pull request: opened (never completed), labelled, and its description written again. */
  pullRequests: Pick<PullRequestGateway, 'ensureOpen' | 'addLabel' | 'updateDescription'>;
  /** The factory's record of the pull requests it opened: the Feature's is recorded, so that its review, address and fix act on it. */
  ownership: { recordOpened(opened: PullRequestLocation & { workItemId: number; branch: string }): Promise<void> | void };
  remote: FeatureRemote;
  /** Whether the Feature's owner is asked to review its pull request, as for any pull request the factory opens (`prReviewer`). */
  reviewerMode(scope: { project: string; repo: string }): Promise<PrReviewerMode> | PrReviewerMode;
  /** Tells the Feature's owner that the pull request into the default branch is open, the first time the run records it. Without it, nobody is told but the Feature. */
  notifyOpened?: (run: FeatureRunRow, pullRequest: { id: number; url: string }) => Promise<void>;
  /** Implement, moved on from its record: a bug set to Active while the pull request is open is built through it. */
  implement: { advance(runId: string): Promise<void> };
  /**
   * Whether `factory:auto` may act in the run's repo (`allowFactoryAuto`), and the fix and address
   * rounds it may start on the pull request (`fixAndAddressRounds`), read when a job ends. Left out,
   * nothing is started by itself on the pull request (`afterJob`).
   */
  autoSettings?: (scope: { project: string; repo: string }) => Promise<{ allowFactoryAuto: boolean; fixAndAddressRounds: number }> | { allowFactoryAuto: boolean; fixAndAddressRounds: number };
  /** Tells the Feature's owner that the run stopped once the rounds ran out (`Notifier.notifyFeatureRun`). Its failure is logged. */
  notify?: (notice: FeatureRunRoundsNotice) => Promise<void> | void;
  factoryName?: FactoryName;
  logger: Logger;
  now?: () => number;
}

/** The problem `factory:auto` stopped on, in a line, for the owner's notice; findings by the severity the review posted from. */
const roundsReason = (problem: 'failed-run' | 'findings' | 'left', from: ReviewSeverity): string =>
  problem === 'failed-run' ? 'its pipeline run still fails' : problem === 'findings' ? roundsOutFindings(from) : "the address job changed no file and left the review's findings for a person";

const TERMINAL = new Set<string>(TERMINAL_JOB_STATUSES);
const TAG_UPDATE_ATTEMPTS = 3;

/**
 * The Feature's pull request from the Feature branch into the default branch, and the phases of
 * a run that work on it: review, address, fix and release notes, each a job of the Feature itself
 * (`feature-review.ts` decides, this class reads and acts).
 *
 * - `fromImplement` is called by implement once every story is merged (`allStoriesBuilt`), and
 *   the review handler when `factory:review` is added to the Feature: the pull request is opened
 *   (or found open, and its description written again), recorded on the run and as the
 *   factory's, the Feature set to Resolved, and the review of the whole Feature queued.
 * - The address, fix and release-notes handlers queue their job on the pull request.
 * - `jobEnded` posts the job's comment on the Feature and ends the phase: the run waits for a
 *   person, unless the Feature carries `factory:auto`: then `afterJob` reviews again after a fix
 *   or an address, and after a review starts fix for a failed pipeline run or address for
 *   the findings at or above the severity the review posted from, up to the fix and address rounds,
 *   and stops the run once they ran out.
 * - The pull request watcher hands the Feature's pull request here (`pullRequestFor`): a person
 *   completing it closes the Feature, its stories and its fixed bugs and finishes the run; an
 *   abandoned one stops it; a conflict is fixed in the run (`queueConflictFix`); and while it is
 *   open, a bug set to Active sends the run back to implement (`look`).
 *
 * The factory never completes this pull request; `guardCompletions` keeps the run's code from
 * completing any pull request into the default branch.
 */
export class FeatureReviewer implements FeaturePhaseJobs {
  private readonly now: () => number;

  constructor(private readonly deps: FeatureReviewerDependencies) {
    this.now = deps.now ?? Date.now;
  }

  /** The handler of review, address, fix and release notes on a Feature, to plug in (`featurePhaseHandlers`). */
  readonly handler: FeaturePhaseHandler = (start) => this.start(start);

  /**
   * Starts a phase asked for by its tag. Review opens the pull request, or finds it open, and
   * reviews the Feature. Address, fix and release notes need it open, and queue their job on it.
   * Either way `factory:auto`'s fix and address rounds start again, as the phase is a person's.
   * An error stops the run, and intake says why on the Feature.
   */
  async start(start: FeaturePhaseStart): Promise<void> {
    const { run, phase } = start;
    if (phase === 'review') {
      await this.open(run, start.startedBy, start.triggerTag, 'person');
      return;
    }
    if (run.pullRequestId === null || run.branch === null) {
      throw new Error(noFeaturePullRequestError(run.featureId, start.triggerTag));
    }
    // A person asked (the tag, or Retry of a run that stopped): factory:auto has its rounds again, as for a review asked for anew.
    await this.deps.runs.setAutoRounds(run.id, 0);
    await this.queue(run, phase as Stage, { startedBy: start.startedBy, triggerTag: start.triggerTag, automatic: false });
  }

  /**
   * Implement merged every story: the run moves on to review, as if `factory:review` had been
   * added, under the name of whoever started implement. A pull request that cannot be opened
   * stops the run, with the reason on the Feature.
   */
  async fromImplement(run: FeatureRunRow, _rows?: readonly FeatureRunStoryRow[]): Promise<void> {
    if (!(await this.deps.runs.enterPhase(run.id, { phase: 'implement', states: ['running'] }, 'review'))) {
      return;
    }
    const log = this.log(run);
    log.info('every story of the Feature is merged; the run opens its pull request into the default branch');
    const moved = { ...run, phase: 'review' as const };
    await moveFeatureTags(this.deps.workItems, run, 'review', 'running', log);
    try {
      await this.open(moved, run.phaseStartedBy, TRIGGER_TAGS.review, 'implement');
    } catch (error) {
      await this.stop(moved, 'review', error);
    }
  }

  /**
   * Opens the Feature's pull request, or finds the one open from the Feature branch and writes its
   * description again; records it; sets the Feature to Resolved; says so on the Feature; and
   * queues the review of the whole Feature: automatic when implement asked for it, posting every
   * finding when a person did (`featureReviewIsAutomatic`, bug 702).
   */
  private async open(run: FeatureRunRow, startedBy: string, triggerTag: string, askedBy: FeatureReviewAskedBy): Promise<void> {
    const log = this.log(run);
    const { project, repo, featureId } = run;
    if (run.branch === null) {
      throw new Error(noFeatureBranchError(featureId));
    }
    const branch = run.branch;
    const heads = await this.deps.remote.remoteHeads(project, repo, branch);
    if (heads.defaultBranch === null) {
      throw new Error(`The default branch of the repo "${repo}" could not be read, and the Feature's pull request goes into it.`);
    }
    if (heads.head === null) {
      throw new Error(`The Feature branch \`${branch}\` is not in the repo "${repo}": the Feature's pull request is opened from it.`);
    }
    const family = await this.deps.workItems.withChildren(project, featureId);
    const categorised = await this.categorised(project, family.children, run.repo);
    const children = categorised.map((each) => each.child);
    await this.deps.runs.recordChildren(run.id, children);
    const rows = await this.deps.stories.forRun(run.id);
    const name = await this.name();
    const undecided = undecidedBugs(categorised);
    // Stories still parked are named too: factory:review added by hand while some are parked opens the pull request without them.
    const parked = stillParked(run.parked, children).map((story) => ({ id: story.storyId, title: children.find((child) => child.id === story.storyId)?.title ?? story.title, ...(story.dependsOn !== undefined ? { dependsOn: story.dependsOn } : {}) }));
    const description = featurePullRequestDescription({ name, featureId, title: family.parent.title, branch, built: this.built(rows, children), undecided, parked });
    const reviewer = reviewerFor(await this.deps.reviewerMode({ project, repo }), family.parent.assignedTo ?? null);
    const opened = await this.deps.pullRequests.ensureOpen({
      project,
      repo,
      sourceBranch: branch,
      targetBranch: heads.defaultBranch,
      title: featurePullRequestTitle(featureId, family.parent.title),
      description,
      workItemId: featureId,
      draft: false,
      ...(reviewer ? { reviewer } : {}),
    });
    const location = { project, repo, pullRequestId: opened.id };
    // The Feature's review, address and fix act on it because of this record, whoever opened it from the Feature branch.
    await this.deps.ownership.recordOpened({ ...location, workItemId: featureId, branch });
    await this.deps.runs.recordPullRequest(run.id, { id: opened.id, url: opened.url });
    // A review asked for again (after a bug was built into the pull request, or by the tag) gives factory:auto its rounds again.
    await this.deps.runs.setAutoRounds(run.id, 0);
    if (opened.created) {
      await this.deps.pullRequests.addLabel(location, FACTORY_PULL_REQUEST_LABEL).catch((error: unknown) => log.warn({ err: error }, 'could not add the label to the pull request'));
    } else {
      // Open already (a bug merged since, or the tag added again): what it lists is written again.
      await this.deps.pullRequests.updateDescription(location, description).catch((error: unknown) => log.warn({ err: error }, "could not write the pull request's description again"));
    }
    log.info({ pullRequestId: opened.id, created: opened.created, undecided: undecided.length }, "the Feature's pull request into the default branch is open");
    const resolved = await this.moveFeature(run, family.parent, 'resolved', name);
    await this.deps.runs.recordResolvedState(run.id, 'state' in resolved ? resolved.state : null);
    await this.deps.workItems
      .addComment(project, featureId, pullRequestOpenedComment(name, { pullRequestId: opened.id, url: opened.url, created: opened.created, branch, defaultBranch: heads.defaultBranch, resolved, undecided }))
      .catch((error: unknown) => log.warn({ err: error }, 'could not say on the Feature that its pull request is open'));
    if (run.pullRequestId !== opened.id) {
      await this.deps.notifyOpened?.(run, { id: opened.id, url: opened.url }).catch((error: unknown) => log.warn({ err: error }, "could not tell the Feature's owner that its pull request is open"));
    }
    await this.queue({ ...run, pullRequestId: opened.id }, 'review', { startedBy, triggerTag, automatic: featureReviewIsAutomatic(askedBy) });
  }

  /** Queues the Feature's own job of a phase, on its pull request, as a job of the run. Its review posts the findings `reviewPostSeverity` lets through as threads. */
  private async queue(run: FeatureRunRow, stage: Stage, how: { startedBy: string; triggerTag: string; automatic: boolean }): Promise<string> {
    const feature = await this.deps.workItems.getWorkItem(run.project, run.featureId);
    const job = await this.deps.jobs.create({
      project: run.project,
      repo: run.repo,
      stage,
      workItemId: run.featureId,
      workItemTitle: feature.title,
      workItemType: feature.type,
      triggeredBy: how.startedBy,
      triggerTag: how.triggerTag,
      triggeredAt: this.now(),
      featureRunId: run.id,
      ...(how.automatic ? { automatic: true } : {}),
    });
    await this.deps.runs.setPhaseJobs(run.id, [{ workItemId: run.featureId, jobId: job.id }]);
    this.log(run).info({ jobId: job.id, stage }, "the Feature's job on its pull request is queued");
    return job.id;
  }

  /**
   * What the Feature's job is given beyond the Feature: its pull request and the Feature branch,
   * and for the review, the Feature's Plan, the stories and bugs built with their text, and the
   * lower-severity findings their own reviews left. Null for a job that is not the Feature's, or
   * a run with no pull request.
   */
  async partOf(job: Pick<JobRow, 'featureRunId' | 'workItemId' | 'stage'>): Promise<FeatureRunPart | null> {
    const run = job.featureRunId === null ? undefined : await this.deps.runs.get(job.featureRunId);
    if (!run || job.workItemId !== run.featureId || run.pullRequestId === null || run.branch === null) {
      return null;
    }
    const base = { branch: run.branch, pullRequestId: run.pullRequestId };
    if (job.stage !== 'review') {
      return { role: 'pull-request', featureId: run.featureId, stories: [], pullRequest: base };
    }
    const rows = (await this.deps.stories.forRun(run.id)).filter((row) => row.step === 'merged');
    const family = await this.deps.workItems.withChildren(run.project, run.featureId);
    const read = new Map(family.children.map((child) => [child.id, child]));
    const titled = (id: number) => read.get(id)?.title ?? run.children.find((child) => child.id === id)?.title ?? '';
    return {
      role: 'pull-request',
      featureId: run.featureId,
      stories: rows.flatMap((row) => {
        const now = read.get(row.storyId);
        return now ? [{ id: now.id, type: now.type, state: now.state, title: now.title, description: now.description, acceptanceCriteria: now.acceptanceCriteria ?? '' }] : [];
      }),
      pullRequest: {
        ...base,
        featurePlan: await this.featurePlan(run),
        findings: rows.filter((row) => row.lowerFindings.length > 0).map((row) => ({ id: row.storyId, title: titled(row.storyId), findings: row.lowerFindings.map((finding) => ({ ...finding })) })),
      },
    };
  }

  /** Told how the Feature's job ended: its comment goes on the Feature, and the phase ends. Nothing here throws. */
  async jobEnded(job: JobRow, end: FeatureJobEnd): Promise<void> {
    const log = this.deps.logger.child({ jobId: job.id, runId: job.featureRunId, workItemId: job.workItemId });
    try {
      if (end.comment !== null) {
        try {
          await this.deps.workItems.addComment(job.project, job.workItemId, end.comment);
          await this.deps.jobs.recordResultComment(job.id, end.comment).catch((error: unknown) => log.warn({ err: error }, 'could not store the posted comment with the job'));
        } catch (error) {
          log.error({ err: error }, "could not post the comment of the Feature's job");
        }
      }
      await this.deps.jobs.markReportedToFeatureRun(job.id);
      const run = job.featureRunId === null ? undefined : await this.deps.runs.get(job.featureRunId);
      if (!run || !isPullRequestPhase(run.phase) || run.state !== 'running') {
        log.info({ phase: run?.phase, state: run?.state }, "the Feature's job ended while its run is not running a phase on its pull request; nothing follows it");
        return;
      }
      await this.settle(run, end.status === 'succeeded');
      if (end.status === 'succeeded') {
        await this.afterJob(run, end);
      }
    } catch (error) {
      log.error({ err: error }, "could not deal with the end of the Feature's job");
    }
  }

  /**
   * What `factory:auto` does once a job of the Feature on its pull request has succeeded and the
   * run waits for a person (`afterFeatureJob`): nothing without `factory:auto` on the Feature, or
   * where the repo does not allow it, as a story's trigger with it is refused there. Otherwise a
   * fix or an address is followed by a review, and a review by a fix round for a failed pipeline
   * run or an address round for findings at or above the severity the review posted from, counted on the run (`autoRounds`); with the
   * rounds used up, the run stops, the Feature is tagged `factory:failed`, and its owner is told.
   * An address that changed no file stops the run the same way at once, saying what it left for
   * a person. The run moves on in one statement (`enterPhase`), so a person's tag at the same moment wins
   * once. The pull request is never completed here.
   */
  async afterJob(run: FeatureRunRow, end: FeatureJobEnd): Promise<void> {
    if (!this.deps.autoSettings || run.pullRequestId === null || !isPullRequestPhase(run.phase)) {
      return;
    }
    const log = this.log(run);
    const feature = await this.deps.workItems.getWorkItem(run.project, run.featureId);
    const settings = await this.deps.autoSettings({ project: run.project, repo: run.repo });
    const current = (await this.deps.runs.get(run.id)) ?? run;
    const review = end.status === 'succeeded' ? end.story?.review : undefined;
    const from = reviewBar(review);
    const unchanged = end.status === 'succeeded' ? end.story?.unchanged : undefined;
    const next = afterFeatureJob({
      phase: run.phase,
      auto: hasTag(feature.tags, AUTO_TAG) && settings.allowFactoryAuto,
      ...(review ? { review } : {}),
      addressUnchanged: unchanged !== undefined,
      rounds: current.autoRounds,
      allowedRounds: settings.fixAndAddressRounds,
    });
    if (next.action === 'wait' || current.phase !== run.phase || current.state !== 'waiting') {
      return;
    }
    const name = await this.name();
    if (next.action === 'stop') {
      log.warn({ problem: next.problem, rounds: next.rounds }, next.problem === 'left' ? "the address job on the Feature's pull request changed no file; factory:auto stops the run" : "factory:auto used its fix and address rounds on the Feature's pull request; the run stops");
      await this.deps.runs.setState(run.id, 'stopped');
      await moveFeatureTags(this.deps.workItems, run, run.phase, 'stopped', log);
      const pullRequestId = run.pullRequestId;
      const comment =
        next.problem === 'left'
          ? addressLeftComment(name, { pullRequestId, pullRequestUrl: unchanged?.pullRequestUrl ?? run.pullRequestUrl ?? '', left: unchanged?.left ?? [] })
          : roundsOutComment(name, { problem: next.problem, rounds: next.rounds, pullRequestId, from });
      await this.deps.workItems.addComment(run.project, run.featureId, comment).catch((error: unknown) => log.warn({ err: error }, 'could not say on the Feature that the rounds ran out'));
      await Promise.resolve(
        this.deps.notify?.({
          kind: 'rounds',
          project: run.project,
          repo: run.repo,
          feature: { id: run.featureId, title: feature.title },
          owner: feature.assignedTo?.name ?? null,
          reason: roundsReason(next.problem, from),
          pullRequest: { id: run.pullRequestId, url: run.pullRequestUrl },
          ...(next.problem === 'left' ? { left: true } : {}),
        }),
      ).catch((error: unknown) => log.warn({ err: error }, 'could not notify the owner of the Feature that the run stopped'));
      return;
    }
    if (!(await this.deps.runs.enterPhase(run.id, { phase: run.phase, states: ['waiting'] }, next.stage))) {
      return;
    }
    const rounds = current.autoRounds + (next.round ? 1 : 0);
    const moved: FeatureRunRow = { ...current, phase: next.stage, state: 'running', autoRounds: rounds };
    log.info({ stage: next.stage, rounds, allowed: settings.fixAndAddressRounds }, "factory:auto carries on on the Feature's pull request");
    if (next.round) {
      await this.deps.runs.setAutoRounds(run.id, rounds);
    }
    await moveFeatureTags(this.deps.workItems, moved, next.stage, 'running', log);
    if (next.stage !== 'review') {
      await this.deps.workItems
        .addComment(run.project, run.featureId, autoRoundComment(name, { stage: next.stage, round: rounds, allowedRounds: settings.fixAndAddressRounds, pullRequestId: run.pullRequestId, from }))
        .catch((error: unknown) => log.warn({ err: error }, 'could not say on the Feature that factory:auto started a round'));
    }
    try {
      await this.queue(moved, next.stage, { startedBy: FACTORY_TRIGGER, triggerTag: TRIGGER_TAGS[next.stage], automatic: true });
    } catch (error) {
      await this.stop(moved, next.stage, error);
    }
  }

  /** Ends the run's phase, to waiting for a person when its job succeeded and to stopped otherwise, and moves the Feature's tags. */
  private async settle(run: FeatureRunRow, succeeded: boolean): Promise<void> {
    const state = succeeded ? 'waiting' : 'stopped';
    if (!(await this.deps.runs.endPhase(run.id, run.phase, state))) {
      return;
    }
    const log = this.log(run);
    log.info({ phase: run.phase, state }, "the Feature's job on its pull request ended");
    await moveFeatureTags(this.deps.workItems, run, run.phase, state, log);
  }

  /**
   * Whether the run stands behind the Feature's running tag in a phase on its pull request: true
   * while its job is queued or running. A job that ended without the phase ending (a restart in
   * between) ends it here; a phase that queued no job is stopped, and the tag is the repair's.
   */
  async standsBehind(project: string, workItemId: number): Promise<boolean> {
    const run = await this.deps.runs.find(project, workItemId);
    if (!run || run.state !== 'running' || !isPullRequestPhase(run.phase)) {
      return false;
    }
    if (await this.deps.jobs.hasActiveFeatureRunJob(run.id)) {
      return true;
    }
    const ids = new Set(run.phaseJobs.map((each) => each.jobId));
    const own = (await this.deps.jobs.forFeatureRun(run.id)).find((job) => ids.has(job.id) && TERMINAL.has(job.status));
    await this.settle(run, own?.status === 'succeeded');
    return false;
  }

  /** The run whose pull request into the default branch this is, for the pull request watcher; null for any other pull request. */
  async pullRequestFor(pullRequest: PullRequestLocation): Promise<FeatureRunRow | null> {
    return (await this.deps.runs.byPullRequest(pullRequest.project, pullRequest.repo, pullRequest.pullRequestId)) ?? null;
  }

  /**
   * The Feature's pull request is completed or abandoned. Completed, by a person: the Feature, the
   * stories and bugs the run merged are set to their Completed State (Closed) where they are still
   * Resolved (`isResolvedState`; any other keeps its State, and why is said on the Feature: `closingMove`), the run is finished,
   * the Feature gets `factory:done`, and the Feature branch is deleted if Azure DevOps did not and
   * it is still at the commit that was merged. Abandoned: the run stops, and the Feature gets
   * `factory:abandoned` and a comment. A run already finished is left as it is.
   */
  async closed(run: FeatureRunRow, state: PullRequestState): Promise<void> {
    const outcome = featurePullRequestOutcome(state);
    if (outcome === 'open' || run.state === 'finished') {
      return;
    }
    const log = this.log(run).child({ pullRequestId: run.pullRequestId });
    const name = await this.name();
    const by = state.closed?.by.name ?? null;
    if (outcome === 'abandoned') {
      await this.deps.runs.setState(run.id, 'stopped');
      log.warn("the Feature's pull request was abandoned; the run stopped");
      await this.finalTag(run, STATUS_TAGS.abandoned, log);
      await this.deps.workItems.addComment(run.project, run.featureId, featureAbandonedComment(name, run.pullRequestId ?? 0, by)).catch((error: unknown) => log.warn({ err: error }, 'could not say on the Feature that its pull request was abandoned'));
      return;
    }
    const family = await this.deps.workItems.withChildren(run.project, run.featureId);
    const types = new Map(family.children.map((child) => [child.id, child.type]));
    const merged = (await this.deps.stories.forRun(run.id)).filter((row) => row.step === 'merged');
    const items: ClosedItem[] = [{ id: run.featureId, outcome: await this.close(run, family.parent, run.resolvedState, name) }];
    for (const row of merged) {
      const type = types.get(row.storyId);
      if (type === undefined) {
        continue;
      }
      items.push({ id: row.storyId, outcome: await this.close(run, { id: row.storyId, type, state: family.children.find((child) => child.id === row.storyId)!.state }, row.resolvedState, name) });
    }
    // Only now: a finished run sends its stories' jobs back to the default branch (`jobFeatureBranch`).
    await this.deps.runs.setState(run.id, 'finished');
    log.info({ closed: items.length, by }, "a person completed the Feature's pull request; the run is finished");
    await this.finalTag(run, STATUS_TAGS.done, log);
    const branchAfter = await this.removeBranch(run, state, log);
    await this.deps.workItems
      .addComment(run.project, run.featureId, featureCompletedComment(name, { pullRequestId: run.pullRequestId ?? 0, by, items, branch: run.branch ?? '', branchAfter }))
      .catch((error: unknown) => log.warn({ err: error }, 'could not say on the Feature that its pull request was completed'));
  }

  /**
   * A conflict of the Feature's pull request with the default branch, found by the watcher with
   * automatic conflict fixing on: the run moves to fix, and a fix job of the Feature is queued on
   * the pull request, as the factory's own. Only from a phase on the pull request (review, address,
   * fix): a run back in implement for a late bug keeps what implement has in hand, and its
   * conflict is fixed once it is back on the pull request. Throws when the run is busy or in
   * another phase, so that the watcher gives the Feature its tags back and looks again later.
   */
  async queueConflictFix(run: FeatureRunRow): Promise<string> {
    if (!CONFLICT_FIX_PHASES.includes(run.phase) || !(await this.deps.runs.enterPhase(run.id, { phase: run.phase, states: ['waiting', 'stopped'] }, 'fix'))) {
      throw new Error(`The run of Feature #${run.featureId} is ${run.state} in ${run.phase}; the fix of the conflict waits for it.`);
    }
    return this.queue({ ...run, phase: 'fix', state: 'running' }, 'fix', { startedBy: FACTORY_TRIGGER, triggerTag: TRIGGER_TAGS.fix, automatic: true });
  }

  /**
   * Looks at the Feature's children while its pull request is open and the run waits for a
   * person (the pull request watcher's poll): a bug a person set to Active that the run has not
   * built sends the run back to implement. The bug gets a row of its own, as a story does, and is
   * built through the same steps; the Feature goes back to Active. Once it is merged into the
   * Feature branch, implement comes back here (`fromImplement`): the open pull request is found,
   * its description written again, the Feature set to Resolved, and the review run again. A run
   * with no approved Plan has no implement to go back to, and is left as it is.
   */
  async look(run: FeatureRunRow): Promise<void> {
    if (!isPullRequestPhase(run.phase) || run.state !== 'waiting' || !run.approvedPlan || run.pullRequestId === null) {
      return;
    }
    const family = await this.deps.workItems.withChildren(run.project, run.featureId);
    const categorised = await this.categorised(run.project, family.children, run.repo);
    const rows = await this.deps.stories.forRun(run.id);
    // A bug the run started and did not merge (a run that went back to the pull request without it) is still one to build.
    const bug = lateBug(categorised, rows.filter((row) => row.step === 'merged').map((row) => row.storyId));
    if (bug === null) {
      return;
    }
    if (!(await this.deps.runs.enterPhase(run.id, { phase: run.phase, states: ['waiting'] }, 'implement'))) {
      return;
    }
    const log = this.log(run).child({ bugId: bug.id });
    log.info('a bug under the Feature was set to Active while its pull request is open; the run goes back to implement for it');
    const children = categorised.map((each) => each.child);
    await this.deps.runs.recordChildren(run.id, children);
    await this.deps.stories.begin({ runId: run.id, project: run.project, storyId: bug.id, position: run.approvedPlan.order.length + rows.length });
    const name = await this.name();
    const active = await this.moveFeature(run, family.parent, 'active', name);
    if ('state' in active) {
      // Back in progress: it is set to Resolved again, and recorded so, once the bug is merged and the pull request found open.
      await this.deps.runs.recordResolvedState(run.id, null);
    }
    await moveFeatureTags(this.deps.workItems, run, 'implement', 'running', log);
    await this.deps.workItems
      .addComment(run.project, run.featureId, lateBugComment(name, bug, run.pullRequestId, 'state' in active ? active.state : null))
      .catch((error: unknown) => log.warn({ err: error }, 'could not say on the Feature that a bug sends the run back to implement'));
    await this.deps.implement.advance(run.id);
  }

  /** The stories and bugs the run merged, as the pull request lists them, in the order they were built. */
  private built(rows: readonly FeatureRunStoryRow[], children: readonly FeatureRunChild[]) {
    return rows
      .filter((row) => row.step === 'merged')
      .map((row) => {
        const child = children.find((each) => each.id === row.storyId);
        return { id: row.storyId, title: child?.title ?? '', kind: child?.kind ?? ('story' as const), pullRequestId: row.pullRequestId };
      });
  }

  /**
   * Closes a work item once the Feature's pull request is completed, as `closingMove` says: one
   * still Resolved (`isResolvedState`) is closed; any other keeps its State, and why is said.
   * `recorded` is the State the run recorded setting it to as it was merged (the Feature: as its
   * pull request opened); null when it did not.
   */
  private async close(run: FeatureRunRow, item: { id: number; type: string; state: string }, recorded: string | null, name: string): Promise<ClosedItem['outcome']> {
    let states: WorkItemTypeState[] = [];
    try {
      states = await this.deps.workItems.typeStates(run.project, item.type);
    } catch (error) {
      this.log(run).warn({ err: error, type: item.type, itemId: item.id }, "the work item's type could not be read for its States; it is judged by the Agile process's");
    }
    switch (closingMove({ states, state: item.state, recorded })) {
      case 'close':
        return this.moveTo(run, item, 'closed', name);
      case 'closed':
        return { state: item.state };
      case 'kept':
        return { kept: item.state, after: recorded ?? '' };
      case 'no-resolved':
        return { kept: item.state, type: item.type };
      case 'not-resolved':
        return { kept: item.state, notLeft: resolvedStateOf(states) ?? '' };
    }
  }

  /** Moves the Feature toward a goal (`moveTo`). */
  private async moveFeature(run: FeatureRunRow, feature: { id: number; type: string; state: string }, goal: StateGoal, name: string): Promise<FeatureResolved> {
    return this.moveTo(run, feature, goal, name);
  }

  /** Moves a work item toward a goal, as `stateToward` says: one there already is left, as moved; a type with no State for it keeps its State. */
  private async moveTo(run: FeatureRunRow, item: { id: number; type: string; state: string }, goal: StateGoal, name: string): Promise<FeatureResolved> {
    const log = this.log(run).child({ itemId: item.id });
    let states: WorkItemTypeState[] = [];
    try {
      states = await this.deps.workItems.typeStates(run.project, item.type);
    } catch (error) {
      log.warn({ err: error, type: item.type }, "the work item's type could not be read for its States; it is judged by the Agile process's");
    }
    const toward = stateToward(states, item.state, goal);
    if ('none' in toward) {
      return { left: item.type };
    }
    if ('already' in toward) {
      return { state: toward.already };
    }
    const moved = await moveWorkItem(this.deps.workItems, { project: run.project, id: item.id, state: toward.to, name }, log);
    return moved.moved ? { state: moved.state } : { failed: moved.error };
  }

  /** The Feature branch once the pull request is completed: deleted when Azure DevOps left it at the commit that was merged. */
  private async removeBranch(run: FeatureRunRow, state: PullRequestState, log: Logger): Promise<BranchAfter> {
    if (run.branch === null) {
      return 'gone';
    }
    try {
      const { head } = await this.deps.remote.remoteHeads(run.project, run.repo, run.branch);
      if (head === null) {
        return 'gone';
      }
      if (state.sourceCommit === null || head !== state.sourceCommit) {
        log.warn({ head, merged: state.sourceCommit }, 'the Feature branch is not at the commit the pull request merged; it is left');
        return 'moved';
      }
      return (await this.deps.remote.deleteBranch(run.project, run.repo, run.branch, head)) ? 'deleted' : 'moved';
    } catch (error) {
      log.warn({ err: error }, 'could not read or delete the Feature branch');
      return 'unknown';
    }
  }

  /** Gives the Feature its final tag once its pull request is finished, trying again when someone edited it in between. */
  private async finalTag(run: FeatureRunRow, tag: string, log: Logger): Promise<void> {
    for (let attempt = 1; attempt <= TAG_UPDATE_ATTEMPTS; attempt += 1) {
      try {
        const current = await this.deps.workItems.getWorkItem(run.project, run.featureId);
        await this.deps.workItems.setTags(run.project, run.featureId, current.rev, tagsOnPullRequestFinished(current.tags, tag));
        return;
      } catch (error) {
        if (error instanceof RevisionConflictError && attempt < TAG_UPDATE_ATTEMPTS) {
          continue;
        }
        log.error({ err: error }, "could not give the Feature its final tag");
        return;
      }
    }
  }

  /** A move to review that failed: the run stops, tagged and told as when a phase could not start. Nothing here throws. */
  private async stop(run: FeatureRunRow, phase: PullRequestPhase, cause: unknown): Promise<void> {
    const log = this.log(run);
    log.error({ err: cause }, "the Feature's pull request could not be opened; the run is stopped");
    try {
      await this.deps.runs.endPhase(run.id, phase, 'stopped');
      await moveFeatureTags(this.deps.workItems, run, phase, 'stopped', log);
      await this.deps.workItems.addComment(run.project, run.featureId, stageFailedComment(await this.name(), phase, messageOf(cause), TRIGGER_TAGS[phase]));
    } catch (error) {
      log.error({ err: error }, 'could not mark the Feature run as stopped');
    }
  }

  /**
   * The Feature's children with the category of each one's State. A type whose States cannot be read is judged by Agile's.
   * With `repo`, a bug that names another repo is left out: it is not the run's (`namesOtherRepo`).
   */
  private async categorised(project: string, read: Parameters<typeof runChildren>[0], repo?: string): Promise<CategorisedChild[]> {
    const states = new Map<string, WorkItemTypeState[]>();
    for (const type of new Set(read.map((child) => child.type.toLowerCase()))) {
      try {
        states.set(type, await this.deps.workItems.typeStates(project, type));
      } catch (error) {
        this.deps.logger.warn({ err: error, type }, "a child's work item type could not be read for its States; it is judged by the Agile process's");
      }
    }
    const statesOf = (type: string) => states.get(type.toLowerCase()) ?? [];
    return runChildren(read, statesOf)
      .filter((child) => repo === undefined || !namesOtherRepo(child, repo))
      .map((child) => ({ child, category: categoryOf(statesOf(child.type), child.state) }));
  }

  /** The Feature's Plan as approved, with its text as it is now, while that is the text approved (`planEdited`); null when it was edited since, or there is none or it cannot be read. */
  private async featurePlan(run: FeatureRunRow): Promise<{ id: number; type: string; text: string } | null> {
    const plan = run.approvedPlan;
    if (!plan) {
      return null;
    }
    try {
      const found = (await this.deps.workItems.childrenOfType(run.project, run.featureId, plan.planType)).find((item) => item.id === plan.planId);
      if (found && planEdited(plan, planSha256(found.description))) {
        // Only the Plan as approved reaches a job: an edit since is not approved by anyone (the run waits for it at the next story).
        this.log(run).warn({ planId: plan.planId }, "the Feature's Plan was edited after its approval; the job runs without it");
        return null;
      }
      return found ? { id: found.id, type: found.type, text: found.description } : null;
    } catch (error) {
      this.log(run).warn({ err: error, planId: plan.planId }, "could not read the Feature's Plan; the review runs without it");
      return null;
    }
  }

  private name(): Promise<string> {
    return factoryNameFrom(this.deps.factoryName, (error) => this.deps.logger.warn({ err: error }, "could not read the factory's name; using the default"));
  }

  private log(run: Pick<FeatureRunRow, 'id' | 'featureId'>): Logger {
    return this.deps.logger.child({ runId: run.id, workItemId: run.featureId });
  }
}

/**
 * The guard on every completion the run's code makes (implement's merge of a story into the
 * Feature branch): before a pull request is completed, it is read, and one whose target is the
 * repo's default branch, or is not a Feature branch, is refused with an error; the completion is
 * never sent. The factory never completes a pull request into the default branch.
 */
export function guardCompletions(
  pullRequests: Pick<PullRequestGateway, 'getState' | 'complete'>,
  defaultBranch: (project: string, repo: string, branch: string) => Promise<string | null>,
): Pick<PullRequestGateway, 'complete'> {
  return {
    complete: async (location: PullRequestLocation, completion: PullRequestCompletion) => {
      const { targetBranch } = await pullRequests.getState(location);
      const refusal = completionRefusal({ targetBranch, defaultBranch: await defaultBranch(location.project, location.repo, targetBranch).catch(() => null) });
      if (refusal !== null) {
        throw new Error(refusal);
      }
      return pullRequests.complete(location, completion);
    },
  };
}
