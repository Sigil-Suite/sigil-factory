// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { AUDIT_ACTIONS, CREDENTIAL_NAMES, FACTORY_TRIGGER, retentionCountsText, retentionCountText, reviewPostsSentence, STAGE_LABELS, type AuditAction, type CredentialName, type FactoryVersionView, type JobDetailView, type JobStatus, type JobView, type JobWaitView, type ReviewSeverity, type Stage } from '@sigil-factory/shared';

// The stage names are shared with the server, which uses them in notifications.
export { STAGE_LABELS };

export const STATUS_LABELS: Record<JobStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  succeeded: 'Succeeded',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

/** The pill style from the design's stylesheet for each job status. */
export const STATUS_TONES: Record<JobStatus, '' | 'run' | 'ok' | 'bad' | 'wait'> = {
  queued: '',
  running: 'run',
  succeeded: 'ok',
  failed: 'bad',
  cancelled: 'wait',
};

/** What the pill of a running job says while the server has it waiting for its pull request's pipeline run (`JobView.waiting`). */
export const WAITING_LABEL = 'Waiting for the pipeline run';

/** Whether the server says the job is waiting: only a running job does. */
const isWaiting = (job: Pick<JobView, 'status' | 'waiting'>) => job.status === 'running' && job.waiting !== null;

/** A job's status as its pill says it: that it waits for the pipeline run, for a running job the server says is waiting for one, and the status's own name otherwise. */
export const jobStatusLabel = (job: Pick<JobView, 'status' | 'waiting'>): string => (isWaiting(job) ? WAITING_LABEL : STATUS_LABELS[job.status]);

/** The pill style of a job's status: a job that waits has the waiting one, not the running one. */
export const jobStatusTone = (job: Pick<JobView, 'status' | 'waiting'>): (typeof STATUS_TONES)[JobStatus] => (isWaiting(job) ? 'wait' : STATUS_TONES[job.status]);

/**
 * What a waiting job waits for, since when, and when the wait ends at the latest, with the
 * times in the viewer's own zone: the run by its number, or that the run of the commit
 * reviewed has not started yet.
 */
export function waitingText(wait: JobWaitView, now: Date = new Date()): string {
  const what = wait.run ? `the pull request’s pipeline run ${wait.run} to finish` : 'a pipeline run of the commit it reviewed to start on the pull request';
  return `Waiting for ${what}, before the review is posted. Waiting since ${when(wait.since, now)}, until ${when(wait.until, now)} at the latest.`;
}

/** How many running jobs wait for their pipeline runs, as the Running count says under its worker slots; nothing for none. */
export const waitingJobsNote = (waiting: number): string | null => (waiting <= 0 ? null : waiting === 1 ? '1 more waits for its pipeline run' : `${waiting} more wait for their pipeline runs`);

export const stageLabel = (stage: string) => STAGE_LABELS[stage as Stage] ?? stage;

/** What each credential is called on screen, by the name it is stored under. */
export const CREDENTIAL_LABELS: Record<CredentialName, string> = {
  [CREDENTIAL_NAMES.azureDevOpsPat]: 'Azure DevOps token',
  [CREDENTIAL_NAMES.azureDevOpsServicePrincipal]: 'Azure DevOps service principal',
  [CREDENTIAL_NAMES.azureDevOpsReader]: 'Azure DevOps reader',
  [CREDENTIAL_NAMES.claudeSubscriptionToken]: 'Claude subscription token',
  [CREDENTIAL_NAMES.claudeApiKey]: 'Claude API key',
  [CREDENTIAL_NAMES.slackBotToken]: 'Slack bot token',
  [CREDENTIAL_NAMES.slackAppToken]: 'Slack app-level token',
};

/** A credential's name on screen; one this version does not know is shown by the name it is stored under. */
export const credentialLabel = (name: string): string => CREDENTIAL_LABELS[name as CredentialName] ?? name;

export function money(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

/** `6m 12s`, `45s`, `1h 03m`. A job that has not run shows a dash. */
export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) {
    return '–';
  }
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
  }
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** `1,234` up to a million, then `1.9M`. */
export function count(value: number): string {
  return value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value.toLocaleString('en-US');
}

/** A count with its noun: `1 project`, `2 projects`, `1,234 entries`. Give the plural when adding an s is not it. */
export function plural(value: number, singular: string, many: string = `${singular}s`): string {
  return `${value.toLocaleString('en-US')} ${value === 1 ? singular : many}`;
}

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const clock = (date: Date) => `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

/** `Today 14:02`, `Yesterday 16:12`, or `9 Nov 16:12`, in the viewer's own time zone. */
export function when(timestamp: number | null | undefined, now: Date = new Date()): string {
  if (timestamp === null || timestamp === undefined) {
    return '–';
  }
  const date = new Date(timestamp);
  if (sameDay(date, now)) {
    return `Today ${clock(date)}`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) {
    return `Yesterday ${clock(date)}`;
  }
  return `${date.getDate()} ${date.toLocaleString('en-US', { month: 'short' })} ${clock(date)}`;
}

/** `12 s ago`, `3 min ago`, `2 h ago`. */
export function ago(timestamp: number | null | undefined, now: number = Date.now()): string {
  if (timestamp === null || timestamp === undefined) {
    return 'never';
  }
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 60) {
    return `${seconds} s ago`;
  }
  if (seconds < 3600) {
    return `${Math.round(seconds / 60)} min ago`;
  }
  if (seconds < 86_400) {
    return `${Math.round(seconds / 3600)} h ago`;
  }
  return `${plural(Math.round(seconds / 86_400), 'day')} ago`;
}

const DAY_MS = 86_400_000;
/** How soon before its expiry a credential is flagged. */
export const EXPIRY_WARNING_DAYS = 14;

/**
 * How close a credential is to its expiry date: nothing to say while it is far off,
 * a warning in the last two weeks, and an error once it has passed.
 */
export function expiry(expiresAt: number | null | undefined, now: number = Date.now()): { tone: 'wait' | 'bad'; text: string } | null {
  if (expiresAt === null || expiresAt === undefined) {
    return null;
  }
  if (expiresAt <= now) {
    return { tone: 'bad', text: 'Expired' };
  }
  const days = Math.ceil((expiresAt - now) / DAY_MS);
  if (days > EXPIRY_WARNING_DAYS) {
    return null;
  }
  return { tone: 'wait', text: days === 1 ? 'Expires within a day' : `Expires in ${days} days` };
}

/** True for an action this version knows. An entry written by another version may carry one it does not. */
export function isAuditAction(value: string): value is AuditAction {
  return (AUDIT_ACTIONS as readonly string[]).includes(value);
}

/** A label for every action the server records: one missing here fails the type check. */
const AUDIT_LABELS: Record<AuditAction, string> = {
  'sign-in': 'Signed in',
  'sign-in.refused': 'Sign-in refused',
  'password.confirm': 'Gave their password again',
  'password.refused': 'Password refused',
  'account.create': 'Created the first account',
  'factory.tags': 'Set the factory tags on',
  'factory.comment': 'Commented on',
  'factory.task': 'Created the child task',
  // Its detail says what was done to the plan's work item: created, revised, or moved to a state.
  'factory.plan': 'Wrote the plan',
  // Its detail names the State; a work item's owner is its Assigned To.
  'factory.state': 'Set the State of',
  'factory.owner': 'Set the owner of',
  // Its detail says which of the Description and the Acceptance Criteria were written, from a proposal of a Feature run's refine.
  'factory.story-text': 'Wrote the proposed text of',
  'factory.push': 'Pushed a branch to',
  // A Feature branch, once the Feature's pull request was completed; its detail names the branch and the commit it was at.
  'factory.branch-delete': 'Deleted a branch of',
  'factory.pull-request': 'Opened pull request',
  // One into a Feature branch; its detail names the commit merged, and that its work items were left as they were.
  'factory.pull-request-complete': 'Completed pull request',
  'factory.pull-request-publish': 'Published pull request',
  // A Feature's pull request into the default branch: its list of what was built, written again.
  'factory.pull-request-description': 'Wrote the description of pull request',
  'factory.pull-request-comment': 'Commented on pull request',
  'factory.pull-request-thread': 'Set the status of a comment thread on pull request',
  'factory.pull-request-label': 'Labelled pull request',
  'factory.auto-review': 'Queued an automatic review of',
  // Its detail names whose "Waiting for author" vote started it.
  'factory.auto-address': 'Queued an address job after a vote, for',
  // A fix queued by itself when the pull request was found to conflict with the branch it merges into.
  'factory.auto-fix': 'Queued a fix of a conflicted pull request for',
  // A running tag found with no job behind it; its detail names the tag and the tags the item was given.
  'factory.stuck-tag': 'Cleared a running tag left with no job on',
  // A file of a work item or its parent, for a job's reference folder; its detail says whether it was kept, and why not.
  'factory.reference-file': 'Fetched, or skipped, a reference file for a job from',
  // Its target is the new name (`Project` or `Project/Repo`); its detail the old name and the Azure DevOps ID.
  'factory.rename': 'Followed a rename in Azure DevOps, to',
  // Its detail names the warm-up, its key and the commit it ran at.
  'factory.warm-up-start': 'Started a warm-up of the cache of',
  // Its detail says how it ended, how long it took, and why when it did not succeed.
  'factory.warm-up-end': 'Finished a warm-up of the cache of',
  // Its detail lists the caches removed, each as its repo's folder and the start of its key.
  'factory.cache-remove': 'Removed what is no longer kept of the',
  'export.audit': 'Exported the audit log',
  'export.jobs': 'Exported job records',
  'export.job': 'Exported the record of job',
  // Its target is the work item (`Project#42`) or the pull request (`Project/Repo!7`); its detail the file's SHA-256 and size.
  'export.record': 'Exported the complete record of',
  'user.create': 'Added the user',
  'user.role': 'Changed the role of',
  'user.password': 'Reset the password of',
  'user.remove': 'Removed the user',
  'access.refused': 'Was refused',
  // Its detail lists the keys removed, and whether a fresh warm-up was looked for.
  'cache.remove': 'Removed the warm caches of',
  'job.cancel': 'Cancelled',
  'job.start': 'Started a stage as',
  'job.start-many': 'Started a stage for several work items in',
  'job.retry': 'Retried',
  'credential.store': 'Stored the credential',
  'credential.delete': 'Deleted the credential',
  'credential.refused': 'Refused a change to the credential',
  'credential.claude-choice': 'Set the Claude credential for jobs to',
  'credential.azure-devops-choice': 'Set the Azure DevOps credential to',
  // Done with the admin command; its detail carries key fingerprints and counts, never a key.
  'master-key.rotate': 'Rotated the master key',
  'settings.project': 'Changed the project',
  'settings.repo': 'Changed the repo',
  'settings.remove-repo': 'Removed the repo',
  // Its target is a project, or "every repository"; its detail names the pieces written, never their text.
  'settings.guidance': 'Changed the guidance for',
  'settings.allow-user': 'Allowed to start jobs:',
  'settings.disallow-user': 'No longer allowed to start jobs:',
  'settings.plan-approval': 'Changed the plan approval override',
  'settings.allow-anyone': 'Changed whether anyone may start jobs',
  'settings.pr-reviewer': 'Changed the pull request reviewer setting',
  // Its target is already "pull requests opened as drafts" or "pull requests opened ready for review".
  'settings.pr-open-as': 'Switched to',
  'settings.plan-tasks': 'Changed child tasks from a plan',
  // Its target is already "plan work item type <name>".
  'settings.plan-work-item-type': 'Set the',
  'settings.plan-fallback-to-task': 'Changed the plan fallback to a Task',
  // Its target is already "related work items <number>".
  'settings.related-work-items': 'Set the',
  // Its target is how many patterns the list holds ("2 requirement types", "no requirement types"); its detail the patterns.
  'settings.requirement-types': 'Set the work item types that are requirements to',
  // Its target is already "automatic review on" or "automatic review off".
  'settings.auto-review': 'Switched',
  // Its target is "reviews post findings from medium"; its detail the severity.
  'settings.review-post-severity': 'Set',
  // Its target is "pipeline wait minutes 10"; its detail the minutes.
  'settings.pipeline-wait-minutes': 'Set',
  // Likewise: "automatic address on" or "automatic address off".
  'settings.auto-address': 'Switched',
  // Likewise: "automatic conflict fix on" or "automatic conflict fix off".
  'settings.auto-fix-conflicts': 'Switched',
  // Its target is "fix and address rounds 4"; its detail the rounds.
  'settings.fix-and-address-rounds': 'Set',
  // Its target is "stuck retries 1"; its detail the retries.
  'settings.stuck-retries': 'Set',
  // Its target is "stuck story stop" or "stuck story skip"; its detail the action.
  'settings.stuck-action': 'Set',
  // Likewise: "discovery on" or "discovery off".
  'settings.discovery': 'Switched',
  // Its target is "discovery log lines 30"; its detail the lines.
  'settings.discovery-log-lines': 'Set',
  // Likewise: "safety-critical on" or "safety-critical off".
  'settings.safety-critical': 'Switched',
  // Its target is how many hosts the list holds ("3 hosts", "no hosts"); its detail the hosts.
  'settings.allowed-hosts': "Set the hosts the agent's commands may reach to",
  // Its target is "unsandboxed agents on" or "unsandboxed agents off".
  'settings.unsandboxed-agents': 'Switched',
  // Its target is "jobs at once 3"; its detail the number.
  'settings.jobs-at-once': 'Set',
  // Its target is "agent command minutes 30"; its detail the minutes.
  'settings.agent-command-minutes': 'Set',
  // Its target is "command minutes 20"; its detail the minutes.
  'settings.command-minutes': 'Set',
  // Its target is "warm cache 4 GB"; its detail the GB.
  'settings.warm-cache-gb': 'Set',
  // Its target is "warm caches 8 GB"; its detail the GB.
  'settings.warm-caches-gb': 'Set',
  // Its target is "factory:auto on" or "factory:auto off".
  'settings.allow-factory-auto': 'Switched',
  // Its target is how many patterns the list holds ("2 protected paths", "no protected paths"); its detail the patterns.
  'settings.protected-paths': 'Set the paths the agent may not change to',
  // Likewise: "23 watched paths", "no watched paths".
  'settings.watched-paths': 'Set the paths a change is flagged for to',
  // Its target is "verification required on" or "verification required off".
  'settings.require-verification': 'Switched',
  // Likewise: "21 dependency file patterns", "no dependency file patterns".
  'settings.dependency-files': 'Set the other dependency files to',
  // Its target is "new dependencies refused on" or "new dependencies refused off".
  'settings.refuse-new-dependencies': 'Switched',
  // Its target is "retention hold on" or "retention hold off".
  'settings.retention-hold': 'Switched',
  // Its target is "exact models required on" or "exact models required off".
  'settings.require-exact-models': 'Switched',
  // Its target is "independent checking on" or "independent checking off".
  'settings.independent-checking': 'Switched',
  // Its target is "direct message to the owner on" or "direct message to the owner off".
  'settings.direct-message-owner': 'Switched',
  'settings.model': 'Changed the model for',
  'settings.limits': 'Changed the spending limits',
  'settings.turn-limits': 'Changed the turn limits',
  'settings.overrides': 'Changed the settings of',
  'settings.organization': 'Set the organization to',
  // The name and the accent colour, each old to new. A logo's entry gives whether it was added, replaced or removed, its kind and size, never the image.
  'settings.branding': 'Changed the branding',
  'settings.branding-logo': 'Changed the logo',
  'settings.branding-dark-logo': 'Changed the logo for dark mode',
  'settings.branding-reset': 'Reset the branding to Sigil Factory',
  // Its target is the zone chosen; its detail the zone before, null while none was set.
  'settings.time-zone': "Set the factory's time zone to",
  'notifications.set-channel': 'Set the notification webhook for',
  'notifications.remove-channel': 'Removed the notification webhook for',
  'notifications.event': 'Changed the notification',
  // A button pressed in Slack. Its target is the job; its detail names the Slack user (ID, name, email) and the email they were matched by.
  'chat.approve-plan': 'Approved from Slack the plan of',
  'chat.advance': 'Started from Slack the next stage after',
  'chat.retry': 'Retried from Slack',
  'chat.cancel': 'Cancelled from Slack',
  // Its detail says which button and why nothing was done.
  'chat.refused': 'Was refused a button in Slack on',
  'queue.pause': 'Paused the queue',
  'queue.resume': 'Resumed the queue',
  // Its detail is the deadline and the reason, and the drain it replaced, if any.
  'drain.start': 'Started a drain before a stop',
  'drain.cancel': 'Called off the drain',
  // Done by the factory: the jobs still running at the deadline, which it cancelled.
  'drain.deadline': "Cancelled the jobs still running at the drain's deadline",
  'drain.clear': 'Ended the drain when the factory started',
  'settings.refresh': 'Refreshed projects and repos from Azure DevOps',
  // Its detail is how the refresh ended and how many models Claude listed.
  'claude-models.refresh': 'Refreshed the list of Claude models',
  'settings.change': 'Changed a setting:',
  // Its target is the kind of record: "transcripts", "the audit log".
  'settings.retention': 'Changed how long to keep',
  'retention.apply': 'Removed records past their retention period',
  'retention.audit': 'Removed audit entries past their retention period',
  // Tamper evidence: the hash chain, its checks and the export. Done by the factory or with the admin command.
  'audit.chain-start': 'Started the hash chain of the audit log',
  'audit.export': 'Exported new audit entries',
  'audit.verify-failed': 'The audit log failed its check',
  'settings.audit-export': 'Changed the audit export folder',
  // Run with the admin command or from the dashboard; its target is the repo, its detail the report's SHA-256 and whether every case passed.
  'reference-suite.run': 'Ran the reference suite in',
  'reference-suite.start': 'Started the reference suite from the dashboard in',
  'reference-suite.cancel': 'Cancelled the reference suite running in',
};

const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const day = (value: unknown) => (typeof value === 'string' ? value.slice(0, 10) : 'an unknown day');

const entriesText = (entries: number) => plural(entries, 'entry', 'entries');

/** The detail of the entries the retention policy and the audit log's own checks write, in words instead of as a list of keys. */
const DETAILS_IN_WORDS: Partial<Record<AuditAction, (detail: Record<string, unknown>) => string>> = {
  // Said plainly, so nobody takes the earlier entries for having been protected when they were written.
  'audit.chain-start': (detail) => `${entriesText(number(detail.sealed))} written before the chain existed ${number(detail.sealed) === 1 ? 'was' : 'were'} sealed after the fact`,
  'audit.export': (detail) => `${entriesText(number(detail.entries))} (${number(detail.firstId)} to ${number(detail.lastId)}) to ${String(detail.folder)}`,
  'audit.verify-failed': (detail) => String(detail.message ?? detail.problem ?? ''),
  'settings.audit-export': (detail) => `from ${String(detail.from)} to ${String(detail.to)}`,
  'claude-models.refresh': (detail) => (detail.outcome === 'fetched' ? `${plural(number(detail.models), 'model')} listed` : `not fetched (${String(detail.outcome)})`),
  'reference-suite.run': (detail) => `${detail.passed === true ? 'every case passed' : 'not every case passed'}; report SHA-256 ${String(detail.reportSha256)}`,
  'settings.retention': (detail) => `from ${String(detail.from)} to ${String(detail.to)}`,
  'settings.time-zone': (detail) => `from ${typeof detail.from === 'string' ? detail.from : 'none set (UTC)'} to ${String(detail.to)}`,
  'retention.apply': (detail) =>
    retentionCountsText({ transcripts: number(detail.transcripts), jobs: number(detail.jobs), webhooks: number(detail.webhooks), audit: number(detail.audit), workspaces: number(detail.workspaces) }) ?? 'nothing',
  'retention.audit': (detail) => `${retentionCountText('audit', number(detail.entries))}, written from ${day(detail.from)} to ${day(detail.to)}`,
};

/** An audit entry in words: what happened, a job to link to if there is one, and the rest. */
export function describeAudit(entry: { action: string; target: string | null; detail: Record<string, unknown> | null }): { what: string; jobId: string | null; detail: string } {
  // An entry written by another version may carry an action this one has no label for: it is shown as stored.
  const known = isAuditAction(entry.action) ? entry.action : null;
  const label = known ? AUDIT_LABELS[known] : entry.action;
  // The job entries and the Slack buttons' are about a job, linked to by its target.
  const isJob = entry.action.startsWith('job.') || entry.action.startsWith('chat.');
  const inWords = entry.detail && known ? DETAILS_IN_WORDS[known] : undefined;
  const detail = inWords
    ? inWords(entry.detail!)
    : Object.entries(entry.detail ?? {})
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(' && ') || 'none' : String(value)}`)
        .join(', ');
  return { what: isJob || !entry.target ? label : `${label} ${entry.target}`, jobId: isJob ? entry.target : null, detail };
}

/** The run of the reference suite an audit entry records, for the link to it on the Validation screen; null for any other entry. */
export function auditRunId(entry: { action: string; detail: Record<string, unknown> | null }): string | null {
  const runId = entry.detail?.runId;
  return entry.action === 'reference-suite.run' && typeof runId === 'string' && runId !== '' ? runId : null;
}

/**
 * Who or what started a job, in words. `who` is short, for a table; `sentence` says it in
 * full. A review the factory queued by itself reads as automatic, not as a person, and so
 * does an address job it queued after a reviewer voted "Waiting for author", which names the
 * reviewer, and a fix it queued for a pull request in conflict. A review says what it posts, from what only a job's detail carries:
 * every finding when `safetyCritical` says its repo was, and otherwise the findings from `reviewPostSeverity` up (High when not given).
 * A review someone asked for says it only where the detail gives `reviewPostSeverity`.
 */
export function startedBy(job: { automatic: boolean; stage: string; triggeredBy: string; triggerTag: string; safetyCritical?: boolean; reviewPostSeverity?: ReviewSeverity }): { who: string; sentence: string } {
  const reports = reviewPostsSentence(job.reviewPostSeverity ?? 'high', job.safetyCritical === true);
  if (!job.automatic) {
    const triggered = `Triggered by ${job.triggeredBy} with ${job.triggerTag}`;
    return { who: job.triggeredBy, sentence: job.stage === 'review' && job.reviewPostSeverity !== undefined ? `${triggered}. ${reports}` : triggered };
  }
  if (job.stage === 'address') {
    // A retry is by `dashboard:<user>`, or `slack:<email>` from a button in Slack; the first run is by whoever voted.
    return RETRIED_BY.some((prefix) => job.triggeredBy.startsWith(prefix))
      ? { who: `Automatic, retried by ${job.triggeredBy}`, sentence: `Automatic address, started again by ${job.triggeredBy}.` }
      : { who: `Automatic, vote by ${job.triggeredBy}`, sentence: `Started automatically: ${job.triggeredBy} voted Waiting for author.` };
  }
  if (job.stage === 'fix') {
    // Queued by the watcher when the pull request was found in conflict with the branch it merges into.
    return job.triggeredBy === FACTORY_TRIGGER
      ? { who: 'Automatic', sentence: 'Started automatically: its pull request conflicts with the branch it merges into.' }
      : { who: `Automatic, retried by ${job.triggeredBy}`, sentence: `Automatic conflict fix, started again by ${job.triggeredBy}.` };
  }
  return job.triggeredBy === FACTORY_TRIGGER
    ? { who: 'Automatic', sentence: `Started automatically after implement. ${reports}` }
    : { who: `Automatic, retried by ${job.triggeredBy}`, sentence: `Automatic review, started again by ${job.triggeredBy}. ${reports}` };
}

/** How the server names whoever retried a job from the dashboard, or from Slack. */
const RETRIED_BY = ['dashboard:', 'slack:'];

/** `job-3f9a41c2`: the start of the job's ID, enough to tell jobs apart on screen. */
export const shortId = (id: string) => `job-${id.slice(0, 8)}`;

/**
 * A job's error split for its page: its opening, the text before the first blank line or code
 * fence, which is always shown, and the rest, most often a command's output, which is shown on
 * asking. The rest is empty when there is nothing after the opening. An error that starts with a
 * code fence has no opening of its own: it is all opening, as it would otherwise show nothing.
 */
export function errorParts(error: string): { opening: string; rest: string } {
  const lines = error.replace(/\r\n/g, '\n').trim().split('\n');
  const end = lines.findIndex((line) => line.trim() === '' || line.trimStart().startsWith('```'));
  if (end <= 0) {
    return { opening: lines.join('\n'), rest: '' };
  }
  return { opening: lines.slice(0, end).join('\n').trimEnd(), rest: lines.slice(end).join('\n').trim() };
}

/** The factory's version and short commit as the app shell shows them; the version alone for a checkout with no commit, and null where nothing is known. */
export function versionLine({ version, commit }: FactoryVersionView): string | null {
  if (!version) {
    return null;
  }
  return commit ? `Sigil Factory ${version} · ${commit.slice(0, 7)}` : `Sigil Factory ${version}`;
}

/** A row of the Outputs card that names a plan's work item: what to call it, what it says, and where it is. */
export interface PlanRow {
  label: string;
  text: string;
  url: string | null;
}

/**
 * The rows the Outputs card gives the plan of a job. A plan job names the plan it wrote or revised, with its state when
 * written, and the approved plan it superseded; an implement job, the plan and revision it built from. A plan job that
 * kept its plan only in the comment says so, as its record does. A job with no record has no such row, whatever its stage: a
 * plan job from before the record was kept may well have written a plan work item.
 */
export function planRows(job: Pick<JobDetailView, 'plan'>): PlanRow[] {
  const { plan } = job;
  if (!plan) {
    return [];
  }
  if (plan.role === 'comment') {
    return [{ label: 'Plan', text: "In the work item's comment", url: null }];
  }
  const name = `${plan.type} #${plan.id}`;
  if (plan.role === 'built') {
    return [{ label: 'Built from', text: `${name}, revision ${plan.rev}, ${plan.state.toLowerCase()}`, url: plan.url }];
  }
  const rows: PlanRow[] = [{ label: 'Plan', text: `${name} (${plan.state})`, url: plan.url }];
  if (plan.superseded) {
    rows.push({ label: 'Superseded', text: `${plan.superseded.type} #${plan.superseded.id}`, url: plan.superseded.url });
  }
  return rows;
}
