// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ScopeValues } from '@sigil-factory/shared';
import type { AuditEntry } from '../db/audit.js';
import type { JobRow } from '../db/schema.js';
import type { SlackPlanApproval } from '../db/slack.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import { personName, pressedLine, type ButtonValue, type PressAction, type SlackPerson } from '../notify/buttons.js';
import { currentPlan, editAfter, PLAN_STATES, planTarget } from '../stages/plan-items.js';
import { ActionError, type JobActions } from './actions.js';
import { notAllowedReason, pressRefusal, type PressRefusal } from './chat-press.js';
import { StartError, type Intake } from './intake.js';
import type { PlanItemGateway, WorkItemGateway } from './ports.js';

/** Who pressed a button in Slack: the person, matched by email, or why the factory cannot tell whether they may. */
export type ChatPresser = { person: SlackPerson } | { problem: string; slack: { teamId: string; userId: string; name: string } };

export interface ChatPress {
  action: PressAction;
  value: ButtonValue;
  who: ChatPresser;
}

/** A plan edited after the message that offered it: offered again at the revision it is at now, in the thread. */
export interface PlanOffer {
  id: number;
  type: string;
  rev: number;
  url: string;
  editedAt: number;
  job: Pick<JobRow, 'id' | 'project' | 'repo' | 'workItemId'>;
}

/** What became of a press: done, with the line that replaces the buttons; or refused, with why, said to the presser alone. */
export type PressOutcome = { kind: 'done'; line: string } | ({ kind: 'refused'; plan?: PlanOffer } & PressRefusal);

export interface ChatActionsDependencies {
  jobs: { get(id: string): Promise<JobRow | undefined>; listForWorkItem(project: string, workItemId: number): Promise<JobRow[]>; hasActiveJob(project: string, workItemId: number): Promise<boolean> };
  settings: {
    isAllowedUserFor(user: string, scope: { project: string; repo: string }): Promise<boolean>;
    effective(scope: { project: string; repo: string }): Promise<Pick<ScopeValues, 'planWorkItemType' | 'planFallbackToTask'>>;
  };
  /** The factory's work item gateway, signed and audited: the plan's work item is read and moved through it. */
  plans: PlanItemGateway & Pick<WorkItemGateway, 'addComment'>;
  actions: Pick<JobActions, 'cancel' | 'retry'>;
  intake: Pick<Intake, 'startFromChat'>;
  /** Writes the record of a plan approved from Slack and its audit entry, in one transaction. */
  recordApproval: (approval: Omit<SlackPlanApproval, 'approvedAt'>, entry: AuditEntry) => Promise<void>;
  audit: (entry: AuditEntry) => Promise<void>;
  /** The plans being moved to Approved from Slack now, by `project#id`, which the approvals on a poll leave for later. */
  approving: Set<string>;
  /** Asks for a poll at once, so that implement starts soon after a plan is approved. */
  poll: () => void;
  logger: Logger;
  now?: () => number;
}

const AUDIT_ACTION = { 'approve-plan': 'chat.approve-plan', advance: 'chat.advance', retry: 'chat.retry', cancel: 'chat.cancel' } as const;

/**
 * What a button pressed in Slack does, inside the running factory: who pressed is checked
 * first, by the email their Slack account was matched by, against the list of people allowed
 * to start jobs for the job's repo (the rule a trigger tag is held to); then the press against
 * the job as it is now (`pressRefusal`); then it is done by the code the dashboard and the tags
 * use: retry and cancel by `JobActions`, advance by intake, as if the person had added the next
 * stage's tag, and approve by moving the Plan to Approved, with the factory's own record of who
 * asked. Every press, done or refused, is written to the audit log with the Slack user and the
 * person they were matched to.
 */
export class ChatActions {
  constructor(private readonly deps: ChatActionsDependencies) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  async press(press: ChatPress): Promise<PressOutcome> {
    const { action, value, who } = press;
    const job = (await this.deps.jobs.get(value.job)) ?? null;
    const slack = 'person' in who ? { teamId: who.person.teamId, userId: who.person.userId, name: who.person.name, email: who.person.email } : { ...who.slack, email: null };
    const base = { target: value.job, detail: { button: action, project: job?.project ?? null, workItemId: value.item, slack } };
    const refuse = async (refusal: PressRefusal & { plan?: PlanOffer }, matchedTo: string | null): Promise<PressOutcome> => {
      await this.deps.audit({ actor: slack.email ?? `slack:${slack.userId}`, action: 'chat.refused', ...base, detail: { ...base.detail, matchedTo, reason: refusal.reason } });
      return { kind: 'refused', ...refusal };
    };
    if (!('person' in who)) {
      return refuse({ reason: who.problem }, null);
    }
    const { person } = who;
    if (!job) {
      return refuse(pressRefusal(action, value, null, null, false)!, null);
    }
    // Who pressed is checked first: the same list, for the same repo, as whoever adds a tag.
    if (!(await this.deps.settings.isAllowedUserFor(person.email, { project: job.project, repo: job.repo }))) {
      return refuse({ reason: notAllowedReason(person.email, job.repo) }, null);
    }
    const latest = (await this.deps.jobs.listForWorkItem(job.project, job.workItemId)).at(-1)?.id ?? null;
    const refusal = pressRefusal(action, value, job, latest, await this.deps.jobs.hasActiveJob(job.project, job.workItemId));
    if (refusal) {
      return refuse(refusal, person.email);
    }
    const done = async (line: string, detail: Record<string, unknown> = {}, write = true): Promise<PressOutcome> => {
      if (write) {
        await this.deps.audit({ actor: person.email, action: AUDIT_ACTION[action], ...base, detail: { ...base.detail, matchedTo: person.email, ...detail } });
      }
      this.deps.logger.info({ jobId: job.id, workItemId: job.workItemId, button: action, user: person.email, slackUser: person.userId }, 'a button was pressed in Slack');
      return { kind: 'done', line };
    };
    try {
      switch (action) {
        case 'cancel': {
          const outcome = await this.deps.actions.cancel(job.id, `${person.email} (Slack)`, 'slack');
          return done(pressedLine('cancel', person, this.now(), { outcome }), { outcome });
        }
        case 'retry': {
          const retried = await this.deps.actions.retry(job.id, person.email, 'slack');
          return done(pressedLine('retry', person, this.now()), { newJob: retried.id });
        }
        case 'advance': {
          const started = await this.deps.intake.startFromChat(job.project, job.workItemId, value.stage!, person.email);
          return done(pressedLine('advance', person, this.now(), { stage: value.stage }), { stage: value.stage, newJob: started.id });
        }
        case 'approve-plan': {
          const approved = await this.approve(job, value, person);
          return 'line' in approved ? done(approved.line, {}, false) : refuse(approved, person.email);
        }
      }
    } catch (error) {
      if (error instanceof ActionError || error instanceof StartError) {
        return refuse({ reason: `${error.message} Nothing was done.` }, person.email);
      }
      throw error;
    }
  }

  /**
   * Approves the plan the message offered, if it is still the work item's current plan, a
   * Draft, and not edited since the revision the message showed: it is moved to Approved, the
   * factory's record of who asked is written with its audit entry, and a comment on the plan
   * says who approved it. Implement then starts on the next poll, which is asked for at once,
   * by the gate, which takes the record for the approval.
   */
  private async approve(job: JobRow, value: ButtonValue, person: SlackPerson): Promise<{ line: string } | (PressRefusal & { plan?: PlanOffer })> {
    const { project } = job;
    const plans = this.deps.plans;
    const settings = await this.deps.settings.effective({ project, repo: job.repo });
    const target = planTarget(await plans.workItemTypes(project), settings.planWorkItemType, settings.planFallbackToTask);
    if (target.kind !== 'type') {
      return { reason: `Plans in ${project} are not approved by moving them to ${PLAN_STATES.approved} any more, so nothing was done. See the work item.`, retire: 'The plan is approved another way now.' };
    }
    const plan = currentPlan(await plans.childrenOfType(project, job.workItemId, target.type), target);
    const name = `${target.type} #${value.plan}`;
    if (!plan || plan.id !== value.plan) {
      return { reason: `${name} is no longer the work item's current plan, so it was not approved.`, retire: `${name} is no longer the current plan.` };
    }
    if (plan.state.toLowerCase() === PLAN_STATES.approved.toLowerCase()) {
      return { reason: `${name} is already ${PLAN_STATES.approved}.`, retire: `${name} has been approved.` };
    }
    if (plan.state.toLowerCase() !== PLAN_STATES.draft.toLowerCase()) {
      return { reason: `${name} is ${plan.state}, not ${PLAN_STATES.draft}, so it was not approved.`, retire: `${name} is ${plan.state} now.` };
    }
    const edit = editAfter(await plans.changes(project, plan.id), value.rev!);
    if (edit) {
      return {
        reason: `${name} was edited after this message offered it, at revision ${edit.rev}, so it was not approved: read it again. It is offered again in the thread.`,
        retire: `${name} was edited at revision ${edit.rev}, after this message: see below.`,
        plan: { id: plan.id, type: plan.type, rev: plan.rev, url: plan.url, editedAt: edit.rev, job },
      };
    }
    const key = `${project}#${plan.id}`;
    this.deps.approving.add(key);
    try {
      const moved = await plans.setState(project, plan.id, PLAN_STATES.approved);
      const approval = {
        project,
        planId: plan.id,
        approvedRev: moved.rev,
        rev: value.rev!,
        workItemId: job.workItemId,
        jobId: job.id,
        slackTeamId: person.teamId,
        slackUserId: person.userId,
        slackUserName: person.name,
        email: person.email,
      };
      try {
        await this.deps.recordApproval(approval, {
          actor: person.email,
          action: 'chat.approve-plan',
          target: job.id,
          detail: { button: 'approve-plan', project, workItemId: job.workItemId, planId: plan.id, rev: value.rev, approvedRev: moved.rev, slack: { teamId: person.teamId, userId: person.userId, name: person.name, email: person.email }, matchedTo: person.email },
        });
      } catch (error) {
        // Without the record the move is no approval at all: put the plan back, so that it is not left Approved by nobody.
        this.deps.logger.error({ err: error, planId: plan.id }, 'could not record the approval from Slack; moving the plan back to Draft');
        await plans.setState(project, plan.id, PLAN_STATES.draft).catch((back: unknown) => this.deps.logger.error({ err: back, planId: plan.id }, 'could not move the plan back to Draft'));
        throw error;
      }
      await plans
        .addComment(project, plan.id, `Approved in Slack by ${personName(person)} at revision ${value.rev}.`)
        .catch((error: unknown) => this.deps.logger.warn({ planId: plan.id, reason: messageOf(error) }, 'could not comment on the plan that it was approved from Slack'));
    } finally {
      this.deps.approving.delete(key);
    }
    this.deps.poll();
    return { line: pressedLine('approve-plan', person, this.now(), { rev: value.rev }) };
  }
}
