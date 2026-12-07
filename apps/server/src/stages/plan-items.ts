// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type { PlanTypeFound } from '@sigil-factory/shared';
import type { PlanItem, PlanItemChange, TagAdder } from '../orchestrator/ports.js';
import { untrustedBlock } from './blocks.js';
import { isFactoryComment, MAX_FEEDBACK_COMMENTS, MAX_PREVIOUS_RESULT_CHARS, type Rerun, type WorkItemComment } from './feedback.js';

/**
 * Plans as work items, as functions with no I/O: where a project's plans go, which of a work
 * item's children is its current plan, whether a plan job revises it or supersedes it, what is
 * said on the work item and on the plan, how a rerun reads the plan back, whether implement may
 * start from it and what it records of it. `plan-run.ts` does the fetching and the writing
 * around these.
 */

/** The states of a Plan, as the playbook and `create-plan-type` give the type. */
export const PLAN_STATES = { draft: 'Draft', approved: 'Approved', superseded: 'Superseded' } as const;

/** The type a plan falls back to where the project's process has no plan type. */
export const FALLBACK_TYPE = 'Task';

/** The tag on every work item the factory writes a plan into, so that the fallback's Task is told from the Tasks a plan proposes. */
export const PLAN_ITEM_TAG = 'factory:plan-item';

/** The tag the factory leaves on a work item while it waits for a person, a plan's approval among it. */
export const AWAITING_TAG = 'factory:awaiting-review';

/**
 * Where a project's plans go: into a child of the plan type, as the process spells its name; into
 * a child Task, approved by the tag, where the process has no such type and the fallback is on;
 * or nowhere, and the plan job is refused, where it is off.
 */
export type PlanTarget = { kind: 'type'; type: string } | { kind: 'task'; type: typeof FALLBACK_TYPE; missing: string } | { kind: 'refused'; missing: string };

/** Where plans go, given the types the project's process has, the type the settings name, and whether the fallback is on. */
export function planTarget(types: readonly string[], wanted: string, fallback: boolean): PlanTarget {
  const found = types.find((type) => type.trim().toLowerCase() === wanted.trim().toLowerCase());
  if (found) {
    return { kind: 'type', type: found };
  }
  return fallback ? { kind: 'task', type: FALLBACK_TYPE, missing: wanted } : { kind: 'refused', missing: wanted };
}

/** What the Health screen says of a project's plans. */
export const planTypeFound = (target: PlanTarget): PlanTypeFound => target.kind;

/** Why a plan job is refused in a project whose process has no plan type, with the fallback off. */
export const planTypeMissingError = (project: string, type: string) =>
  `The plan was not written: the process of the project "${project}" has no work item type "${type}", which plans are written into, and the fallback to a child Task is off (plan-fallback-to-task). Have an organization administrator add the type (see the playbook "Plans as work items", or factory create-plan-type), name the project's own type in the setting plan-work-item-type, or switch the fallback on.`;

/** Why a plan job or implement could not find out where the plan goes. */
export const planTypesUnreadableError = (project: string, reason: string) => `The project's work item types could not be read, so the factory could not tell where the plan of this work item is kept (${project}): ${reason}`;

/**
 * The current plan among a work item's children: the newest of the plan type that is not
 * Superseded, or, for the fallback, the newest Task the factory tagged as its plan.
 */
export function currentPlan(children: readonly PlanItem[], target: PlanTarget): PlanItem | null {
  if (target.kind === 'refused') {
    return null;
  }
  const candidates = children.filter((child) =>
    target.kind === 'type' ? child.state.toLowerCase() !== PLAN_STATES.superseded.toLowerCase() : child.tags.some((tag) => tag.toLowerCase() === PLAN_ITEM_TAG),
  );
  return candidates.reduce<PlanItem | null>((newest, child) => (newest === null || child.id > newest.id ? child : newest), null);
}

const isApproved = (item: Pick<PlanItem, 'state'>) => item.state.toLowerCase() === PLAN_STATES.approved.toLowerCase();

/**
 * What a plan job does with the plan's work item: create the first one; revise the current one
 * in place while it is not approved; or, when it is approved, leave it as it is, move it to
 * Superseded and create a new one, so that an approved record is never rewritten. A Task the
 * plan fell back to has no approved state, and is always revised.
 */
export type PlanWrite = { action: 'create' } | { action: 'revise'; item: PlanItem } | { action: 'supersede'; item: PlanItem };

export function decidePlanWrite(current: PlanItem | null, target: Exclude<PlanTarget, { kind: 'refused' }>): PlanWrite {
  if (!current) {
    return { action: 'create' };
  }
  return target.kind === 'type' && isApproved(current) ? { action: 'supersede', item: current } : { action: 'revise', item: current };
}

/** The title of the work item a plan is written into. */
export const planTitle = (workItemTitle: string) => `Plan: ${workItemTitle}`;

/** A work item as a link in a comment: `[Plan #901](…)`. */
export const itemLink = (item: Pick<PlanItem, 'id' | 'type' | 'url'>) => `[${item.type} #${item.id}](${item.url})`;

/**
 * The comment on the work item once the plan is written: where the plan is and how to approve it,
 * and, when an approved plan was superseded, that it was kept as it was.
 */
export function planNote(item: Pick<PlanItem, 'id' | 'type' | 'url' | 'state'>, target: Exclude<PlanTarget, { kind: 'refused' }>, superseded: Pick<PlanItem, 'id' | 'type' | 'url'> | null = null): string {
  const lead =
    target.kind === 'type'
      ? `The implementation plan is in ${itemLink(item)} (${item.state}).`
      : `The implementation plan is in ${itemLink(item)}, because this project's process has no work item type "${target.missing}".`;
  return superseded
    ? `${lead} ${itemLink(superseded)} was approved, so it was left as it was and moved to ${PLAN_STATES.superseded}: approve the new plan to go ahead.`
    : lead;
}

/**
 * What is added under the plan's comment while the plan waits for a person: how to approve it.
 * Each begins as the note always has, which is how the comment is still known as a result
 * (`stageResultComment`). Without a plan item, the plan is in the comment, and the tag approves it.
 */
export function planApprovalNote(plan: { id: number; type: string; approval: 'state' | 'tag' } | null | undefined): string {
  if (plan?.approval === 'state') {
    return `**This plan is waiting for approval.** Move ${plan.type} #${plan.id} to ${PLAN_STATES.approved} to start implement. To revise it, edit it there, or comment and add \`factory:plan\`.`;
  }
  if (plan) {
    return `**This plan is waiting for approval.** Add the \`factory:implement\` tag to start implement. To change the plan first, edit ${plan.type} #${plan.id}, or say what to change in a comment, then add the tag.`;
  }
  return '**This plan is waiting for approval.** Add the `factory:implement` tag to start implement. To change the plan first, say what to change in a comment, then add the tag: implement reads the comments.';
}

/** The comment on a plan's work item that the plan job revised: that it did, and on what. */
export const planRevisedComment = (lead: string) => `The plan stage revised this plan. ${lead.replace(/\*\*/g, '')} The Description is the revised plan, and begins with what changed.`;

/** The comment on an approved plan the plan job superseded. */
export const planSupersededComment = (next: Pick<PlanItem, 'id' | 'type' | 'url'>) =>
  `The plan stage was run again after this plan was approved, so this plan was left as it was and moved to ${PLAN_STATES.superseded}. The revised plan is ${itemLink(next)}.`;

// A rerun of the plan stage

/**
 * A rerun of the plan stage when the work item has a plan's work item: the previous result is
 * the plan as it stands there now, people's edits included, and people's comments on it since
 * the factory last wrote there join the work item's as feedback, named as written on it. With no
 * earlier run on record, the plan's work item makes the run a rerun all the same.
 */
export function rerunFromPlan(rerun: Rerun | null, plan: Pick<PlanItem, 'id' | 'type' | 'description'>, planComments: readonly WorkItemComment[]): Rerun {
  const sinceFactory = planComments.slice(planComments.findLastIndex((comment) => isFactoryComment(comment.text)) + 1);
  const onPlan = sinceFactory.filter((comment) => !isFactoryComment(comment.text)).map((comment) => ({ ...comment, author: `${comment.author} (on ${plan.type} #${plan.id})` }));
  const base = rerun ?? { previousJobId: null, feedback: [], olderLeftOut: 0, unread: 0 };
  const all = [...base.feedback, ...onPlan];
  const feedback = all.slice(-MAX_FEEDBACK_COMMENTS);
  return {
    previousJobId: base.previousJobId,
    previousResult: plan.description.slice(0, MAX_PREVIOUS_RESULT_CHARS),
    resultShortened: plan.description.length > MAX_PREVIOUS_RESULT_CHARS,
    feedback,
    olderLeftOut: base.olderLeftOut + all.length - feedback.length,
    unread: base.unread,
    planItem: { id: plan.id, type: plan.type },
  };
}

// The approval, and what implement builds from

/** Who moved the plan to Approved, at which revision and when. */
export interface Approval {
  rev: number;
  by: TagAdder | null;
  at: string;
}

/** The change that moved the plan to Approved last, or null when none did. */
export function approvingChange(changes: readonly PlanItemChange[]): Approval | null {
  const found = changes.findLast((change) => change.state !== null && change.state.to.toLowerCase() === PLAN_STATES.approved.toLowerCase());
  return found ? { rev: found.rev, by: found.by, at: found.at } : null;
}

/** The first change after `rev` that edited the plan's text, or null when none did: a comment or a tag is not an edit. */
export const editAfter = (changes: readonly PlanItemChange[], rev: number): PlanItemChange | null => changes.find((change) => change.rev > rev && change.edited) ?? null;

/** The SHA-256 of a plan's text, as UTF-8, in hex. */
export const planSha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** The plan implement builds from, as it records it. */
export interface BuiltFrom {
  id: number;
  type: string;
  url: string;
  rev: number;
  state: string;
  /** The SHA-256 of the text built from. */
  sha256: string;
  /** The text built from: the Description at `rev`. */
  text: string;
  /**
   * Who approved it, at which revision and when: the state change for a Plan, the tag for the
   * fallback's Task, or the person who pressed Approve in Slack, at the revision the message
   * showed them, for a Plan the factory moved to Approved for them; null when it was not
   * approved.
   */
  approval: { rev: number; by: string; at: string; how: 'state' | 'tag' | 'slack' } | null;
}

/**
 * The factory's own record of a plan approved from Slack, found for the change that moved the
 * plan to Approved: who pressed Approve, as `Ana Lima (ana@example.com)`, the revision their
 * message showed, and when.
 */
export interface SlackApproval {
  by: string;
  rev: number;
  at: string;
}

/**
 * Whoever pressed Approve in Slack, as an approver to hold to the list of people allowed to
 * start jobs: by the email their Slack account was matched by, as a person. Never the
 * factory's own app, whatever the address.
 */
export const slackApprover = (email: string): TagAdder => ({ id: '', name: email, displayName: email, kind: 'person' });

export interface PlanGateInput {
  target: PlanTarget;
  /** The current plan; null when the work item has none. */
  plan: PlanItem | null;
  /** Its history, oldest first; empty for the fallback's Task, whose approval is the tag. */
  changes: readonly PlanItemChange[];
  /** Whether the plan must be approved before implement: not on a `factory:auto` item, unless the override says so. */
  required: boolean;
  /**
   * For a Plan approved by a change of state: whether the approver may start jobs for the repo,
   * by the rules for a tag. For one approved from Slack, whether the person who pressed may.
   */
  approverAllowed: boolean;
  /** Who started the job and when, which is the approval of the fallback's Task: the tag's adder. */
  started: { by: string; at: string };
  /** The factory's record of approving the plan from Slack, for the change that approved it; null or absent when it has none. */
  slackApproval?: SlackApproval | null;
  /**
   * Whether the change that approved the plan was made by the factory's own identity: its app,
   * signed in as the service principal. Such a change is an approval only with the factory's
   * record of the press in Slack that asked for it.
   */
  approverIsFactory?: boolean;
}

export type PlanGate = { go: true; built: BuiltFrom | null } | { go: false; error: string };

const lead = 'Implement did not start';
const approveAgain = (plan: Pick<PlanItem, 'type' | 'id'>) => `Approve it again: move ${plan.type} #${plan.id} to ${PLAN_STATES.draft}, then back to ${PLAN_STATES.approved}.`;

/**
 * Whether implement may start from the work item's plan, and what it builds from. A work item
 * with no plan's work item goes ahead as before, with nothing to record. Where approval is
 * required, a Plan must be Approved, at the revision it was approved at or one after it that
 * changed nothing of its text, by someone allowed to start jobs; otherwise the job is refused
 * with what to do. A Plan the factory moved to Approved itself, for a press of Approve in
 * Slack, is approved by whoever pressed, by the factory's record of the press
 * (`slackApproval`), who must still be allowed; without that record, a move by the factory's own
 * app approves nothing. The fallback's Task is approved by the tag that started the job, and is
 * built from at the revision it has now. Where approval is not required, the plan is built from
 * whatever its state, and its state is recorded.
 */
export function planGate(input: PlanGateInput): PlanGate {
  const { plan, target } = input;
  if (!plan || target.kind === 'refused') {
    return { go: true, built: null };
  }
  const built = (approval: BuiltFrom['approval']): PlanGate => ({
    go: true,
    built: { id: plan.id, type: plan.type, url: plan.url, rev: plan.rev, state: plan.state, sha256: planSha256(plan.description), text: plan.description, approval },
  });
  if (target.kind === 'task') {
    return built(input.required ? { rev: plan.rev, by: input.started.by, at: input.started.at, how: 'tag' } : null);
  }
  const approval = isApproved(plan) ? approvingChange(input.changes) : null;
  const slack = approval ? (input.slackApproval ?? null) : null;
  const recorded = slack
    ? { rev: slack.rev, by: slack.by, at: slack.at, how: 'slack' as const }
    : approval
      ? { rev: approval.rev, by: approval.by?.name ?? 'someone the history does not name', at: approval.at, how: 'state' as const }
      : null;
  if (!input.required) {
    return built(recorded);
  }
  if (!isApproved(plan)) {
    return { go: false, error: `${lead}: ${plan.type} #${plan.id} is ${plan.state || 'in no state'}, not ${PLAN_STATES.approved}. A plan must be approved before any code is written: move it to ${PLAN_STATES.approved}, and implement starts by itself.` };
  }
  if (!approval) {
    return { go: false, error: `${lead}: ${plan.type} #${plan.id} is ${PLAN_STATES.approved}, but its history does not say which change approved it. ${approveAgain(plan)}` };
  }
  const edit = editAfter(input.changes, approval.rev);
  if (edit) {
    return {
      go: false,
      error: `${lead}: ${plan.type} #${plan.id} was approved at revision ${approval.rev} and edited after that, at revision ${edit.rev}; it is at revision ${plan.rev} now. Only the plan that was approved is built from. ${approveAgain(plan)}`,
    };
  }
  if (slack) {
    return input.approverAllowed
      ? built(recorded)
      : {
          go: false,
          error: `${lead}: ${plan.type} #${plan.id} was approved in Slack by ${slack.by}, who is no longer on the list of people allowed to start jobs for this repo. Have someone on the list approve it: move it to ${PLAN_STATES.draft}, then back to ${PLAN_STATES.approved}.`,
        };
  }
  if (input.approverIsFactory === true) {
    return {
      go: false,
      error: `${lead}: ${plan.type} #${plan.id} was moved to ${PLAN_STATES.approved} by the factory's own identity at revision ${approval.rev}, and the factory has no record of anyone approving it from Slack, so it is not taken as approved. ${approveAgain(plan)}`,
    };
  }
  if (!approval.by) {
    return { go: false, error: `${lead}: the history of ${plan.type} #${plan.id} does not say who approved it, so the factory cannot tell whether they may. ${approveAgain(plan)}` };
  }
  if (!input.approverAllowed) {
    return {
      go: false,
      error: `${lead}: ${plan.type} #${plan.id} was approved by ${approval.by.name}, who is not on the list of people allowed to start jobs for this repo. Have someone on the list approve it: move it to ${PLAN_STATES.draft}, then back to ${PLAN_STATES.approved}.`,
    };
  }
  return built(recorded);
}

// What implement says and records of it

/** One line of a commit trailer: its value on one line, without the characters that would end it. */
const trailerValue = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();

/**
 * The trailers of implement's commit, in this order: the work item, the plan, its revision and
 * the SHA-256 of its text, the job, who started the job and who approved the plan. A trailer
 * with nothing to say is left out.
 */
export function commitTrailers(parts: { workItemId: number; jobId: string; triggeredBy: string; plan: BuiltFrom | null }): string[] {
  const { plan } = parts;
  return [
    `Work-Item: #${parts.workItemId}`,
    ...(plan ? [`Plan: #${plan.id}`, `Plan-Revision: ${plan.rev}`, `Plan-SHA256: ${plan.sha256}`] : []),
    `Job: ${trailerValue(parts.jobId)}`,
    `Triggered-By: ${trailerValue(parts.triggeredBy)}`,
    ...(plan?.approval ? [`Approved-By: ${trailerValue(plan.approval.how === 'slack' ? `${plan.approval.by}, in Slack` : plan.approval.by)}`] : []),
  ];
}

/** When, as the history gives it, in minutes and UTC: `2026-11-26 10:05 UTC`; as given when it cannot be read. */
const when = (at: string) => {
  const time = Date.parse(at);
  return Number.isNaN(time) ? at || 'at a time not recorded' : `${new Date(time).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
};

/**
 * What implement's comment and its pull request's description say of the plan: which one, the
 * revision built from and its state, who approved it and when, and the SHA-256 of its text. Null
 * when there was no plan's work item to build from.
 */
export function builtFromLine(plan: BuiltFrom | null): string | null {
  if (!plan) {
    return null;
  }
  const how = plan.approval?.how;
  // The revision approved is said only when it is not the one built from.
  const at = plan.approval && plan.approval.rev !== plan.rev ? ` at revision ${plan.approval.rev}` : '';
  const approval = plan.approval
    ? how === 'state'
      ? `approved by ${plan.approval.by}${at}, ${when(plan.approval.at)}`
      : how === 'slack'
        ? `approved in Slack by ${plan.approval.by}${at}, ${when(plan.approval.at)}`
        : `approved by ${plan.approval.by} with the \`factory:implement\` tag, ${when(plan.approval.at)}`
    : `not approved (${plan.state || 'in no state'}): approval was not required`;
  // The whole SHA-256 is in the commit's trailers (`commitTrailers`); its first 12 digits name it here.
  return `Built from ${itemLink(plan)}, revision ${plan.rev}, ${approval}. Plan text SHA-256 \`${plan.sha256.slice(0, 12)}\`.`;
}

/** What implement's agent is told of the plan it builds from, with its text in its block. */
export function planTask(plan: BuiltFrom): string {
  return [
    '',
    '',
    `The plan to build from is ${plan.type} #${plan.id}, revision ${plan.rev} (${plan.state}), in the <plan_item> block below: follow it, and say in your final message where you departed from it and why. People may have edited it after the factory wrote it.`,
    '',
    untrustedBlock('plan_item', plan.text),
  ].join('\n');
}
