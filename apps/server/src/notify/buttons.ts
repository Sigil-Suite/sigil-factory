// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGE_LABELS, STAGES, workItemLabel, type Stage } from '@sigil-factory/shared';
import { workItemUrl } from '../api/views.js';
import type { JobRow } from '../db/schema.js';
import type { FinishedAfter } from '../orchestrator/ports.js';
import { nextAutoStage } from '../orchestrator/transitions.js';
import type { FeatureRunNotice, Notice, NoticeAddresses } from './messages.js';
import type { SlackUser } from './slack-api.js';

/**
 * The buttons on the factory's Slack messages, as functions with no I/O: which a message
 * carries, what each button's value holds, the Block Kit blocks of a message with them, what
 * replaces them once one is pressed, and how a press is read from what Slack sends. The
 * pressing is in `slack-presses.ts`, and what a press does in `orchestrator/chat-actions.ts`.
 */

/** A Block Kit block, as Slack takes it in `blocks`. */
export type SlackBlock = { type: string } & Record<string, unknown>;

/** What a button asks for. `open-plan` is a link to the plan, which Slack also tells the factory of, and which does nothing. */
export const BUTTON_ACTIONS = ['approve-plan', 'advance', 'retry', 'cancel', 'open-plan'] as const;
export type ButtonAction = (typeof BUTTON_ACTIONS)[number];
/** The buttons that ask the factory to do something. */
export type PressAction = Exclude<ButtonAction, 'open-plan'>;

/** A button's `action_id`: the factory's own, so a press is known as one of its buttons. */
export const actionId = (action: ButtonAction) => `factory.${action}`;

/** The block the buttons are in, so that it is the one taken out once one is pressed. */
export const ACTIONS_BLOCK_ID = 'factory-actions';

/**
 * What a button's `value` carries: the job the message is about and its work item, and for
 * approve the plan and the revision the message showed, and for advance the stage it starts.
 * Nothing secret. A press is checked against the factory's records and Azure DevOps as they
 * are when it is pressed, never against this alone.
 */
export interface ButtonValue {
  job: string;
  item: number;
  plan?: number;
  rev?: number;
  stage?: Stage;
}

/** The version of the value's form, so that a value of another form is not misread. */
const VALUE_VERSION = 1;

export const encodeValue = (value: ButtonValue): string => JSON.stringify({ v: VALUE_VERSION, ...value });

/** A press of one of the factory's buttons, read from its `action_id` and `value`; null for anything else. */
export function readButton(actionIdText: unknown, valueText: unknown): { action: ButtonAction; value: ButtonValue | null } | null {
  const action = BUTTON_ACTIONS.find((each) => actionId(each) === actionIdText);
  if (!action) {
    return null;
  }
  if (action === 'open-plan') {
    return { action, value: null };
  }
  let parsed: unknown;
  try {
    parsed = typeof valueText === 'string' ? JSON.parse(valueText) : null;
  } catch {
    parsed = null;
  }
  const raw = (parsed ?? {}) as Record<string, unknown>;
  const whole = (key: string) => (Number.isInteger(raw[key]) && (raw[key] as number) > 0 ? (raw[key] as number) : undefined);
  const job = typeof raw.job === 'string' && raw.job !== '' ? raw.job : null;
  const item = whole('item');
  if (raw.v !== VALUE_VERSION || job === null || item === undefined) {
    return { action, value: null };
  }
  const value: ButtonValue = { job, item };
  if (action === 'approve-plan') {
    const plan = whole('plan');
    const rev = whole('rev');
    if (plan === undefined || rev === undefined) {
      return { action, value: null };
    }
    Object.assign(value, { plan, rev });
  }
  if (action === 'advance') {
    if (!(STAGES as readonly unknown[]).includes(raw.stage)) {
      return { action, value: null };
    }
    value.stage = raw.stage as Stage;
  }
  return { action, value };
}

/** A button as the factory offers it. A link (`url`) opens it and does nothing in the factory. */
export interface Button {
  action: ButtonAction;
  label: string;
  value?: ButtonValue;
  url?: string;
  style?: 'primary' | 'danger';
  /** Asked before the press is sent: a dialog Slack shows, with a confirm and a deny button. */
  confirm?: { title: string; text: string; confirm: string };
}

const plain = (text: string) => ({ type: 'plain_text', text });

/** A button as a Block Kit `button` element. */
export function buttonElement(button: Button): SlackBlock {
  return {
    type: 'button',
    action_id: actionId(button.action),
    text: plain(button.label),
    ...(button.value ? { value: encodeValue(button.value) } : {}),
    ...(button.url ? { url: button.url } : {}),
    ...(button.style ? { style: button.style } : {}),
    ...(button.confirm ? { confirm: { title: plain(button.confirm.title), text: plain(button.confirm.text), confirm: plain(button.confirm.confirm), deny: plain('Not now') } } : {}),
  };
}

/** The longest text a section block holds. A message is never that long, but Slack refuses one that is. */
const MAX_SECTION = 3000;

/** A message's blocks: its text as a section, then its buttons, when it has any. */
export function messageBlocks(markup: string, buttons: readonly Button[]): SlackBlock[] {
  const section: SlackBlock = { type: 'section', text: { type: 'mrkdwn', text: markup.slice(0, MAX_SECTION) } };
  return buttons.length === 0 ? [section] : [section, { type: 'actions', block_id: ACTIONS_BLOCK_ID, elements: buttons.map(buttonElement) }];
}

/** A line under a message, in small type: what became of its buttons. */
const contextBlock = (line: string): SlackBlock => ({ type: 'context', elements: [{ type: 'mrkdwn', text: slackEscape(line).slice(0, MAX_SECTION) }] });

/** Text as Slack reads it, where these three characters would otherwise be read as markup. */
const slackEscape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * A message's blocks once its buttons are done with: the blocks it had, as Slack sent them with
 * the press, without the buttons, and the lines saying why under them. A message Slack sent no
 * blocks of keeps its text.
 */
export function blocksWithout(blocks: unknown, fallbackText: string, lines: readonly string[]): SlackBlock[] {
  const kept = (Array.isArray(blocks) ? blocks : []).filter(
    (block): block is SlackBlock => typeof block === 'object' && block !== null && typeof (block as { type?: unknown }).type === 'string' && (block as { type: string }).type !== 'actions',
  );
  return [...(kept.length > 0 ? kept : messageBlocks(fallbackText, [])), ...lines.map(contextBlock)];
}

// Which buttons a message carries

const stageName = (stage: string) => ((STAGES as readonly string[]).includes(stage) ? STAGE_LABELS[stage as Stage] : stage);

/**
 * The stage the Advance button starts after a finished job: the one `factory:auto` would
 * chain to (refine to plan, plan to implement, implement to review), as a person adding that
 * stage's tag would. None after triage, review and the stages outside the chain, and none for
 * a plan that is approved by moving its work item to Approved: Approve is its button.
 */
export function advanceStage(job: Pick<JobRow, 'stage' | 'status'>, after: FinishedAfter): Stage | null {
  if (job.status !== 'succeeded' || !after.awaitingPerson || !(STAGES as readonly string[]).includes(job.stage)) {
    return null;
  }
  if (job.stage === 'plan' && after.plan?.approval === 'state') {
    return null;
  }
  return nextAutoStage(job.stage as Stage);
}

/**
 * The buttons on the message about a finished job, which is posted in its work item's thread:
 * Retry on a failed one; on one that succeeded and left the work item for a person, Approve
 * (with the plan's link beside it) for a plan waiting in a Draft Plan, or Advance to the next
 * stage. None without `after`, the worker's word on the job.
 */
export function jobButtons(job: Pick<JobRow, 'id' | 'workItemId' | 'stage' | 'status'>, after: FinishedAfter | undefined): Button[] {
  if (!after) {
    return [];
  }
  const base = { job: job.id, item: job.workItemId };
  if (job.status === 'failed') {
    return [{ action: 'retry', label: `Retry ${stageName(job.stage)}`, value: base }];
  }
  const plan = after.plan;
  if (job.status === 'succeeded' && after.awaitingPerson && job.stage === 'plan' && plan?.approval === 'state') {
    return approveButtons(job, plan);
  }
  const next = advanceStage(job, after);
  return next ? [{ action: 'advance', label: `Start ${STAGE_LABELS[next]}`, value: { ...base, stage: next }, style: 'primary' }] : [];
}

/**
 * The buttons on a notice about a Feature run: Retry, on a run that stopped at a story whose last
 * job failed, which resumes the run at that story as putting factory:implement back does. None
 * otherwise: the notice says what a person does.
 */
export function featureRunButtons(about: FeatureRunNotice): Button[] {
  if (about.kind !== 'stopped' || !about.retry) {
    return [];
  }
  return [{ action: 'retry', label: `Retry the Feature run at #${about.story.id}`, value: { job: about.retry.jobId, item: about.retry.workItemId } }];
}

/** Approve, for the plan at the revision the message shows, with a link to the plan beside it. */
export function approveButtons(job: Pick<JobRow, 'id' | 'workItemId'>, plan: { id: number; type: string; rev: number; url: string }): Button[] {
  const name = `${plan.type} #${plan.id}`;
  return [
    {
      action: 'approve-plan',
      label: 'Approve plan',
      value: { job: job.id, item: job.workItemId, plan: plan.id, rev: plan.rev },
      style: 'primary',
      confirm: { title: 'Approve the plan?', text: `${name} is moved to Approved as it stands at revision ${plan.rev}, and Implement starts from it. Read it first: it is in Azure DevOps.`, confirm: 'Approve' },
    },
    { action: 'open-plan', label: `Open ${name}`, url: plan.url },
  ];
}

/** The line added under a plan job's message when it has the Approve button: where the plan is, as a link. */
export function planLine(plan: NonNullable<FinishedAfter['plan']>): string {
  return `The plan is <${plan.url}|${slackEscape(`${plan.type} #${plan.id}`)}>, at revision ${plan.rev}: read it there before you approve it.`;
}

// The message a running job has

/**
 * What is posted in a work item's thread when one of its jobs starts, on a Slack app channel
 * only: the stage, the work item, and the job's page. It carries a Cancel button until the job
 * ends.
 */
export function startedNotice(job: Pick<JobRow, 'id' | 'project' | 'workItemId' | 'workItemTitle' | 'workItemType' | 'stage'>, { dashboardUrl, organizationUrl }: NoticeAddresses): Notice {
  const label = workItemLabel(job.workItemType, job.workItemId);
  const name = `${label}${job.workItemTitle ? ` ${job.workItemTitle}` : ''}`;
  const itemUrl = workItemUrl(organizationUrl, job.project, job.workItemId);
  return {
    title: [`${stageName(job.stage)} started: `, itemUrl ? { text: name, url: itemUrl, button: `Open ${label}` } : name],
    text: 'The factory is working on it.',
    url: dashboardUrl ? `${dashboardUrl}/#/jobs/${job.id}` : undefined,
  };
}

export const cancelButton = (job: Pick<JobRow, 'id' | 'workItemId' | 'stage'>): Button => ({
  action: 'cancel',
  label: `Cancel ${stageName(job.stage)}`,
  value: { job: job.id, item: job.workItemId },
  style: 'danger',
  confirm: { title: 'Cancel the job?', text: `The ${stageName(job.stage)} job is stopped where it is, and its work item let go.`, confirm: 'Cancel the job' },
});

/** When, in minutes and UTC: `2026-11-27 10:05 UTC`. */
export const at = (time: number) => `${new Date(time).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

const ENDED: Record<string, string> = { succeeded: 'finished', failed: 'failed', cancelled: 'was cancelled' };

/** The line that replaces a running job's Cancel button once the job has ended; null while it has not. */
export function endedLine(job: Pick<JobRow, 'status' | 'finishedAt'>): string | null {
  const how = ENDED[job.status];
  return how ? `The job ${how}${job.finishedAt === null ? '' : `, ${at(job.finishedAt)}`}.` : null;
}

// Who pressed

/** Who pressed a button, as the factory names them: their name in Slack and their email. */
export interface SlackPerson {
  teamId: string;
  userId: string;
  name: string;
  /** Lower case. */
  email: string;
}

/** A person as their name and email: `Ana Lima (ana@example.com)`. */
export const personName = (person: Pick<SlackPerson, 'name' | 'email'>) => (person.name && person.name.toLowerCase() !== person.email ? `${person.name} (${person.email})` : person.email);

/**
 * Who pressed, from what `users.info` said of them, or why the factory will not act on it: a
 * bot, a deactivated account, someone who is not a full member of the factory's workspace (a
 * guest, of one channel or several, or someone of another organisation in a Slack Connect
 * channel, whose own workspace is not the app's), or one without an email address that Slack
 * says is confirmed. A press names the workspace it came through, not the presser's own,
 * so membership is judged by the user's `team_id`, whatever the list of people
 * allowed to start jobs says. The email is what that list is matched against.
 */
export function slackPerson(
  workspace: { id: string; name: string },
  user: Pick<SlackUser, 'id' | 'name' | 'email' | 'emailConfirmed' | 'isBot' | 'deleted' | 'teamId' | 'restricted' | 'ultraRestricted' | 'stranger'>,
): { person: SlackPerson } | { problem: string } {
  if (user.isBot || user.deleted) {
    return { problem: `A press by ${user.isBot ? 'a bot' : 'a deactivated account'} is not acted on. Nothing was done.` };
  }
  const members = `Only full members of ${workspace.name || "the factory's Slack workspace"} may use the factory's buttons`;
  if (user.stranger || user.restricted === true || user.ultraRestricted === true || (user.teamId !== null && user.teamId !== workspace.id)) {
    return { problem: `${members}; nothing was done.` };
  }
  if (user.teamId === null || user.restricted === null || user.ultraRestricted === null) {
    return { problem: `${members}, and Slack did not say whether you are one; nothing was done.` };
  }
  if (!user.email || user.emailConfirmed !== true) {
    return {
      problem: `Slack did not give the factory a confirmed email address for your account${user.email ? ' (it says the address is not confirmed)' : ''}, so it cannot tell whether you may do this. Nothing was done.`,
    };
  }
  return { person: { teamId: workspace.id, userId: user.id, name: user.name, email: user.email.toLowerCase() } };
}

/** What a press did, said under the message in place of its buttons. */
export function pressedLine(action: PressAction, person: Pick<SlackPerson, 'name' | 'email'>, time: number, detail: { stage?: Stage; rev?: number; outcome?: 'cancelling' | 'cancelled' } = {}): string {
  const who = personName(person);
  switch (action) {
    case 'approve-plan':
      return `Approved in Slack by ${who} at revision ${detail.rev ?? '?'}, ${at(time)}. Implement starts by itself.`;
    case 'advance':
      return `${who} started ${detail.stage ? STAGE_LABELS[detail.stage] : 'the next stage'} from Slack, ${at(time)}.`;
    case 'retry':
      return `${who} retried it from Slack, ${at(time)}.`;
    case 'cancel':
      return `${who} cancelled the job from Slack, ${at(time)}${detail.outcome === 'cancelling' ? ': it stops shortly' : ''}.`;
  }
}

// Reading a press

/** A button press, as the factory reads it from a `block_actions` payload. */
export interface BlockActionsPress {
  teamId: string;
  appId: string;
  userId: string;
  channelId: string;
  messageTs: string;
  /** The message's blocks as Slack holds them, to put back without the buttons. */
  blocks: unknown;
  text: string;
  responseUrl: string | null;
  actionId: string;
  value: string | null;
}

const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined);
const str = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/**
 * A press of a button on a message, from the payload of an `interactive` envelope, as Slack
 * documents `block_actions`; null for any other payload, or one without what a press needs.
 * Only the first action is read: a press of one button sends one.
 */
export function readBlockActions(payload: unknown): BlockActionsPress | null {
  if (field(payload, 'type') !== 'block_actions') {
    return null;
  }
  const action = (field(payload, 'actions') as unknown[] | undefined)?.[0];
  const container = field(payload, 'container');
  const message = field(payload, 'message');
  const teamId = str(field(field(payload, 'team'), 'id')) ?? str(field(field(payload, 'user'), 'team_id'));
  const appId = str(field(payload, 'api_app_id'));
  const userId = str(field(field(payload, 'user'), 'id'));
  const channelId = str(field(container, 'channel_id')) ?? str(field(field(payload, 'channel'), 'id'));
  const messageTs = str(field(container, 'message_ts')) ?? str(field(message, 'ts'));
  const id = str(field(action, 'action_id'));
  if (!teamId || !appId || !userId || !channelId || !messageTs || !id || field(container, 'type') !== 'message') {
    return null;
  }
  return {
    teamId,
    appId,
    userId,
    channelId,
    messageTs,
    blocks: field(message, 'blocks'),
    text: str(field(message, 'text')) ?? '',
    responseUrl: str(field(payload, 'response_url')),
    actionId: id,
    value: str(field(action, 'value')),
  };
}

/** Why a press's `response_url` is not posted to, or null when it is one of Slack's. */
export function responseUrlProblem(value: string): string | null {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url && url.protocol === 'https:' && url.hostname === 'hooks.slack.com' && url.pathname.startsWith('/actions/') && !url.username && !url.password
    ? null
    : "the press's response address is not one of Slack's";
}

/**
 * What is posted in the thread when a plan was edited after the message that offered it for
 * approval: that it was not approved, and its link, to read it again. It carries Approve for
 * the revision the plan is at now (`approveButtons`).
 */
export function planOfferedAgain(plan: { id: number; type: string; rev: number; url: string; editedAt: number }): Notice {
  const name = `${plan.type} #${plan.id}`;
  return {
    title: `${name} was edited after it was offered for approval`,
    text: [`It was edited at revision ${plan.editedAt}, so it was not approved. Read it again: `, { text: name, url: plan.url, button: `Open ${name}` }, `, now at revision ${plan.rev}.`],
  };
}
