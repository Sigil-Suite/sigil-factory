// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { CREDENTIAL_NAMES, FACTORY_TRIGGER, type AgentTold, type RecordSubject } from '@sigil-factory/shared';
import { readReaderCredential } from '../credentials/reader.js';
import { readServicePrincipal, type ServicePrincipal } from '../credentials/service-principal.js';
import type { AuditRow, FactoryPullRequestRow, JobEventRow, JobRow } from '../db/schema.js';
import type { PlanItem, PlanItemChange, PullRequestState } from '../orchestrator/ports.js';
import { isStage, needsPullRequest, STAGE_DEFINITIONS } from '../stages/definitions.js';

/**
 * The complete record of one change, as functions with no I/O: which jobs and audit entries
 * belong to a work item or to a pull request the factory opened, how they are put together
 * into one file, whether a stored credential's value is in it, and what the file is called.
 * `gather.ts` reads what is put together here, and `export.ts` writes the file. The format is
 * written out field by field in docs/internals.md ("The record of a change").
 */

/** The version of the record's format. Raised whenever a field is renamed, removed or changes its meaning; adding one does not. */
export const RECORD_FORMAT = 1;

/** The audit action an export is recorded under. */
export const RECORD_EXPORTED_ACTION = 'export.record' as const;

/** The factory's own version and the commit it was built from, as its install package says; null where nothing says. */
export interface FactoryVersion {
  version: string | null;
  commit: string | null;
}

/** Everything the record is made from, as the edge read it. */
export interface RecordInput {
  subject: RecordSubject;
  /** The factory's record of the pull request, for a pull request's record. */
  pullRequest?: FactoryPullRequestRow;
  /** The jobs that touched the subject, in any order. */
  jobs: JobRow[];
  /** Each job's stored transcript, by job ID, in order. */
  events: ReadonlyMap<string, JobEventRow[]>;
  /** The stored texts the jobs refer to, by SHA-256. */
  texts: ReadonlyMap<string, string>;
  /** Audit entries that may be about the subject; `auditAbout` decides which are. */
  audit: AuditRow[];
  /** The factory pull requests of the work item, for a work item's record: entries about them are about it too. */
  pullRequests: Pick<FactoryPullRequestRow, 'project' | 'repo' | 'pullRequestId'>[];
  factory: FactoryVersion;
  exportedAt: number;
  exportedBy: string;
  /** What was read from Azure DevOps for the record, or why nothing was. */
  azureDevOps?: AzureDevOpsRead;
}

/** What the record reads from Azure DevOps when it is exported: the plans' work items with their history, and the pull requests' reviewers and who closed them. */
export type AzureDevOpsRead =
  | { read: true; at: number; plans: { item: PlanItem; changes: PlanItemChange[] }[]; pullRequests: { project: string; repo: string; pullRequestId: number; state: PullRequestState }[] }
  | { read: false; why: string };

/** A plan's work item as the record holds it: every revision, and each approval among them. */
export interface RecordPlan {
  id: number;
  type: string;
  title: string;
  state: string;
  url: string;
  /** Every revision, oldest first: when, by whom, the state it moved to, and whether it changed the text. */
  revisions: { rev: number; at: string; by: string | null; state: { from: string | null; to: string } | null; edited: boolean }[];
  /** Each move to Approved, oldest first. */
  approvals: { rev: number; at: string; by: string | null }[];
}

/** A pull request as Azure DevOps had it when the record was exported: its reviewers' votes, and who completed or abandoned it. */
export interface RecordPullRequest {
  project: string;
  repo: string;
  pullRequestId: number;
  status: string;
  reviewers: { name: string; uniqueName: string; vote: number }[];
  closed: { by: string; at: string } | null;
}

/** What the record says it read from Azure DevOps, and when; or that it read nothing, and why. */
export type RecordAzureDevOps = { read: true; at: string; plans: RecordPlan[]; pullRequests: RecordPullRequest[] } | { read: false; why: string };

/** Why a record holds nothing from Azure DevOps when no read was asked for. */
export const NOT_READ = 'Azure DevOps was not read for this record.';

/** What was read from Azure DevOps, as the record holds it. */
export function recordAzureDevOps(read: AzureDevOpsRead | undefined): RecordAzureDevOps {
  if (!read) {
    return { read: false, why: NOT_READ };
  }
  if (!read.read) {
    return read;
  }
  const name = (by: PlanItemChange['by']) => by?.name ?? null;
  return {
    read: true,
    at: iso(read.at),
    plans: read.plans.map(({ item, changes }) => ({
      id: item.id,
      type: item.type,
      title: item.title,
      state: item.state,
      url: item.url,
      revisions: changes.map((change) => ({ rev: change.rev, at: change.at, by: name(change.by), state: change.state, edited: change.edited })),
      approvals: changes.filter((change) => change.state?.to.toLowerCase() === 'approved').map((change) => ({ rev: change.rev, at: change.at, by: name(change.by) })),
    })),
    pullRequests: read.pullRequests.map(({ project, repo, pullRequestId, state }) => ({
      project,
      repo,
      pullRequestId,
      status: state.status,
      reviewers: state.reviewers.map((reviewer) => ({ name: reviewer.name, uniqueName: reviewer.uniqueName, vote: reviewer.vote })),
      closed: state.closed ? { by: state.closed.by.uniqueName || state.closed.by.name, at: state.closed.at } : null,
    })),
  };
}

/** How a job came to be queued. */
export type TriggerHow = 'tag' | 'dashboard' | 'slack' | 'retry' | 'automatic-review' | 'vote';

export interface RecordTrigger {
  how: TriggerHow;
  /**
   * Who: the person whose tag started it (`tag`), the dashboard user (`dashboard`, `retry`),
   * the email of the person who pressed a button in Slack (`slack`, and `retry` from Slack,
   * where it is followed by ` (Slack)`), the reviewers whose "Waiting for author" vote started
   * it (`vote`), or null for a review the factory queued by itself after implement
   * (`automatic-review`).
   */
  by: string | null;
  /** The trigger tag the job stands for. */
  tag: string;
  /** Who started it as the job stores it, from which `how` and `by` are read. */
  triggeredBy: string;
  /** True for a job the factory queued by itself, and for a retry of one. */
  automatic: boolean;
  at: string;
}

/** One job, as the record holds it. */
export interface RecordJob {
  id: string;
  stage: string;
  status: string;
  trigger: RecordTrigger;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** The work item's type is null for a job from before types were kept. */
  workItem: { project: string; id: number; title: string | null; type: string | null };
  repo: string;
  commit: string | null;
  branch: string | null;
  pullRequestId: number | null;
  model: string | null;
  claudeCodeVersion: string | null;
  promptVersion: string | null;
  /** The settings the job ran with, as the worker read them; null for a job from before the factory kept them. */
  settings: Record<string, unknown> | null;
  /** The repo's setup and verification commands from those settings. What they did is in `postedResult` or `outcome.error`. */
  commands: { setup: unknown; verification: unknown } | null;
  /** What the agent was told, by SHA-256 in the record's `texts`, or why that is not on record. */
  told: { kept: true; instructions: string | null; task: string } | { kept: false; why: string };
  /** The comment the factory posted on the work item as the job's result, as the job wrote it; null when none was posted. */
  postedResult: string | null;
  outcome: {
    error: string | null;
    /** How many times the job was put back after Claude's usage limit. */
    attempts: number;
    /** How many times the factory stopped while it ran without cancelling it. */
    interruptions: number;
    rerun: { feedbackComments: number; previousJobId: string | null } | null;
  };
  usage: { costUsd: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; numTurns: number; durationMs: number | null };
  transcript: { removedAt: string | null; events: { seq: number; type: string; at: string; payload: unknown }[] };
}

/** The whole record of a work item or of a pull request. */
export interface ChangeRecord {
  format: number;
  kind: 'work-item' | 'pull-request';
  subject: Record<string, unknown>;
  exported: { at: string; by: string };
  factory: { name: string; version: string | null; commit: string | null };
  /** Plain sentences about what the record does not hold, and why. */
  notes: string[];
  /** Oldest first. */
  jobs: RecordJob[];
  /** Every text an agent was told, once, by its SHA-256, in the order the jobs first used them. */
  texts: Record<string, string>;
  /** Oldest first. */
  audit: { id: number; at: string; actor: string; action: string; target: string | null; detail: Record<string, unknown> | null; hash: string | null }[];
  /** The plans' work items, with every revision and approval, and the pull requests' reviewers and who closed them, as Azure DevOps had them at the export; or why they were not read. */
  azureDevOps: RecordAzureDevOps;
}

const iso = (time: number) => new Date(time).toISOString();
const isoOrNull = (time: number | null) => (time === null ? null : iso(time));

/** How the dashboard and Slack name whoever retried a job (`actions.ts`), and whoever started one (`intake.ts`). */
const RETRIED_BY = 'dashboard:';
const RETRIED_FROM_SLACK = 'slack:';
const STARTED_FROM_DASHBOARD = ' (dashboard)';
const STARTED_FROM_SLACK = ' (Slack)';

/** How a job came to be queued, and by whom, from what it stores. */
export function triggerOf(job: Pick<JobRow, 'stage' | 'automatic' | 'triggeredBy' | 'triggerTag' | 'triggeredAt'>): RecordTrigger {
  const base = { tag: job.triggerTag, triggeredBy: job.triggeredBy, automatic: job.automatic, at: iso(job.triggeredAt) };
  if (job.triggeredBy.startsWith(RETRIED_BY)) {
    return { how: 'retry', by: job.triggeredBy.slice(RETRIED_BY.length), ...base };
  }
  if (job.triggeredBy.startsWith(RETRIED_FROM_SLACK)) {
    return { how: 'retry', by: `${job.triggeredBy.slice(RETRIED_FROM_SLACK.length)}${STARTED_FROM_SLACK}`, ...base };
  }
  if (job.triggeredBy.endsWith(STARTED_FROM_SLACK)) {
    return { how: 'slack', by: job.triggeredBy.slice(0, -STARTED_FROM_SLACK.length), ...base };
  }
  if (job.automatic && job.stage === 'address') {
    return { how: 'vote', by: job.triggeredBy, ...base };
  }
  if (job.automatic && job.triggeredBy === FACTORY_TRIGGER) {
    return { how: 'automatic-review', by: null, ...base };
  }
  if (job.triggeredBy.endsWith(STARTED_FROM_DASHBOARD)) {
    return { how: 'dashboard', by: job.triggeredBy.slice(0, -STARTED_FROM_DASHBOARD.length), ...base };
  }
  return { how: 'tag', by: job.triggeredBy, ...base };
}

/** The agent's final report, as the transcript's last `result` event recorded it; null when none has one. */
export function answerOf(events: readonly Pick<JobEventRow, 'type' | 'payload'>[]): string | null {
  for (const event of [...events].reverse()) {
    const text = event.type === 'result' && event.payload !== null && typeof event.payload === 'object' ? (event.payload as { text?: unknown }).text : undefined;
    if (typeof text === 'string' && text.trim().length > 0) {
      return text;
    }
  }
  return null;
}

/**
 * The Claude Code version the agent ran, from the `init` event the SDK's first message is
 * stored as; the last one when the job ran more than once. Null when no init was stored, or
 * the transcript has been removed.
 */
export function claudeCodeVersionOf(events: readonly Pick<JobEventRow, 'type' | 'payload'>[]): string | null {
  for (const event of [...events].reverse()) {
    const version = event.type === 'init' && event.payload !== null && typeof event.payload === 'object' ? (event.payload as { claudeCodeVersion?: unknown }).claudeCodeVersion : undefined;
    if (typeof version === 'string' && version.length > 0) {
      return version;
    }
  }
  return null;
}

/**
 * The jobs of a pull request's work item that touched the pull request: those that record it,
 * and those of a stage that acts on the factory's pull request (review, fix, address, test)
 * that record none, which a job that failed does not, queued while it was open. A job that
 * records another pull request is not one of them.
 */
export function jobsOfPullRequest(pullRequest: Pick<FactoryPullRequestRow, 'project' | 'repo' | 'pullRequestId' | 'openedAt' | 'settledAt'>, jobs: JobRow[]): JobRow[] {
  return jobs.filter((job) => {
    if (job.project !== pullRequest.project || job.repo !== pullRequest.repo) {
      return false;
    }
    if (job.pullRequestId !== null) {
      return job.pullRequestId === pullRequest.pullRequestId;
    }
    const actsOnIt = isStage(job.stage) && needsPullRequest(STAGE_DEFINITIONS[job.stage].kind);
    return actsOnIt && job.createdAt >= pullRequest.openedAt && (pullRequest.settledAt === null || job.createdAt <= pullRequest.settledAt);
  });
}

/** The audit log's name for a work item, as the factory's own entries use it. */
export const workItemTarget = (project: string, workItemId: number) => `${project}#${workItemId}`;
/** The audit log's name for a pull request, as the factory's own entries use it. */
export const pullRequestTarget = (location: { project: string; repo: string; pullRequestId: number }) => `${location.project}/${location.repo}!${location.pullRequestId}`;

/** What the subject is called in the audit log. */
export const subjectTarget = (subject: RecordSubject) => ('workItemId' in subject ? workItemTarget(subject.project, subject.workItemId) : pullRequestTarget(subject));

/** The subject in words: "work item 42 in Contoso Labs", "pull request 7 of Contoso Web in Contoso Labs". */
export const subjectText = (subject: RecordSubject) =>
  'workItemId' in subject ? `work item ${subject.workItemId} in ${subject.project}` : `pull request ${subject.pullRequestId} of ${subject.repo} in ${subject.project}`;

/** What `auditAbout` compares an entry with. */
export interface AuditSubject {
  /** The work item's and its pull requests' names, or the pull request's. */
  targets: ReadonlySet<string>;
  jobIds: ReadonlySet<string>;
  /** For a work item's record: entries whose detail names the work item are about it. */
  workItem: { project: string; id: number } | null;
}

/**
 * Whether an audit entry is about the subject: it names the subject, one of its pull requests
 * or one of its jobs as its target, its detail names one of its jobs (a push, a queued
 * review, a retry), or, for a work item, its detail names the work item (a stage started
 * from the dashboard, a pull request opened for it).
 */
export function auditAbout(entry: Pick<AuditRow, 'target' | 'detail'>, about: AuditSubject): boolean {
  if (entry.target !== null && (about.targets.has(entry.target) || about.jobIds.has(entry.target))) {
    return true;
  }
  const detail = entry.detail ?? {};
  if ([detail.job, detail.newJob].some((id) => typeof id === 'string' && about.jobIds.has(id))) {
    return true;
  }
  const item = about.workItem;
  if (!item || detail.workItemId !== item.id) {
    return false;
  }
  return detail.project === item.project || (entry.target?.startsWith(`${item.project}/`) ?? false);
}

/** Why a job's record says nothing of what its agent was told. */
export function notToldWhy(job: Pick<JobRow, 'status' | 'startedAt' | 'settings'>): string {
  if (job.status === 'queued') {
    return 'The job has not started, so its agent has been told nothing yet.';
  }
  if (job.settings !== null) {
    return job.status === 'running' ? 'The agent has not been started yet.' : 'The agent was not started for this job, so it was told nothing.';
  }
  return "This job ran before the factory kept what its agent was told, so that is not on record. It is not rebuilt from today's prompts and settings, which may have changed since.";
}

/** What a job's agent was told, by hash, or why that is not on record. A hash whose text is gone counts as not kept. */
function toldOf(job: JobRow, texts: ReadonlyMap<string, string>): RecordJob['told'] {
  if (job.taskSha256 === null) {
    return { kept: false, why: notToldWhy(job) };
  }
  if (!texts.has(job.taskSha256) || (job.instructionsSha256 !== null && !texts.has(job.instructionsSha256))) {
    return { kept: false, why: 'What the agent was told was stored, but its text is no longer on record.' };
  }
  return { kept: true, instructions: job.instructionsSha256, task: job.taskSha256 };
}

/** What the Job detail screen shows of what the agent was told. */
export function agentToldView(job: JobRow, texts: ReadonlyMap<string, string>): AgentTold {
  const told = toldOf(job, texts);
  if (!told.kept) {
    return told;
  }
  const stored = (sha256: string) => ({ sha256, text: texts.get(sha256)! });
  return { kept: true, instructions: told.instructions === null ? null : stored(told.instructions), task: stored(told.task) };
}

/** The setup and verification commands from a job's stored settings. */
function commandsOf(settings: Record<string, unknown> | null): RecordJob['commands'] {
  return settings === null ? null : { setup: settings.setupCommands ?? [], verification: settings.verifyCommands ?? [] };
}

function recordJob(job: JobRow, events: JobEventRow[], texts: ReadonlyMap<string, string>): RecordJob {
  return {
    id: job.id,
    stage: job.stage,
    status: job.status,
    trigger: triggerOf(job),
    queuedAt: iso(job.createdAt),
    startedAt: isoOrNull(job.startedAt),
    finishedAt: isoOrNull(job.finishedAt),
    workItem: { project: job.project, id: job.workItemId, title: job.workItemTitle, type: job.workItemType },
    repo: job.repo,
    commit: job.repoCommit,
    branch: job.branch,
    pullRequestId: job.pullRequestId,
    model: job.model,
    claudeCodeVersion: claudeCodeVersionOf(events),
    promptVersion: job.promptVersion,
    settings: job.settings,
    commands: commandsOf(job.settings),
    told: toldOf(job, texts),
    postedResult: job.resultComment,
    outcome: {
      error: job.error,
      attempts: job.attempts,
      interruptions: job.interruptions,
      rerun: job.feedbackComments === null ? null : { feedbackComments: job.feedbackComments, previousJobId: job.previousJobId },
    },
    usage: {
      costUsd: job.costUsd,
      inputTokens: job.inputTokens,
      outputTokens: job.outputTokens,
      cacheReadTokens: job.cacheReadTokens,
      cacheWriteTokens: job.cacheWriteTokens,
      numTurns: job.numTurns,
      durationMs: job.durationMs,
    },
    transcript: { removedAt: isoOrNull(job.transcriptRemovedAt), events: events.map((event) => ({ seq: event.seq, type: event.type, at: iso(event.createdAt), payload: event.payload })) },
  };
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** What the record says plainly about what it does not hold. */
function notesOf(jobs: RecordJob[]): string[] {
  const notes: string[] = [];
  const notKept = jobs.filter((job) => !job.told.kept && job.settings === null && job.status !== 'queued').length;
  if (notKept > 0) {
    notes.push(`${plural(notKept, 'job ran', 'jobs ran')} before the factory kept what its agent was told and the settings it ran with: those are not on record for ${notKept === 1 ? 'it' : 'them'}, and are not rebuilt.`);
  }
  const removed = jobs.filter((job) => job.transcript.removedAt !== null).length;
  if (removed > 0) {
    notes.push(`The transcript of ${plural(removed, 'job was', 'jobs were')} removed under the retention policy; ${removed === 1 ? 'its' : 'their'} record, cost and outcome are kept, and so is the Claude Code version only while the transcript was.`);
  }
  return notes;
}

/** Puts the record together: the jobs oldest first, each text once, and the audit entries about the subject, oldest first. */
export function assembleRecord(input: RecordInput): ChangeRecord {
  const sorted = [...input.jobs].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const jobs = sorted.map((job) => recordJob(job, input.events.get(job.id) ?? [], input.texts));
  const texts: Record<string, string> = {};
  for (const job of jobs) {
    if (job.told.kept) {
      for (const sha256 of [job.told.instructions, job.told.task]) {
        if (sha256 !== null) {
          texts[sha256] = input.texts.get(sha256)!;
        }
      }
    }
  }
  const { subject } = input;
  const isWorkItem = 'workItemId' in subject;
  const about: AuditSubject = {
    targets: new Set([subjectTarget(subject), ...(isWorkItem ? input.pullRequests.map(pullRequestTarget) : [])]),
    jobIds: new Set(sorted.map((job) => job.id)),
    workItem: isWorkItem ? { project: subject.project, id: subject.workItemId } : null,
  };
  const audit = input.audit
    .filter((entry) => auditAbout(entry, about))
    .sort((a, b) => a.id - b.id)
    .map((entry) => ({ id: entry.id, at: iso(entry.at), actor: entry.actor, action: entry.action, target: entry.target, detail: entry.detail, hash: entry.hash }));
  const pr = input.pullRequest;
  return {
    format: RECORD_FORMAT,
    kind: isWorkItem ? 'work-item' : 'pull-request',
    subject:
      isWorkItem || !pr
        ? { ...subject }
        : { ...subject, workItemId: pr.workItemId, branch: pr.branch, openedAt: iso(pr.openedAt), status: pr.status, settledAt: isoOrNull(pr.settledAt) },
    exported: { at: iso(input.exportedAt), by: input.exportedBy },
    factory: { name: 'Sigil Factory', version: input.factory.version, commit: input.factory.commit },
    notes: notesOf(jobs),
    jobs,
    texts,
    audit,
    azureDevOps: recordAzureDevOps(input.azureDevOps),
  };
}

/** The record as the file's text: JSON, indented, ending with a line break. Its UTF-8 bytes are what is hashed. */
export const recordText = (record: ChangeRecord) => `${JSON.stringify(record, null, 2)}\n`;

// The credential check

/** A stored credential as the check sees it: the values that must not appear, or why it could not be read. */
export type StoredSecret = { name: string; values: string[] } | { name: string; unreadable: string };

/** Lines of a PEM key this long or longer are checked one by one, so a key quoted in part is found too. */
const PEM_LINE = 32;

/**
 * The values of a stored credential that must not appear in a record. The service
 * principal's value holds IDs that may be shown; its secret, or its private key and each
 * long line of it, may not. Any other credential is its whole value.
 */
export function secretValues(name: string, value: string): string[] {
  if (name !== CREDENTIAL_NAMES.azureDevOpsServicePrincipal && name !== CREDENTIAL_NAMES.azureDevOpsReader) {
    return [value];
  }
  try {
    if (name === CREDENTIAL_NAMES.azureDevOpsReader) {
      // The reader is a token or a service principal, sealed with its kind.
      const reader = readReaderCredential(value);
      return reader.kind === 'pat' ? [reader.token] : principalSecrets(reader.principal);
    }
    return principalSecrets(readServicePrincipal(value));
  } catch {
    return [value];
  }
}

/** A service principal's secret, or its private key and each long line of it. */
function principalSecrets(principal: ServicePrincipal): string[] {
  if (principal.method === 'secret') {
    return [principal.secret];
  }
  const lines = principal.privateKey
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length >= PEM_LINE && !line.startsWith('-----'));
  return [principal.privateKey, ...lines];
}

/** A value as it would be written inside a JSON string, quotes, back slashes and line breaks escaped. */
const asJson = (value: string) => JSON.stringify(value).slice(1, -1);

/**
 * Why the record may not be written, or null when it may: a stored credential's value is in
 * its text, written as it is or as JSON writes it, or a credential could not be read, so the
 * check could not be made for it. Names the credential, never its value.
 */
export function credentialProblem(text: string, secrets: readonly StoredSecret[]): string | null {
  for (const secret of secrets) {
    if ('unreadable' in secret) {
      return `The record was not exported: the stored credential "${secret.name}" could not be read (${secret.unreadable}), so the record could not be checked for its value. Store it again or delete it, then export again.`;
    }
    const found = secret.values.filter((value) => value.length > 0).some((value) => text.includes(value) || text.includes(asJson(value)));
    if (found) {
      return `The record was not exported: it contains the value of the stored credential "${secret.name}". Nothing was written. Find where it appears in the jobs' transcripts or results, and replace the credential, which has been seen.`;
    }
  }
  return null;
}

// The file

/** A name made safe for a file name: lower case, letters and digits, with dashes between. */
const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '') || 'unnamed';

/** The file's name, which carries the first 12 characters of the SHA-256 of its bytes. */
export function recordFileName(subject: RecordSubject, sha256: string): string {
  const what = 'workItemId' in subject ? `work-item-${subject.workItemId}` : `${slug(subject.repo)}-pull-request-${subject.pullRequestId}`;
  return `sigil-factory-record-${slug(subject.project)}-${what}-${sha256.slice(0, 12)}.json`;
}

/** The detail the export's audit entry carries: what, how big, and its hash. */
export const exportAuditDetail = (subject: RecordSubject, prepared: { sha256: string; bytes: number; jobs: number; fileName: string }) => ({
  ...subject,
  file: prepared.fileName,
  sha256: prepared.sha256,
  bytes: prepared.bytes,
  jobs: prepared.jobs,
});

/** The factory's version and commit from its install package's `sigil-factory-package.json`, or from `package.json` in a checkout. */
export function factoryVersionFrom(packageInfo: unknown, manifest: unknown): FactoryVersion {
  const field = (value: unknown, key: string) => {
    const found = value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
    return typeof found === 'string' && found.length > 0 ? found : null;
  };
  return { version: field(packageInfo, 'version') ?? field(manifest, 'version'), commit: field(packageInfo, 'commit') };
}

// What is asked for

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const positive = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null);
const named = (value: unknown) => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : null);

/** What a request to export a record asks for: a project with a work item, or a project, a repo and a pull request. */
export function parseRecordSubject(body: Record<string, unknown>): Parsed<RecordSubject> {
  const project = named(body.project);
  if (!project) {
    return { ok: false, error: 'Give the project.' };
  }
  const hasItem = body.workItemId !== undefined;
  const hasPullRequest = body.pullRequestId !== undefined;
  if (hasItem === hasPullRequest) {
    return { ok: false, error: 'Give either a work item (workItemId) or a pull request (pullRequestId with its repo), not both.' };
  }
  if (hasItem) {
    const workItemId = positive(body.workItemId);
    return workItemId ? { ok: true, value: { project, workItemId } } : { ok: false, error: 'The work item is a whole number above 0.' };
  }
  const pullRequestId = positive(body.pullRequestId);
  const repo = named(body.repo);
  if (!pullRequestId) {
    return { ok: false, error: 'The pull request is a whole number above 0.' };
  }
  return repo ? { ok: true, value: { project, repo, pullRequestId } } : { ok: false, error: 'Give the repo of the pull request.' };
}

/** What a subject's record is refused with when the factory has nothing for it. */
export const nothingForSubject = (subject: RecordSubject) =>
  'workItemId' in subject ? `The factory has no jobs for ${subjectText(subject)}.` : `The factory did not open ${subjectText(subject)}, so it keeps no record of it.`;

export const EXPORT_RECORD_USAGE = 'Usage: factory export-record --project <project> (--work-item <id> | --pull-request <id> --repo <repo>) [--out <file>]';

/** What the admin command's `export-record` asks for, or why it cannot be done. */
export function parseExportRecordArgs(args: string[]): { ok: true; subject: RecordSubject; out: string | null } | { ok: false; problem: string } {
  const options = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const [flag, value] = [args[index]!, args[index + 1]];
    if (!['--project', '--work-item', '--pull-request', '--repo', '--out'].includes(flag) || value === undefined || options.has(flag)) {
      return { ok: false, problem: EXPORT_RECORD_USAGE };
    }
    options.set(flag, value);
  }
  const number = (flag: string) => (options.has(flag) ? (/^\d+$/.test(options.get(flag)!) ? Number(options.get(flag)) : Number.NaN) : undefined);
  const body: Record<string, unknown> = { project: options.get('--project'), workItemId: number('--work-item'), pullRequestId: number('--pull-request'), repo: options.get('--repo') };
  if (options.has('--repo') && !options.has('--pull-request')) {
    return { ok: false, problem: `--repo goes with --pull-request. ${EXPORT_RECORD_USAGE}` };
  }
  const parsed = parseRecordSubject(Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined)));
  return parsed.ok ? { ok: true, subject: parsed.value, out: options.get('--out') ?? null } : { ok: false, problem: `${parsed.error} ${EXPORT_RECORD_USAGE}` };
}

/** What the admin command says once it has written the file. */
export function exportedLines(subject: RecordSubject, file: string, prepared: { sha256: string; bytes: number; jobs: number }): string[] {
  return [
    `Wrote the record of ${subjectText(subject)} to ${file}: ${plural(prepared.jobs, 'job', 'jobs')}, ${prepared.bytes.toLocaleString('en-US')} bytes.`,
    `SHA-256: ${prepared.sha256}`,
    'The export is recorded in the audit log with this hash. Keep the hash with the file: it shows the file has not changed since.',
  ];
}
