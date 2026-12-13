// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { JobSettings } from '../db/job-settings.js';
import type { JobRow } from '../db/schema.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import type { PlanItem, WorkItemSnapshot } from '../orchestrator/ports.js';
import { AUTO_TAG, hasTag } from '../orchestrator/tags.js';
import { MAX_SCANNED_COMMENTS, type WorkItemComment } from './feedback.js';
import {
  approvingChange,
  currentPlan,
  decidePlanWrite,
  PLAN_ITEM_TAG,
  PLAN_STATES,
  planGate,
  planNote,
  planRevisedComment,
  planSupersededComment,
  planTarget,
  planTitle,
  planTypeMissingError,
  planTypesUnreadableError,
  slackApprover,
  type BuiltFrom,
  type PlanTarget,
} from './plan-items.js';
import type { FactoryStageRunnerDependencies } from './runner.js';

/**
 * The plan's work item in a stage run: where a plan job writes its plan and what is there now,
 * and, for implement, whether it may start from it and what it builds from. What to decide is in
 * `plan-items.ts`; this does the reading and the writing around it.
 */

/** A stage run's plan: where the project's plans go, the current plan there, and what implement builds from. */
export interface PlanRun {
  target: Exclude<PlanTarget, { kind: 'refused' }>;
  current: PlanItem | null;
  /** For implement: the plan it builds from, once the gate let it start; null when there is none. */
  built: BuiltFrom | null;
}

/** What the plan of a stage run was found to be, or why the stage cannot run; null for a project whose plans have nowhere to go, where implement goes on without one. */
export type FoundPlan = PlanRun | { error: string } | null;

/**
 * Where the project's plans go, by its process's work item types and the job's settings, and the
 * current plan among the work item's children. A plan job in a project without the type, with the
 * fallback off, is refused; implement there goes on with no plan's work item. Types or children
 * that cannot be read fail either stage: neither can tell where the plan is.
 */
export async function findPlan(deps: FactoryStageRunnerDependencies, job: JobRow, settings: JobSettings, writes: boolean, log: Logger): Promise<FoundPlan> {
  const plans = deps.plans!;
  let target: PlanTarget;
  try {
    target = planTarget(await plans.workItemTypes(job.project), settings.values.planWorkItemType, settings.values.planFallbackToTask);
  } catch (error) {
    log.warn({ err: error }, "could not read the project's work item types");
    return { error: planTypesUnreadableError(job.project, messageOf(error)) };
  }
  if (target.kind === 'refused') {
    log.warn({ type: target.missing }, "the project's process has no plan work item type, and the fallback is off");
    return writes ? { error: planTypeMissingError(job.project, target.missing) } : null;
  }
  try {
    const current = currentPlan(await plans.childrenOfType(job.project, job.workItemId, target.type), target);
    return { target, current, built: null };
  } catch (error) {
    log.warn({ err: error }, "could not read the work item's plan");
    return { error: `The work item's plan could not be read from its children (${target.type}): ${messageOf(error)}` };
  }
}

/** The comments on the plan's work item, oldest first: people's since the factory last wrote there are feedback for a rerun. One that cannot be read is logged, and counts as none. */
export async function planComments(deps: FactoryStageRunnerDependencies, job: JobRow, plan: PlanItem, log: Logger): Promise<WorkItemComment[]> {
  try {
    return (await deps.context.listComments(job.project, plan.id, MAX_SCANNED_COMMENTS)).comments;
  } catch (error) {
    log.warn({ err: error, planId: plan.id }, "could not read the comments on the plan's work item; they are left out of the feedback");
    return [];
  }
}

/**
 * Whether implement may start from the current plan, and what it builds from (`planGate`). The
 * history is read for a Plan only, and who approved it is asked about only when it was approved
 * by a change of state. Approval is required, as for a plan that waits, unless the work item is
 * tagged `factory:auto` and the override is off.
 */
export async function gateImplement(deps: FactoryStageRunnerDependencies, job: JobRow, workItem: WorkItemSnapshot, settings: JobSettings, plan: PlanRun, log: Logger): Promise<{ built: BuiltFrom | null } | { error: string }> {
  const { current, target } = plan;
  const required = !hasTag(workItem.tags, AUTO_TAG) || settings.values.planApproval;
  let changes: Awaited<ReturnType<NonNullable<FactoryStageRunnerDependencies['plans']>['changes']>> = [];
  if (current && target.kind === 'type') {
    try {
      changes = await deps.plans!.changes(job.project, current.id);
    } catch (error) {
      log.warn({ err: error, planId: current.id }, "could not read the plan's history");
      return { error: `Implement did not start: the history of ${current.type} #${current.id} could not be read, so the factory cannot tell who approved it and at which revision: ${messageOf(error)}` };
    }
  }
  const approval = current?.state.toLowerCase() === PLAN_STATES.approved.toLowerCase() ? approvingChange(changes) : null;
  // A Plan the factory moved to Approved for a press in Slack is approved by whoever pressed, by the factory's record of it.
  const slack = approval && current && deps.slackApproval ? await deps.slackApproval(job.project, current.id, approval.rev) : null;
  const approver = slack ? slackApprover(slack.email) : (approval?.by ?? null);
  const approverIsFactory = !slack && approval?.by ? await (deps.isFactoryApprover?.(approval.by) ?? Promise.resolve(false)) : false;
  const approverAllowed = approver ? await Promise.resolve(deps.mayApprove?.(approver, { project: job.project, repo: job.repo }) ?? false) : false;
  const gate = planGate({
    target,
    plan: current,
    changes,
    required,
    approverAllowed,
    started: { by: job.triggeredBy, at: new Date(job.triggeredAt).toISOString() },
    slackApproval: slack,
    approverIsFactory,
  });
  if (!gate.go) {
    log.warn({ planId: current?.id, state: current?.state, rev: current?.rev }, 'the plan is not approved as it stands; implement did not start');
    return { error: gate.error };
  }
  if (gate.built) {
    log.info({ planId: gate.built.id, rev: gate.built.rev, state: gate.built.state, approvedBy: gate.built.approval?.by }, 'implement builds from the plan');
    const built = gate.built;
    await Promise.resolve()
      .then(() => deps.recordPlan?.(job, built))
      .catch((error: unknown) => log.warn({ err: error }, 'could not record the plan built from on the job'));
  }
  return { built: gate.built };
}

/**
 * Writes a plan job's result into the plan's work item, as `decidePlanWrite` says: a new one,
 * assigned to the work item's owner (nobody when it has none), the current one revised in
 * place with a comment saying so, or a new one, so assigned, with the approved one moved to
 * Superseded. Returns the note for the comment on the work item and the plan written, or why
 * the plan could not be written. A comment on the plan, or the move to Superseded, that fails is
 * logged: the plan itself was written.
 */
export async function writePlan(
  deps: FactoryStageRunnerDependencies,
  { job, workItem, log }: { job: JobRow; workItem: WorkItemSnapshot; log: Logger },
  plan: PlanRun,
  body: string,
  revisedLead: string | null,
): Promise<{ note: string; plan: { id: number; type: string; rev: number; url: string; approval: 'state' | 'tag'; state: string; superseded: { id: number; type: string } | null } } | { error: string }> {
  const plans = deps.plans!;
  const { target } = plan;
  const write = decidePlanWrite(plan.current, target);
  // A new plan goes to whoever the work item is assigned to, who is the one to approve it: for a Feature, the run's owner, set when the run started.
  const create = () => plans.createChild(job.project, workItem.id, { type: target.type, title: planTitle(workItem.title), markdown: body, tags: [PLAN_ITEM_TAG], assignedTo: workItem.assignedTo ?? null });
  let written: PlanItem;
  try {
    written = write.action === 'revise' ? await plans.setDescription(job.project, write.item.id, body) : await create();
  } catch (error) {
    log.warn({ err: error, action: write.action }, "could not write the plan into its work item");
    return { error: `The plan was written, but could not be put in its work item (${target.type}): ${messageOf(error)}` };
  }
  const comment = (id: number, text: string) => plans.addComment(job.project, id, text).catch((error: unknown) => log.warn({ err: error, planId: id }, "could not comment on the plan's work item"));
  let superseded: PlanItem | null = null;
  if (write.action === 'revise' && revisedLead) {
    await comment(written.id, planRevisedComment(revisedLead));
  }
  if (write.action === 'supersede') {
    superseded = write.item;
    try {
      await plans.setState(job.project, write.item.id, PLAN_STATES.superseded);
    } catch (error) {
      log.warn({ err: error, planId: write.item.id }, 'could not move the approved plan to Superseded; the new plan is the newer one all the same');
    }
    await comment(write.item.id, planSupersededComment(written));
  }
  log.info({ planId: written.id, action: write.action, rev: written.rev }, "the plan is written into its work item");
  return { note: planNote(written, target, superseded), plan: { id: written.id, type: written.type, rev: written.rev, url: written.url, approval: target.kind === 'type' ? 'state' : 'tag', state: written.state, superseded: superseded ? { id: superseded.id, type: superseded.type } : null } };
}
