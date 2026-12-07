// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_BRAND_NAME, STAGE_LABELS, STAGES, workItemLabel, type NotifyChannel, type NotifyEvent, type Stage } from '@sigil-factory/shared';
import { pullRequestUrl, workItemUrl } from '../api/views.js';
import type { JobRow } from '../db/schema.js';
import { isFeature } from '../orchestrator/feature-runs.js';

/**
 * What the factory says in chat, and the decisions about how it is sent, as functions with
 * no I/O: the words of a notice and its links, the body each service takes, and how the
 * notifier reads Slack's answers. The sending is in `notifier.ts` and `slack-api.ts`.
 */

/**
 * A link inside a notice's words. Slack shows `text` as the link; Teams, whose card shows
 * plain text, gives each link a button instead, called `button`.
 */
export interface NoticeLink {
  text: string;
  url: string;
  button: string;
}

/** A notice's words: plain text, or text with links in it. */
export type Rich = string | readonly (string | NoticeLink)[];

export interface Notice {
  title: Rich;
  /** One or two plain sentences. */
  text: Rich;
  /** A page in the dashboard to open, when the dashboard's address is known. */
  url?: string;
}

/** The words of a notice without their links: what a plain-text reader of it sees. */
export const plainText = (rich: Rich): string => (typeof rich === 'string' ? rich : rich.map((part) => (typeof part === 'string' ? part : part.text)).join(''));

/** The links in a notice, in the order they are read: the title's, then the text's. */
export const noticeLinks = (notice: Notice): NoticeLink[] =>
  [notice.title, notice.text].flatMap((rich) => (typeof rich === 'string' ? [] : rich.filter((part): part is NoticeLink => typeof part !== 'string')));

/** Text as Slack reads it, where these three characters would otherwise be read as markup. */
const slackText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Words with their links in Slack's markup: `<url|text>`. */
const slackRich = (rich: Rich) => (typeof rich === 'string' ? slackText(rich) : rich.map((part) => (typeof part === 'string' ? slackText(part) : `<${part.url}|${slackText(part.text)}>`)).join(''));

/**
 * A notice as the text of one Slack message, in Slack's markup: the title in bold, the
 * text, and the link to the dashboard. `product` is what the dashboard is called in that
 * link: the deployment's own name when it has one.
 */
export function slackMarkup(notice: Notice, product: string = DEFAULT_BRAND_NAME): string {
  return [`*${slackRich(notice.title)}*`, slackRich(notice.text), notice.url ? `<${notice.url}|Open in ${slackText(product)}>` : ''].filter(Boolean).join('\n');
}

/** The request body each webhook expects for a short message with its links. */
export function payloadFor(channel: NotifyChannel, notice: Notice, product: string = DEFAULT_BRAND_NAME): unknown {
  if (channel === 'slack') {
    return { text: slackMarkup(notice, product) };
  }
  const links = noticeLinks(notice).map((link) => ({ type: 'Action.OpenUrl', title: link.button, url: link.url }));
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            { type: 'TextBlock', text: plainText(notice.title), weight: 'Bolder', wrap: true },
            { type: 'TextBlock', text: plainText(notice.text), wrap: true },
          ],
          actions: [...links, ...(notice.url ? [{ type: 'Action.OpenUrl', title: `Open in ${product}`, url: notice.url }] : [])],
        },
      },
    ],
  };
}

/**
 * The part of a `chat.postMessage` request that is the message, for a Slack app channel:
 * the same text as the webhook's, with link previews off, since every link is to a page that
 * needs a sign-in.
 */
export function slackAppMessage(notice: Notice, product: string = DEFAULT_BRAND_NAME): { text: string; unfurl_links: false; unfurl_media: false } {
  return { text: slackMarkup(notice, product), unfurl_links: false, unfurl_media: false };
}

/** Where a notice's links point: the dashboard, and the organization in Azure DevOps. Either may be unknown. */
export interface NoticeAddresses {
  dashboardUrl: string | null;
  organizationUrl: string | null;
}

/**
 * What to say about a finished job, and which event it is. Null for a job that is not finished.
 * With `chained`, a Feature's refine or plan that `factory:auto` carries on by itself (story 680)
 * says so, not that a person is needed.
 */
export function noticeForJob(job: JobRow, { dashboardUrl, organizationUrl }: NoticeAddresses, chained = false): { event: NotifyEvent; notice: Notice } | null {
  const stage = (STAGES as readonly string[]).includes(job.stage) ? STAGE_LABELS[job.stage as Stage] : job.stage;
  const label = workItemLabel(job.workItemType, job.workItemId);
  const name = `${label}${job.workItemTitle ? ` ${job.workItemTitle}` : ''}`;
  const itemUrl = workItemUrl(organizationUrl, job.project, job.workItemId);
  const item = itemUrl ? { text: name, url: itemUrl, button: `Open ${label}` } : name;
  const url = dashboardUrl ? `${dashboardUrl}/#/jobs/${job.id}` : undefined;
  if (job.status === 'failed') {
    const reason = (job.error ?? '').split('\n')[0]!.slice(0, 300);
    return { event: 'job-failed', notice: { title: [`${stage} failed: `, item], text: reason || 'The job failed.', url } };
  }
  if (job.status === 'succeeded' && job.featureRunId !== null && isFeature(job.workItemType ?? '') && (job.stage === 'refine' || job.stage === 'plan')) {
    if (chained) {
      // factory:auto carries the run on by itself: nobody is asked to act.
      return job.stage === 'refine'
        ? { event: 'job-needs-review', notice: { title: ['Refine finished: ', item], text: `The Feature carries factory:auto, so plan follows by itself and writes the proposed changes to the stories first, without waiting for anyone, in ${job.project} / ${job.repo}.`, url } }
        : { event: 'job-needs-review', notice: { title: ['Plan written: ', item], text: `The Feature carries factory:auto and plan approval is off, so implement starts by itself from the Plan as written, approved by nobody, in ${job.project} / ${job.repo}.`, url } };
    }
    // The Feature's own refine or plan: the run waits for its owner at one of a person's gates.
    return job.stage === 'refine'
      ? { event: 'job-needs-review', notice: { title: ['Refinements ready: ', item], text: `The proposed changes to the stories are on the Feature and its stories, in ${job.project} / ${job.repo}. Starting plan on the Feature applies them: add factory:plan, or start Plan here.`, url } }
      : { event: 'job-needs-review', notice: { title: ['Plan waiting for approval: ', item], text: `The Feature's Plan is written, in ${job.project} / ${job.repo}. Moving it to Approved starts implement, which builds the stories in its Build order.`, url } };
  }
  if (job.status === 'succeeded') {
    const prUrl = pullRequestUrl(organizationUrl, job.project, job.repo, job.pullRequestId);
    const pullRequest = `Pull request ${job.pullRequestId}`;
    const what = job.pullRequestId ? [' ', prUrl ? { text: pullRequest, url: prUrl, button: `Open pull request ${job.pullRequestId}` } : pullRequest, ' is ready to look at.'] : [];
    return { event: 'job-needs-review', notice: { title: [`${stage} finished: `, item], text: [`The result is on the work item, in ${job.project} / ${job.repo}.`, ...what], url } };
  }
  if (job.status === 'cancelled') {
    return { event: 'job-cancelled', notice: { title: [`${stage} cancelled: `, item], text: 'The job was stopped before it finished.', url } };
  }
  return null;
}

/** What every notice about a Feature run carries: the Feature, its run's repo, and its owner. */
interface FeatureRunAbout {
  project: string;
  repo: string;
  feature: { id: number; title: string };
  /** The Feature's owner by name, as Azure DevOps shows them; null when it is assigned to nobody. */
  owner: string | null;
}

/** What the owner of a Feature is told when its run stops at a story, or parks one (`FeatureImplementer.storyStuck`). */
export interface FeatureRunStuckNotice extends FeatureRunAbout {
  kind: 'stopped' | 'parked';
  /** The story, with its work item type. */
  story: { id: number; title: string; type: string };
  /** Why, in a line. */
  reason: string;
  /** For a park: the other stories parked with it, by ID. */
  dependents: readonly number[];
  /** For a stop at a story whose last job failed: that job, which Slack's Retry button resumes the run from. */
  retry?: { jobId: string; workItemId: number; stage: string };
}

/** What the owner of a Feature is told when its run stops with no story to blame: its Feature branch went missing, or a phase could not start. */
export interface FeatureRunStoppedNotice extends FeatureRunAbout {
  kind: 'run-stopped';
  /** The phase the run stopped in. */
  phase: string;
  /** Why, in a line. */
  reason: string;
}

/** What the owner of a Feature is told when the triage of a bug under it, which its run had made, is ready: the bug waits for their decision. */
export interface FeatureRunBugTriagedNotice extends FeatureRunAbout {
  kind: 'bug-triaged';
  /** The bug, with its work item type. */
  bug: { id: number; title: string; type: string };
  /** The triage job, whose page has its result. */
  jobId: string;
}

/** What the owner of a Feature is told when the run's pull request from the Feature branch into the default branch is open (`FeatureReviewer`). */
export interface FeatureRunPullRequestNotice extends FeatureRunAbout {
  kind: 'pull-request-open';
  pullRequest: { id: number; url: string };
}

/** What the owner of a Feature is told when `factory:auto` ran out of fix and address rounds on its pull request into the default branch with a problem left, or its address changed no file, and stopped the run (`FeatureReviewer`). */
export interface FeatureRunRoundsNotice extends FeatureRunAbout {
  kind: 'rounds';
  pullRequest: { id: number; url: string | null };
  /** The problem left, in a line. */
  reason: string;
  /** True when it stopped because the address job changed no file and left the findings for a person, before the rounds ran out. */
  left?: boolean;
}

/** A notice about a Feature run, to its owner, in the Feature's thread (`Notifier.notifyFeatureRun`). */
export type FeatureRunNotice = FeatureRunStuckNotice | FeatureRunStoppedNotice | FeatureRunBugTriagedNotice | FeatureRunPullRequestNotice | FeatureRunRoundsNotice;

/** The page of a Feature run in the dashboard, when the dashboard's address is known. */
export const featureRunPage = (dashboardUrl: string | null, project: string, featureId: number) => (dashboardUrl ? `${dashboardUrl}/#/feature-runs/${encodeURIComponent(project)}/${featureId}` : undefined);

/**
 * What to say about a Feature run: when it stops, at a story or with none to blame, or parks a
 * story, each a failure that needs a person, sent as `job-failed`; and when the triage of a bug
 * under the Feature is ready for its owner's decision, or the pull request into the default
 * branch is open, each sent as `job-needs-review`. Each goes in
 * the Feature's thread, mentioning its owner. It names the Feature's owner, the Feature and the
 * story or bug with links to them, and the reason (for `factory:auto` out of fix and address
 * rounds, the pull request), and links to the run's page in the dashboard
 * (for a triage, to the triage job's page).
 */
export function noticeForFeatureRun(about: FeatureRunNotice, { dashboardUrl, organizationUrl }: NoticeAddresses): { event: NotifyEvent; notice: Notice } {
  const link = (id: number, title: string, type: string) => {
    const label = `${type} #${id}`;
    const url = workItemUrl(organizationUrl, about.project, id);
    const text = `${label}${title ? ` ${title}` : ''}`;
    return url ? { text, url, button: `Open ${label}` } : text;
  };
  const feature = link(about.feature.id, about.feature.title, 'Feature');
  const owner = about.owner ? `${about.owner}, who owns the Feature, is needed. ` : 'The Feature has no owner. ';
  const url = featureRunPage(dashboardUrl, about.project, about.feature.id);
  if (about.kind === 'pull-request-open') {
    const label = `Pull request ${about.pullRequest.id}`;
    return {
      event: 'job-needs-review',
      notice: {
        title: ['Feature pull request open: ', feature],
        text: [
          about.owner ? `${about.owner}, who owns the Feature: ` : 'The Feature has no owner: ',
          about.pullRequest.url ? { text: label, url: about.pullRequest.url, button: `Open ${label.toLowerCase()}` } : label,
          ' from the Feature branch into the default branch is open, and the review of the whole Feature follows. Completing it is a person\'s: the factory never completes it.',
        ],
        url,
      },
    };
  }
  if (about.kind === 'bug-triaged') {
    const bug = link(about.bug.id, about.bug.title, about.bug.type);
    const decide = about.owner ? `${about.owner}, who owns the Feature, decides: ` : 'The Feature has no owner to decide: ';
    return {
      event: 'job-needs-review',
      notice: {
        title: ['Bug triage ready in a Feature run: ', feature],
        text: [bug, ` is triaged; the triage is on the bug. ${decide}set it to Active for the run to fix it after the story in progress, or leave it New and the run leaves it alone.`],
        url: dashboardUrl ? `${dashboardUrl}/#/jobs/${about.jobId}` : undefined,
      },
    };
  }
  if (about.kind === 'rounds') {
    const label = `Pull request ${about.pullRequest.id}`;
    const pullRequest = about.pullRequest.url ? { text: label, url: about.pullRequest.url, button: `Open pull request ${about.pullRequest.id}` } : label;
    return {
      event: 'job-failed',
      notice: {
        title: ['Feature run stopped: ', feature],
        text: [owner, pullRequest, ` into the default branch: ${about.reason}. ${about.left === true ? 'A review of the same commit would find the same' : 'factory:auto has used its fix and address rounds'}, and nothing more is started by itself.`],
        url,
      },
    };
  }
  if (about.kind === 'run-stopped') {
    return {
      event: 'job-failed',
      notice: { title: ['Feature run stopped: ', feature], text: [owner, `The run stopped in ${about.phase}: ${about.reason}. Nothing more of the Feature is done until factory:${about.phase} is put back on it.`], url },
    };
  }
  const story = link(about.story.id, about.story.title, about.story.type);
  if (about.kind === 'stopped') {
    return {
      event: 'job-failed',
      notice: { title: ['Feature run stopped: ', feature], text: [owner, story, ` is stuck: ${about.reason}. Nothing more of the Feature is built until factory:implement is put back on it, or the run is retried.`], url },
    };
  }
  const more = about.dependents.length === 0 ? '' : ` with ${about.dependents.length === 1 ? 'the story that depends' : `${about.dependents.length} stories that depend`} on it (${about.dependents.map((id) => `#${id}`).join(', ')})`;
  return {
    event: 'job-failed',
    notice: { title: ['Story parked in a Feature run: ', feature], text: [owner, story, ` is stuck: ${about.reason}. It is parked${more}, and the rest of the Feature is built.`], url },
  };
}

// Webhooks and Slack app channels

/** Hosts a webhook address may point at, so the factory cannot be made to post somewhere else. */
const ALLOWED_HOSTS: Record<NotifyChannel, RegExp> = {
  slack: /^hooks\.slack\.com$/i,
  teams: /(^|\.)(webhook\.office\.com|logic\.azure\.com|powerplatform\.com)$/i,
};

/** Why a webhook address cannot be used, or null when it can. */
export function webhookUrlProblem(channel: NotifyChannel, value: string): string | null {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || url.protocol !== 'https:' || url.username || url.password) {
    return 'Give the full https address of the webhook.';
  }
  if (!ALLOWED_HOSTS[channel].test(url.hostname)) {
    return channel === 'slack'
      ? 'A Slack incoming webhook address starts with https://hooks.slack.com/.'
      : 'A Teams webhook address is on webhook.office.com, logic.azure.com or powerplatform.com.';
  }
  return null;
}

/**
 * Why a value cannot be a Slack app channel, or null when it can. The channel is given by
 * its ID, which does not change when the channel is renamed: a public channel's starts with
 * C, a private one's with C or G.
 */
export function slackChannelProblem(value: string): string | null {
  return /^[CG][A-Z0-9]{6,20}$/.test(value) ? null : "Give the channel's ID, such as C0123456789, not its name: in Slack it is at the bottom of the channel's details.";
}

/**
 * Slack's errors for a reply whose thread is not there to reply to: its first message was
 * deleted, or is of a kind that cannot have replies. Slack's documentation names no error
 * for a deleted thread; these are the factory's assumption, which the live check
 * `chat-slack-app-thread-gone` tests. On one of these the notifier starts a new thread.
 */
export const THREAD_GONE_ERRORS: readonly string[] = ['thread_not_found', 'message_not_found', 'cannot_reply_to_message', 'invalid_thread_ts'];

export const threadGone = (error: string): boolean => THREAD_GONE_ERRORS.includes(error);

/**
 * Whether a message in a work item's thread mentions the person the work item is assigned to:
 * one that needs them, a result to look at or a failure. A reply notifies only those who follow
 * the thread, and the factory started it, so a mention is how its owner hears of it.
 */
export const mentionsOwner = (event: NotifyEvent | 'job-started' | 'plan-changed'): boolean => event === 'job-needs-review' || event === 'job-failed';

/** The line that mentions the work item's owner, by their Slack user ID. */
export const ownerLine = (slackUserId: string): string => `Assigned to <@${slackUserId}>.`;

/**
 * The text of the direct message a work item's owner is sent: the message's own text and lines,
 * without the mention of them, and a link to the message in its thread when there is one.
 */
export const directMessageText = (text: string, lines: readonly string[], link: string | null): string =>
  [text, ...lines, ...(link ? [`<${link}|See it in its thread>`] : [])].join('\n');

/** Whether a sign-in name can be an email address to look a Slack user up by: an app's, `<tenant>\<object id>`, cannot. */
export const lookableEmail = (signIn: string): boolean => /^[^\s@\\]+@[^\s@\\]+\.[^\s@\\]+$/.test(signIn.trim());

/** The longest the notifier waits for Slack's rate limit to pass before posting again: it waits once, inside a finished job. */
export const MAX_RETRY_WAIT_MS = 10_000;

/**
 * How long to wait before asking again, after Slack answered 429 with `Retry-After` (in
 * seconds) to attempt `attempt`, the first being 0; null to give up. Only the first attempt
 * is tried again, and only when the wait is short.
 */
export function retryWait(retryAfter: string | null, attempt: number): number | null {
  if (attempt > 0) {
    return null;
  }
  const seconds = retryAfter === null || retryAfter.trim() === '' ? 1 : Number(retryAfter);
  if (!Number.isFinite(seconds) || seconds < 0) {
    return 1000;
  }
  const wait = Math.ceil(seconds * 1000);
  return wait <= MAX_RETRY_WAIT_MS ? wait : null;
}
