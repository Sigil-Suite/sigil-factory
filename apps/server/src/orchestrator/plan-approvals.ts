// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ScopeValues } from '@sigil-factory/shared';
import type { JobRow } from '../db/schema.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import { approvingChange, AWAITING_TAG, currentPlan, PLAN_STATES, planGate, planTarget, slackApprover, type SlackApproval } from '../stages/plan-items.js';
import { planBeforeFeatureRunsComment, planUnreadableComment } from './feature-plan.js';
import type { Intake } from './intake.js';
import { factoryNameFrom, type FactoryName } from './notices.js';
import type { PlanItemGateway, TagAdder, WorkItemGateway } from './ports.js';

export interface PlanApprovalsOptions {
  /** The settings in force for a project: the plan type it names, and whether its plans fall back to a Task. */
  settingsFor(project: string): Promise<Pick<ScopeValues, 'planWorkItemType' | 'planFallbackToTask'>> | Pick<ScopeValues, 'planWorkItemType' | 'planFallbackToTask'>;
  /** The factory's record of a plan approved from Slack, for the change that made revision `approvedRev` of it. Without it, there is none. */
  slackApproval?: (project: string, planId: number, approvedRev: number) => Promise<(SlackApproval & { email: string }) | null>;
  /** Whether a change in a plan's history was made by the factory's own app. Without it, none is. */
  isFactoryApprover?: (by: TagAdder) => Promise<boolean>;
  /** Whether a press of Approve in Slack is moving the plan to Approved now, so that its record is not yet written: such a plan is looked at on a later poll. */
  approvingFromSlack?: (project: string, planId: number) => boolean;
  /** What the deployment calls the factory, for the comment on a Feature whose approved Plan cannot be read. Without it, Sigil Factory. */
  factoryName?: FactoryName;
}

/** The jobs of a work item, oldest first, and whether one is running or waiting. */
interface Jobs {
  listForWorkItem(project: string, workItemId: number): Promise<JobRow[]>;
}

/**
 * Starts implement by itself for a work item held for its plan's approval, once the plan is
 * moved to Approved: as if the approver had added `factory:implement`. Run by every poll, so
 * the webhook, which asks for a poll, starts it as soon as the change is announced.
 *
 * A work item is held while it carries `factory:awaiting-review` and its last job is a plan
 * that succeeded. One query of links finds those with an Approved child of the project's plan
 * type (`parentsWithChildIn`); each is checked against the factory's records and the plan's
 * history, by the gate implement applies itself (`planGate`). One the gate refuses (edited after
 * approval, or approved by someone not allowed to start jobs) is told why on the work item, once
 * for each approval, and stays held until the plan is approved again. A project whose plans fall
 * back to a Task is approved by the tag, as before, and is not looked at here.
 *
 * A Feature is held by its run instead, while the run waits for its Plan (in plan, or in
 * implement once the Plan was taken back), whatever the Feature's own last job: its approved Plan's Build
 * order is read, and implement asked for on the Feature (`Intake.startFeatureOnApproval`). A Plan
 * whose Build order cannot be read is said on the Feature, once for each approval, and the
 * Feature waits for it to be corrected and approved again.
 */
export class PlanApprovals {
  /** The approvals already refused, by project, plan and approving revision, so each is said once while the factory runs. */
  private readonly refused = new Set<string>();

  constructor(
    private readonly gateway: PlanItemGateway & Pick<WorkItemGateway, 'getWorkItem' | 'addComment'>,
    private readonly jobs: Jobs,
    private readonly intake: Pick<Intake, 'startOnApproval' | 'isAllowedApprover'> & Partial<Pick<Intake, 'featureWaitsForPlan' | 'startFeatureOnApproval' | 'featureWithoutRun'>>,
    private readonly options: PlanApprovalsOptions,
    private readonly logger: Logger,
  ) {}

  /** Looks at every project once; returns how many implement jobs it queued. A failure in one project or work item is logged and does not stop the others. */
  async run(projects: string[]): Promise<number> {
    let queued = 0;
    for (const project of projects) {
      try {
        queued += await this.runProject(project);
      } catch (error) {
        this.logger.warn({ err: error, project }, 'could not look for approved plans');
      }
    }
    return queued;
  }

  private async runProject(project: string): Promise<number> {
    const settings = await this.options.settingsFor(project);
    const target = planTarget(await this.gateway.workItemTypes(project), settings.planWorkItemType, settings.planFallbackToTask);
    if (target.kind !== 'type') {
      return 0;
    }
    let queued = 0;
    for (const id of await this.gateway.parentsWithChildIn(project, AWAITING_TAG, { type: target.type, state: PLAN_STATES.approved })) {
      try {
        queued += (await this.consider(project, id, target)) ? 1 : 0;
      } catch (error) {
        this.logger.warn({ err: error, project, workItemId: id }, 'could not start implement on the approval of its plan');
      }
    }
    return queued;
  }

  /** Starts implement for one work item whose plan is Approved, if it is held for that approval and the gate lets it through. */
  private async consider(project: string, id: number, target: { kind: 'type'; type: string }): Promise<boolean> {
    const workItem = await this.gateway.getWorkItem(project, id);
    // A Feature is held by its run, whatever its own last job was (a review, once a late bug took the run back to implement): its Plan is looked at while the run waits for it.
    const feature = (await this.intake.featureWaitsForPlan?.(workItem)) ?? null;
    if (feature === false) {
      // A Feature held for a plan written before Feature runs, with no run: implement is not queued on it any more, and it is told so once.
      if ((await this.intake.featureWithoutRun?.(workItem)) === true && (await this.heldForPlan(project, id))) {
        const plan = currentPlan(await this.gateway.childrenOfType(project, id, target.type), target);
        if (plan && plan.state === PLAN_STATES.approved) {
          const name = await factoryNameFrom(this.options.factoryName, (error) => this.logger.warn({ err: error }, "could not read the factory's name; using the default"));
          await this.refuseOnce(`${project}#${plan.id}@${plan.rev}`, project, id, planBeforeFeatureRunsComment(name, plan), { planId: plan.id, approvedAt: plan.rev });
        }
      }
      return false;
    }
    if (feature === null && !(await this.heldForPlan(project, id))) {
      return false;
    }
    const plan = currentPlan(await this.gateway.childrenOfType(project, id, target.type), target);
    if (!plan || plan.state !== PLAN_STATES.approved || this.options.approvingFromSlack?.(project, plan.id) === true) {
      return false;
    }
    const changes = await this.gateway.changes(project, plan.id);
    const approval = approvingChange(changes);
    // A move the factory made for a press of Approve in Slack is the presser's approval, by the factory's record of it.
    const slack = approval && this.options.slackApproval ? await this.options.slackApproval(project, plan.id, approval.rev) : null;
    const approver = slack ? slackApprover(slack.email) : (approval?.by ?? null);
    const approverIsFactory = !slack && approval?.by ? await (this.options.isFactoryApprover?.(approval.by) ?? Promise.resolve(false)) : false;
    const approverAllowed = approver ? await this.intake.isAllowedApprover(approver, workItem) : false;
    const gate = planGate({ target, plan, changes, required: true, approverAllowed, started: { by: approver?.name ?? '', at: approval?.at ?? '' }, slackApproval: slack, approverIsFactory });
    const key = `${project}#${plan.id}@${approval?.rev ?? plan.rev}`;
    if (!gate.go) {
      await this.refuseOnce(key, project, id, gate.error, { planId: plan.id, approvedAt: approval?.rev });
      return false;
    }
    if (feature === true && gate.built && this.intake.startFeatureOnApproval) {
      // A Feature's Plan: its Build order is read and kept with the run, and implement is asked for on the Feature.
      const started = await this.intake.startFeatureOnApproval(workItem, approver!, gate.built, slack ? `${slack.email} (Slack)` : undefined);
      if (started.action === 'unreadable') {
        const name = await factoryNameFrom(this.options.factoryName, (error) => this.logger.warn({ err: error }, "could not read the factory's name; using the default"));
        await this.refuseOnce(key, project, id, planUnreadableComment(name, plan, started.problems), { planId: plan.id, approvedAt: approval?.rev });
      }
      if (started.action === 'refused' && started.comment !== undefined) {
        // Refused as a tag would be (factory:auto where the repo does not allow it, say): said once for this approval, and the run still waits for its Plan.
        await this.refuseOnce(key, project, id, started.comment, { planId: plan.id, approvedAt: approval?.rev });
      }
      return started.action === 'feature-run';
    }
    // Queued under whoever approved it: the person who pressed in Slack, or whoever moved the plan.
    const decision = await this.intake.startOnApproval(workItem, approver!, slack ? `${slack.email} (Slack)` : undefined);
    return decision.action === 'queued';
  }

  /** Held for approval: the last thing the factory did for the item was a plan that succeeded. Anything since, and it is not. */
  private async heldForPlan(project: string, id: number): Promise<boolean> {
    const last = (await this.jobs.listForWorkItem(project, id)).at(-1);
    return last !== undefined && last.stage === 'plan' && last.status === 'succeeded';
  }

  /** Says on the work item why its approved plan started nothing, once for each approval while the factory runs. */
  private async refuseOnce(key: string, project: string, id: number, comment: string, log: { planId: number; approvedAt: number | undefined }): Promise<void> {
    if (this.refused.has(key)) {
      return;
    }
    this.refused.add(key);
    this.logger.warn({ workItemId: id, ...log }, 'the plan was approved, but implement may not start from it');
    await this.gateway.addComment(project, id, comment).catch((error: unknown) => this.logger.warn({ err: error, workItemId: id, reason: messageOf(error) }, 'could not say why implement did not start'));
  }
}
