// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_BRAND_NAME } from '@sigil-factory/shared';
import { literalText, NOTICE_OPENINGS, USAGE_LIMIT_OPENING } from '../stages/feedback.js';

/**
 * The notices the factory posts on a work item outside a stage's result: that a stage was
 * cancelled, failed, is waiting for Claude or was not started, and the link to the job.
 * Each is a sentence with no I/O. `name` is what the deployment calls the factory; it is
 * an administrator's text inside Markdown, so it goes in as `literalText` makes it, and
 * "Sigil Factory" is unchanged by that.
 *
 * A notice is told from a person's comment by the marker it is posted with; only a notice
 * from before the marker existed is known by how it begins, `NOTICE_OPENINGS`. See
 * `isFactoryComment` in `stages/feedback.ts`.
 */

/** Where the deployment's name is read from: the settings, in the running factory. */
export type FactoryName = () => string | Promise<string>;

/**
 * The deployment's name for one job or one action. A name that cannot be read is no reason
 * to lose the comment it would have gone into, so the default is used and `onError` is told.
 */
export async function factoryNameFrom(read: FactoryName | undefined, onError: (error: unknown) => void): Promise<string> {
  try {
    return (await read?.()) ?? DEFAULT_BRAND_NAME;
  } catch (error) {
    onError(error);
    return DEFAULT_BRAND_NAME;
  }
}

/** How a notice begins: the factory's name, then one of `NOTICE_OPENINGS`, which old notices are known by. */
export const noticeOpening = (name: string, opening: keyof typeof NOTICE_OPENINGS) => `${literalText(name)} ${NOTICE_OPENINGS[opening]}`;

/** A running job that was stopped. */
export const stageCancelledComment = (name: string, stage: string) => `${noticeOpening(name, 'cancelled')}**${stage}** stage.`;

/** A running job cancelled because the service was stopping, for an upgrade or a restart. */
export const stageStoppedComment = (name: string, stage: string, triggerTag: string) =>
  `${noticeOpening(name, 'cancelled')}**${stage}** stage because the service was stopping, for an upgrade or a restart. Re-add the \`${triggerTag}\` tag to run it again.`;

/** What a job cancelled at a stop records as its reason. */
export const STOPPED_ERROR = 'Cancelled because the factory was stopping.';

/** A running job cancelled because the drain before a stop reached its deadline first. */
export const stageDrainDeadlineComment = (name: string, stage: string, triggerTag: string) =>
  `${noticeOpening(name, 'cancelled')}**${stage}** stage because the factory was draining before a stop or an upgrade, and the drain's deadline passed before the job finished. Re-add the \`${triggerTag}\` tag to run it again.`;

/** What a job cancelled at a drain's deadline records as its reason. */
export const DRAIN_DEADLINE_ERROR = "Cancelled because the drain's deadline passed before the job finished.";

/** A queued job that was cancelled from the dashboard before it ran. */
export const cancelledBeforeStartComment = (name: string, stage: string, user: string) =>
  `${noticeOpening(name, 'cancelled')}**${stage}** stage before it started, at the request of ${user}.`;

/** A job put back in the queue because Claude is out of capacity for now. `retryAt` is a time of day as text. */
export const usageLimitComment = (name: string, stage: string, retryAt: string, tries: number) =>
  `${USAGE_LIMIT_OPENING}**${stage}** stage. ${literalText(name)} will try again at about ${retryAt}, and up to ${tries} times in all before giving up.`;

/** A job that failed, with the reason and how to try again. */
export const stageFailedComment = (name: string, stage: string, error: string, triggerTag: string) =>
  `${noticeOpening(name, 'failed')}**${stage}** stage.\n\n${error}\n\nRe-add the \`${triggerTag}\` tag to retry.`;

/**
 * A stage whose job could not be stored after the work item was claimed, when the item's tags
 * could not be put back either: it may still carry the running tag, which would keep the
 * trigger from being acted on, and its trigger is gone.
 */
export const notQueuedComment = (name: string, stage: string, triggerTag: string, runningTag: string) =>
  `${noticeOpening(name, 'notQueued')}**${stage}** stage: its job could not be stored, and the work item's tags could not be put back as they were.\n\nIf the work item still has the \`${runningTag}\` tag, remove it. Then add the \`${triggerTag}\` tag again to try again.`;

/** How a refusal to start a stage begins; the reason follows a colon. */
export const notStartedLead = (name: string, stage: string) => `${noticeOpening(name, 'notStarted')}**${stage}**`;

/** Why a trigger was refused for who added it: `adder` is who the history names, or null when it names nobody. */
export const notAllowedComment = (name: string, stage: string, adder: { name: string } | null) =>
  `${notStartedLead(name, stage)}: ${adder?.name ?? 'the user who added the tag'} is not on the list of people allowed to trigger the factory.`;

/**
 * Why a trigger on a work item tagged `factory:auto` was refused, when the repo's settings do
 * not allow it (`allowFactoryAuto`): what was not started, and how to run the stage anyway.
 * `name` is what the deployment calls the factory.
 */
export const factoryAutoRefusal = (name: string, stage: string, tag: string, repo: string) =>
  [
    `${notStartedLead(name, stage)}: this work item is tagged \`factory:auto\`, and the factory is set not to chain stages by itself for the repo "${repo}".`,
    '',
    `To run the stage on its own, remove the \`factory:auto\` tag and add the \`${tag}\` tag again. Or an administrator can switch "Work items tagged factory:auto" back on for this repo, its project or the whole factory.`,
  ].join('\n');

/** A comment with the link to its job in the dashboard under it, when the dashboard's address is known. */
export const withJobLink = (comment: string, url: string | null, name: string) => (url ? `${comment}\n\n[Open this job in ${literalText(name)}](${url})` : comment);
