// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ScopeValues } from '@sigil-factory/shared';
import type { FeatureRunRepository } from '../db/feature-runs.js';
import type { JobRepository } from '../db/jobs.js';
import type { FeatureRunRow, JobRow } from '../db/schema.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import { currentPlan, planGate, planTarget, planTypesUnreadableError, type BuiltFrom } from '../stages/plan-items.js';
import type { FeaturePhaseHandler, FeaturePhaseStart } from './feature-phases.js';
import { featureAutoNext, refineChangedSection, type RefineChanged } from './feature-auto.js';
import { featurePlanTypeMissingError, predecessorLinks } from './feature-plan.js';
import { refinedStories } from './feature-refine.js';
import { moveFeatureTags, type FeaturePhaseJobs } from './feature-run-jobs.js';
import type { FeatureRunChild } from './feature-runs.js';
import { TERMINAL_JOB_STATUSES } from './job-statuses.js';
import type { ChildWorkItemSource, FeatureJobEnd, FeatureRunPart, FinishedAfter, PlanItemGateway, WorkItemGateway } from './ports.js';
import { AUTO_TAG, hasTag } from './tags.js';

export interface FeaturePlannerDependencies {
  /** The Feature and its children in Azure DevOps, and the work item types of its project. */
  workItems: Pick<WorkItemGateway, 'getWorkItem' | 'setTags' | 'addComment'> & ChildWorkItemSource & Pick<PlanItemGateway, 'workItemTypes' | 'childrenOfType'>;
  jobs: Pick<JobRepository, 'create' | 'get' | 'forFeatureRun' | 'hasActiveFeatureRunJob' | 'markReportedToFeatureRun' | 'recordResultComment'>;
  runs: Pick<FeatureRunRepository, 'get' | 'find' | 'setPhaseJobs' | 'endPhase'>;
  /**
   * What refine proposed for the Feature's stories, written to them first thing when plan starts
   * (`FeatureRefiner.applyProposals`), which says on the Feature what became of them. Its failure
   * is logged, and plan goes on with the stories as they are.
   */
  proposals: {
    applyProposals(run: FeatureRunRow, children: readonly FeatureRunChild[]): Promise<unknown>;
    /** What the run's refine changed of the stories, for the Plan of a Feature tagged `factory:auto` (`FeatureRefiner.whatChanged`). Left out, the Plan gets no such section. */
    whatChanged?(run: FeatureRunRow): Promise<RefineChanged | null>;
  };
  /**
   * The settings in force for the run's repo: the plan type the project's plans are written into,
   * whether they fall back to a Task, and whether a Plan waits for approval on a Feature tagged
   * `factory:auto` (`planApproval`).
   */
  planSettings(scope: { project: string; repo: string }): Promise<PlanSettings> | PlanSettings;
  /** Told that the Feature's plan has ended, with its job, as the worker tells of any finished job: its owner is notified. Its failure is logged. */
  notify?: (job: JobRow | undefined, after: FinishedAfter) => void | Promise<void>;
  logger: Logger;
  now?: () => number;
}

type PlanSettings = Pick<ScopeValues, 'planWorkItemType' | 'planFallbackToTask' | 'planApproval'>;

const TERMINAL = new Set<string>(TERMINAL_JOB_STATUSES);

/**
 * Plan on a Feature (`factory:plan`): one plan job for the Feature, which writes the Feature's
 * design, its risks and the order to build its stories in, into a Plan work item under the
 * Feature, as a story's plan is written where plans are work items. The stage runner runs it
 * with the prompt for a Feature (`plan-feature.md`), checks its Build order
 * (`feature-plan.ts`) before anything is written, and writes the Plan; this class does what is
 * around that.
 *
 * - `start` is the phase's handler (`feature-phases.ts`). It refuses a project whose plans do
 *   not go into a Plan work item, since implement builds from the Plan's Build order. Then it
 *   writes what refine proposed to the stories, and queues the job, marked with the run.
 * - `partOf` gives the job the Feature's open stories, with their text as it is now (after the
 *   proposals were written) and the Predecessor links between them; on a Feature tagged
 *   `factory:auto`, what refine changed, which the Plan gets as a section of its own.
 * - `jobEnded` is told by the worker how the job ended: its comment goes on the Feature at once,
 *   and the phase ends (`settle`): the Feature waits for its Plan to be approved, or stopped
 *   when the job failed, and its owner is notified. Moving the Plan to Approved starts
 *   implement (`PlanApprovals`, `FeatureRunIntake.startOnApproval`). On a Feature tagged
 *   `factory:auto` with plan approval off, `factory:implement` is put on the Feature instead,
 *   and implement builds from the Plan as written (`featureTagsAfter`, `takesWrittenPlan`).
 * - `standsBehind` answers the stuck-tag repair while the job is going.
 */
export class FeaturePlanner implements FeaturePhaseJobs {
  private readonly now: () => number;

  constructor(private readonly deps: FeaturePlannerDependencies) {
    this.now = deps.now ?? Date.now;
  }

  /** The phase's handler, to plug in (`featurePhaseHandlers`). */
  readonly handler: FeaturePhaseHandler = (start) => this.start(start);

  /**
   * Starts the Feature's plan. A project whose process has no Plan type, or whose types cannot
   * be read, is refused with an error, which intake says on the Feature as it stops the run:
   * nothing is written and no job is queued.
   */
  async start(start: FeaturePhaseStart): Promise<void> {
    const { run } = start;
    const log = this.deps.logger.child({ runId: run.id, workItemId: run.featureId });
    const settings = await this.deps.planSettings({ project: run.project, repo: run.repo });
    let types: string[];
    try {
      types = await this.deps.workItems.workItemTypes(run.project);
    } catch (error) {
      throw new Error(planTypesUnreadableError(run.project, messageOf(error)), { cause: error });
    }
    // A Feature's Plan is a work item, whatever the fallback says: its Build order is read from there.
    const target = planTarget(types, settings.planWorkItemType, false);
    if (target.kind !== 'type') {
      log.warn({ type: target.missing }, "the project's process has no plan work item type; plan on a Feature is refused");
      throw new Error(featurePlanTypeMissingError(run.project, target.missing));
    }
    await this.deps.proposals.applyProposals(run, start.children).catch((error: unknown) => log.error({ err: error }, "could not write the proposals of the Feature's refine to its stories"));
    const job = await this.deps.jobs.create({
      project: run.project,
      repo: run.repo,
      stage: 'plan',
      workItemId: run.featureId,
      workItemTitle: start.feature.title,
      workItemType: start.feature.type,
      triggeredBy: start.startedBy,
      triggerTag: start.triggerTag,
      triggeredAt: this.now(),
      featureRunId: run.id,
    });
    await this.deps.runs.setPhaseJobs(run.id, [{ workItemId: run.featureId, jobId: job.id }]);
    log.info({ jobId: job.id }, "the Feature's plan is queued");
    // A job that ended before it was recorded on the run found nothing to end the phase by.
    await this.settle(run.id);
  }

  /**
   * What the plan job is given beyond the Feature: its stories still to be built, by ID, each
   * with its Description and Acceptance Criteria as they are now and the stories it has a
   * Predecessor link to. Null for a job whose run is not on record, or a story's job.
   */
  async partOf(job: Pick<JobRow, 'featureRunId' | 'workItemId'>): Promise<FeatureRunPart | null> {
    const run = job.featureRunId === null ? undefined : await this.deps.runs.get(job.featureRunId);
    if (!run || job.workItemId !== run.featureId) {
      return null;
    }
    const family = await this.deps.workItems.withChildren(run.project, run.featureId);
    const read = new Map(family.children.map((child) => [child.id, child]));
    const stories = refinedStories(run.children).filter((story) => read.has(story.id));
    const links = predecessorLinks(family.children, stories.map((story) => story.id));
    const changed = await this.refineChanged(run);
    return {
      role: 'plan',
      featureId: run.featureId,
      ...(changed ? { refineChanged: changed } : {}),
      stories: stories.map((story) => {
        const now = read.get(story.id)!;
        return {
          id: story.id,
          type: story.type,
          state: now.state,
          title: now.title,
          description: now.description,
          acceptanceCriteria: now.acceptanceCriteria ?? '',
          predecessors: links.filter((link) => link.after === story.id).map((link) => link.before),
        };
      }),
    };
  }

  /** The section on what refine changed, for a Feature tagged `factory:auto` whose run refined it; null otherwise. */
  private async refineChanged(run: FeatureRunRow): Promise<string | null> {
    if (!this.deps.proposals.whatChanged || !hasTag((await this.deps.workItems.getWorkItem(run.project, run.featureId)).tags, AUTO_TAG)) {
      return null;
    }
    const changed = await this.deps.proposals.whatChanged(run);
    return changed ? refineChangedSection(changed) : null;
  }

  /** Nothing here throws: the job's own record is already stored, and what could not be said is logged. */
  async jobEnded(job: JobRow, end: FeatureJobEnd): Promise<void> {
    const log = this.deps.logger.child({ jobId: job.id, runId: job.featureRunId, workItemId: job.workItemId });
    try {
      const run = job.featureRunId === null ? undefined : await this.deps.runs.get(job.featureRunId);
      if (!run) {
        log.error('a job of a Feature run ended, and the run is not on record; nothing is said on its work item');
        return;
      }
      if (end.comment !== null) {
        try {
          await this.deps.workItems.addComment(job.project, job.workItemId, end.comment);
          await this.deps.jobs.recordResultComment(job.id, end.comment).catch((error: unknown) => log.warn({ err: error }, 'could not store the posted comment with the job'));
        } catch (error) {
          log.error({ err: error }, "could not post the comment of the Feature's plan");
        }
      }
      await this.deps.jobs.markReportedToFeatureRun(job.id);
      await this.settle(run.id, false, end.status === 'succeeded' ? (end.plan ?? null) : null);
    } catch (error) {
      log.error({ err: error }, "could not deal with the end of a Feature run's job");
    }
  }

  /**
   * Ends the run's plan once its job is over and nothing ended it before: true when this call
   * did. The job is over once the run has dealt with its end, or, with `abandoned`, once it has
   * ended at all. The run moves on first, in one statement (`endPhase`), so that the phase ends
   * once: to waiting for the Plan's approval when the job succeeded, to stopped otherwise. Then
   * the Feature gets its tags and the owner the notice.
   */
  async settle(runId: string, abandoned = false, plan: FinishedAfter['plan'] = null): Promise<boolean> {
    const run = await this.deps.runs.get(runId);
    if (!run || run.state !== 'running' || run.phase !== 'plan' || run.phaseJobs.length === 0) {
      return false;
    }
    const ids = new Set(run.phaseJobs.map((each) => each.jobId));
    const jobs = (await this.deps.jobs.forFeatureRun(run.id)).filter((job) => ids.has(job.id));
    if (jobs.some((job) => !TERMINAL.has(job.status) || (job.featureRunReportedAt === null && !abandoned))) {
      return false;
    }
    const own = jobs.find((job) => job.workItemId === run.featureId);
    const state = own?.status === 'succeeded' ? 'waiting' : 'stopped';
    // Read before the phase ends: whether a Plan waits for approval on a Feature tagged factory:auto.
    const { planApproval } = await this.deps.planSettings({ project: run.project, repo: run.repo });
    if (!(await this.deps.runs.endPhase(run.id, 'plan', state))) {
      return false;
    }
    const log = this.deps.logger.child({ runId: run.id, workItemId: run.featureId });
    log.info({ state, planApproval }, "the Feature's plan ended");
    // With factory:auto and plan approval off, factory:implement goes on the Feature in place of factory:awaiting-review.
    const before = await moveFeatureTags(this.deps.workItems, run, 'plan', state, log, { planApproval });
    const chained = state === 'waiting' && before !== null && featureAutoNext('plan', { auto: hasTag(before, AUTO_TAG), planApproval }) !== null;
    if (own && this.deps.notify) {
      await Promise.resolve(this.deps.jobs.get(own.id))
        .then((finished) => this.deps.notify!(finished, { awaitingPerson: state === 'waiting' && !chained, plan, chained }))
        .catch((error: unknown) => log.warn({ err: error }, "the notice of the Feature's plan failed"));
    }
    return true;
  }

  /**
   * The Feature's Plan as it is written now, approved or not, for implement to build from where
   * nobody need approve it (`takesWrittenPlan`): its newest Plan under the Feature that is not
   * Superseded. Null when the Feature has none, or the project's plans do not go into a Plan.
   */
  async asWritten(run: Pick<FeatureRunRow, 'project' | 'repo' | 'featureId'>): Promise<BuiltFrom | null> {
    const settings = await this.deps.planSettings({ project: run.project, repo: run.repo });
    const target = planTarget(await this.deps.workItems.workItemTypes(run.project), settings.planWorkItemType, false);
    if (target.kind !== 'type') {
      return null;
    }
    const plan = currentPlan(await this.deps.workItems.childrenOfType(run.project, run.featureId, target.type), target);
    const gate = planGate({ target, plan, changes: [], required: false, approverAllowed: false, started: { by: '', at: '' } });
    return gate.go ? gate.built : null;
  }

  /**
   * Whether the run stands behind the Feature's running tag while it plans: true while its job is
   * queued or running. A job that ended without the phase ending, as after a crash between the
   * two, ends it here; a plan that queued no job is stopped, and the tag is the repair's to clear.
   */
  async standsBehind(project: string, workItemId: number): Promise<boolean> {
    const run = await this.deps.runs.find(project, workItemId);
    if (!run || run.state !== 'running' || run.phase !== 'plan') {
      return false;
    }
    if (await this.deps.jobs.hasActiveFeatureRunJob(run.id)) {
      return true;
    }
    if (run.phaseJobs.length === 0) {
      await this.deps.runs.endPhase(run.id, 'plan', 'stopped');
      return false;
    }
    await this.settle(run.id, true);
    return true;
  }
}
