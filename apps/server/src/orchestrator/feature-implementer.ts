// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type { ReviewSeverity, Stage, StuckAction } from '@sigil-factory/shared';
import type { Hold } from '../drain/decide.js';
import { progressOf, type FeatureRunStoryRepository, type StoryRecordPatch } from '../db/feature-run-stories.js';
import type { FeatureRunRepository } from '../db/feature-runs.js';
import type { JobRepository } from '../db/jobs.js';
import type { FeatureRunRow, FeatureRunStoryRow, JobRow } from '../db/schema.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import {
  afterStoryJob,
  allStoriesMergedComment,
  completionState,
  decideMerge,
  featureStoryMergedComment,
  featureStuckComment,
  implementPausedComment,
  nextStory,
  noApprovedPlanError,
  resumeStep,
  storyDropped,
  storyDroppedComment,
  storyMergedComment,
  storyStuckComment,
  type StoryDecision,
  type StuckReason,
} from './feature-implement.js';
import type { FeaturePhaseHandler, FeaturePhaseStart } from './feature-phases.js';
import { featureBranchName } from './feature-branch.js';
import { decideCatchUp } from './feature-catch-up.js';
import { buildOrder, featureBugMergedComment, planEdited, planWaitComment } from './feature-run-changes.js';
import { branchFor } from '../stages/definitions.js';
import { planSha256 } from '../stages/plan-items.js';
import type { BetweenStories, FeatureRunWatch } from './feature-run-watch.js';
import {
  decideStuck,
  dependentParkedComment,
  dependentsOf,
  featureParkedComment,
  noticeReason,
  parkedWaitComment,
  retriedLine,
  stillParked,
  storyParkedComment,
  storyRetryComment,
  stuckPolicy,
  withoutParked,
  type ParkedStory,
  type StuckDecision,
} from './feature-stuck.js';
import type { FeatureRunStuckNotice } from '../notify/messages.js';
import { moveFeatureTags, type FeaturePhaseJobs } from './feature-run-jobs.js';
import { runChildren, type FeatureRunChild } from './feature-runs.js';
import { TERMINAL_JOB_STATUSES } from './job-statuses.js';
import { RunLock } from './run-lock.js';
import { factoryNameFrom, type FactoryName } from './notices.js';
import type {
  ChildWorkItemSource,
  FeatureJobEnd,
  FeatureRunPart,
  PlanItemGateway,
  PullRequestGateway,
  PullRequestLocation,
  PullRequestState,
  StoryJobStep,
  WorkItemGateway,
  WorkItemStateGateway,
  WorkItemTypeState,
} from './ports.js';
import { TRIGGER_TAGS } from './tags.js';
import { markStarted, moveWorkItem, resolvedStateOf } from './work-item-states.js';

export interface FeatureImplementerDependencies {
  /** The Feature, its children and their States, the Feature's Plan, and the comments and tags the run posts. */
  workItems: Pick<WorkItemGateway, 'getWorkItem' | 'setTags' | 'addComment'> & ChildWorkItemSource & Pick<WorkItemStateGateway, 'typeStates' | 'setWorkItemState'> & Pick<PlanItemGateway, 'childrenOfType'>;
  jobs: Pick<JobRepository, 'create' | 'get' | 'hasActiveFeatureRunJob' | 'markReportedToFeatureRun' | 'recordResultComment' | 'forFeatureRun'>;
  runs: Pick<FeatureRunRepository, 'get' | 'find' | 'endPhase' | 'setPhaseJobs' | 'recordChildren' | 'inPhase' | 'park' | 'unpark' | 'recordCaughtUp' | 'claimCatchUp' | 'endCatchUp'>;
  stories: Pick<FeatureRunStoryRepository, 'forRun' | 'byJob' | 'begin' | 'find' | 'moveTo' | 'record' | 'takeJob' | 'claimStep' | 'claimMerge' | 'releaseMerge' | 'markMerged'>;
  /** The story's pull request: read, published when it is a draft, and completed into the Feature branch. The run is the one caller of the last two. */
  pullRequests: Pick<PullRequestGateway, 'getState' | 'publish' | 'complete'>;
  /**
   * The commit a branch is at on the remote now, null when it is not there: the factory reads it
   * with `git ls-remote`. A story's pull request is completed only while its branch is at the
   * commit it is completed at (bug 793).
   */
  branchHead(location: { project: string; repo: string; branch: string }): Promise<string | null>;
  /** The fix and address rounds in force for the run's repo (`fixAndAddressRounds`). */
  rounds(scope: { project: string; repo: string }): Promise<number> | number;
  /**
   * The lowest severity reviews post from for the run's repo (`reviewPostSeverity`): what a story's
   * review that did not say its own is held to. High when left out.
   */
  reviewPostSeverity?: (scope: { project: string; repo: string }) => Promise<ReviewSeverity> | ReviewSeverity;
  /** What a stuck story is held to for the run's repo (`stuckRetries`, `stuckAction`), where the Feature's Plan does not say. */
  stuckSettings(scope: { project: string; repo: string }): Promise<{ stuckRetries: number; stuckAction: StuckAction }> | { stuckRetries: number; stuckAction: StuckAction };
  /** Tells the Feature's owner that the run stopped at a story or parked one, through the notifier. Its failure is logged. */
  notify?: (notice: FeatureRunStuckNotice) => Promise<void> | void;
  factoryName?: FactoryName;
  logger: Logger;
  now?: () => number;
  /**
   * How long the run waits for Azure DevOps to merge a pull request it completed, and how often it
   * looks, with the sleep it uses: two minutes, every five seconds, by default. One not merged by
   * then is looked at again by the stuck-tag repair (`standsBehind`).
   */
  mergeWait?: { maxWaitMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void> };
  /**
   * The Feature's pull request into the default branch (`FeatureReviewer.fromImplement`): once
   * every story is merged, the run moves on to review. Left out, the run waits for a person.
   */
  review?: { fromImplement(run: FeatureRunRow, rows: readonly FeatureRunStoryRow[]): Promise<void> };
  /**
   * The changes people make under the Feature, dealt with between stories (FR-08): new bugs
   * triaged, stories added since the Plan was approved put at the end of the order, the bugs set to
   * Active, and whether the Plan still stands. Without it, the run builds by the approved order alone.
   */
  changes?: Pick<FeatureRunWatch, 'between'>;
  /** What holds the factory's queued jobs back (the queue paused, a drain), read before a new story starts. Without it, nothing does. */
  hold?: () => Hold | Promise<Hold>;
  /**
   * Keeping the Feature branch up to date with the default branch between stories
   * (`feature-catch-up.ts`): whether the run's repo lets the factory fix conflicts by itself
   * (`autoFixConflicts`), and the heads the remote lists. Without it, the Feature branch meets
   * the default branch only in its pull request.
   */
  catchUp?: {
    enabled(scope: { project: string; repo: string }): Promise<boolean> | boolean;
    remoteHeads(project: string, repo: string, branch: string): Promise<{ defaultBranch: string | null; head: string | null }>;
  };
}

const TERMINAL = new Set<string>(TERMINAL_JOB_STATUSES);

/** Whether a story is at one of its job steps: not merging, merged, nor dropped. */
const isJobStep = (step: FeatureRunStoryRow['step']): step is StoryJobStep => step !== 'merge' && step !== 'merged' && step !== 'dropped';

/** What a merge came to, with Azure DevOps: merged; a decision on the story (review again, a fix round, stuck); stuck; or left for the repair to look at later. */
type MergeOutcome = { kind: 'merged' } | { kind: 'decided'; decision: StoryDecision } | { kind: 'stuck'; reason: StuckReason } | { kind: 'later' };

/** The stage each step of a story runs as: its plan and the plan's check are both plan jobs. */
const STAGE_OF: Record<StoryJobStep, Stage> = { plan: 'plan', check: 'plan', implement: 'implement', review: 'review', address: 'address', fix: 'fix' };

/** The run's Feature branch: as recorded, or as its first job will make it. */
const branchOf = (run: Pick<FeatureRunRow, 'branch' | 'featureId' | 'featureTitle'>) => run.branch ?? featureBranchName(run.featureId, run.featureTitle);

const DEFAULT_MERGE_WAIT_MS = 2 * 60_000;
const DEFAULT_MERGE_POLL_MS = 5_000;
/** How old a claim on a story's merge is before it is taken to be a process that died part-way: well past the wait for Azure DevOps to merge. */
const mergeClaimMs = (maxWaitMs: number) => Math.max(10 * 60_000, maxWaitMs + 60_000);
/** How long a story may wait on a job that does not exist before its step is queued again: the moment between claiming the step and creating its job. */
const MISSING_JOB_GRACE_MS = 60_000;

/**
 * Implement on a Feature (`factory:implement`, or the approval of the Feature's Plan): builds the
 * Feature's stories one at a time, in the approved Plan's Build order, each through its plan, the
 * plan's independent check, implement, review and the address or fix rounds the settings allow,
 * and merges each into the Feature branch once it clears the bar. Every job is a job of the run,
 * one at a time, whatever the factory's other settings say; the worker tells `jobEnded` how each
 * ended, and the run queues what comes next. What comes next is decided in
 * `feature-implement.ts`; where the loop is, is the run's record (`feature_run_stories`), so that a
 * restart of the run, or of the service, carries on from it (`start`, `advance`).
 *
 * Three places are left for the stories after this one:
 * - `storyStuck`: every story that cannot go on comes here, with the reason as data; it retries,
 *   stops or parks (FR-07, decided in `feature-stuck.ts`).
 * - `nextStory` in `feature-implement.ts`, asked between stories with the children read again (FR-08).
 * - `allStoriesBuilt`: called when no story is left to build (FR-09).
 */
export class FeatureImplementer implements FeaturePhaseJobs {
  private readonly now: () => number;
  /** The runs that held a new story back while the factory was paused or draining: `resumeHeld` moves them on. */
  private readonly held = new Set<string>();
  /**
   * One move of a run at a time in this process: `start`, `advance` and `jobEnded` hold the run
   * while they act, and what they call that moves the run on again (a merge, then the next story)
   * holds it already. Across processes, the story's step and its merge are claimed in SQL as well
   * (`claimStep`, `claimMerge`).
   */
  private readonly lock = new RunLock();

  constructor(private readonly deps: FeatureImplementerDependencies) {
    this.now = deps.now ?? Date.now;
  }

  /** The phase's handler, to plug in (`featurePhaseHandlers`). */
  readonly handler: FeaturePhaseHandler = (start) => this.start(start);

  /**
   * Starts implement, or starts it again: a run with no approved Plan is refused (intake stops it
   * and says why on the Feature). A story the run stopped on resumes where `resumeStep` says, with
   * its rounds counted afresh; merged stories are not built again.
   */
  async start(start: FeaturePhaseStart): Promise<void> {
    const { run } = start;
    if (!run.approvedPlan) {
      throw new Error(noApprovedPlanError(run.featureId));
    }
    await this.lock.with(run.id, () => this.restart(run));
  }

  private async restart(run: FeatureRunRow): Promise<void> {
    // Parked stories are built again, in the Build order, as their turn comes (`advance`).
    const parked = run.parked.length > 0 ? await this.deps.runs.unpark(run.id) : [];
    for (const row of await this.deps.stories.forRun(run.id)) {
      if (row.stuck !== null && !parked.some((story) => story.storyId === row.storyId)) {
        const step = await this.resume(row);
        this.log(run).info({ storyId: row.storyId, step }, 'implement resumes at the story it stopped on');
      }
    }
    await this.advance(run.id);
  }

  /** Carries on every run that was building when the service stopped, from its record. Called once the factory has started. */
  async resumeAll(): Promise<void> {
    for (const run of await this.deps.runs.inPhase('implement', 'running')) {
      await this.advance(run.id).catch((error: unknown) => this.log(run).error({ err: error }, 'could not carry on implement on the Feature after a restart; the stuck-tag repair tries again'));
    }
  }

  /**
   * Moves the run on from where its record says it is, when no job of it is queued or running: a
   * job whose end was never dealt with (the service stopped in between) runs its step again; a
   * story that was merging is merged; otherwise the children are read again and `nextStory` says
   * what is next. Nothing happens for a run that is not running implement. One caller at a time
   * moves a run on: another waits for it.
   */
  async advance(runId: string): Promise<void> {
    await this.lock.with(runId, () => this.move(runId));
  }

  private async move(runId: string): Promise<void> {
    const run = await this.deps.runs.get(runId);
    if (!run || run.phase !== 'implement' || run.state !== 'running' || !run.approvedPlan) {
      return;
    }
    if (run.catchUpJobId !== null && !(await this.catchUpEnded(run, run.catchUpJobId))) {
      return;
    }
    const rows = await this.deps.stories.forRun(run.id);
    // A stuck story is not in hand: it is parked, or was parked and is built again when its turn comes.
    let current = rows.findLast((row) => row.step !== 'merged' && row.step !== 'dropped' && row.stuck === null) ?? null;
    if (current?.jobId) {
      const job = await this.deps.jobs.get(current.jobId);
      if (job && !TERMINAL.has(job.status)) {
        return;
      }
      if (!job && this.now() - current.updatedAt < MISSING_JOB_GRACE_MS) {
        // Its step was claimed a moment ago, and its job is being created.
        return;
      }
      if (job) {
        await this.deps.jobs.markReportedToFeatureRun(job.id);
      }
      const taken = await this.deps.stories.takeJob(current.id, current.jobId);
      if (taken && isJobStep(current.step)) {
        this.log(run).warn({ storyId: current.storyId, jobId: current.jobId, step: current.step }, "a job of the story ended and its end was not dealt with; its step runs again");
        await this.queue(run, taken, current.step, false);
      }
      return;
    }
    if (current?.step === 'merge' && current.stuck === null) {
      await this.merge(run, current);
      return;
    }
    const family = await this.deps.workItems.withChildren(run.project, run.featureId);
    const statesOf = await this.statesOf(run.project, family.children.map((child) => child.type));
    const children = runChildren(family.children, statesOf);
    await this.deps.runs.recordChildren(run.id, children);
    const held = current === null ? undefined : children.find((child) => child.id === current!.storyId);
    if (current !== null && held !== undefined && storyDropped(held)) {
      // A person Closed or Removed the story the run was on: it is not built further.
      await this.drop({ ...run, children }, current, held);
      current = null;
    }
    const merged = rows.filter((row) => row.step === 'merged').map((row) => row.storyId);
    const changes = await this.between(run, { family, children, statesOf, merged });
    const next = nextStory({
      order: withoutParked(changes.order, run.parked),
      children,
      merged,
      inProgress: current?.storyId ?? null,
      featureTags: family.parent.tags,
      activeBugs: withoutParked(changes.activeBugs, run.parked),
      factoryHeld: await this.factoryHeld(run),
      planApproved: changes.planApproved,
    });
    switch (next.action) {
      case 'hold':
        this.held.add(run.id);
        this.log(run).info('the factory is paused; the next story of the Feature starts once it is not');
        return;
      case 'wait':
        await (next.reason === 'plan-not-approved' ? this.waitForPlan({ ...run, children }, changes.planEdited === true) : this.pause({ ...run, children }));
        return;
      case 'none': {
        // The Feature does not finish while a story is parked: the run waits for a person instead.
        const parked = stillParked(run.parked, children);
        if (parked.length > 0) {
          await this.waitParked({ ...run, children }, parked);
          return;
        }
        await this.allStoriesBuilt({ ...run, children }, rows);
        return;
      }
      case 'build': {
        // Between two stories, the Feature branch is brought up to date with the default branch first, when it has moved on.
        if (current === null && (await this.catchUp({ ...run, children }, family.parent))) {
          return;
        }
        let row = current?.storyId === next.storyId ? current : await this.deps.stories.begin({ runId: run.id, project: run.project, storyId: next.storyId, position: changes.order.indexOf(next.storyId) });
        if (row.stuck !== null || row.step === 'dropped') {
          // A story that was parked, and un-parked, or that a person opened again after the run stopped building it: it resumes where it stood.
          await this.resume(row);
          row = (await this.deps.stories.find(run.id, row.storyId)) ?? row;
          this.log(run).info({ storyId: row.storyId, step: row.step }, 'a parked or dropped story is built again');
        }
        if (row.step === 'merge') {
          await this.merge(run, row);
          return;
        }
        if (!isJobStep(row.step)) {
          return;
        }
        const step = row.step;
        const child = children.find((each) => each.id === row.storyId);
        if (step === 'plan' && child?.kind === 'story') {
          // The story's turn: it goes to Active, if it is still New. A bug is built only once a person set it to Active.
          const name = await this.name();
          await markStarted(this.deps.workItems, { project: run.project, id: row.storyId, type: child.type, state: child.state }, name, this.log(run));
        }
        await this.queue({ ...run, children }, row, step, false);
        return;
      }
    }
  }

  /**
   * Before the next story: whether the default branch has moved on since the run last caught up
   * (`decideCatchUp`), and if so, queues the Feature's catch-up job, a fix that merges it into the
   * Feature branch. True when the run now waits on that job. A remote that cannot be read is
   * logged, and the story starts without catching up.
   */
  private async catchUp(run: FeatureRunRow, feature: { title: string; type: string }): Promise<boolean> {
    const deps = this.deps.catchUp;
    const scope = { project: run.project, repo: run.repo };
    if (!deps || !(await deps.enabled(scope))) {
      return false;
    }
    const log = this.log(run);
    const branch = branchOf(run);
    let decision;
    try {
      const heads = await deps.remoteHeads(run.project, run.repo, branch);
      const defaultHead = heads.defaultBranch === null ? null : (await deps.remoteHeads(run.project, run.repo, heads.defaultBranch)).head;
      decision = decideCatchUp({ enabled: true, defaultHead, featureHead: heads.head, branchSeen: run.branchSeenAt !== null, caughtUpTo: run.caughtUpTo });
    } catch (error) {
      log.warn({ err: error }, 'could not read the default branch to see whether the Feature branch is behind it; the next story starts without catching up');
      return false;
    }
    if (decision.action === 'none') {
      return false;
    }
    if (decision.action === 'record') {
      await this.deps.runs.recordCaughtUp(run.id, decision.commit);
      return false;
    }
    // Claimed before the job exists, as a story's step is: a second caller finds it claimed, and one that dies in between leaves a claim `catchUpEnded` lets go.
    const jobId = randomUUID();
    if (!(await this.deps.runs.claimCatchUp(run.id, jobId, decision.commit))) {
      log.info('the Feature branch has a catch-up job already');
      return true;
    }
    await this.deps.jobs.create({
      id: jobId,
      project: run.project,
      repo: run.repo,
      stage: 'fix',
      workItemId: run.featureId,
      workItemTitle: feature.title,
      workItemType: feature.type,
      triggeredBy: run.phaseStartedBy,
      triggerTag: TRIGGER_TAGS.implement,
      triggeredAt: this.now(),
      featureRunId: run.id,
      automatic: true,
    });
    await this.deps.runs.setPhaseJobs(run.id, [{ workItemId: run.featureId, jobId }]);
    log.info({ jobId, branch, defaultCommit: decision.commit }, 'the default branch has moved on since the Feature branch last caught up; a catch-up job merges it in before the next story');
    return true;
  }

  /**
   * Whether the run's catch-up job is over, so that the run may move on: false while it is queued
   * or running, or was claimed a moment ago and is being created. One that ended with its end not
   * dealt with (the service stopped in between), or was never created, is let go here.
   */
  private async catchUpEnded(run: FeatureRunRow, jobId: string): Promise<boolean> {
    const job = await this.deps.jobs.get(jobId);
    if (job && !TERMINAL.has(job.status)) {
      return false;
    }
    if (!job && this.now() - run.updatedAt < MISSING_JOB_GRACE_MS) {
      return false;
    }
    if (job) {
      await this.deps.jobs.markReportedToFeatureRun(job.id);
    }
    if (await this.deps.runs.endCatchUp(run.id, jobId)) {
      this.log(run).warn({ jobId, status: job?.status ?? null }, 'the catch-up job of the Feature branch ended, or was never created, and the run was not told; it goes on');
    }
    return true;
  }

  /** What a story's job is given beyond its work item: its step, the Feature branch, the Feature's Plan, and the story's plan. Null for a job no story of a run waits on. */
  async partOf(job: Pick<JobRow, 'id' | 'featureRunId'>): Promise<FeatureRunPart | null> {
    const row = await this.deps.stories.byJob(job.id);
    const run = job.featureRunId === null ? undefined : await this.deps.runs.get(job.featureRunId);
    if (!row && run?.catchUpJobId === job.id) {
      return { role: 'implement', featureId: run.featureId, stories: [], catchUp: { branch: branchOf(run) } };
    }
    if (!row || !run || !isJobStep(row.step)) {
      return null;
    }
    const step = row.step;
    return {
      role: 'implement',
      featureId: run.featureId,
      stories: [],
      build: {
        step,
        branch: branchOf(run),
        featurePlan: await this.featurePlan(run),
        ...(row.plan !== null ? { storyPlan: row.plan } : {}),
        planModel: row.planModel,
        ...(step === 'plan' && row.planRejection !== null && row.plan !== null ? { rejectedPlan: { plan: row.plan, reasons: row.planRejection } } : {}),
      },
    };
  }

  /**
   * Told how a story's job ended. Its comment goes on the story; what it reported is kept with the
   * story; and the run goes on as `afterStoryJob` says. Nothing here throws: the job's record is
   * stored, and what could not be done is logged, for the repair to carry on from.
   */
  async jobEnded(job: JobRow, end: FeatureJobEnd): Promise<void> {
    await (job.featureRunId === null ? this.ended(job, end) : this.lock.with(job.featureRunId, () => this.ended(job, end)));
  }

  private async ended(job: JobRow, end: FeatureJobEnd): Promise<void> {
    const log = this.deps.logger.child({ jobId: job.id, runId: job.featureRunId, workItemId: job.workItemId });
    try {
      const row = await this.deps.stories.byJob(job.id);
      if (end.comment !== null) {
        try {
          await this.deps.workItems.addComment(job.project, job.workItemId, end.comment);
          await this.deps.jobs.recordResultComment(job.id, end.comment).catch((error: unknown) => log.warn({ err: error }, 'could not store the posted comment with the job'));
        } catch (error) {
          log.error({ err: error }, "could not post the comment of the story's job");
        }
      }
      const taken = row ? await this.deps.stories.takeJob(row.id, job.id) : undefined;
      await this.deps.jobs.markReportedToFeatureRun(job.id);
      if (!row && job.featureRunId !== null && (await this.deps.runs.endCatchUp(job.featureRunId, job.id))) {
        log.info({ status: end.status }, end.status === 'succeeded' ? 'the catch-up of the Feature branch ended; the next story starts' : 'the catch-up of the Feature branch did not succeed; the next story starts without it');
        await this.move(job.featureRunId);
        return;
      }
      if (!row || !taken) {
        log.warn('a job of a Feature run ended that no story of the run waits on; nothing follows it');
        return;
      }
      const run = await this.deps.runs.get(row.runId);
      if (!run || run.phase !== 'implement' || run.state !== 'running') {
        // Stopped meanwhile (a Feature branch that went missing, say): the story stays at its step, and runs it again when the run is started again.
        log.info({ state: run?.state, phase: run?.phase }, 'a story job ended while its run is not running implement; nothing follows it until the run is started again');
        return;
      }
      if (!isJobStep(taken.step)) {
        return;
      }
      const after = afterStoryJob(
        progressOf(taken),
        {
          step: taken.step,
          status: end.status,
          ...(end.status === 'succeeded' ? {} : { error: end.comment, ...(end.reason ? { reason: end.reason } : {}) }),
          result: end.status === 'succeeded' ? (end.story ?? null) : null,
          pullRequestId: end.status === 'succeeded' ? (end.pullRequestId ?? null) : null,
          commit: end.status === 'succeeded' ? (end.repoCommit ?? null) : null,
        },
        await this.deps.rounds({ project: run.project, repo: run.repo }),
        (await this.deps.reviewPostSeverity?.({ project: run.project, repo: run.repo })) ?? 'high',
      );
      const patch: StoryRecordPatch = { ...after.progress, ...(after.lowerFindings ? { lowerFindings: after.lowerFindings } : {}) };
      if (taken.step === 'plan' && end.status === 'succeeded' && end.story?.plan) {
        patch.plan = end.story.plan;
        patch.planModel = (await this.deps.jobs.get(job.id))?.model ?? null;
      }
      delete (patch as { step?: unknown }).step;
      const recorded = await this.deps.stories.record(taken.id, patch);
      await this.act(run, recorded, after.decision);
    } catch (error) {
      log.error({ err: error }, "could not deal with the end of a story's job in a Feature run");
    }
  }

  /**
   * Whether the run stands behind its Feature's running tag while it builds: true while it is
   * running implement. With no job queued or running it is moved on first, from its record (a
   * restart, or a merge that Azure DevOps had not finished). A run that something in this process
   * is moving on already (a merge waiting for Azure DevOps, a job's end being dealt with) is left
   * to it.
   */
  async standsBehind(project: string, workItemId: number): Promise<boolean> {
    const run = await this.deps.runs.find(project, workItemId);
    if (!run || run.state !== 'running' || run.phase !== 'implement') {
      return false;
    }
    if (!this.lock.busy(run.id) && !(await this.deps.jobs.hasActiveFeatureRunJob(run.id))) {
      await this.advance(run.id).catch((error: unknown) => this.log(run).error({ err: error }, 'could not move the Feature run on'));
    }
    return (await this.deps.runs.get(run.id))?.state === 'running';
  }

  /** Does what a decision says for a story. */
  private async act(run: FeatureRunRow, row: FeatureRunStoryRow, decision: StoryDecision): Promise<void> {
    switch (decision.action) {
      case 'queue':
        await this.queue(run, row, decision.step, decision.round);
        return;
      case 'merge':
        await this.merge(run, await this.deps.stories.moveTo(row.id, 'merge', null));
        return;
      case 'stuck':
        await this.storyStuck(run, row, decision.reason);
        return;
    }
  }

  /** Queues the story's job for a step, as a job of the run, and records that the story waits on it. An address or a fix round counts against the setting. */
  private async queue(run: FeatureRunRow, row: FeatureRunStoryRow, step: StoryJobStep, round: boolean): Promise<void> {
    if (await this.droppedNow(run, row)) {
      return;
    }
    const child = run.children.find((each) => each.id === row.storyId);
    // The story is claimed for the job before the job exists: a second caller finds it waiting, and a process that dies in between leaves a step that is queued again (`move`).
    const jobId = randomUUID();
    if (!(await this.deps.stories.claimStep(row.id, step, jobId, round ? { rounds: row.rounds + 1 } : {}))) {
      this.log(run).info({ storyId: row.storyId, step }, 'the story waits on a job already; nothing more is queued for it');
      return;
    }
    const job = await this.deps.jobs.create({
      id: jobId,
      project: run.project,
      repo: run.repo,
      stage: STAGE_OF[step],
      workItemId: row.storyId,
      ...(child ? { workItemTitle: child.title, workItemType: child.type } : {}),
      triggeredBy: run.phaseStartedBy,
      triggerTag: TRIGGER_TAGS.implement,
      triggeredAt: this.now(),
      featureRunId: run.id,
      // The run's review posts the findings reviewPostSeverity lets through, for an address round; the rest are kept on the run. Automatic, it never posts a whole review.
      ...(step === 'review' ? { automatic: true } : {}),
    });
    await this.deps.runs.setPhaseJobs(run.id, [{ workItemId: row.storyId, jobId: job.id }]);
    this.log(run).info({ storyId: row.storyId, step, jobId: job.id, round: round ? row.rounds + 1 : undefined }, "a story's step is queued");
  }

  /**
   * Merges a story whose review cleared the bar, as `decideMerge` says once its pull request is
   * read again: a draft is published, the pull request is completed at the commit that was
   * reviewed with its work items left alone and its branch deleted, and the run waits for Azure
   * DevOps to merge it. A pull request that cannot be read now is left for the repair. The merge
   * is claimed first (`claimMerge`), so that one process at a time completes it and records it
   * merged; a claim left by a process that died is taken over once it is old.
   */
  private async merge(run: FeatureRunRow, row: FeatureRunStoryRow): Promise<void> {
    const log = this.log(run).child({ storyId: row.storyId, pullRequestId: row.pullRequestId });
    if (row.pullRequestId === null) {
      await this.storyStuck(run, row, { kind: 'no-pull-request', step: 'review' });
      return;
    }
    if (await this.droppedNow(run, row)) {
      return;
    }
    const at = this.now();
    const claimed = await this.deps.stories.claimMerge(row.id, at, at - mergeClaimMs(this.deps.mergeWait?.maxWaitMs ?? DEFAULT_MERGE_WAIT_MS));
    if (!claimed) {
      log.info('the story is being merged by another process of the factory, or is not at merge any more; it is left to it');
      return;
    }
    let outcome: MergeOutcome;
    try {
      outcome = await this.completeMerge(run, claimed, claimed.pullRequestId!, log);
    } catch (error) {
      await this.deps.stories.releaseMerge(row.id);
      throw error;
    }
    if (outcome.kind === 'merged') {
      await this.recordMerged(run, claimed);
      return;
    }
    await this.deps.stories.releaseMerge(row.id);
    switch (outcome.kind) {
      case 'decided':
        await this.act(run, claimed, outcome.decision);
        return;
      case 'stuck':
        await this.storyStuck(run, claimed, outcome.reason);
        return;
      case 'later':
        return;
    }
  }

  /** The part of a merge that talks to Azure DevOps, with the merge claimed: what it came to, for `merge` to act on once the claim is let go. */
  private async completeMerge(run: FeatureRunRow, row: FeatureRunStoryRow, pullRequestId: number, log: Logger): Promise<MergeOutcome> {
    const location: PullRequestLocation = { project: run.project, repo: run.repo, pullRequestId };
    let state: PullRequestState;
    try {
      state = await this.deps.pullRequests.getState(location);
    } catch (error) {
      log.warn({ err: error }, "could not read the story's pull request to merge it; the repair tries again");
      return { kind: 'later' };
    }
    const decision = decideMerge(progressOf(row), state, await this.deps.rounds({ project: run.project, repo: run.repo }));
    switch (decision.action) {
      case 'merged':
        return { kind: 'merged' };
      case 'queue':
      case 'stuck':
        return { kind: 'decided', decision };
      case 'merge':
        return { kind: 'later' };
      case 'complete':
        break;
    }
    // Azure DevOps reads a push into the pull request a moment after it lands, and as the app it
    // accepts a completion at the commit the pull request still reads (bug 793): the branch's own
    // head is read, and a branch that moved on is not completed but looked at again, by then
    // reviewed again at its new head.
    let head: string | null;
    try {
      head = await this.deps.branchHead({ project: run.project, repo: run.repo, branch: branchFor(row.storyId) });
    } catch (error) {
      log.warn({ err: error }, "could not read the head of the story's branch to merge it; the repair tries again");
      return { kind: 'later' };
    }
    if (head === null) {
      return { kind: 'stuck', reason: { kind: 'not-merged', pullRequestId, error: `Its branch ${branchFor(row.storyId)} is gone.` } };
    }
    if (head !== decision.sourceCommit) {
      log.info({ commit: decision.sourceCommit, head }, "the story's branch has moved on from the commit that was reviewed; it is not merged, and is looked at again once its pull request reads the new head");
      return { kind: 'later' };
    }
    let answered: PullRequestState;
    try {
      if (state.isDraft === true) {
        await this.deps.pullRequests.publish(location);
      }
      answered = await this.deps.pullRequests.complete(location, { sourceCommit: decision.sourceCommit, transitionWorkItems: false, deleteSourceBranch: true });
    } catch (error) {
      return { kind: 'stuck', reason: { kind: 'not-merged', pullRequestId, error: messageOf(error) } };
    }
    log.info({ commit: decision.sourceCommit }, "the story cleared the bar; its pull request is completed into the Feature branch");
    const { maxWaitMs = DEFAULT_MERGE_WAIT_MS, pollMs = DEFAULT_MERGE_POLL_MS, sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) } = this.deps.mergeWait ?? {};
    const started = this.now();
    let current = answered;
    while (completionState(current) === 'merging' && this.now() - started < maxWaitMs) {
      await sleep(pollMs);
      try {
        current = await this.deps.pullRequests.getState(location);
      } catch (error) {
        log.warn({ err: error }, 'could not read the pull request while it is merged; looking again');
      }
    }
    switch (completionState(current)) {
      case 'merged':
        return { kind: 'merged' };
      case 'abandoned':
        return { kind: 'stuck', reason: { kind: 'abandoned', pullRequestId } };
      case 'refused':
        return { kind: 'stuck', reason: { kind: 'not-merged', pullRequestId, error: `Its merge status is ${current.mergeStatus}.` } };
      case 'merging':
        log.warn({ waitedMs: this.now() - started }, 'Azure DevOps has not merged the pull request yet; the repair looks again');
        return { kind: 'later' };
    }
  }

  /** A story merged into the Feature branch: recorded on the run, set to its type's Resolved State where it has one (`resolvedStateOf`), said on the story and the Feature; then the next story. */
  private async recordMerged(run: FeatureRunRow, row: FeatureRunStoryRow): Promise<void> {
    const log = this.log(run).child({ storyId: row.storyId });
    // Recorded first, once: of two that found the pull request merged, only one says so and moves the story on.
    if (!(await this.deps.stories.markMerged(row.id, { mergedAt: this.now(), mergedCommit: row.reviewedCommit, resolvedState: null }))) {
      log.info('the story is recorded merged already');
      return;
    }
    const name = await this.name();
    const child = run.children.find((each) => each.id === row.storyId);
    const type = child?.type ?? 'User Story';
    let states: WorkItemTypeState[] = [];
    try {
      states = await this.deps.workItems.typeStates(run.project, type);
    } catch (error) {
      log.warn({ err: error, type }, "could not read the story's type for its States; it is judged by the Agile process's, and moved to Resolved by name");
    }
    const target = resolvedStateOf(states);
    let resolved: Parameters<typeof storyMergedComment>[1]['resolved'] = { left: type };
    // A State a person set as it was merged (Closed, Removed) is theirs: Resolved is not written over it.
    const set = (await this.standing(run, row.storyId))?.child;
    if (set !== undefined && storyDropped(set)) {
      resolved = { kept: set.state };
    } else if (target !== null) {
      const moved = await moveWorkItem(this.deps.workItems, { project: run.project, id: row.storyId, state: target, name }, log);
      resolved = moved.moved ? { state: moved.state } : { failed: moved.error };
    }
    if ('state' in resolved) {
      await this.deps.stories.record(row.id, { resolvedState: resolved.state });
    }
    log.info({ resolved }, 'the story is merged into the Feature branch');
    const branch = branchOf(run);
    const say = (id: number, text: string) => this.deps.workItems.addComment(run.project, id, text).catch((error: unknown) => log.warn({ err: error, workItemId: id }, 'could not say on the work item that the story is merged'));
    await say(row.storyId, storyMergedComment(name, { pullRequestId: row.pullRequestId ?? 0, branch, resolved }));
    const order = buildOrder(run.approvedPlan?.order ?? [], run.appendedStories);
    const merged = (await this.deps.stories.forRun(run.id)).filter((each) => each.step === 'merged' && order.includes(each.storyId)).length;
    await say(
      run.featureId,
      child?.kind === 'bug'
        ? featureBugMergedComment(name, { id: row.storyId, title: child.title, pullRequestId: row.pullRequestId ?? 0, branch })
        : featureStoryMergedComment(name, { id: row.storyId, title: child?.title ?? '', pullRequestId: row.pullRequestId ?? 0, branch, done: merged, total: order.length || merged }),
    );
    await this.advance(run.id);
  }

  /** The story as it stands in Azure DevOps now, among the Feature's children read again; undefined when the children cannot be read (the run goes on). */
  private async standing(run: FeatureRunRow, storyId: number): Promise<{ children: FeatureRunChild[]; child: FeatureRunChild | undefined } | undefined> {
    try {
      const family = await this.deps.workItems.withChildren(run.project, run.featureId);
      const children = runChildren(family.children, await this.statesOf(run.project, family.children.map((child) => child.type)));
      return { children, child: children.find((child) => child.id === storyId) };
    } catch (error) {
      this.log(run).warn({ err: error, storyId }, "could not read the Feature's children to see whether the story is still open; the run goes on with it");
      return undefined;
    }
  }

  /** Whether a person Closed or Removed the story since its turn came, read now: when they did, the run stops building it and moves on (`drop`). */
  private async droppedNow(run: FeatureRunRow, row: FeatureRunStoryRow): Promise<boolean> {
    const found = await this.standing(run, row.storyId);
    if (!found?.child || !storyDropped(found.child)) {
      return false;
    }
    await this.drop({ ...run, children: found.children }, row, found.child);
    await this.advance(run.id);
    return true;
  }

  /** Stops building a story a person Closed or Removed: recorded as dropped, its State and pull request left as they are, and the Feature told which pull request is left open. */
  private async drop(run: FeatureRunRow, row: FeatureRunStoryRow, child: FeatureRunChild): Promise<void> {
    const log = this.log(run).child({ storyId: row.storyId });
    await this.deps.stories.moveTo(row.id, 'dropped', null);
    log.info({ state: child.state, pullRequestId: row.pullRequestId }, 'a person closed or removed the story while the run built it; the run stops building it');
    await this.deps.workItems
      .addComment(run.project, run.featureId, storyDroppedComment(await this.name(), { id: row.storyId, title: child.title, state: child.state }, row.pullRequestId))
      .catch((error: unknown) => log.warn({ err: error }, 'could not say on the Feature that the run stopped building the story'));
  }

  /**
   * Every story that cannot go on comes here, with why as data (FR-07). The Feature's Plan, or else
   * the settings for the repo, say what follows (`decideStuck`): the step it got stuck at is run
   * again while it has retries left and a retry could change something; otherwise the run stops
   * at the story (`stop`) or parks it with the stories that depend on it and builds the rest
   * (`skip`). Putting `factory:implement` back resumes at a stopped story, and builds parked ones
   * again (`start`).
   */
  async storyStuck(run: FeatureRunRow, row: FeatureRunStoryRow, reason: StuckReason): Promise<void> {
    const policy = stuckPolicy(run.approvedPlan?.stuck ?? null, await this.deps.stuckSettings({ project: run.project, repo: run.repo }));
    const decision = decideStuck(reason, row.retries, policy);
    this.log(run).info({ storyId: row.storyId, reason: reason.kind, decision: decision.action, policy }, 'a story of the Feature is stuck');
    switch (decision.action) {
      case 'retry':
        await this.retry(run, row, reason, decision);
        return;
      case 'skip':
        await this.deps.stories.record(row.id, { stuck: reason });
        await this.park(run, row, reason, decision);
        return;
      case 'stop':
        await this.deps.stories.record(row.id, { stuck: reason });
        await this.stop(run, row, reason, decision);
        return;
    }
  }

  /**
   * Stops the run at a stuck story: the reason is kept with the story, the Feature is tagged
   * `factory:failed`, the Feature and the story are told why and how to carry on, and the Feature's
   * owner is notified. Both stay Active. Putting `factory:implement` back resumes at this story
   * (`start`).
   */
  private async stop(run: FeatureRunRow, row: FeatureRunStoryRow, reason: StuckReason, decision: Extract<StuckDecision, { retried: number }>): Promise<void> {
    const log = this.log(run).child({ storyId: row.storyId });
    if (!(await this.deps.runs.endPhase(run.id, 'implement', 'stopped'))) {
      return;
    }
    log.warn({ reason: reason.kind }, 'a story of the Feature is stuck; the run stopped');
    await moveFeatureTags(this.deps.workItems, run, 'implement', 'stopped', log);
    const name = await this.name();
    const child = run.children.find((each) => each.id === row.storyId);
    const retried = decision.retried > 0 ? `\n\n${retriedLine(decision)}` : '';
    await this.deps.workItems.addComment(run.project, row.storyId, storyStuckComment(name, run.featureId, reason) + retried).catch((error: unknown) => log.warn({ err: error }, 'could not say on the story why it is stuck'));
    await this.deps.workItems
      .addComment(run.project, run.featureId, featureStuckComment(name, { id: row.storyId, title: child?.title ?? '' }, reason, run.featureId) + retried)
      .catch((error: unknown) => log.warn({ err: error }, 'could not say on the Feature why the run stopped'));
    await this.notifyOwner(run, row, reason, 'stopped', []);
  }

  /** Runs the step a story got stuck at again, as `decideStuck` said, counting the retry against the step that failed and saying so on the story. */
  private async retry(run: FeatureRunRow, row: FeatureRunStoryRow, reason: StuckReason, decision: Extract<StuckDecision, { action: 'retry' }>): Promise<void> {
    const log = this.log(run).child({ storyId: row.storyId });
    const retries = { ...row.retries, [decision.counts]: decision.attempt };
    log.info({ step: decision.runs, attempt: decision.attempt, of: decision.of }, "a stuck story's step runs again");
    await this.deps.workItems.addComment(run.project, row.storyId, storyRetryComment(await this.name(), run.featureId, reason, decision)).catch((error: unknown) => log.warn({ err: error }, 'could not say on the story that a step runs again'));
    if (decision.runs === 'merge') {
      await this.merge(run, await this.deps.stories.moveTo(row.id, 'merge', null, { retries }));
      return;
    }
    const recorded = await this.deps.stories.record(row.id, { retries, ...(reason.kind === 'plan-rejected' ? { planRejection: reason.reasons } : {}) });
    await this.queue(run, recorded, decision.runs, false);
  }

  /**
   * Parks a stuck story, and every story after it in the Build order that depends on it by a
   * Predecessor link, directly or through others (`dependentsOf`): recorded on the run with why,
   * said on each and listed on the Feature, the owner notified, their States left as they are.
   * Then the run builds the rest.
   */
  private async park(run: FeatureRunRow, row: FeatureRunStoryRow, reason: StuckReason, decision: Extract<StuckDecision, { retried: number }>): Promise<void> {
    const log = this.log(run).child({ storyId: row.storyId });
    let links: { id: number; predecessors?: number[]; successors?: number[] }[] = [];
    try {
      links = (await this.deps.workItems.withChildren(run.project, run.featureId)).children.map((child) => ({ id: child.id, predecessors: child.predecessors, successors: child.successors }));
    } catch (error) {
      log.warn({ err: error }, "could not read the Feature's children for their links; only the stuck story is parked");
    }
    const current = (await this.deps.runs.get(run.id)) ?? run;
    const merged = (await this.deps.stories.forRun(run.id)).filter((each) => each.step === 'merged').map((each) => each.storyId);
    const dependents = dependentsOf(row.storyId, run.approvedPlan?.order ?? [], links, [...merged, ...current.parked.map((story) => story.storyId)]);
    const title = (id: number) => run.children.find((child) => child.id === id)?.title ?? '';
    const at = this.now();
    const stuck: ParkedStory = { storyId: row.storyId, title: title(row.storyId), stuck: reason, parkedAt: at };
    const others: ParkedStory[] = dependents.map((id) => ({ storyId: id, title: title(id), dependsOn: row.storyId, parkedAt: at }));
    const parked = await this.deps.runs.park(run.id, [stuck, ...others]);
    log.warn({ reason: reason.kind, dependents }, 'a story of the Feature is stuck; it is parked with the stories that depend on it, and the run builds the rest');
    const name = await this.name();
    const say = (id: number, text: string) => this.deps.workItems.addComment(run.project, id, text).catch((error: unknown) => log.warn({ err: error, workItemId: id }, 'could not say on the work item that stories are parked'));
    await say(row.storyId, storyParkedComment(name, run.featureId, reason, decision, others));
    for (const other of others) {
      await say(other.storyId, dependentParkedComment(name, run.featureId, stuck));
    }
    await say(run.featureId, featureParkedComment(name, parked));
    await this.notifyOwner(run, row, reason, 'parked', dependents);
    await this.advance(run.id);
  }

  /** Nothing is left to build but parked stories: the Feature does not finish, and the run waits for a person, with the parked stories listed. */
  private async waitParked(run: FeatureRunRow, parked: readonly ParkedStory[]): Promise<void> {
    if (!(await this.deps.runs.endPhase(run.id, 'implement', 'waiting'))) {
      return;
    }
    const log = this.log(run);
    log.info({ parked: parked.map((story) => story.storyId) }, 'every story of the Feature that could be built is built; parked stories are left, and the run waits for a person');
    await moveFeatureTags(this.deps.workItems, run, 'implement', 'waiting', log);
    await this.deps.workItems.addComment(run.project, run.featureId, parkedWaitComment(await this.name(), parked)).catch((error: unknown) => log.warn({ err: error }, 'could not say on the Feature that parked stories are left'));
  }

  /** Moves a stuck story to where it resumes, with its rounds and retries counted afresh, and gives the step. */
  private async resume(row: FeatureRunStoryRow): Promise<FeatureRunStoryRow['step']> {
    const step = resumeStep(row);
    await this.deps.stories.moveTo(row.id, step, null, { stuck: null, rounds: 0, retries: {}, planRejection: null });
    return step;
  }

  /** Tells the Feature's owner, by the notifier, that the run stopped at a story or parked it. */
  private async notifyOwner(run: FeatureRunRow, row: FeatureRunStoryRow, reason: StuckReason, kind: 'stopped' | 'parked', dependents: number[]): Promise<void> {
    if (!this.deps.notify) {
      return;
    }
    const log = this.log(run);
    let owner: string | null = null;
    try {
      owner = (await this.deps.workItems.getWorkItem(run.project, run.featureId)).assignedTo?.name ?? null;
    } catch (error) {
      log.warn({ err: error }, "could not read the Feature's owner for the notification");
    }
    const child = run.children.find((each) => each.id === row.storyId);
    // A stop at a story whose last job failed can be retried from Slack: Retry resumes the run at it.
    const last = kind === 'stopped' ? (await this.deps.jobs.forFeatureRun(run.id).catch(() => [])).filter((job) => job.workItemId === row.storyId).at(-1) : undefined;
    await Promise.resolve(
      this.deps.notify({
        kind,
        project: run.project,
        repo: run.repo,
        feature: { id: run.featureId, title: run.featureTitle },
        story: { id: row.storyId, title: child?.title ?? '', type: child?.type ?? 'User Story' },
        owner,
        reason: noticeReason(reason),
        dependents,
        ...(last?.status === 'failed' ? { retry: { jobId: last.id, workItemId: last.workItemId, stage: last.stage } } : {}),
      }),
    ).catch((error: unknown) => log.warn({ err: error }, 'could not notify the owner of the Feature that the run is stuck'));
  }

  /**
   * Called when no story is left to build (FR-09): the run moves on to review, which opens the
   * Feature's pull request from the Feature branch into the default branch, sets the Feature to
   * Resolved and reviews the Feature as a whole (`FeatureReviewer.fromImplement`). Without it (a
   * test that leaves it out), the run waits for a person, and the Feature is told that every
   * story is merged into the Feature branch.
   */
  async allStoriesBuilt(run: FeatureRunRow, rows: readonly FeatureRunStoryRow[]): Promise<void> {
    if (this.deps.review) {
      await this.deps.review.fromImplement(run, rows);
      return;
    }
    if (!(await this.deps.runs.endPhase(run.id, 'implement', 'waiting'))) {
      return;
    }
    const log = this.log(run);
    log.info({ stories: rows.length }, 'every story of the Feature is built; the run waits for a person');
    await moveFeatureTags(this.deps.workItems, run, 'implement', 'waiting', log);
    const titles = new Map<number, string>(run.children.map((child: FeatureRunChild) => [child.id, child.title]));
    const merged = rows.filter((row) => row.step === 'merged').map((row) => ({ id: row.storyId, title: titles.get(row.storyId) ?? '' }));
    await this.deps.workItems
      .addComment(run.project, run.featureId, allStoriesMergedComment(await this.name(), branchOf(run), merged))
      .catch((error: unknown) => log.warn({ err: error }, 'could not say on the Feature that every story is merged'));
  }

  /** Between stories, `nextStory` said to wait: nothing new starts, and the Feature is told. */
  private async pause(run: FeatureRunRow): Promise<void> {
    if (!(await this.deps.runs.endPhase(run.id, 'implement', 'waiting'))) {
      return;
    }
    const log = this.log(run);
    log.info('factory:implement is no longer on the Feature; no further story starts');
    await moveFeatureTags(this.deps.workItems, run, 'implement', 'waiting', log);
    await this.deps.workItems.addComment(run.project, run.featureId, implementPausedComment(await this.name())).catch((error: unknown) => log.warn({ err: error }, 'could not say on the Feature that the run waits'));
  }

  /** Between stories, `nextStory` said the Plan is no longer Approved: nothing new starts, and the Feature is told, until the Plan is approved again (`FeatureRunIntake.startOnApproval`). */
  private async waitForPlan(run: FeatureRunRow, edited = false): Promise<void> {
    if (!(await this.deps.runs.endPhase(run.id, 'implement', 'waiting'))) {
      return;
    }
    const log = this.log(run);
    log.info({ planId: run.approvedPlan?.planId }, "the Feature's Plan is no longer Approved; no further story starts until it is approved again");
    await moveFeatureTags(this.deps.workItems, run, 'implement', 'waiting', log);
    const plan = { id: run.approvedPlan?.planId ?? 0, type: run.approvedPlan?.planType ?? 'Plan' };
    await this.deps.workItems.addComment(run.project, run.featureId, planWaitComment(await this.name(), plan, edited)).catch((error: unknown) => log.warn({ err: error }, 'could not say on the Feature that the run waits for its Plan'));
  }

  /** The changes under the Feature between stories (`FeatureRunWatch.between`); without a watch, the approved order alone, and the Plan standing. */
  private async between(run: FeatureRunRow, read: Parameters<FeatureRunWatch['between']>[1]): Promise<BetweenStories> {
    return this.deps.changes ? this.deps.changes.between(run, read) : { order: buildOrder(run.approvedPlan?.order ?? [], run.appendedStories), activeBugs: [], planApproved: true };
  }

  /** Whether the factory's queue is paused or a drain is in force, so that no new story starts. A hold that cannot be read holds nothing. */
  private async factoryHeld(run: FeatureRunRow): Promise<boolean> {
    try {
      const hold = (await this.deps.hold?.()) ?? { paused: false, drain: null };
      return hold.paused || hold.drain !== null;
    } catch (error) {
      this.log(run).warn({ err: error }, "could not read whether the factory's queue is paused; the run goes on");
      return false;
    }
  }

  /** Moves on the runs that held a new story back while the factory was paused or draining: each poll asks, and those still held hold again. */
  async resumeHeld(): Promise<void> {
    for (const runId of [...this.held]) {
      this.held.delete(runId);
      await this.advance(runId).catch((error: unknown) => this.deps.logger.error({ err: error, runId }, 'could not carry on implement on the Feature after the factory was paused'));
    }
  }

  /** The Feature's Plan as approved, with its text as it is now, while that is the text approved (`planEdited`); null when it was edited since, or it cannot be read. */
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
      this.log(run).warn({ err: error, planId: plan.planId }, "could not read the Feature's Plan; the story's job runs without it");
      return null;
    }
  }

  /** The States of each type, by its name in lower case; a type whose States cannot be read is judged by Agile's. */
  private async statesOf(project: string, types: string[]): Promise<(type: string) => WorkItemTypeState[]> {
    const states = new Map<string, WorkItemTypeState[]>();
    for (const type of new Set(types.map((each) => each.toLowerCase()))) {
      try {
        states.set(type, await this.deps.workItems.typeStates(project, type));
      } catch (error) {
        this.deps.logger.warn({ err: error, type }, "a child's work item type could not be read for its States; it is judged by the Agile process's");
      }
    }
    return (type) => states.get(type.toLowerCase()) ?? [];
  }

  private name(): Promise<string> {
    return factoryNameFrom(this.deps.factoryName, (error) => this.deps.logger.warn({ err: error }, "could not read the factory's name; using the default"));
  }

  private log(run: Pick<FeatureRunRow, 'id' | 'featureId'>): Logger {
    return this.deps.logger.child({ runId: run.id, workItemId: run.featureId });
  }
}
