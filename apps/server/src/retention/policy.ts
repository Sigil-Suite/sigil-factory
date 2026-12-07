// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import {
  auditHeldBackText,
  RETENTION_KINDS,
  RETENTION_LABELS,
  RETENTION_MINIMUM_DAYS,
  retentionCountsText,
  retentionCountText,
  retentionHoldText,
  retentionPeriodProblem,
  type AuditAction,
  type JobStatus,
  type RetentionCounts,
  type RetentionKind,
  type RetentionPeriods,
  type RetentionRun,
} from '@sigil-factory/shared';
import { TERMINAL_JOB_STATUSES } from '../orchestrator/job-statuses.js';

/**
 * The retention policy's decisions, as functions with no I/O: which periods are valid,
 * what they mean at a given moment, and what the admin command prints. `runner.ts` does
 * the reading and removing around them.
 */

const DAY_MS = 86_400_000;

/** True for one of the kinds of record the policy keeps for a period, as a request or the admin command names it. */
export const isRetentionKind = (value: unknown): value is RetentionKind => RETENTION_KINDS.includes(value as RetentionKind);

/** The audit actions the policy writes. */
export const RETENTION_APPLIED_ACTION = 'retention.apply' satisfies AuditAction;
export const AUDIT_REMOVED_ACTION = 'retention.audit' satisfies AuditAction;
export const RETENTION_CHANGED_ACTION = 'settings.retention' satisfies AuditAction;

/** The settings key a kind's period is stored under. */
export const retentionSettingKey = (kind: RetentionKind) => `retention/${kind}`;
export const RETENTION_LAST_RUN_KEY = 'retention/last-run';

/** How long after a job finished its workspace is left alone, so the job's own clean-up is never raced. */
export const WORKSPACE_GRACE_MS = 60 * 60_000;

/** Analytics can look this many days back; a shorter period for job records shortens it. */
const ANALYTICS_DAYS = 90;

export const keepForever = (): RetentionPeriods => ({ transcripts: null, jobs: null, webhooks: null, audit: null });
export const noCounts = (): RetentionCounts => ({ transcripts: 0, jobs: 0, webhooks: 0, audit: 0, workspaces: 0 });
export const totalRemoved = (counts: RetentionCounts) => counts.transcripts + counts.jobs + counts.webhooks + counts.audit + counts.workspaces;

/** A period in words, for a message or the audit log. */
export const periodText = (days: number | null) => (days === null ? 'forever' : days === 1 ? '1 day' : `${days} days`);

/**
 * The period a stored setting gives. Nothing stored keeps the records forever, and so
 * does anything that is not a valid period: a value below the minimum that reached the
 * database some other way must never remove anything.
 */
export function storedPeriod(kind: RetentionKind, value: string | undefined): number | null {
  if (value === undefined || !/^\d+$/.test(value)) {
    return null;
  }
  const days = Number(value);
  return retentionPeriodProblem(kind, days) === null ? days : null;
}

/** What someone typed for a period: a number of days, null for "forever", or undefined when it is neither. */
export function parseDays(text: string): number | null | undefined {
  const cleaned = text.trim().toLowerCase();
  if (cleaned === 'forever') {
    return null;
  }
  return /^\d+$/.test(cleaned) ? Number(cleaned) : undefined;
}

/**
 * For each kind, the time before which its records are removed; null where nothing is.
 * The minimums are applied here too, so the scheduled run holds to them whatever it is handed.
 */
export function cutoffs(periods: RetentionPeriods, now: number): Record<RetentionKind, number | null> {
  const cutoff = (kind: RetentionKind) => {
    const days = periods[kind];
    return days === null || retentionPeriodProblem(kind, days) !== null ? null : now - days * DAY_MS;
  };
  return { transcripts: cutoff('transcripts'), jobs: cutoff('jobs'), webhooks: cutoff('webhooks'), audit: cutoff('audit') };
}

/**
 * What a run removes of what the factory keeps about the Slack app (`slack_messages`,
 * `slack_threads`), which follows the period for job records; null while job records are
 * kept forever, when none of it goes. A message about a job goes with its job (the run
 * removes it as it removes the job, so a job a hold keeps keeps its messages); a message with
 * no job, or whose job is no longer recorded, goes once it was posted before `messagesBefore`.
 * A work item's thread goes once its last post is before `threadsIdleBefore`: the next
 * message about the work item then starts a new thread.
 */
export function slackCutoffs(cutoff: Pick<Record<RetentionKind, number | null>, 'jobs'>): { messagesBefore: number; threadsIdleBefore: number } | null {
  return cutoff.jobs === null ? null : { messagesBefore: cutoff.jobs, threadsIdleBefore: cutoff.jobs };
}

/**
 * The newest audit entry a run may remove. `newestPastPeriod` is the newest entry old
 * enough to go; `exportedThrough` is the last entry the audit export has written, or null
 * when no export folder is set. With a folder set, nothing goes that has not been
 * exported: the run stops at the last exported entry, and removes nothing (null) when
 * nothing has been exported yet.
 */
export function removableThrough(newestPastPeriod: number, exportedThrough: number | null): number | null {
  if (exportedThrough === null) {
    return newestPastPeriod;
  }
  const through = Math.min(newestPastPeriod, exportedThrough);
  return through >= 1 ? through : null;
}

/** What an administrator should know about how the periods work together. */
export function retentionNotes(periods: RetentionPeriods): string[] {
  const notes: string[] = [];
  const { jobs, transcripts } = periods;
  if (jobs !== null && (transcripts === null || transcripts > jobs)) {
    notes.push(
      `A job's transcript is removed with its record, so transcripts are removed after ${periodText(jobs)} too, not ${transcripts === null ? 'kept forever' : `after ${periodText(transcripts)}`}.`,
    );
  }
  if (jobs !== null && jobs < ANALYTICS_DAYS) {
    notes.push(`Analytics can look back ${ANALYTICS_DAYS} days. With job records kept for ${periodText(jobs)}, the days before that show fewer jobs and less cost than there were.`);
  }
  return notes;
}

/**
 * The run of the reference suite whose jobs the policy keeps, with their transcripts and the
 * texts their agents were told, whatever the periods: the run that holds the validated
 * versions, which is the last one in which every case passed (the one the Health screen's
 * Validation card shows), the later ID first between two that finished together. Null while
 * no run has passed. Every other run's jobs follow the periods; the runs themselves, with
 * their reports, are kept for good.
 */
export function validatedRunId(runs: readonly { id: string; passed: boolean; finishedAt: number }[]): string | null {
  let kept: { id: string; finishedAt: number } | null = null;
  for (const run of runs) {
    if (run.passed && (kept === null || run.finishedAt > kept.finishedAt || (run.finishedAt === kept.finishedAt && run.id > kept.id))) {
      kept = run;
    }
  }
  return kept?.id ?? null;
}

/** The repos a retention hold keeps, from each repo's hold as the scoped settings resolve it. */
export const heldRepos = <T extends { project: string; repo: string; held: boolean }>(repos: readonly T[]): { project: string; repo: string }[] =>
  repos.filter((repo) => repo.held).map(({ project, repo }) => ({ project, repo }));

/** What the audit entry of a run records: what it removed, and how many jobs a hold kept back, when any did. */
export const appliedDetail = (counts: RetentionCounts, heldByHolds: number): Record<string, number> => ({ ...counts, ...(heldByHolds > 0 ? { heldByHolds } : {}) });

/** What the audit log records about a changed period. */
export const periodChangeDetail = (from: number | null, to: number | null) => ({ from: periodText(from), to: periodText(to) });

/** The last run as stored, or null when there is none or it cannot be read. A run stored before holds existed kept nothing back. */
export function parseLastRun(value: string | undefined): RetentionRun | null {
  if (value === undefined) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  const run = parsed as { at?: unknown; removed?: Record<string, unknown>; heldByHolds?: unknown } | null;
  if (!run || typeof run !== 'object' || typeof run.at !== 'number' || !run.removed || typeof run.removed !== 'object') {
    return null;
  }
  const removed = noCounts();
  for (const what of Object.keys(removed) as (keyof RetentionCounts)[]) {
    const count = run.removed[what];
    removed[what] = typeof count === 'number' && count > 0 ? count : 0;
  }
  return { at: run.at, removed, heldByHolds: typeof run.heldByHolds === 'number' && run.heldByHolds > 0 ? run.heldByHolds : 0 };
}

/**
 * Which folders under `workspaces/` to remove: those named after a job that finished
 * more than the grace period ago. A folder whose job is queued, running or unknown is
 * left alone.
 */
export function orphanedWorkspaces(folders: string[], jobs: { id: string; status: string; finishedAt: number | null }[], now: number): string[] {
  const finished = new Map(jobs.filter((job) => TERMINAL_JOB_STATUSES.includes(job.status as JobStatus)).map((job) => [job.id, job.finishedAt]));
  return folders.filter((folder) => {
    const finishedAt = finished.get(folder);
    return finishedAt !== undefined && finishedAt !== null && finishedAt <= now - WORKSPACE_GRACE_MS;
  });
}

// The admin command

export const RETENTION_COMMANDS = ['retention', 'set-retention', 'purge'] as const;
export type RetentionCommandName = (typeof RETENTION_COMMANDS)[number];

export type RetentionCommand =
  | { action: 'show' }
  | { action: 'set'; kind: RetentionKind; days: number | null }
  | { action: 'purge'; check: boolean }
  /** What was typed cannot be done; `problem` says why, and nothing is changed. */
  | { action: 'refuse'; problem: string };

/** What one of the admin command's retention commands asks for, or why it cannot be done. */
export function parseRetentionCommand(command: RetentionCommandName, args: string[]): RetentionCommand {
  if (command === 'retention') {
    return args.length === 0 ? { action: 'show' } : { action: 'refuse', problem: 'Usage: factory retention' };
  }
  if (command === 'purge') {
    const check = args[0] === '--check';
    return args.length > 1 || (args.length === 1 && !check) ? { action: 'refuse', problem: 'Usage: factory purge [--check]' } : { action: 'purge', check };
  }
  const [kind, value] = args;
  if (args.length !== 2 || !kind?.trim() || !value?.trim()) {
    return { action: 'refuse', problem: `Usage: factory set-retention <${RETENTION_KINDS.join('|')}> <days|forever>` };
  }
  if (!isRetentionKind(kind)) {
    return { action: 'refuse', problem: `There is no kind "${kind}". The kinds are: ${RETENTION_KINDS.join(', ')}.` };
  }
  const days = parseDays(value);
  if (days === undefined) {
    return { action: 'refuse', problem: `"${value}" is not a period. Give a whole number of days, or "forever". Nothing was changed.` };
  }
  // The same rule the dashboard and the daily run hold to.
  const problem = retentionPeriodProblem(kind, days);
  return problem ? { action: 'refuse', problem: `${problem} Nothing was changed.` } : { action: 'set', kind, days };
}

// What the admin command prints

const KIND_TITLES: Record<RetentionKind, string> = { transcripts: 'Transcripts', jobs: 'Job records', webhooks: 'Webhook deliveries', audit: 'Audit log' };

/** What a run, or a look at what one would do, says of the jobs a retention hold kept back; nothing when it kept none. */
const holdLines = (heldByHolds: number) => (heldByHolds > 0 ? [retentionHoldText(heldByHolds)] : []);

/** `factory retention`: the periods and what applying them now would remove. */
export function retentionReport(periods: RetentionPeriods, wouldRemove: RetentionCounts, lastRun: RetentionRun | null, auditHeldBack = 0, heldByHolds = 0): string[] {
  const lines = RETENTION_KINDS.map((kind) => {
    const days = periods[kind];
    const kept = days === null ? 'kept forever' : `kept for ${periodText(days)}`;
    const now = days === null ? '' : `; ${retentionCountText(kind, wouldRemove[kind])} would be removed now`;
    return `${`${KIND_TITLES[kind]}:`.padEnd(20)}${kept}${now} (minimum ${RETENTION_MINIMUM_DAYS[kind]} days)`;
  });
  lines.push(`${'Workspaces:'.padEnd(20)}${retentionCountText('workspaces', wouldRemove.workspaces)} of finished jobs would be removed now`);
  for (const note of retentionNotes(periods)) {
    lines.push(`Note: ${note}`);
  }
  if (auditHeldBack > 0) {
    lines.push(`Note: ${auditHeldBackText(auditHeldBack)}`);
  }
  lines.push(...holdLines(heldByHolds).map((line) => `Note: ${line}`));
  const keptBack = lastRun && lastRun.heldByHolds > 0 ? ` ${lastRun.heldByHolds === 1 ? '1 job was' : `${lastRun.heldByHolds} jobs were`} kept back by retention holds.` : '';
  lines.push(lastRun ? `Last applied ${new Date(lastRun.at).toISOString()}: ${retentionCountsText(lastRun.removed) ?? 'nothing'} removed.${keptBack}` : 'The policy has not been applied yet.');
  lines.push('Change a period with: factory set-retention <transcripts|jobs|webhooks|audit> <days|forever>');
  return lines;
}

/** `factory purge` and `factory purge --check`. */
export function purgeReport(counts: RetentionCounts, check: boolean, auditHeldBack = 0, heldByHolds = 0): string[] {
  const what = retentionCountsText(counts);
  // Said in every case: entries that wait for the audit export, and jobs a hold keeps, are otherwise missing from the answer without a reason.
  const held = [...(auditHeldBack > 0 ? [auditHeldBackText(auditHeldBack)] : []), ...holdLines(heldByHolds)];
  if (check) {
    return [what ? `Applying the retention policy now would remove: ${what}.` : 'Applying the retention policy now would remove nothing.', ...held, 'Nothing was changed.'];
  }
  return what
    ? [`Removed: ${what}.`, ...held, 'This cannot be undone. The database file does not shrink by itself; see "Backups and disk space" in docs/admin-command.md for how to reclaim the space.']
    : [held.length > 0 ? 'Nothing was removed.' : 'Nothing to remove: no record is older than its retention period.', ...held];
}

/** `factory set-retention`: what to say once a period is stored. */
export function periodSetMessage(kind: RetentionKind, days: number | null, periods: RetentionPeriods): string[] {
  const label = RETENTION_LABELS[kind];
  const first =
    days === null
      ? `${label[0]!.toUpperCase()}${label.slice(1)} ${kind === 'audit' ? 'is' : 'are'} kept forever.`
      : `${kind === 'audit' ? 'Audit entries' : `${label[0]!.toUpperCase()}${label.slice(1)}`} older than ${periodText(days)} are removed once a day, and when you run: factory purge`;
  return [first, ...retentionNotes(periods).map((note) => `Note: ${note}`)];
}
