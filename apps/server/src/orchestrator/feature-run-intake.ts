// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FeatureRunStart } from '../db/feature-runs.js';
import type { FeatureRunRow } from '../db/schema.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import type { BuiltFrom } from '../stages/plan-items.js';
import type { FeaturePhaseHandlers } from './feature-phases.js';
import { predecessorLinks, readBuildOrder, type ApprovedFeaturePlan } from './feature-plan.js';
import { takesWrittenPlan, writtenPlanUnreadableComment } from './feature-auto.js';
import { refinedStories } from './feature-refine.js';
import { runsOwn } from './feature-run-changes.js';
import {
  decideStart,
  featureTags,
  namedRepos,
  ownerAssignments,
  ownerNotSetComment,
  phaseNotAvailableComment,
  repoKey,
  repoRefusalComment,
  runChildren,
  runOwner,
  runRepo,
  tagsOnPhaseNotAvailable,
  type FeatureRefusal,
  type FeaturePhase,
  type FeatureRunChild,
  type FeatureRunState,
  type FeatureTrigger,
} from './feature-runs.js';
import { factoryAutoRefusal, notAllowedComment, stageFailedComment } from './notices.js';
import { RevisionConflictError, type ChildWorkItemSource, type TagAdder, type WorkItemFamily, type WorkItemGateway, type WorkItemPerson, type WorkItemSnapshot, type WorkItemStateGateway, type WorkItemTypeState } from './ports.js';
import { AUTO_TAG, hasTag, TRIGGER_TAGS } from './tags.js';
import { tagsOnClaim } from './transitions.js';
import type { TriggerPermission } from './trigger-permission.js';
import { markStarted } from './work-item-states.js';

/** The record of the Feature runs, as intake reads and writes it (`db/feature-runs.ts`). */
export interface FeatureRunStore {
  find(project: string, featureId: number): Promise<FeatureRunRow | undefined>;
  get(id: string): Promise<FeatureRunRow | undefined>;
  start(start: FeatureRunStart): Promise<FeatureRunRow>;
  setState(id: string, state: FeatureRunState): Promise<void>;
  approvePlan(id: string, plan: ApprovedFeaturePlan): Promise<boolean>;
}

/** What a Feature run needs beside what intake has for any work item. */
export interface FeatureRunDependencies {
  runs: FeatureRunStore;
  /** A Feature's children, and the State and owner the factory sets. */
  workItems: ChildWorkItemSource & WorkItemStateGateway;
  /** The phases that are built (`feature-phases.ts`). Left out, none is. */
  handlers?: FeaturePhaseHandlers;
  /**
   * Whether a job the run's phases queued is still queued or running. While one is, a phase
   * tag on the Feature waits, as a tag waits on a story whose job is running: the Feature's own
   * job may have ended long before its stories' have. Left out, no run is busy.
   */
  busy?: (run: FeatureRunRow) => boolean | Promise<boolean>;
  /** Tells the Feature's owner that its run stopped because a phase could not start, and why. Its failure is logged. */
  notifyStopped?: (stopped: { project: string; featureId: number; phase: FeaturePhase; reason: string }) => Promise<void>;
  /** Whether a Plan waits for approval for the repo, on a Feature tagged `factory:auto` too (the setting plan-approval-override). Left out, it does. */
  planApproval?: (scope: { project: string; repo: string }) => boolean | Promise<boolean>;
  /**
   * The Feature's Plan as it is written now, for `factory:implement` to build from without anyone
   * approving it (`takesWrittenPlan`); null when the Feature has none. Left out, implement builds
   * only from an approved Plan.
   */
  writtenPlan?: (run: FeatureRunRow) => Promise<BuiltFrom | null>;
}

/** What intake does for any work item, which a phase tag on a Feature is held to as well. */
export interface IntakeTools {
  /** Whether whoever added the tag may start jobs for the repo, or for the project when there is none. */
  permission(adder: TagAdder | null, scope: { project: string; repo: string | null }): Promise<TriggerPermission>;
  /** Takes the trigger off and says why on the work item. False when the work item changed meanwhile, and nothing was done. */
  refuse(workItem: WorkItemSnapshot, reason: FeatureRefusal, comment: (name: string) => string | Promise<string>): Promise<boolean>;
  /** Gives a claimed work item its tags back. */
  release(before: WorkItemSnapshot, claimed: WorkItemSnapshot): Promise<boolean>;
  /** What the deployment calls the factory. */
  factoryName(workItemId: number): Promise<string>;
  /** The sentence that says which repos are switched on for the project. */
  enabledReposSentence(project: string): Promise<string>;
  resolveRepo(project: string, repo: string): string | null | Promise<string | null>;
  allowsFactoryAuto(scope: { project: string; repo: string }): boolean | Promise<boolean>;
}

/** What became of a phase tag on a Feature. */
export type FeatureRunDecision =
  /** The tag was accepted and the run is on record. `started` is false while the phase is not built: the tag was answered with a comment. */
  | { action: 'feature-run'; run: FeatureRunRow; started: boolean }
  /** Nothing was done: the Feature changed meanwhile (`conflict`), or a phase of its run still has a job going (`active-job`). The next poll looks again. */
  | { action: 'ignored'; reason: 'conflict' | 'active-job' }
  /** Refused: the Feature was told why, or, for the approval of a Plan, `comment` says why for the caller to say once for each approval. */
  | { action: 'refused'; reason: FeatureRefusal; comment?: string };

/** What became of a Feature's Plan moved to Approved. */
export type FeatureApprovalDecision =
  | FeatureRunDecision
  /** The run does not wait for its Plan's approval: it is in another phase, or the Feature has no run. */
  | { action: 'ignored'; reason: 'not-waiting' }
  /** The Plan's Build order cannot be read (`readBuildOrder`): implement did not start, and the run still waits. */
  | { action: 'unreadable'; problems: string[] };

/**
 * Turns a phase tag on a Feature into a Feature run, or says on the Feature why it won't. A
 * tag on a Feature whose run still has a job going waits (`busy`). Otherwise it reads the
 * Feature's children, asks `feature-runs.ts` what to make of them, and acts on the answer:
 *
 * 1. A tag from someone not allowed, children that do not name one repo that is switched on,
 *    or `factory:auto` where the repo does not allow it: the tag is taken off and the Feature
 *    told why, as a story is.
 * 2. Otherwise the Feature is claimed at the revision it was read at (the tag goes; for a
 *    phase that is built, its running tag comes), which is what keeps two polls from both
 *    starting it. Then the run is recorded: created, or continued.
 * 3. The Feature is marked as started (New to Active) and the run's owner is given the Feature
 *    and its children. Neither can fail the start: a refusal is said in a comment.
 * 4. The phase's handler is called, or, while the phase is not built, the Feature is told so.
 *
 * A Feature's Plan moved to Approved starts implement as if its approver had added
 * `factory:implement` (`startOnApproval`), once its Build order is read and kept with the run.
 */
export class FeatureRunIntake {
  private readonly handlers: FeaturePhaseHandlers;
  /** What marks the Feature as started: its type's States and the move, and the Feature's comments for a refusal. */
  private readonly mover: Parameters<typeof markStarted>[0];

  constructor(
    private readonly gateway: WorkItemGateway,
    private readonly dependencies: FeatureRunDependencies,
    private readonly tools: IntakeTools,
    private readonly logger: Logger,
  ) {
    this.handlers = dependencies.handlers ?? {};
    const { workItems } = dependencies;
    this.mover = { typeStates: workItems.typeStates.bind(workItems), setWorkItemState: workItems.setWorkItemState.bind(workItems), addComment: gateway.addComment.bind(gateway) };
  }

  async consider(feature: WorkItemSnapshot, trigger: FeatureTrigger): Promise<FeatureRunDecision> {
    const { project, id } = feature;
    const { runs } = this.dependencies;
    const existing = await runs.find(project, id);
    if (existing && (await this.dependencies.busy?.(existing))) {
      // A phase of the run is still at work, in a job of one of the Feature's stories: the tag waits for it.
      return { action: 'ignored', reason: 'active-job' };
    }
    const adder = await this.gateway.whoAddedTag(project, id, trigger.tag);
    const read = await this.read(project, id);
    return this.begin(feature, trigger, adder, existing, read, undefined, undefined, await this.writtenPlanStep(feature, trigger, existing, read));
  }

  /**
   * With factory:auto and plan approval off, implement builds from the Plan as written, once the
   * start passes every check a tag is held to: the step that keeps that Plan with the run
   * (`takeWrittenPlan`), for `begin` to run after the checks. Undefined when implement builds
   * only from an approved Plan. A tag and a start on a person's word (`startOnWord`) both take it.
   */
  private async writtenPlanStep(feature: WorkItemSnapshot, trigger: FeatureTrigger, existing: FeatureRunRow | undefined, read: { family: WorkItemFamily; children: FeatureRunChild[] }): Promise<(() => Promise<FeatureRunDecision | null>) | undefined> {
    if (!existing || trigger.phase !== 'implement' || !this.dependencies.writtenPlan || !takesWrittenPlan({ ...trigger, run: existing, planApproval: await this.planApproval(existing) })) {
      return undefined;
    }
    const written = await this.dependencies.writtenPlan(existing);
    return written ? () => this.takeWrittenPlan(feature, trigger, existing, read, written) : undefined;
  }

  /** Whether a Plan waits for approval in the run's repo. */
  private async planApproval(run: FeatureRunRow): Promise<boolean> {
    return this.dependencies.planApproval ? this.dependencies.planApproval({ project: run.project, repo: run.repo }) : true;
  }

  /**
   * Keeps the Feature's Plan as written with the run, approved by nobody, for implement to build
   * by (`ApprovedFeaturePlan.withoutApproval`): null once it is kept. A Build order that cannot be
   * read takes the tag off with a comment that says what is wrong, and implement does not start.
   */
  private async takeWrittenPlan(feature: WorkItemSnapshot, trigger: FeatureTrigger, run: FeatureRunRow, read: { family: WorkItemFamily; children: FeatureRunChild[] }, written: BuiltFrom): Promise<FeatureRunDecision | null> {
    const stories = refinedStories(read.children);
    const reading = readBuildOrder(written.text, { stories, links: predecessorLinks(read.family.children, stories.map((story) => story.id)) });
    if (!reading.ok) {
      this.logger.warn({ runId: run.id, workItemId: feature.id, planId: written.id, problems: reading.problems }, "the Feature's Plan as written cannot be read; implement did not start");
      const refused = await this.tools.refuse(feature, 'plan-unreadable', (name) => writtenPlanUnreadableComment(name, written, reading.problems, trigger.tag));
      return refused ? { action: 'refused', reason: 'plan-unreadable' } : { action: 'ignored', reason: 'conflict' };
    }
    const kept = await this.dependencies.runs.approvePlan(run.id, {
      planId: written.id,
      planType: written.type,
      approvedRev: written.rev,
      sha256: written.sha256,
      approvedBy: '',
      approvedAt: new Date().toISOString(),
      order: reading.order,
      stuck: reading.stuck,
      withoutApproval: true,
    });
    if (!kept) {
      return { action: 'ignored', reason: 'conflict' };
    }
    this.logger.info({ runId: run.id, workItemId: feature.id, planId: written.id, rev: written.rev, stories: reading.order.length }, "the Feature's Plan is taken as written, with plan approval off and factory:auto on the Feature");
    return null;
  }

  /** Whether the Feature's run waits for its Plan to be approved: it is in plan, and the plan has ended for a person; or implement waits for its Plan to be approved again. */
  async waitsForPlan(project: string, id: number): Promise<boolean> {
    const run = await this.dependencies.runs.find(project, id);
    return run !== undefined && waitsForApproval(run);
  }

  /** The repo of the Feature's run, which its Plan's approver must be allowed to start jobs for; null for a Feature with no run. */
  async runRepo(project: string, id: number): Promise<string | null> {
    return (await this.dependencies.runs.find(project, id))?.repo ?? null;
  }

  /**
   * Starts implement on a Feature whose Plan was moved to Approved while its run waited for that,
   * as if the approver had added `factory:implement`. The caller has checked the approval
   * (`planGate`); `built` is the Plan as approved. Its Build order is read against the Feature's
   * open stories and their Predecessor links as they are now (`readBuildOrder`): a Plan that
   * cannot be read starts nothing, and the run keeps waiting. Otherwise the approved Plan is kept
   * with the run, for implement to build by, and implement is asked for under the approver's
   * name, held to every rule a tag is (`begin`). `startedBy` is who the run records as asking,
   * for an approval from Slack. A run in implement that waits because its Plan was taken back from
   * Approved is carried on the same way, with the new order: its record of the stories it started
   * and merged is kept, so nothing merged is built again.
   */
  async startOnApproval(feature: WorkItemSnapshot, approver: TagAdder, built: BuiltFrom, startedBy?: string): Promise<FeatureApprovalDecision> {
    const { project, id } = feature;
    const run = await this.dependencies.runs.find(project, id);
    if (!run || !waitsForApproval(run)) {
      return { action: 'ignored', reason: 'not-waiting' };
    }
    const read = await this.read(project, id);
    const stories = refinedStories(read.children);
    // Approved again during implement: the stories built since may stay in the order. Implement carries on from its record, with what is merged left merged.
    const done = run.phase === 'implement' ? read.children.filter((child) => child.kind === 'story' && child.resolved === true).map((child) => child.id) : [];
    const reading = readBuildOrder(built.text, { stories, links: predecessorLinks(read.family.children, stories.map((story) => story.id)), built: done });
    if (!reading.ok) {
      this.logger.warn({ runId: run.id, workItemId: id, planId: built.id, problems: reading.problems }, "the Feature's Plan was approved, and its Build order cannot be read; implement did not start");
      return { action: 'unreadable', problems: reading.problems };
    }
    const approval = built.approval ?? { rev: built.rev, by: startedBy ?? approver.name, at: '' };
    // Every check a tag is held to comes first; the approval is kept only once they pass, and a refusal is handed back unsaid, for the caller to say once for each approval.
    const keep = async (): Promise<FeatureRunDecision | null> => {
      const kept = await this.dependencies.runs.approvePlan(run.id, {
        planId: built.id,
        planType: built.type,
        approvedRev: approval.rev,
        sha256: built.sha256,
        approvedBy: approval.by,
        approvedAt: approval.at,
        order: reading.order,
        stuck: reading.stuck,
      });
      if (!kept) {
        lost = true;
        return { action: 'ignored', reason: 'conflict' };
      }
      this.logger.info({ runId: run.id, workItemId: id, planId: built.id, approvedRev: approval.rev, stories: reading.order.length }, "the Feature's Plan is approved and kept with the run");
      return null;
    };
    let said: string | undefined;
    let lost = false;
    const unsaid: IntakeTools['refuse'] = async (_feature, _reason, comment) => {
      said = await comment(await this.tools.factoryName(id));
      return true;
    };
    const decision = await this.begin(feature, { phase: 'implement', tag: TRIGGER_TAGS.implement, auto: hasTag(feature.tags, AUTO_TAG) }, approver, run, read, startedBy, undefined, keep, unsaid);
    if (decision.action === 'refused' && said !== undefined) {
      this.logger.warn({ runId: run.id, workItemId: id, planId: built.id, reason: decision.reason }, "the Feature's Plan was approved, and implement may not start from it; the approval is not kept");
      return { ...decision, comment: said };
    }
    // The run stopped waiting meanwhile (another approval was kept first).
    return lost ? { action: 'ignored', reason: 'not-waiting' } : decision;
  }

  /** The Feature and its children as just read: the family, and the children as a run takes them. */
  private async read(project: string, id: number): Promise<{ family: WorkItemFamily; children: FeatureRunChild[] }> {
    const family = await this.dependencies.workItems.withChildren(project, id);
    const states = await this.statesOf(project, family.children.map((child) => child.type));
    return { family, children: runChildren(family.children, (type) => states.get(type.toLowerCase()) ?? []) };
  }

  /**
   * A phase asked for by `adder`, with the tag or the approval of a Plan: held to who may start
   * jobs and the one-repo rule, then claimed, recorded and handed to the phase's handler.
   * `startedBy`, when given, is who the run records as asking, in place of the adder's name.
   * With `allows`, the start is on a person's word (`startOnWord`): there is no tag's adder, and
   * `allows` says whether they may start jobs for the repo; a refusal of them is not commented on.
   * `prepare`, when given, runs once every check has passed and before the Feature is claimed: a
   * decision from it ends the start there. `refuse`, when given, is used in place of the tools' to
   * refuse (the approval of a Plan hands its refusal back unsaid).
   */
  private async begin(
    feature: WorkItemSnapshot,
    trigger: FeatureTrigger,
    adder: TagAdder | null,
    existing: FeatureRunRow | undefined,
    { family, children }: { family: WorkItemFamily; children: FeatureRunChild[] },
    startedBy?: string,
    allows?: (repo: string) => boolean | Promise<boolean>,
    prepare?: () => Promise<FeatureRunDecision | null>,
    refuse: IntakeTools['refuse'] = (...args) => this.tools.refuse(...args),
  ): Promise<FeatureRunDecision> {
    const { project, id } = feature;
    const { runs } = this.dependencies;
    const resolved = new Map<string, string | null>();
    // A run on record keeps its repo: a bug filed under it since that names another repo is not the run's, and does not count against the one-repo rule.
    const ruled = existing ? runsOwn(children, existing.repo) : children;
    for (const named of namedRepos(ruled)) {
      resolved.set(repoKey(named), await this.tools.resolveRepo(project, named));
    }
    const repo = runRepo(ruled, resolved);
    // Who may start jobs can be set for a repo, so the run's repo is worked out before asking.
    const permission: TriggerPermission = allows
      ? repo.kind !== 'one' || (await allows(repo.repo))
        ? { allowed: true, why: 'on-the-list', startedBy: startedBy ?? '' }
        : { allowed: false, why: 'not-on-the-list' }
      : await this.tools.permission(adder, { project, repo: repo.kind === 'one' ? repo.repo : null });
    if (allows && !permission.allowed) {
      return { action: 'refused', reason: 'not-allowed' };
    }
    const autoAllowed = !(permission.allowed && trigger.auto && repo.kind === 'one') || (await this.tools.allowsFactoryAuto({ project, repo: repo.repo }));
    const decision = decideStart({ permission, repo, auto: trigger.auto, autoAllowed });
    if (!decision.start) {
      const refused = await refuse(feature, decision.reason, async (name) => {
        if (decision.reason === 'not-allowed') {
          return notAllowedComment(name, trigger.phase, adder);
        }
        if (repo.kind === 'one') {
          return factoryAutoRefusal(name, trigger.phase, trigger.tag, repo.repo);
        }
        return repoRefusalComment({ name, phase: trigger.phase, tag: trigger.tag, repo, children, resolved, reposSentence: await this.tools.enabledReposSentence(project) });
      });
      return refused ? { action: 'refused', reason: decision.reason } : { action: 'ignored', reason: 'conflict' };
    }
    const prepared = prepare ? await prepare() : null;
    if (prepared !== null) {
      return prepared;
    }

    const asker = startedBy ?? decision.startedBy;
    const handler = this.handlers[trigger.phase];
    let claimed: WorkItemSnapshot;
    try {
      claimed = await this.gateway.setTags(project, id, feature.rev, handler ? tagsOnClaim(feature.tags, trigger.phase) : tagsOnPhaseNotAvailable(feature.tags, trigger.tag));
    } catch (error) {
      if (error instanceof RevisionConflictError) {
        // Someone edited the Feature between the read and the claim; the next poll retries.
        return { action: 'ignored', reason: 'conflict' };
      }
      throw error;
    }
    let run: FeatureRunRow;
    try {
      // A phase that is not built leaves the run waiting for a person: nothing runs.
      run = await runs.start({ project, featureId: id, featureTitle: feature.title, repo: decision.repo, phase: trigger.phase, state: handler ? 'running' : 'waiting', startedBy: asker, children });
    } catch (error) {
      this.logger.error({ err: error, workItemId: id, phase: trigger.phase }, 'the Feature run could not be recorded after the Feature was claimed; giving the Feature its tags back');
      await this.tools.release(feature, claimed);
      throw error;
    }
    this.logger.info({ runId: run.id, workItemId: id, phase: trigger.phase, repo: run.repo, startedBy: asker, allowedBy: decision.allowedBy, continued: existing !== undefined }, 'feature run recorded');

    const name = await this.tools.factoryName(id);
    await markStarted(this.mover, { project, id, type: family.parent.type, state: family.parent.state }, name, this.logger);
    const owner = runOwner(family.parent, adder);
    await this.assign(project, id, owner, ownerAssignments({ feature: family.parent, children, owner, known: existing ? existing.children.map((child) => child.id) : null }), name);

    if (!handler) {
      await this.gateway.addComment(project, id, phaseNotAvailableComment(name, trigger.phase, trigger.tag, run.repo));
      return { action: 'feature-run', run, started: false };
    }
    try {
      await handler({ run, feature: claimed, phase: trigger.phase, children, startedBy: asker, triggerTag: trigger.tag, auto: trigger.auto });
    } catch (error) {
      await this.stop(run, trigger, name, error);
      throw error;
    }
    return { action: 'feature-run', run, started: true };
  }

  /**
   * Starts a phase of a Feature's run on a person's word, from the dashboard or a button in Slack,
   * as if they had added the phase's tag: Start Plan after refine, or Retry on a job of a run that
   * stopped, which resumes it in its phase. `allows` says whether `startedBy` may start jobs for the
   * run's repo, once it is worked out; the caller has checked who they are. Everything else a tag
   * is held to applies, and the run waits while a job of it is still going (`busy`).
   */
  async startOnWord(feature: WorkItemSnapshot, trigger: FeatureTrigger, startedBy: string, allows: (repo: string) => boolean | Promise<boolean>): Promise<FeatureRunDecision> {
    const existing = await this.dependencies.runs.find(feature.project, feature.id);
    if (existing && (await this.dependencies.busy?.(existing))) {
      return { action: 'ignored', reason: 'active-job' };
    }
    const read = await this.read(feature.project, feature.id);
    // As for the tag: with factory:auto and plan approval off, implement takes the Plan as written.
    return this.begin(feature, trigger, null, existing, read, startedBy, allows, await this.writtenPlanStep(feature, trigger, existing, read));
  }

  /** The run a job was queued for, by its ID. */
  async runOf(runId: string): Promise<FeatureRunRow | undefined> {
    return this.dependencies.runs.get(runId);
  }

  /** The States of each type, by the type's name in lower case. A type whose States cannot be read has none here, and is judged by Agile's. */
  private async statesOf(project: string, types: string[]): Promise<Map<string, WorkItemTypeState[]>> {
    const states = new Map<string, WorkItemTypeState[]>();
    for (const type of new Set(types.map((each) => each.toLowerCase()))) {
      try {
        states.set(type, await this.dependencies.workItems.typeStates(project, type));
      } catch (error) {
        this.logger.warn({ err: error, type }, "a child's work item type could not be read for its States; it is judged by the Agile process's");
      }
    }
    return states;
  }

  /** Gives the work items to the run's owner, one by one. One that cannot be assigned is logged, and all of them are said in one comment on the Feature. */
  private async assign(project: string, featureId: number, owner: WorkItemPerson | null, ids: number[], name: string): Promise<void> {
    if (owner === null) {
      return;
    }
    const failures: { id: number; error: string }[] = [];
    for (const id of ids) {
      try {
        await this.dependencies.workItems.setAssignedTo(project, id, owner);
      } catch (error) {
        this.logger.warn({ err: error, workItemId: id, featureId }, "the work item could not be assigned to the Feature run's owner; the run goes on without it");
        failures.push({ id, error: messageOf(error) });
      }
    }
    if (failures.length > 0) {
      await this.gateway.addComment(project, featureId, ownerNotSetComment(name, owner, failures)).catch((error: unknown) => this.logger.warn({ err: error, workItemId: featureId }, 'could not post the comment saying the owner was not set'));
    }
  }

  /** A phase whose handler failed: the run is stopped, and the Feature tagged and told as a story whose stage failed is. Nothing here throws. */
  private async stop(run: FeatureRunRow, trigger: FeatureTrigger, name: string, cause: unknown): Promise<void> {
    const { project, featureId: id } = run;
    this.logger.error({ err: cause, runId: run.id, workItemId: id, phase: trigger.phase }, 'the phase of the Feature run could not be started; the run is stopped');
    try {
      await this.dependencies.runs.setState(run.id, 'stopped');
      // Read again: setting the State and the owner made new revisions since the claim.
      const current = await this.gateway.getWorkItem(project, id);
      await this.gateway.setTags(project, id, current.rev, featureTags(current.tags, trigger.phase, 'stopped'));
      await this.gateway.addComment(project, id, stageFailedComment(name, trigger.phase, messageOf(cause), trigger.tag));
    } catch (error) {
      this.logger.error({ err: error, runId: run.id, workItemId: id }, 'could not mark the Feature run as stopped; the stuck-tag repair clears the running tag');
    }
    await this.dependencies
      .notifyStopped?.({ project, featureId: id, phase: trigger.phase, reason: `${trigger.phase} could not be started: ${messageOf(cause).split('\n')[0]}` })
      .catch((error: unknown) => this.logger.warn({ err: error, workItemId: id }, 'could not notify the owner of the Feature that its run stopped'));
  }
}

/** Whether a run waits for its Feature's Plan to be approved: in plan once the plan has ended for a person, or in implement once it found the Plan taken back from Approved. */
function waitsForApproval(run: Pick<FeatureRunRow, 'phase' | 'state' | 'planWithdrawnAt'>): boolean {
  return run.state === 'waiting' && (run.phase === 'plan' || (run.phase === 'implement' && run.planWithdrawnAt !== null));
}
