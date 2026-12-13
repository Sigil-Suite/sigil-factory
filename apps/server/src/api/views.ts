// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import {
  CREDENTIAL_NAMES,
  dayContaining,
  isReferenceSuiteJob,
  type AdoCredentialChoice,
  type AnalyticsView,
  type AuditEntryView,
  type CredentialTestResult,
  type CredentialView,
  type DrainState,
  type HealthView,
  type JobDetailView,
  type JobPlanView,
  type JobEventView,
  type JobFeatureRun,
  type JobStatus,
  type JobView,
  type JobWaitView,
  type LimitsView,
  LOGO_ROUTES,
  type LogoTheme,
  type Overview,
  RETENTION_MINIMUM_DAYS,
  REVIEW_SEVERITIES,
  type ReviewSeverity,
  type RetentionPeriods,
  type RetentionRun,
  type RetentionView,
  type ScopeValues,
  type SetupStatus,
  type Stage,
  TURN_LIMIT_KEYS,
  turnLimitOf,
  turnLimitSetting,
  type WorkItemDetailView,
  type WorkItemList,
  type WorkItemSummary,
  type ZoneDay,
  zoneInEffect,
} from '@sigil-factory/shared';
import { BEARER_REFUSED } from '../ado/client.js';
import { ADO_CREDENTIAL_NAMES } from '../credentials/choices.js';
import type { ReaderAccess } from '../credentials/reader-access.js';
import type { AuditRow, JobEventRow, JobPlan, JobRow } from '../db/schema.js';
import { retentionNotes } from '../retention/policy.js';
import { agentToldView } from '../records/record.js';
import { isStage } from '../stages/definitions.js';

/**
 * The dashboard API's responses, built from stored rows by functions with no I/O. Route
 * handlers fetch the rows and call one of these.
 */

/** Where the logo of `theme` is read from. The version is part of the address so that a new logo is not served from a cache. */
export const logoUrl = (theme: LogoTheme, version: string): string => `${LOGO_ROUTES[theme].read}?v=${encodeURIComponent(version)}`;

/** A job as the API gives it. The Feature run it is part of is named only by `jobViewIn`, which is given the runs. */
export function jobView(job: JobRow): JobView {
  return {
    id: job.id,
    project: job.project,
    workItemId: job.workItemId,
    workItemTitle: job.workItemTitle,
    workItemType: job.workItemType,
    repo: job.repo,
    stage: job.stage as Stage,
    status: job.status as JobStatus,
    triggeredBy: job.triggeredBy,
    triggerTag: job.triggerTag,
    automatic: job.automatic,
    model: job.model,
    promptVersion: job.promptVersion,
    repoCommit: job.repoCommit,
    sessionId: job.sessionId,
    branch: job.branch,
    pullRequestId: job.pullRequestId,
    error: job.error,
    costUsd: job.costUsd,
    inputTokens: job.inputTokens,
    outputTokens: job.outputTokens,
    cacheReadTokens: job.cacheReadTokens,
    cacheWriteTokens: job.cacheWriteTokens,
    numTurns: job.numTurns,
    durationMs: job.durationMs,
    peakMemoryMb: job.peakMemoryMb,
    cpuSeconds: job.cpuSeconds,
    attempts: job.attempts,
    notBefore: job.notBefore,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    referenceRunId: job.referenceRunId,
    featureRun: null,
    waiting: jobWaitView(job),
  };
}

/**
 * What a job waits for, as the API gives it: only for a job that is running and recorded as
 * waiting, with what it waits for. A wait is the server's record (`jobs.waiting_since`,
 * `jobs.waiting_for`), never worked out from the transcript.
 */
export function jobWaitView(job: Pick<JobRow, 'status' | 'waitingSince' | 'waitingFor'>): JobWaitView | null {
  if (job.status !== 'running' || job.waitingSince === null || job.waitingFor === null) {
    return null;
  }
  return { for: job.waitingFor.kind, since: job.waitingSince, until: job.waitingFor.until, run: job.waitingFor.run };
}

/** A job as the API gives it, with the Feature run it is part of, from the runs read for its page (by ID). */
export const jobViewIn = (job: JobRow, runs: ReadonlyMap<string, JobFeatureRun>): JobView => ({ ...jobView(job), featureRun: job.featureRunId === null ? null : (runs.get(job.featureRunId) ?? null) });

/** The address of a work item in Azure DevOps, or null when the organization is not known. */
export const workItemUrl = (organizationUrl: string | null, project: string, workItemId: number) =>
  organizationUrl ? `${organizationUrl}/${encodeURIComponent(project)}/_workitems/edit/${workItemId}` : null;

/** The address of a pull request in Azure DevOps, or null when there is none or the organization is not known. */
export const pullRequestUrl = (organizationUrl: string | null, project: string, repo: string, pullRequestId: number | null) =>
  organizationUrl && pullRequestId ? `${organizationUrl}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}/pullrequest/${pullRequestId}` : null;

/** The plan's work item a job wrote or built from, with the pages of the work items in Azure DevOps; null for a job that kept none. */
export function jobPlanView(plan: JobPlan | null, project: string, organizationUrl: string | null): JobPlanView | null {
  if (!plan) {
    return null;
  }
  if (plan.role === 'comment') {
    return { role: 'comment' };
  }
  return {
    role: plan.role,
    id: plan.id,
    type: plan.type,
    rev: plan.rev,
    state: plan.state,
    url: workItemUrl(organizationUrl, project, plan.id),
    superseded: plan.superseded ? { ...plan.superseded, url: workItemUrl(organizationUrl, project, plan.superseded.id) } : null,
  };
}

/**
 * One job with its limits and its links into Azure DevOps, and what its agent was told, from
 * the stored texts the job refers to (`texts`). For a rerun with feedback, the earlier job is
 * named only while its record is still kept.
 */
export function jobDetailView(
  job: JobRow,
  organizationUrl: string | null,
  maxCostUsd: number | null,
  previousJobKept = false,
  texts: ReadonlyMap<string, string> = new Map(),
  inForce: Pick<ScopeValues, TurnLimitKey> | null = null,
): JobDetailView {
  return {
    ...jobView(job),
    maxTurns: jobTurnLimit(job, inForce),
    maxCostUsd,
    workItemUrl: workItemUrl(organizationUrl, job.project, job.workItemId),
    pullRequestUrl: pullRequestUrl(organizationUrl, job.project, job.repo, job.pullRequestId),
    plan: jobPlanView(job.plan, job.project, organizationUrl),
    transcriptRemovedAt: job.transcriptRemovedAt,
    rerun: job.feedbackComments === null ? null : { feedbackComments: job.feedbackComments, previousJobId: previousJobKept ? job.previousJobId : null },
    told: agentToldView(job, texts),
    safetyCritical: ranSafetyCritical(job),
    reviewPostSeverity: ranReviewPostSeverity(job),
    holdoutOutputKept: job.holdoutOutput !== null,
  };
}

type TurnLimitKey = (typeof TURN_LIMIT_KEYS)[Stage];

/**
 * A job's turn limit: given the values in force for its repo now (`inForce`), as for a job
 * that has not started, the limit there, which it will be read with when it starts; otherwise
 * the one in the settings kept with it, which it ran with; and for a job kept without one, from
 * before the limits were settings, its stage's built-in limit. 0 for a stage the factory does
 * not know.
 */
export function jobTurnLimit(job: Pick<JobRow, 'stage' | 'settings'>, inForce: Pick<ScopeValues, TurnLimitKey> | null): number {
  if (!isStage(job.stage)) {
    return 0;
  }
  if (inForce) {
    return turnLimitOf(inForce, job.stage);
  }
  const kept = (job.settings?.values as Record<string, unknown> | undefined)?.[TURN_LIMIT_KEYS[job.stage]];
  return typeof kept === 'number' && Number.isInteger(kept) && kept > 0 ? kept : turnLimitSetting(job.stage).default;
}

/** Whether the settings a job started with, as kept with it, had its repo safety-critical. A job with none kept was not. */
const ranSafetyCritical = (job: Pick<JobRow, 'settings'>) => (job.settings?.values as { safetyCritical?: unknown } | undefined)?.safetyCritical === true;

/** The lowest severity a review posts, by the settings a job started with, as kept with it: High for a job with none kept, or kept from before the setting. */
const ranReviewPostSeverity = (job: Pick<JobRow, 'settings'>): ReviewSeverity => {
  const from = (job.settings?.values as { reviewPostSeverity?: unknown } | undefined)?.reviewPostSeverity;
  return REVIEW_SEVERITIES.includes(from as ReviewSeverity) ? (from as ReviewSeverity) : 'high';
};

export const jobEventView = (event: JobEventRow): JobEventView => ({ seq: event.seq, type: event.type, payload: event.payload, createdAt: event.createdAt });

/** What changes about a job while it runs, as one string, so the live stream can tell when to send the job again: its wait and the run it waits for among them. */
export const jobStreamState = (job: JobRow) => `${job.status}/${job.numTurns}/${job.costUsd}/${job.attempts}/${job.waitingSince ?? ''}/${job.waitingFor?.run ?? ''}`;

/** A job's transcript events as written to an export file, with times as text. */
export const jobExportEvents = (events: JobEventRow[]) => events.map((event) => ({ seq: event.seq, type: event.type, at: new Date(event.createdAt).toISOString(), payload: event.payload }));

/** Jobs as rows of an export file: every time as ISO text, and empty where there is none. */
export function jobExportRows(jobs: JobView[]) {
  const iso = (time: number | null) => (time === null ? '' : new Date(time).toISOString());
  return jobs.map((job) => ({ ...job, createdAt: iso(job.createdAt), startedAt: iso(job.startedAt), finishedAt: iso(job.finishedAt), notBefore: iso(job.notBefore) }));
}

/** The title a work item was last seen with: the newest job that recorded one. */
const latestTitle = (history: JobRow[]) => [...history].reverse().find((job) => job.workItemTitle)?.workItemTitle ?? null;

/** The type a work item was last seen with: the newest job that recorded one. */
const latestType = (history: JobRow[]) => [...history].reverse().find((job) => job.workItemType)?.workItemType ?? null;

/**
 * One line of the work items screen, from the item's totals and its jobs, oldest first.
 * Null when the item has no jobs or its latest job is for a stage this version does not know.
 */
export function workItemSummary(row: { project: string; workItemId: number; jobs: number; costUsd: number; lastActivityAt: number }, history: JobRow[]): WorkItemSummary | null {
  const latest = history.at(-1);
  if (!latest || !isStage(latest.stage)) {
    return null;
  }
  return {
    ...row,
    title: latestTitle(history),
    type: latestType(history),
    repo: latest.repo,
    latest: { id: latest.id, stage: latest.stage, status: latest.status as JobStatus, automatic: latest.automatic, notBefore: latest.notBefore },
    referenceRunId: history.find(isReferenceSuiteJob)?.referenceRunId ?? null,
  };
}

/**
 * The work items screen's list: one line for each row, from the jobs of all of them, each
 * item's oldest first. An item the list leaves out (see `workItemSummary`) is not counted
 * in the total either, so that the total is more than the list holds only when there are
 * items past the list's limit.
 */
export function workItemListView(rows: Parameters<typeof workItemSummary>[0][], jobsOfRows: JobRow[], total: number): WorkItemList {
  const key = (item: { project: string; workItemId: number }) => JSON.stringify([item.project, item.workItemId]);
  const histories = new Map<string, JobRow[]>();
  for (const job of jobsOfRows) {
    histories.set(key(job), [...(histories.get(key(job)) ?? []), job]);
  }
  const items = rows.map((row) => workItemSummary(row, histories.get(key(row)) ?? [])).filter((item) => item !== null);
  return { items, total: total - (rows.length - items.length) };
}

/** A work item with every job run for it, oldest first. Null when there are none. */
export function workItemDetailView(project: string, history: JobRow[], organizationUrl: string | null): WorkItemDetailView | null {
  const latest = history.at(-1);
  if (!latest) {
    return null;
  }
  return {
    project,
    workItemId: latest.workItemId,
    title: latestTitle(history),
    type: latestType(history),
    repo: latest.repo,
    workItemUrl: workItemUrl(organizationUrl, project, latest.workItemId),
    costUsd: history.reduce((sum, job) => sum + job.costUsd, 0),
    jobs: history.map(jobView),
  };
}

/** What the routes need to know about the factory, running or not. */
export interface FactorySnapshot {
  running: boolean;
  /** Why it is not running; null while it is. */
  reason: string | null;
  concurrency: number;
  pollIntervalMs: number;
  busy: number;
  lastPoll: { finishedAt: number; errors: number } | null;
  lastDiscovery: { finishedAt: number; projects: number; repos: number; errors: number } | null;
}

export function overviewView(parts: {
  running: number;
  /** How many of the running jobs wait without a place. */
  waiting: number;
  queued: number;
  /** Real work's jobs that finished today: the reference suite's are left out. */
  today: { succeeded: number; failed: number; costUsd: number };
  /** What the reference suite's jobs that finished today cost. */
  referenceSuiteToday: number;
  paused: boolean;
  drain: DrainState | null;
  factory: FactorySnapshot;
  /** The factory's time zone as stored, null while none is set; today is counted in it, or in UTC. */
  timeZone: string | null;
}): Overview {
  return {
    running: parts.running,
    waiting: parts.waiting,
    queued: parts.queued,
    succeededToday: parts.today.succeeded,
    failedToday: parts.today.failed,
    spendTodayUsd: parts.today.costUsd,
    referenceSuiteSpendTodayUsd: parts.referenceSuiteToday,
    concurrency: parts.factory.concurrency,
    paused: parts.paused,
    drain: parts.drain,
    factory: { running: parts.factory.running, reason: parts.factory.reason },
    lastPollAt: parts.factory.lastPoll?.finishedAt ?? null,
    timeZone: zoneInEffect(parts.timeZone),
    timeZoneSet: parts.timeZone !== null,
  };
}

export function healthView(parts: {
  factory: FactorySnapshot;
  capacity: HealthView['capacity'];
  paused: boolean;
  drain: DrainState | null;
  webhooks: HealthView['webhooks'];
  credentialStoreUnlocked: boolean;
  credentials: CredentialView[];
  limits: LimitsView;
  spendTodayUsd: number;
  /** The zone today's spend is counted in. */
  timeZone: string;
  queue: JobRow[];
  problems: JobRow[];
  audit: HealthView['audit'];
  /** Where each enabled project's plans go, as the factory last found; none while it is not running. */
  planTypes: HealthView['planTypes'];
  /** The connection the Slack app's button presses arrive over. */
  slack: HealthView['slack'];
}): HealthView {
  const { factory } = parts;
  return {
    factory: { running: factory.running, reason: factory.reason },
    paused: parts.paused,
    drain: parts.drain,
    workers: { busy: factory.busy, concurrency: factory.concurrency },
    capacity: parts.capacity,
    poller: { lastPollAt: factory.lastPoll?.finishedAt ?? null, intervalMs: factory.pollIntervalMs, lastErrors: factory.lastPoll?.errors ?? 0 },
    discovery: {
      lastRefreshAt: factory.lastDiscovery?.finishedAt ?? null,
      projects: factory.lastDiscovery?.projects ?? 0,
      repos: factory.lastDiscovery?.repos ?? 0,
      errors: factory.lastDiscovery?.errors ?? 0,
    },
    webhooks: parts.webhooks,
    credentialStore: parts.credentialStoreUnlocked ? 'unlocked' : 'locked',
    credentials: parts.credentials,
    limits: parts.limits,
    spendTodayUsd: parts.spendTodayUsd,
    timeZone: parts.timeZone,
    queue: parts.queue.map(jobView),
    problems: parts.problems.map(jobView),
    audit: parts.audit,
    planTypes: parts.planTypes,
    slack: parts.slack,
  };
}

/**
 * What testing an Azure DevOps credential found, in plain words: how many projects it can
 * see, or what the HTTP status of the refusal means for a token or for the service principal.
 * `status` is null when Azure DevOps could not be reached at all.
 */
export function adoTestResult(
  credential: 'pat' | 'service-principal',
  organizationUrl: string,
  found: { projects: number } | { status: number | null },
): CredentialTestResult {
  const principal = credential === 'service-principal';
  if ('projects' in found) {
    const seen = `It can see ${found.projects} ${found.projects === 1 ? 'project' : 'projects'} in ${organizationUrl}.`;
    return { outcome: 'passed', message: principal ? `Microsoft Entra issued a token for the app, and Azure DevOps accepted it. ${seen}` : `Azure DevOps accepted the token. ${seen}` };
  }
  const { status } = found;
  if (status === 401 || status === 203) {
    return { outcome: 'failed', message: principal ? `${BEARER_REFUSED}.` : 'Azure DevOps refused the token. It may have expired, been revoked, or belong to another organization.' };
  }
  if (status === 403) {
    return {
      outcome: 'failed',
      message: principal
        ? 'Azure DevOps accepted the app, but it may not list projects. Add it to the projects the factory works in, in the Contributors group.'
        : 'Azure DevOps accepted the token but it may not list projects. Check its scopes.',
    };
  }
  return { outcome: 'failed', message: `Azure DevOps could not be reached${status ? ` (it answered ${status})` : ''}.` };
}

/**
 * The outcome of testing the reader credential: a check of its access. One that can write
 * passes, with the warning: it works, and the factory still uses it. One whose access could
 * not be told fails, saying why.
 */
export function readerTestResult(access: ReaderAccess | null): CredentialTestResult {
  if (!access) {
    return { outcome: 'failed', message: 'It is not stored.' };
  }
  if (access.state === 'unknown') {
    return { outcome: 'failed', message: access.message };
  }
  const accepted = `Azure DevOps accepted it${access.owner ? ` as ${access.owner}` : ''}.`;
  return { outcome: 'passed', message: access.state === 'can-write' ? `${accepted} Warning: ${access.message}` : `${accepted} ${access.message}` };
}

/** The Azure DevOps credential in use as things stand: the chosen one when it is stored and can be read, otherwise null. There is no falling back to the other. */
export function adoCredentialInUse(choice: AdoCredentialChoice, credentials: CredentialView[]): string | null {
  const name = ADO_CREDENTIAL_NAMES[choice];
  return credentials.some((entry) => entry.name === name && entry.stored && entry.readable) ? name : null;
}

/** What is still to do before the factory can pick up its first work item. */
export function setupStatus(parts: {
  organizationUrl: string | null;
  credentials: CredentialView[];
  /** Which Azure DevOps credential was chosen; the personal access token when not given. */
  azureDevOpsChoice?: AdoCredentialChoice;
  anyoneAllowed: boolean;
  allowedUsers: string[];
  projects: { enabled: boolean; repos: { enabled: boolean }[] }[];
  factory: { running: boolean; reason: string | null };
}): SetupStatus {
  const usable = (name: string) => parts.credentials.some((entry) => entry.name === name && entry.stored && entry.readable);
  const steps = {
    organization: parts.organizationUrl !== null,
    // The step is done with the credential that was chosen: a stored token does not count while the service principal is chosen.
    azureDevOpsToken: adoCredentialInUse(parts.azureDevOpsChoice ?? 'pat', parts.credentials) !== null,
    claudeCredential: usable(CREDENTIAL_NAMES.claudeSubscriptionToken) || usable(CREDENTIAL_NAMES.claudeApiKey),
    allowedUser: parts.anyoneAllowed || parts.allowedUsers.length > 0,
    // A repo counts only when its project is switched on too.
    repoEnabled: parts.projects.some((project) => project.enabled && project.repos.some((repo) => repo.enabled)),
  };
  return { ...steps, complete: Object.values(steps).every(Boolean), factory: parts.factory };
}

export const auditEntryView = (entry: AuditRow): AuditEntryView => ({ id: entry.id, at: entry.at, actor: entry.actor, action: entry.action, target: entry.target, detail: entry.detail });

/** Audit entries as rows of an export file, with the time as ISO text. */
export const auditExportRows = (entries: AuditRow[]) => entries.map((entry) => ({ ...auditEntryView(entry), at: new Date(entry.at).toISOString() }));

/** The retention policy as the Settings screen shows it. */
export const retentionView = (periods: RetentionPeriods, lastRun: RetentionRun | null): RetentionView => ({
  periods,
  minimumDays: RETENTION_MINIMUM_DAYS,
  notes: retentionNotes(periods),
  lastRun,
});

/**
 * One entry for every day of the range, oldest first, the days being those of the factory's time zone: each job is
 * counted in the day it finished in, and a day nothing finished in has zeros. A job that finished before the first day
 * is left out. A job of the reference suite is counted apart, in `referenceSuiteCostUsd`, and not in the day's jobs or cost.
 */
export function analyticsByDay(days: readonly ZoneDay[], finished: readonly { finishedAt: number | null; costUsd: number; referenceRunId: string | null }[]): AnalyticsView['byDay'] {
  const byDay = new Map(days.map((entry) => [entry.day, { day: entry.day, jobs: 0, costUsd: 0, referenceSuiteCostUsd: 0 }]));
  for (const job of finished) {
    const total = job.finishedAt === null ? undefined : byDay.get(dayContaining(job.finishedAt, days) ?? '');
    if (!total) {
      continue;
    }
    if (isReferenceSuiteJob(job)) {
      total.referenceSuiteCostUsd += job.costUsd;
    } else {
      total.jobs += 1;
      total.costUsd += job.costUsd;
    }
  }
  return [...byDay.values()];
}
