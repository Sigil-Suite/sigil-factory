// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FeatureRunRepository } from '../db/feature-runs.js';
import type { JobRepository } from '../db/jobs.js';
import type { FeatureRunRow } from '../db/schema.js';
import type { Logger } from '../logger.js';
import { planSha256 } from '../stages/plan-items.js';
import { addedStories, bugsThatAre, bugsToTriage, buildOrder, otherRepoBugComment, otherRepoBugs, planEdited, planStands, runsOwn, storyAppendedComment } from './feature-run-changes.js';
import { runChildren, type FeatureRunChild } from './feature-runs.js';
import { TERMINAL_JOB_STATUSES } from './job-statuses.js';
import { factoryNameFrom, type FactoryName } from './notices.js';
import { RevisionConflictError, type ChildWorkItemSource, type PlanItemGateway, type WorkItemFamily, type WorkItemGateway, type WorkItemStateGateway, type WorkItemTypeState } from './ports.js';
import { TRIGGER_TAGS } from './tags.js';
import { tagsOnClaim } from './transitions.js';

export interface FeatureRunWatchDependencies {
  /** The Feature's children and their types' States, the bugs' tags, and the comments on the Feature. */
  workItems: ChildWorkItemSource & Pick<WorkItemStateGateway, 'typeStates'> & Pick<WorkItemGateway, 'getWorkItem' | 'setTags' | 'addComment'> & Pick<PlanItemGateway, 'childrenOfType'>;
  jobs: Pick<JobRepository, 'create' | 'listForWorkItem'>;
  runs: Pick<FeatureRunRepository, 'claimTriage' | 'releaseTriage' | 'appendStory' | 'withdrawPlan' | 'withFeatureBranch'>;
  /** Moves on the runs of implement that held a new story back while the factory was paused (`FeatureImplementer.resumeHeld`): asked by every poll. */
  resumeHeld?: () => Promise<void>;
  factoryName?: FactoryName;
  logger: Logger;
  now?: () => number;
}

/** What the loop of implement builds by between stories, once the changes under the Feature are dealt with. */
export interface BetweenStories {
  /** The approved Build order, then the stories added since. */
  order: number[];
  /** The bugs a person set to Active, which are built before the next story of the order. */
  activeBugs: number[];
  /** Whether the Plan the run builds by still stands as approved. */
  planApproved: boolean;
  /** Whether it no longer stands because it was edited after its approval (`planEdited`). */
  planEdited?: boolean;
}

const TERMINAL = new Set<string>(TERMINAL_JOB_STATUSES);

/**
 * The changes people make under a running Feature, as the run deals with them (FR-08). The loop of
 * implement asks `between` before each story, with the children it has just read; the factory's
 * poll, which the webhook also asks for, calls `poll`, so that a bug filed while a long story is
 * built does not wait for the story to end. Decisions are in `feature-run-changes.ts`.
 *
 * - A bug under the Feature that is still New, while the run is in implement or a later phase and
 *   not finished, is triaged once: a triage job of its own, against the Feature branch, posted and
 *   notified as any triage is. Its State is left as it is.
 * - A story added after the Plan was approved goes to the end of the order, and the Feature is told once.
 * - A Plan no longer Approved is recorded, and the loop starts no new story until it is approved again.
 */
export class FeatureRunWatch {
  private readonly now: () => number;

  constructor(private readonly deps: FeatureRunWatchDependencies) {
    this.now = deps.now ?? Date.now;
  }

  /**
   * Between stories: triages the new bugs, notes the stories added since the Plan was approved,
   * and records a Plan taken back from Approved. Says what the loop builds by.
   */
  async between(run: FeatureRunRow, read: { family: WorkItemFamily; children: FeatureRunChild[]; statesOf: (type: string) => WorkItemTypeState[]; merged: readonly number[] }): Promise<BetweenStories> {
    const plan = run.approvedPlan!;
    await this.triage(run, read.children, read.statesOf);
    let appended = [...run.appendedStories];
    for (const id of addedStories({ order: plan.order, appended, merged: read.merged, children: read.children })) {
      const after = buildOrder(plan.order, appended).at(-1) ?? null;
      appended = [...appended, id];
      if (await this.deps.runs.appendStory(run.id, id)) {
        this.log(run).info({ storyId: id }, 'a story added after the Plan was approved goes to the end of the Build order');
        const child = read.children.find((each) => each.id === id)!;
        await this.deps.workItems
          .addComment(run.project, run.featureId, storyAppendedComment(await this.name(), child, after, { id: plan.planId, type: plan.planType }))
          .catch((error: unknown) => this.log(run).warn({ err: error, storyId: id }, 'could not say on the Feature that a story was added to the end of the Build order'));
      }
    }
    const edited = await this.planEdited(run);
    const withdrawnAt = await this.planWithdrawn(run, read.family, edited);
    return {
      order: buildOrder(plan.order, appended),
      activeBugs: bugsThatAre('in-progress', runsOwn(read.children, run.repo), read.statesOf),
      planApproved: !edited && planStands(this.planOf(run, read.family), withdrawnAt, plan.withoutApproval === true),
      planEdited: edited,
    };
  }

  /**
   * Looks at every run whose Feature branch is in use and that builds by an approved Plan, in the
   * enabled projects: its new bugs are
   * triaged, and a Plan taken back from Approved is recorded, without waiting for the story being
   * built to end. Then the runs that held a new story back while the factory was paused are moved
   * on. A failure for one run is logged and does not stop the others.
   */
  async poll(projects: readonly string[]): Promise<void> {
    const enabled = new Set(projects);
    for (const run of await this.deps.runs.withFeatureBranch()) {
      // A run whose implement never started, for want of an approved Plan, builds nothing: its bugs are left alone.
      if (!enabled.has(run.project) || !run.approvedPlan) {
        continue;
      }
      try {
        const family = await this.deps.workItems.withChildren(run.project, run.featureId);
        const statesOf = await this.statesOf(run.project, family.children.map((child) => child.type));
        await this.triage(run, runChildren(family.children, statesOf), statesOf);
        await this.planWithdrawn(run, family);
      } catch (error) {
        this.log(run).warn({ err: error }, 'could not look at the children of the Feature of a run');
      }
    }
    await this.deps.resumeHeld?.();
  }

  /**
   * Queues a triage of each bug that is still New and that the run has not had triaged: once for
   * each bug, by the run's record, and not for a bug that already has a triage on record (a person
   * tagged it). The bug is claimed as a tag would claim it, and the job is an ordinary triage job,
   * whose result is posted on the bug and notified as any job's; the worker works it from the
   * Feature branch. A bug with a job going is looked at again later.
   */
  private async triage(run: FeatureRunRow, children: readonly FeatureRunChild[], statesOf: (type: string) => readonly WorkItemTypeState[]): Promise<void> {
    // A bug that names another repo is not the run's: it is told so once (noted with the triaged bugs), and left alone.
    for (const id of otherRepoBugs(children, run.repo, run.triagedBugs)) {
      if (await this.deps.runs.claimTriage(run.id, id)) {
        const child = children.find((each) => each.id === id)!;
        this.log(run).info({ bugId: id, repo: child.repo }, 'a bug under the running Feature names another repo; the run leaves it alone');
        await this.deps.workItems
          .addComment(run.project, id, otherRepoBugComment(await this.name(), { id, repo: child.repo ?? '' }, run))
          .catch((error: unknown) => this.log(run).warn({ err: error, bugId: id }, 'could not say on the bug that the run leaves it alone'));
      }
    }
    for (const id of bugsToTriage(runsOwn(children, run.repo), statesOf, run.triagedBugs)) {
      const log = this.log(run).child({ bugId: id });
      const history = await this.deps.jobs.listForWorkItem(run.project, id);
      if (history.some((job) => !TERMINAL.has(job.status))) {
        continue;
      }
      if (!(await this.deps.runs.claimTriage(run.id, id))) {
        continue;
      }
      if (history.some((job) => job.stage === 'triage')) {
        log.info('a bug under the running Feature was triaged before; it is not triaged again');
        continue;
      }
      const child = children.find((each) => each.id === id)!;
      try {
        const bug = await this.deps.workItems.getWorkItem(run.project, id);
        await this.deps.workItems.setTags(run.project, id, bug.rev, tagsOnClaim(bug.tags, 'triage'));
        const job = await this.deps.jobs.create({
          project: run.project,
          repo: run.repo,
          stage: 'triage',
          workItemId: id,
          workItemTitle: child.title,
          workItemType: child.type,
          triggeredBy: run.phaseStartedBy,
          triggerTag: TRIGGER_TAGS.triage,
          triggeredAt: this.now(),
        });
        log.info({ jobId: job.id }, 'a new bug under the running Feature is triaged');
      } catch (error) {
        await this.deps.runs.releaseTriage(run.id, id);
        if (!(error instanceof RevisionConflictError)) {
          log.warn({ err: error }, 'could not queue the triage of a new bug under the running Feature; it is tried again');
        }
      }
    }
  }

  /**
   * Whether the run's Plan was edited since it was approved, read now (`planEdited`): only between
   * stories, where the run would act on it. A Plan that cannot be read is not taken to be edited.
   */
  private async planEdited(run: FeatureRunRow): Promise<boolean> {
    const plan = run.approvedPlan;
    if (!plan || plan.withoutApproval === true) {
      return false;
    }
    try {
      const found = (await this.deps.workItems.childrenOfType(run.project, run.featureId, plan.planType)).find((item) => item.id === plan.planId);
      return found !== undefined && planEdited(plan, planSha256(found.description));
    } catch (error) {
      this.log(run).warn({ err: error, planId: plan.planId }, "could not read the Feature's Plan to see whether it was edited since its approval");
      return false;
    }
  }

  /** Records that the run's Plan is no longer Approved (or was edited since), during implement, and gives when the run found it so: null while it stands. */
  private async planWithdrawn(run: FeatureRunRow, family: WorkItemFamily, edited = false): Promise<number | null> {
    if (run.phase !== 'implement' || !run.approvedPlan || run.planWithdrawnAt !== null || (!edited && planStands(this.planOf(run, family), null, run.approvedPlan.withoutApproval === true))) {
      return run.planWithdrawnAt;
    }
    if (await this.deps.runs.withdrawPlan(run.id)) {
      this.log(run).info({ planId: run.approvedPlan.planId }, "the Feature's Plan is no longer Approved; the run starts no new story until it is approved again");
    }
    return this.now();
  }

  /** The run's Plan among the Feature's children, as just read. */
  private planOf(run: FeatureRunRow, family: WorkItemFamily): { state: string } | undefined {
    return family.children.find((child) => child.id === run.approvedPlan?.planId);
  }

  /** The States of each type; a type whose States cannot be read has none here, and is judged by Agile's. */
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
