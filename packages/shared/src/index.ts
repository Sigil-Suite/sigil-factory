// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/*
 * What the server and the dashboard share: the shapes of the API's answers and requests with
 * the names and values both read (`api.ts` and the types here), the role rule (`roles.ts`),
 * and the logic both run, so that the two cannot disagree (the settings registry and scopes,
 * branding, retention, the audit log's words and the time zone). What only the server uses is
 * in `apps/server/src`, beside the code that uses it.
 */

/** Lifecycle stages a job can run. Each maps to a `factory:<stage>` trigger tag. */
export const STAGES = ['triage', 'refine', 'plan', 'implement', 'review', 'fix', 'address', 'test', 'release-notes'] as const;
export type Stage = (typeof STAGES)[number];

/** What each stage is called on screen and in a notification. */
export const STAGE_LABELS: Record<Stage, string> = {
  triage: 'Triage',
  refine: 'Refine',
  plan: 'Plan',
  implement: 'Implement',
  review: 'Review',
  fix: 'Fix build',
  address: 'Address review',
  test: 'Add tests',
  'release-notes': 'Release notes',
};

export const JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** Who started a review that the factory queued by itself. An address job it queued after a vote names the voter instead. */
export const FACTORY_TRIGGER = 'factory';

export * from './api.js';
export * from './settings-registry.js';
export * from './scopes.js';
export * from './retention.js';
export * from './audit.js';
export * from './audit-actions.js';
export * from './roles.js';
export * from './branding.js';
export * from './time-zone.js';
export * from './hosts.js';
export * from './path-patterns.js';
export * from './models.js';
export * from './work-items.js';
export * from './reference-suite.js';
export * from './capacity.js';
export * from './drain.js';
export * from './job-environment.js';
export * from './warm-up.js';
export * from './review-severity.js';

/**
 * What a team wants the agent to know about a repo, beyond the repo's own files: under
 * `all` for every stage, and under a stage's name for that stage only. The factory and a
 * project hold guidance of the same shape, for every repo and for the project's repos.
 */
export type RepoGuidance = Partial<Record<Stage | 'all', string>>;
/** The most text one piece of guidance may hold. */
export const MAX_GUIDANCE_CHARS = 8_000;

/**
 * Stages that can be started for many work items at once: the ones that only read and
 * need nothing built first. Release notes only read too, but they describe a change that
 * has to exist already, so they are asked for one work item at a time.
 */
export const BULK_STAGES = ['triage', 'refine', 'plan'] as const;
/** The most work items one bulk start takes. */
export const MAX_BULK_ITEMS = 50;

// How a pull request is opened and who reviews it (`PR_REVIEWER_MODES`, `PR_OPEN_MODES`) are
// declared with the settings that choose them, in settings-registry.ts.

/**
 * What a dashboard account may do. Each role includes the ones before it.
 * - `viewer`: see everything except the accounts; change nothing.
 * - `operator`: also run the factory day to day: start, cancel and retry jobs, pause the queue.
 * - `admin`: also change settings, credentials, notifications and accounts.
 */
export const USER_ROLES = ['viewer', 'operator', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** Chat services the factory can post to. */
export const NOTIFY_CHANNELS = ['slack', 'teams'] as const;
export type NotifyChannel = (typeof NOTIFY_CHANNELS)[number];

/** What the factory can tell a chat channel about. */
export const NOTIFY_EVENTS = ['job-failed', 'job-needs-review', 'job-cancelled', 'credential-expiring'] as const;
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number];
/** Failures and results to look at are on unless switched off; cancellations are off. */
export const NOTIFY_DEFAULTS: Record<NotifyEvent, boolean> = {
  'job-failed': true,
  'job-needs-review': true,
  'job-cancelled': false,
  'credential-expiring': true,
};

/** Models offered in the dashboard. Any other model ID can be typed in. The default is the server's, sent with the settings. */
export const KNOWN_MODELS = ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const;

/**
 * Which Claude credential jobs use. `auto` uses the subscription token when one is stored
 * and the API key otherwise; the other two use only the one named.
 */
export const CLAUDE_CHOICES = ['auto', 'subscription', 'api-key'] as const;
export type ClaudeChoice = (typeof CLAUDE_CHOICES)[number];

/**
 * Which credential the factory signs in to Azure DevOps with: a personal access token, or
 * a service principal (an app registered in Microsoft Entra). There is no `auto`: the two
 * make Azure DevOps show the factory's work under different names, so an install names one.
 * The personal access token until someone chooses, so an existing install is unchanged.
 */
export const ADO_CREDENTIAL_CHOICES = ['pat', 'service-principal'] as const;
export type AdoCredentialChoice = (typeof ADO_CREDENTIAL_CHOICES)[number];

/**
 * The credentials the factory uses, by the name each is stored under, shown under on the
 * Credentials screen and given to the admin command's `set-credential`.
 */
export const CREDENTIAL_NAMES = {
  azureDevOpsPat: 'azure-devops-pat',
  /**
   * The service principal the factory can sign in to Azure DevOps as: its tenant and client
   * IDs with a client secret or a certificate, sealed together as one value so the set is
   * always replaced and deleted as a whole.
   */
  azureDevOpsServicePrincipal: 'azure-devops-service-principal',
  /**
   * The reader: a second Azure DevOps identity, a personal access token or a service principal,
   * used only to read what discovery looks for in other repos and work items, never to write
   * and never given to an agent. Its kind and its parts are sealed together as one value.
   */
  azureDevOpsReader: 'azure-devops-reader',
  /** A Claude subscription token. Used in preference to the API key when both are stored. */
  claudeSubscriptionToken: 'claude-subscription-token',
  claudeApiKey: 'claude-api-key',
  /**
   * The bot token (`xoxb-…`) of the factory's Slack app, which posts to Slack app channels
   * with the Web API, in a thread per work item. One for the whole factory: a project's or a
   * repo's own Slack app channel is posted to with it too.
   */
  slackBotToken: 'slack-bot-token',
  /**
   * The app-level token (`xapp-…`, scope `connections:write`) of the same Slack app, which
   * opens the Socket Mode connection that button presses arrive over. Without it the
   * messages carry no buttons' answers: the factory needs no public address for them.
   */
  slackAppToken: 'slack-app-token',
} as const;
export type CredentialName = (typeof CREDENTIAL_NAMES)[keyof typeof CREDENTIAL_NAMES];
