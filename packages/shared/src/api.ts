// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AuditIntegrityView } from './audit.js';
import type { BrandingSettingsView } from './branding.js';
import type { MachineCapacityView } from './capacity.js';
import type { DrainState } from './drain.js';
import type { ReferenceFields } from './reference-suite.js';
import type { ReviewSeverity } from './review-severity.js';
import type { ScopeOverrides, ScopeValues } from './scopes.js';
import type { WarmUp } from './warm-up.js';
import type { AdoCredentialChoice, ClaudeChoice, JobStatus, NotifyChannel, RepoGuidance, Stage, UserRole } from './index.js';

/** Shapes of the dashboard API's responses, shared by the server and the web app. */

export interface JobView {
  id: string;
  project: string;
  workItemId: number;
  workItemTitle: string | null;
  /** The work item's type when the job was queued, such as User Story or Bug; null for a job from before types were kept. */
  workItemType: string | null;
  repo: string;
  stage: Stage;
  status: JobStatus;
  triggeredBy: string;
  triggerTag: string;
  /**
   * True for a job the factory queued by itself: a review after implement, which reports only
   * high-severity findings (every finding for a safety-critical repo), or an address job after a reviewer voted "Waiting for author",
   * whose `triggeredBy` is the reviewer's name.
   */
  automatic: boolean;
  model: string | null;
  promptVersion: string | null;
  repoCommit: string | null;
  sessionId: string | null;
  branch: string | null;
  pullRequestId: number | null;
  error: string | null;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  numTurns: number;
  durationMs: number | null;
  /** The most memory the job's own processes held at once, in MB, and the CPU time they took, in seconds; null where nothing was measured (off Linux, and for older jobs). */
  peakMemoryMb: number | null;
  cpuSeconds: number | null;
  /** How many times the job was put back after a usage limit. */
  attempts: number;
  /** When a postponed job may run again, in Unix milliseconds. */
  notBefore: number | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  /** The run of the reference suite the job is part of (`isReferenceSuiteJob`); null for real work. */
  referenceRunId: string | null;
  /** The Feature run the job is part of, with its Feature, whose page is `#/feature-runs/<project>/<featureId>`; null for a job of no run. */
  featureRun: JobFeatureRun | null;
  /** What the job waits for, while it is running and waits for something outside the factory; null at every other time. */
  waiting: JobWaitView | null;
}

/**
 * What a running job waits for, as the server records it: a review whose agent has answered
 * waits for its pull request's pipeline run of the commit it reviewed before it posts. While it
 * waits, the job takes no worker slot.
 */
export interface JobWaitView {
  for: 'pipeline';
  /** When the wait started, in Unix milliseconds. */
  since: number;
  /** When the wait ends at the latest, whatever the run is doing, in Unix milliseconds. */
  until: number;
  /** The pipeline run waited for, by its number, such as `20261123.4`; null while the run of the commit reviewed has not appeared yet. */
  run: string | null;
}

/** The Feature run a job is part of, as the jobs list names it. */
export interface JobFeatureRun {
  id: string;
  featureId: number;
  featureTitle: string;
}

/** Where a Feature run stands: building, waiting for a person, stopped at a problem, or done. */
export type FeatureRunStateName = 'running' | 'waiting' | 'stopped' | 'finished';

/** What jobs a Feature run has run so far, and their estimated cost: the running total, always shown. */
export interface FeatureRunTotals {
  /** Jobs of the run that started, whatever came of them. */
  jobs: number;
  costUsd: number;
}

/**
 * Where a story of a Feature run stands in the run: not started yet, at a step of its build,
 * stopped or parked there, merged into the Feature branch, or left out (finished or removed in
 * Azure DevOps before its turn).
 */
export type FeatureRunStoryProgress = 'not-started' | 'building' | 'stopped' | 'parked' | 'merged' | 'left-out';

/** A story of a Feature run, in the Build order, with its jobs in the run and its pull request into the Feature branch. */
export interface FeatureRunStoryView {
  id: number;
  title: string;
  type: string;
  /** Its State in Azure DevOps, as the run last read it. */
  state: string;
  url: string | null;
  progress: FeatureRunStoryProgress;
  /** The step of its build it is at (plan, check, implement, review, address, fix, merge), while it is being built or stuck; null otherwise. */
  step: string | null;
  /** Why it is stuck, in a line, for a story the run stopped at or parked; null otherwise. */
  stuck: string | null;
  /** For a story parked because it depends on a stuck one: that story's ID. */
  dependsOn: number | null;
  pullRequestId: number | null;
  pullRequestUrl: string | null;
  /** Its jobs in the run, oldest first. */
  jobs: JobView[];
}

/** A bug under a Feature run's Feature that nobody has decided on: the run builds it only once a person sets it to Active. */
export interface FeatureRunUndecidedBug {
  id: number;
  title: string;
  state: string;
  url: string | null;
  /** True once the run has had it triaged; its triage is an ordinary job of the bug. */
  triaged: boolean;
}

/** A Feature run as its page shows it (`GET /api/feature-runs/:project/:featureId`). */
export interface FeatureRunView {
  id: string;
  project: string;
  repo: string;
  featureId: number;
  featureTitle: string;
  featureUrl: string | null;
  /** The phase the run is in: refine, plan, implement, or a later one. */
  phase: string;
  state: FeatureRunStateName;
  startedBy: string;
  createdAt: number;
  updatedAt: number;
  /** The Feature branch, once the run has reached implement; null before. */
  branch: string | null;
  branchUrl: string | null;
  /** The Plan the run builds by, once approved; `withoutApproval` when `factory:auto` with plan approval off took it as written, approved by nobody (`approvedBy` is then empty). */
  plan: { id: number; type: string; approvedBy: string; withoutApproval: boolean; url: string | null } | null;
  totals: FeatureRunTotals;
  /** The stories, in the approved Build order (with the stories added since at its end), then any the order does not name. */
  stories: FeatureRunStoryView[];
  /** The bugs under the Feature that a person set to Active for the run to fix, after the story in progress, and those it has started. */
  bugs: FeatureRunStoryView[];
  /** The open bugs under the Feature that nobody has decided on yet (still New), each with whether the run has had it triaged. */
  undecidedBugs: FeatureRunUndecidedBug[];
  /** The pull request from the Feature branch into the default branch, once the run has opened it (or found it open); a person completes it. */
  pullRequest: { id: number; url: string | null } | null;
  /** The fix and address rounds `factory:auto` has started on that pull request since its review was last asked for. */
  autoRounds: number;
  /** True while the run builds no further story because its Plan was taken back from Approved. */
  planWithdrawn: boolean;
  /** True while a running implement starts no new story because the factory's queue is paused or draining. */
  held: boolean;
  /** The Feature's own jobs in the run (its refine and its plan), oldest first. */
  featureJobs: JobView[];
}

export interface JobList {
  jobs: JobView[];
  /** How many jobs match the filters, before paging. */
  total: number;
}

/** One line of the work items screen, and one card of its board. */
export interface WorkItemSummary {
  project: string;
  workItemId: number;
  title: string | null;
  /** The work item's type, as its newest job that recorded one saw it; null when none did. */
  type: string | null;
  repo: string;
  /**
   * The most recent job for the item. `automatic` is true for a job the factory queued by
   * itself; `notBefore` is when a postponed job may run again, in Unix milliseconds.
   */
  latest: { id: string; stage: Stage; status: JobStatus; automatic: boolean; notBefore: number | null };
  jobs: number;
  costUsd: number;
  lastActivityAt: number;
  /** The run of the reference suite that created the work item, as its jobs carry it; null for real work. */
  referenceRunId: string | null;
}

export interface WorkItemList {
  /** Most recently active first. At most the 100 most recently active. */
  items: WorkItemSummary[];
  /** How many work items have jobs, which is more than `items` holds once the limit is reached. */
  total: number;
}

/** What happened to each work item of a bulk start. */
export interface BulkStartResult {
  /** `workItemType` is the type of a work item that was started, and null for one that was not. */
  results: { workItemId: number; workItemType: string | null; started: boolean; jobId: string | null; reason: string | null }[];
}

/** One work item with every job run for it, oldest first. */
export interface WorkItemDetailView {
  project: string;
  workItemId: number;
  title: string | null;
  /** The work item's type, as its newest job that recorded one saw it; null when none did. */
  type: string | null;
  repo: string;
  workItemUrl: string | null;
  costUsd: number;
  jobs: JobView[];
}

/**
 * The plan's work item a job wrote or built from, for the job's page. A plan job's is the plan it wrote or revised, with its state
 * when written and the approved plan it superseded, if it did; an implement job's, the plan and revision it built from, and the
 * state it was in. `url` is null while the organization is not known.
 */
export type JobPlanView =
  | {
      role: 'wrote' | 'built';
      id: number;
      type: string;
      rev: number;
      state: string;
      url: string | null;
      superseded: { id: number; type: string; url: string | null } | null;
    }
  /** A plan job that kept its plan only in the work item's comment. */
  | { role: 'comment' };

export interface JobDetailView extends JobView {
  /** The plan's work item the job wrote or built from; null for a job with neither, and for one from before this was kept. */
  plan: JobPlanView | null;
  /** The stage's turn limit. */
  maxTurns: number;
  /** The per-job cost cap in US dollars, or null when there is none. */
  maxCostUsd: number | null;
  /** Links into Azure DevOps, when the organization is known. */
  workItemUrl: string | null;
  pullRequestUrl: string | null;
  /** When the transcript was removed under the retention policy; null while it is kept. */
  transcriptRemovedAt: number | null;
  /**
   * Set when the stage had been completed for the work item before, so this job revised
   * the earlier result: how many comments written since then the agent was given, and the
   * earlier job while its record is still kept. Null for a first run.
   */
  rerun: { feedbackComments: number; previousJobId: string | null } | null;
  /** What the job's agent was told, exactly as it was given, or why the factory has none of it. */
  told: AgentTold;
  /**
   * Whether the job ran with its repo safety-critical, by the settings it started with: its
   * plan or review was asked for a Safety impact section, and a review posts every finding.
   * False for a job whose settings were not kept.
   */
  safetyCritical: boolean;
  /**
   * The lowest severity a review posts as threads, by the settings the job started with
   * (`reviewPostSeverity`). High for a job whose settings were not kept, or kept from before it was a setting.
   */
  reviewPostSeverity: ReviewSeverity;
  /**
   * Whether the factory keeps the output of the repo's holdout suite for the job: it failed
   * the job's change. The output itself is only for operators and administrators, at
   * `/api/jobs/:id/holdout` (`JobHoldoutView`); the job's error says only that the suite failed.
   */
  holdoutOutputKept: boolean;
}

/** The output of a job's holdout suite, which failed its change: for operators and administrators only. */
export interface JobHoldoutView {
  output: string;
}

/** A text the factory gave an agent, as it is stored: by the SHA-256 of its UTF-8 bytes, once for every job that was given it. */
export interface StoredText {
  sha256: string;
  text: string;
}

/**
 * What a job's agent was told: the instructions added to Claude Code's system prompt (the
 * stage's prompt with the guidance of every level as it was given), and the task message.
 * `kept` is false for a job whose agent never started, and for a job from before the factory
 * kept them, with `why` saying which.
 */
export type AgentTold = { kept: true; instructions: StoredText | null; task: StoredText } | { kept: false; why: string };

/** What a record is exported for: a work item, or a pull request the factory opened. */
export type RecordSubject = { project: string; workItemId: number } | { project: string; repo: string; pullRequestId: number };

/**
 * The answer to exporting a record: the file, and the SHA-256 of its bytes (`content` as
 * UTF-8, which is what the dashboard saves), which the file name, the response's
 * `x-sigil-record-sha256` header and the audit entry also carry.
 */
export interface RecordExport {
  fileName: string;
  sha256: string;
  /** The file's size in bytes. */
  bytes: number;
  content: string;
}

export interface JobEventView {
  seq: number;
  /** `init`, `sandbox` (where the agent's commands ran), `assistant`, `user` (tool results), `result`, `error` or `interrupted`. */
  type: string;
  payload: unknown;
  createdAt: number;
}

export interface Overview {
  /** Jobs that are running, those that wait without a worker slot among them. */
  running: number;
  /** How many of the running jobs wait for their pull request's pipeline run (`JobView.waiting`) and take no worker slot. */
  waiting: number;
  queued: number;
  succeededToday: number;
  failedToday: number;
  /** Estimated at API rates. Real work only: these three leave the reference suite's jobs out. */
  spendTodayUsd: number;
  /** What the reference suite's jobs that finished today cost, estimated at API rates. The daily cost cap counts it too. */
  referenceSuiteSpendTodayUsd: number;
  concurrency: number;
  /** True while new jobs are held; running jobs carry on. */
  paused: boolean;
  /** The drain before a stop, while one is in force: no new job starts, and what runs at its deadline is cancelled. */
  drain: DrainState | null;
  factory: { running: boolean; reason: string | null };
  /** When the poller last finished a pass, in Unix milliseconds. */
  lastPollAt: number | null;
  /** The zone "today" is counted in: the factory's time zone, or UTC while none is set. */
  timeZone: string;
  /** False while the factory's time zone has not been set, so days are counted in UTC by default. */
  timeZoneSet: boolean;
}

export interface CredentialView {
  name: string;
  stored: boolean;
  /** Last characters of the value. Empty when not stored or too short to hint at. */
  hint: string;
  readable: boolean;
  updatedAt: number | null;
  expiresAt: number | null;
}

export interface CredentialsView {
  /** False when the server has no master key, so nothing can be stored. */
  available: boolean;
  organizationUrl: string | null;
  credentials: CredentialView[];
  /** What was chosen for jobs: the subscription, the API key, or whichever is stored. */
  claudeChoice: ClaudeChoice;
  /** The credential jobs use as things stand; null when the chosen one is not stored. */
  claudeInUse: string | null;
  /** What was chosen to sign in to Azure DevOps with: the personal access token or the service principal. */
  azureDevOpsChoice: AdoCredentialChoice;
  /** The Azure DevOps credential in use as things stand; null when the chosen one is not stored. */
  azureDevOpsInUse: string | null;
  /** What may be shown about the stored service principal; null when none is stored or it cannot be read. */
  servicePrincipal: ServicePrincipalView | null;
  /** What may be shown about the stored reader credential; null when none is stored or it cannot be read. */
  reader: ReaderView | null;
  factory: { running: boolean; reason: string | null };
}

/**
 * What may be shown about the reader credential, the Azure DevOps identity discovery reads
 * with: its kind, the service principal's IDs, and what the factory found it can do. Never a
 * secret.
 */
export interface ReaderView {
  kind: 'pat' | 'service-principal';
  /** The service principal's IDs, as for the factory's own; null for a personal access token. */
  servicePrincipal: ServicePrincipalView | null;
  access: ReaderAccessView;
}

/**
 * What the check of the reader's access found: `read-only` when it was not seen to write,
 * `can-write` when it can (a warning: it is still used), `unknown` when the check could not
 * tell, and `checking` while it runs.
 */
export interface ReaderAccessView {
  state: 'checking' | 'read-only' | 'can-write' | 'unknown';
  /** Whom Azure DevOps says the credential belongs to, as `name (sign-in)`; null until it has said. */
  owner: string | null;
  /** What was found, in a sentence or two. */
  message: string;
  /** When the check ended; null while it runs. */
  checkedAt: number | null;
}

/**
 * What may be shown about the service principal the factory can sign in to Azure DevOps as.
 * The tenant and client IDs are not secret and are shown in full; of a client secret only
 * the hint on its credential is shown, and of a certificate its thumbprint, subject and
 * expiry. The private key and the secret are never part of it.
 */
export interface ServicePrincipalView {
  tenantId: string;
  clientId: string;
  method: 'secret' | 'certificate';
  /** The certificate's SHA-1 thumbprint in hex, as the Entra admin center shows it; null for a secret. */
  thumbprint: string | null;
  /** The certificate's subject, for example `CN=sigil-factory`; null for a secret. */
  subject: string | null;
}

export interface CredentialTestResult {
  /** `untested` is kept for a credential that cannot be checked at all; none is today. */
  outcome: 'passed' | 'failed' | 'untested';
  message: string;
}

export interface HealthView {
  factory: { running: boolean; reason: string | null };
  /** How many jobs are running, and how many may run at once: the Jobs at once setting as the worker reads it. */
  workers: { busy: number; concurrency: number };
  /** What the machine offers the factory, and how many jobs at once it is good for. */
  capacity: MachineCapacityView;
  /** True while new jobs are held; running jobs carry on. */
  paused: boolean;
  /** The drain before a stop, while one is in force: no new job starts, and what runs at its deadline is cancelled. */
  drain: DrainState | null;
  poller: { lastPollAt: number | null; intervalMs: number; lastErrors: number };
  discovery: { lastRefreshAt: number | null; projects: number; repos: number; errors: number };
  /** Azure DevOps notifications, which make the factory react at once instead of at its next poll. */
  webhooks: { configured: boolean; lastReceivedAt: number | null; receivedLastDay: number };
  credentialStore: 'unlocked' | 'locked';
  credentials: CredentialView[];
  limits: LimitsView;
  spendTodayUsd: number;
  /** The zone "today" is counted in, for the spend and the daily cap: the factory's time zone, or UTC while none is set. */
  timeZone: string;
  /** Jobs that are running or waiting, in the order they will run. */
  queue: JobView[];
  /** The most recent failed jobs. */
  problems: JobView[];
  /** Whether the audit log's hash chain checked out last time, and how its export is doing. */
  audit: AuditIntegrityView;
  /** Whether each enabled project's process has the work item type plans are written into, as the factory last found. */
  planTypes: PlanTypesView;
  /** The Socket Mode connection the Slack app's button presses arrive over. */
  slack: SlackConnectionView;
}

/**
 * The connection to Slack that button presses arrive over (Socket Mode), opened by the factory:
 * - `not-set-up`: it is not wanted, for what `missing` names;
 * - `connecting`: being opened for the first time since it was set up or the service started;
 * - `connected`: Slack said hello on it, and presses arrive;
 * - `reconnecting`: it dropped or could not be opened, for `lastError`, and is tried again.
 */
export interface SlackConnectionView {
  state: 'not-set-up' | 'connecting' | 'connected' | 'reconnecting';
  /** What is missing for it to be wanted, for `not-set-up`: the app-level token, the bot token, a Slack app channel. Empty otherwise. */
  missing: string[];
  /** When it reached the state it is in; null for `not-set-up`. */
  since: number | null;
  /** Why it last dropped or could not be opened; null while it has not. Never a token. */
  lastError: string | null;
}

/**
 * Where a project's plans go, as the factory found by listing its process's work item types:
 * - `type`: into a child of the type the project's setting names;
 * - `task`: the type is missing, so into a child Task, approved by the `factory:implement` tag;
 * - `refused`: the type is missing and the fallback to a Task is off, so plan jobs are refused;
 * - `unknown`: the types could not be read, for `error`.
 */
export type PlanTypeFound = 'type' | 'task' | 'refused' | 'unknown';

export interface PlanTypeView {
  project: string;
  /** The work item type the project's setting names. */
  type: string;
  found: PlanTypeFound;
  /** Why the types could not be read, for `unknown`; null otherwise. */
  error: string | null;
}

export interface PlanTypesView {
  /** When the projects were last checked; null before the first check, or while the factory is not running. */
  checkedAt: number | null;
  /** Each enabled project, by name. */
  projects: PlanTypeView[];
}

/**
 * The versions a run of the reference suite ran with: what a run in which every case passed
 * records as the validated versions. A stage the run did not reach is not in `stages`.
 */
export interface ValidatedVersions {
  factory: { version: string | null; commit: string | null };
  agentSdk: string | null;
  claudeCode: string | null;
  /** The model each stage reported, and the version of the prompt it ran with. */
  stages: Partial<Record<Stage, { model: string | null; promptVersion: string | null }>>;
}

/** A run of the reference suite as the Validation card names it. */
export interface ReferenceRunView {
  id: string;
  finishedAt: number;
  /** Who ran it: the name of the person at the terminal, as the admin command was told it. */
  ranBy: string;
  project: string;
  repo: string;
  passed: boolean;
  /** The SHA-256 of the report's JSON file, as the admin command printed it. */
  reportSha256: string;
}

/** What a case of the reference suite ended as. */
export type ReferenceCaseStatus = 'passed' | 'failed' | 'not attempted' | 'not covered';

/** A run of the reference suite as the Validation screen lists it. */
export interface ReferenceRunSummary extends ReferenceRunView {
  startedAt: number;
  /** True for the run whose versions are the validated versions: the last one that passed. */
  validated: boolean;
  /** The versions it ran with. */
  versions: ValidatedVersions;
  /** How many cases ended each way, how many checks passed and failed, and what its jobs cost; null when the stored report is not one this factory can read. */
  totals: { cases: Record<ReferenceCaseStatus, number>; checks: { passed: number; failed: number }; costUsd: number } | null;
}

/**
 * A run of the reference suite that has created work items but recorded no report yet: it is
 * still going, or it stopped before it wrote its report.
 */
export interface RunningReferenceRunView {
  id: string;
  project: string;
  repo: string;
  /** When it created its first work item. */
  startedAt: number;
  workItems: number;
  /** Its jobs so far, oldest first. */
  jobs: JobView[];
  costUsd: number;
  /**
   * True when it is no longer going though no report was recorded: none of its jobs is queued
   * or running and nothing has happened for `STOPPED_RUN_MINUTES`, as when the service stopped
   * under a run from the dashboard or the admin command was interrupted.
   */
  stopped: boolean;
}

/** How long a run with no report and no job going must have been quiet to count as stopped. */
export const STOPPED_RUN_MINUTES = 20;

/** What a run from the dashboard would do, before it is started: the suite's plan, as the admin command shows it without `--yes`. */
export interface ReferenceSuitePlanView {
  project: string;
  repo: string;
  /** The plan, as text: what it finds, what it would change and create, and what it may spend. */
  text: string;
  /** What is in the way; empty when it can start. */
  problems: string[];
  /** Why no run can start now apart from the plan, such as a run already going; null when nothing is. */
  blocked: string | null;
  timeoutMinutes: number;
  /** The fields the plan was made with, which a start must ask for as they are. */
  fields: ReferenceFields;
}

/** What a run from the dashboard is asked to do. */
export interface ReferenceSuiteStart {
  project: string;
  repo: string;
  /** How long each case may take, from 1 to 1440 minutes; 60 without it. */
  timeoutMinutes?: number;
  /** Leave the pull requests open, their branches in place and the work items open. */
  keep?: boolean;
  /**
   * Fields to set on each work item the suite creates, besides its own, by kind: those the
   * organization's process requires, such as a custom field on Bug. None without it.
   */
  fields?: Partial<ReferenceFields>;
}

/** The run this service started from the dashboard: under way, or the last one to end since the service started. */
export interface ReferenceSuiteLiveView {
  run: {
    project: string;
    repo: string;
    /** The dashboard user who started it. */
    startedBy: string;
    startedAt: number;
    finishedAt: number | null;
    /** `cancelling` once Cancel was pressed, while it stops the case under way and cleans up. */
    state: 'running' | 'cancelling' | 'finished';
    /** Who pressed Cancel, when someone did. */
    cancelledBy: string | null;
    /** 0 when every case passed and nothing was left behind; null while it runs. */
    exitCode: number | null;
    /** Its run ID, once it has made its first work item. */
    runId: string | null;
    /** What it has said so far, as the admin command prints it, the latest last; the oldest are dropped past `LIVE_LINES`. */
    lines: string[];
  } | null;
}

/** How many of a run's lines the service keeps to show. */
export const LIVE_LINES = 2_000;

/** The Validation screen's list: the runs still going, and every run recorded, newest first. */
export interface ReferenceRunsView {
  running: RunningReferenceRunView[];
  runs: ReferenceRunSummary[];
}

export interface ReferenceStageView {
  stage: Stage;
  /** `not run`: no job of the stage started. */
  status: 'passed' | 'failed' | 'not run';
  jobId: string | null;
  /** False once the job's record has been removed under the retention policy. */
  jobKept: boolean;
  durationMs: number | null;
  costUsd: number;
  model: string | null;
  promptVersion: string | null;
  checks: { name: string; passed: boolean; detail: string }[];
}

export interface ReferenceCaseView {
  id: string;
  title: string;
  status: ReferenceCaseStatus;
  /** Why it did not pass, or why it was not attempted or not covered; null for a case that passed. */
  reason: string | null;
  /** The work item it acted on, with its type as the suite created it; null for a case that had none. */
  workItem: { id: number; type: string } | null;
  pullRequestId: number | null;
  /** The pull request in Azure DevOps; null when there is none or the organization is not known. */
  pullRequestUrl: string | null;
  durationMs: number;
  costUsd: number;
  stages: ReferenceStageView[];
  /** The case's work item's jobs the factory still has, oldest first. */
  jobs: JobView[];
}

/** One run of the reference suite, from its stored report. */
export interface ReferenceRunDetailView {
  run: ReferenceRunSummary;
  /** What the stored report says; null when it is not one this factory can read. */
  report: {
    organizationUrl: string;
    fixtureVersion: string;
    factory: { version: string | null; commit: string | null };
    agentSdk: string | null;
    claudeCode: { bundled: string | null; reported: string[] };
    cases: ReferenceCaseView[];
    notCovered: { stage: Stage; reason: string }[];
    sinceLastRun: { runId: string; finishedAt: number; changes: string[] } | null;
    cleanup: { kept: boolean; removed: string[]; leftBehind: { what: string; reason: string }[] };
  } | null;
  /** Whether the bytes the report's download serves have the SHA-256 the run recorded. */
  reportMatches: boolean;
  /** Every job of the run the factory still has, oldest first. */
  jobs: JobView[];
}

/** The Health screen's Validation card: when the factory was last validated, and whether the versions in force still match. */
export interface ValidationView {
  /** The last run in which every case passed; null when none has. */
  validated: ReferenceRunView | null;
  /** The last run, passed or not; null when the suite has never run. */
  lastRun: ReferenceRunView | null;
  /** Each way the versions in force differ from the validated ones, in words. Empty when they match, or nothing was validated. */
  differences: string[];
  /** The stages the validated run did not cover, with why. */
  notCovered: { stage: Stage; reason: string }[];
  /** Each model in force that is not an exact version, in words: where, and why. */
  inexactModels: string[];
}

/** Which kind of Claude credential something was done with. */
export type ClaudeCredentialKind = 'subscription-token' | 'api-key';

/**
 * One model as Claude listed it for a credential (`supportedModels()` in the agent SDK), kept
 * with every field as Claude gave it.
 */
export interface ClaudeModelEntry {
  /** The ID to ask for: an exact ID, or a shorthand such as `opus`, perhaps with a suffix such as `[1m]`. */
  value: string;
  /** The exact ID a shorthand resolves to, when Claude says. */
  resolvedModel?: string;
  displayName?: string;
  description?: string;
  supportsEffort?: boolean;
  supportsAdaptiveThinking?: boolean;
  [field: string]: unknown;
}

/** A model the model box suggests: an exact ID, and the name Claude gives it (null where there is none). */
export interface ModelSuggestion {
  id: string;
  name: string | null;
}

/**
 * How the last refresh of the list of Claude models ended:
 * - `fetched`: the credential passed its test and the list was stored;
 * - `refused`: the credential did not pass its test, so the stored list was kept;
 * - `failed`: the credential passed, but the list could not be read, so the stored list was kept;
 * - `no-credential`: no Claude credential could be read, so nothing was asked.
 */
export type ModelRefreshOutcome = 'fetched' | 'refused' | 'failed' | 'no-credential';

export interface ModelRefreshView {
  at: number;
  outcome: ModelRefreshOutcome;
  /** What happened, in words. Never holds a credential. */
  message: string;
  /** The credential it was tried with; null when none could be read. */
  credentialKind: ClaudeCredentialKind | null;
}

/** The Health screen's Claude models card: the list the factory last fetched from Claude, and what it says of the stages' models. */
export interface ClaudeModelsView {
  /** When the stored list was fetched; null before the first time, when the list built into the factory is used. */
  fetchedAt: number | null;
  /** The credential the stored list was fetched with. */
  credentialKind: ClaudeCredentialKind | null;
  /** The models on the stored list, by exact ID, newest first within a family; the built-in list while none is stored. */
  models: ModelSuggestion[];
  lastRefresh: ModelRefreshView | null;
  /** When the list may next be refreshed on request; null when it may be now. A change of the Claude credential refreshes it at any time. */
  nextRefreshAt: number | null;
  /** The model a stage with none chosen runs on. It never changes by itself. */
  defaultModel: string;
  /** Each stage's model, at the level that chose it, that is not on the list, with what to choose instead; the default model too. Warnings. */
  notOffered: string[];
  /** Each stage's model with a newer one of its family on the list. Notes, not warnings. */
  newer: string[];
}

export interface LimitsView {
  maxCostPerJobUsd: number | null;
  dailyCostCapUsd: number | null;
}

/** One run of a repo's warm-up, which fills its cache for one key (story 651). */
export interface WarmUpRunView {
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  /** The start of the cache's key, as the logs give it. */
  key: string;
  /** The commit it ran at, of the default branch or of `branch`. */
  commit: string;
  /** The Feature branch it filled a cache from, for that run's jobs alone (bug 708), or null for the default branch. */
  branch: string | null;
  queuedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  /** Why it did not succeed, in a sentence; null when it did, or has not ended. */
  error: string | null;
  /** The end of what the failed command printed; null when there is none. */
  outputTail: string | null;
  /** The hosts the sandbox refused the failed command; empty when none. */
  refusedHosts: string[];
}

/** One of a repo's warm caches on disk (story 654): what jobs are given, newest first. */
export interface WarmCacheView {
  /** The start of the cache's key, as the logs give it. */
  key: string;
  /** The Feature branch it was filled from, given only to that run's jobs (bug 708), or null for the default branch. */
  branch: string | null;
  /** Its size in bytes, measured when the warm-up filled it; null for a cache filled before sizes were kept. */
  sizeBytes: number | null;
  /** When the warm-up that filled it finished. */
  filledAt: number;
}

export interface RepoSettingsView {
  name: string;
  /** The names the repo had before it was renamed in Azure DevOps, oldest first; a work item naming one still finds it. */
  formerNames: string[];
  /**
   * When discovery first found the repo missing from Azure DevOps (deleted there, or never
   * there), in milliseconds; null while Azure DevOps lists it. Only a missing repo can be removed.
   */
  missingSince: number | null;
  enabled: boolean;
  /** Commands that must pass before a change to the repo is published; empty when none are set. */
  verifyCommands: string[];
  /** Commands run before the agent starts a stage that changes code. */
  setupCommands: string[];
  /**
   * The repo's holdout commands: run by the factory after the verification commands pass,
   * with the holdout folder's path in `SIGIL_HOLDOUT_DIR`, before a change is pushed. Empty
   * when none are set, which leaves the holdout off.
   */
  holdoutCommands: string[];
  /** The folder on the factory's machine that holds the repo's holdout suite, which no agent may read; null when none is set. */
  holdoutFolder: string | null;
  /**
   * The repo's environment variables for its jobs, one `NAME=value` line each: given to the
   * agent and to the setup, verification and holdout commands. Empty when none are set.
   */
  jobEnvironment: string[];
  /** The repo's warm-up: the commands that fill a cache its jobs only read, and what they are given of it. No commands when it has none. */
  warmUp: WarmUp;
  /** The newest run of the repo's warm-up, queued, running or finished; null when none has been queued. */
  lastWarmUp: WarmUpRunView | null;
  /** The repo's warm caches on disk, newest first: the newest is the one jobs are given. Empty when it has none. */
  warmCaches: WarmCacheView[];
  /** Guidance added to the agent's instructions for this repo. */
  guidance: RepoGuidance;
  /** What this repo sets differently from its project. */
  overrides: ScopeOverrides;
}

export interface ProjectSettingsView {
  name: string;
  /** The names the project had before it was renamed in Azure DevOps, oldest first. */
  formerNames: string[];
  enabled: boolean;
  /** What this project sets differently from the factory. */
  overrides: ScopeOverrides;
  /** Guidance added to the agent's instructions for every repo in this project, before the repo's own. */
  guidance: RepoGuidance;
  repos: RepoSettingsView[];
}

export interface SettingsView {
  organizationUrl: string | null;
  /** The address used for links from work item comments to the dashboard. */
  dashboardUrl: string | null;
  projects: ProjectSettingsView[];
  /** Guidance added to the agent's instructions for every repo, before a project's and a repo's own. */
  guidance: RepoGuidance;
  /**
   * The whole factory's values of the scoped settings: what it sets, applied to the built-in
   * defaults. Projects inherit them, and each project's and repo's `overrides` are only what
   * that level sets differently.
   */
  factory: ScopeValues;
  defaultModel: string;
  /** The models the model boxes suggest: those Claude last listed for the factory's credential, or the built-in list while none has been fetched. */
  modelSuggestions: ModelSuggestion[];
  lastRefreshAt: number | null;
  /** Renames in Azure DevOps the last refresh could not follow yet, each a sentence: one waiting for a running job, or one whose new name the factory has already. */
  refreshNotes: string[];
  /**
   * The deployment's own name, logo and accent colour, each null while it is the Sigil Factory default, and the
   * signature line under the factory's comments in Azure DevOps, null while there is none.
   */
  branding: BrandingSettingsView;
  /** The factory's time zone, an IANA name such as `America/New_York`; null while none is set, when days are counted in UTC. */
  timeZone: string | null;
  /** The zone the server's own clock is set to, offered as a hint. */
  serverTimeZone: string;
  /** What the machine offers the factory, and how many jobs at once it is good for: for the Jobs at once row. */
  capacity: MachineCapacityView;
}

/** How well the factory's work held up in a period, counted per work item. */
export interface QualityView {
  workItems: number;
  /** Work items with a successful implement run. */
  implemented: number;
  /** Implemented items that then needed another implement run, a build fix or review comments addressed. */
  reworked: number;
  /** `reworked / implemented`, or null with nothing implemented. */
  reworkRate: number | null;
  fixJobs: number;
  addressJobs: number;
  /** Implement, fix and address jobs that finished, and how many of them succeeded. */
  codeJobs: number;
  codeJobsSucceeded: number;
  /** Work items with a pull request, and what all their jobs cost on average. */
  pullRequests: number;
  costPerPullRequestUsd: number | null;
  jobsPerWorkItem: number | null;
}

export interface AnalyticsView {
  days: number;
  /** The zone the days are counted in: the factory's time zone, or UTC while none is set. */
  timeZone: string;
  totals: {
    jobs: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    costUsd: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  };
  /**
   * The reference suite's jobs in the period, which every other figure here leaves out: real
   * work is counted apart from the suite's. The daily cost cap counts both.
   */
  referenceSuite: { jobs: number; costUsd: number };
  /** One entry per day in the period, oldest first, including days with no jobs. `referenceSuiteCostUsd` is the suite's, apart from `costUsd`. */
  byDay: { day: string; jobs: number; costUsd: number; referenceSuiteCostUsd: number }[];
  byStage: { stage: string; jobs: number; succeeded: number; failed: number; costUsd: number; averageTurns: number }[];
  byProject: { project: string; jobs: number; costUsd: number }[];
  byModel: { model: string; jobs: number; costUsd: number }[];
  quality: QualityView;
}

export interface NotificationsView {
  /** False when the server has no master key, so no webhook address can be stored. */
  available: boolean;
  /** Whether the Slack app's bot token is stored and can be read: a Slack app channel is posted to with it. */
  slackBotToken: boolean;
  /**
   * Whether each channel has somewhere to post: a webhook address, or for Slack a Slack app
   * channel instead. The address itself is never sent. `slackChannel` is the Slack app
   * channel's ID (not a secret) when Slack is posted to through the app; null otherwise.
   */
  channels: { name: NotifyChannel; configured: boolean; updatedAt: number | null; slackChannel: string | null }[];
  /**
   * Projects and repos that post to a channel of their own instead of the one above, and for
   * Slack the Slack app channel's ID when that channel is one; null for a webhook or none.
   */
  scopes: { project: string; repo: string | null; channels: NotifyChannel[]; slackChannel: string | null }[];
}

export interface AuditEntryView {
  id: number;
  at: number;
  /** The dashboard user, or `setup` for the first account. */
  actor: string;
  /** A short stable name, such as `job.cancel` or `credential.store`. */
  action: string;
  target: string | null;
  detail: Record<string, unknown> | null;
}

export interface AuditView {
  /** Newest first. */
  entries: AuditEntryView[];
  total: number;
}

/** The getting-started checklist: what the factory still needs before its first job. */
export interface SetupStatus {
  organization: boolean;
  azureDevOpsToken: boolean;
  claudeCredential: boolean;
  allowedUser: boolean;
  /** At least one project is on with at least one repo on. */
  repoEnabled: boolean;
  complete: boolean;
  factory: { running: boolean; reason: string | null };
}

/** Returned once, when the first account is created through setup. */
export interface NewAccountView {
  username: string;
  /** The secret to add to an authenticator app. It is not shown again. */
  totpSecret: string;
  otpauthUrl: string;
}

export interface UserView {
  username: string;
  role: UserRole;
  createdAt: number;
  /** True while the account is locked after too many wrong sign-ins. */
  locked: boolean;
}

export interface UsersView {
  /** The signed-in administrator, who cannot remove themself. */
  you: string;
  users: UserView[];
}

/** The version and the commit of the factory that is running, as its install package says: the version alone in a checkout, and nothing where nothing says. */
export interface FactoryVersionView {
  version: string | null;
  commit: string | null;
}

export interface SessionView {
  username: string | null;
  /** What the signed-in user may do; null when nobody is signed in. */
  role: UserRole | null;
  /** False when the server has no master key, so nobody can sign in. */
  available: boolean;
  /** True while no account exists, so the first one can be created with the setup code. */
  setupNeeded: boolean;
}
