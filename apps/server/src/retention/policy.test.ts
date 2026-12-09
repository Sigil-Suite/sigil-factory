// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { RetentionCounts, RetentionPeriods } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import {
  cutoffs,
  slackCutoffs,
  isRetentionKind,
  keepForever,
  noCounts,
  orphanedWorkspaces,
  parseDays,
  parseLastRun,
  heldRepos,
  appliedDetail,
  parseRetentionCommand,
  periodChangeDetail,
  periodSetMessage,
  periodText,
  purgeReport,
  removableThrough,
  retentionNotes,
  retentionReport,
  retentionSettingKey,
  storedPeriod,
  totalRemoved,
  validatedRunId,
  WORKSPACE_GRACE_MS,
} from './policy.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 24, 12);
const periods = (set: Partial<RetentionPeriods> = {}): RetentionPeriods => ({ ...keepForever(), ...set });
const counts = (set: Partial<RetentionCounts> = {}): RetentionCounts => ({ ...noCounts(), ...set });

describe('retention kinds', () => {
  it('knows the four kinds and nothing else', () => {
    expect(['transcripts', 'jobs', 'webhooks', 'audit'].every(isRetentionKind)).toBe(true);
    for (const value of ['workspaces', 'Jobs', '', null, undefined, 7]) {
      expect(isRetentionKind(value), String(value)).toBe(false);
    }
  });
});

describe('storedPeriod', () => {
  it('keeps a kind forever when nothing is stored', () => {
    expect(storedPeriod('transcripts', undefined)).toBeNull();
  });

  it('reads a stored number of days', () => {
    expect(storedPeriod('transcripts', '7')).toBe(7);
    expect(storedPeriod('audit', '365')).toBe(365);
  });

  it('keeps a kind forever when what is stored is not a valid period, so a bad row never removes anything', () => {
    expect(storedPeriod('audit', '89')).toBeNull();
    expect(storedPeriod('jobs', '1')).toBeNull();
    expect(storedPeriod('jobs', '0')).toBeNull();
    expect(storedPeriod('jobs', '-30')).toBeNull();
    expect(storedPeriod('jobs', '30.5')).toBeNull();
    expect(storedPeriod('jobs', 'thirty')).toBeNull();
    expect(storedPeriod('jobs', '')).toBeNull();
    expect(storedPeriod('jobs', '99999999')).toBeNull();
  });
});

describe('parseDays', () => {
  it('reads a number of days', () => {
    expect(parseDays('30')).toBe(30);
    expect(parseDays(' 90 ')).toBe(90);
  });

  it('reads forever, in any case', () => {
    expect(parseDays('forever')).toBeNull();
    expect(parseDays('Forever')).toBeNull();
  });

  it('gives nothing for anything else', () => {
    for (const text of ['', 'none', '30d', '-7', '1.5', '1e3', 'never']) {
      expect(parseDays(text), text).toBeUndefined();
    }
  });
});

describe('cutoffs', () => {
  it('removes nothing while every kind is kept forever', () => {
    expect(cutoffs(keepForever(), NOW)).toEqual({ transcripts: null, jobs: null, webhooks: null, audit: null });
  });

  it('puts each cut-off its own number of days before now', () => {
    expect(cutoffs({ transcripts: 7, jobs: 30, webhooks: 14, audit: 90 }, NOW)).toEqual({
      transcripts: NOW - 7 * DAY,
      jobs: NOW - 30 * DAY,
      webhooks: NOW - 14 * DAY,
      audit: NOW - 90 * DAY,
    });
  });

  it('leaves the other kinds alone when one is set', () => {
    expect(cutoffs(periods({ webhooks: 7 }), NOW)).toEqual({ transcripts: null, jobs: null, webhooks: NOW - 7 * DAY, audit: null });
  });

  it('holds to the minimums whatever it is handed: a period that is too short removes nothing', () => {
    expect(cutoffs({ transcripts: 6, jobs: 29, webhooks: 0, audit: 89 }, NOW)).toEqual({ transcripts: null, jobs: null, webhooks: null, audit: null });
    expect(cutoffs(periods({ jobs: 30.5 }), NOW).jobs).toBeNull();
    expect(cutoffs(periods({ jobs: Number.NaN }), NOW).jobs).toBeNull();
  });
});

describe('slackCutoffs', () => {
  it("keeps the Slack app's messages and threads as long as job records, and for ever while those are", () => {
    expect(slackCutoffs(cutoffs(keepForever(), NOW))).toBeNull();
    expect(slackCutoffs(cutoffs(periods({ transcripts: 7, webhooks: 7, audit: 90 }), NOW))).toBeNull();
    expect(slackCutoffs(cutoffs(periods({ jobs: 30 }), NOW))).toEqual({ messagesBefore: NOW - 30 * DAY, threadsIdleBefore: NOW - 30 * DAY });
  });
});

describe('retentionNotes', () => {
  it('has nothing to say while everything is kept forever, or the periods do not affect each other', () => {
    expect(retentionNotes(keepForever())).toEqual([]);
    expect(retentionNotes({ transcripts: 30, jobs: 365, webhooks: 7, audit: 365 })).toEqual([]);
    expect(retentionNotes(periods({ transcripts: 90, jobs: 90 }))).toEqual([]);
  });

  it('says transcripts go with their job when job records are kept for less time', () => {
    expect(retentionNotes(periods({ transcripts: 180, jobs: 90 }))).toEqual(["A job's transcript is removed with its record, so transcripts are removed after 90 days too, not after 180 days."]);
    expect(retentionNotes(periods({ jobs: 120 }))).toEqual(["A job's transcript is removed with its record, so transcripts are removed after 120 days too, not kept forever."]);
  });

  it('says analytics is cut short when job records are kept for less than it can show', () => {
    expect(retentionNotes(periods({ transcripts: 7, jobs: 30 }))).toEqual([
      'Analytics can look back 90 days. With job records kept for 30 days, the days before that show fewer jobs and less cost than there were.',
    ]);
    expect(retentionNotes(periods({ jobs: 45 }))).toHaveLength(2);
  });
});

describe('what the audit log is told', () => {
  it('names a period in words', () => {
    expect(periodText(null)).toBe('forever');
    expect(periodText(1)).toBe('1 day');
    expect(periodText(90)).toBe('90 days');
  });

  it('records the old and the new period of a change', () => {
    expect(periodChangeDetail(null, 90)).toEqual({ from: 'forever', to: '90 days' });
    expect(periodChangeDetail(365, null)).toEqual({ from: '365 days', to: 'forever' });
  });

  it('stores each period under its own key', () => {
    expect(retentionSettingKey('audit')).toBe('retention/audit');
  });
});

describe('counts', () => {
  it('adds up everything a run removed', () => {
    expect(totalRemoved(noCounts())).toBe(0);
    expect(totalRemoved({ transcripts: 1, jobs: 2, webhooks: 3, audit: 4, workspaces: 5 })).toBe(15);
  });
});

describe('parseLastRun', () => {
  it('is null before the first run', () => {
    expect(parseLastRun(undefined)).toBeNull();
  });

  it('reads what a run stored', () => {
    const run = { at: NOW, removed: counts({ transcripts: 3, audit: 12 }), heldByHolds: 2 };
    expect(parseLastRun(JSON.stringify(run))).toEqual(run);
  });

  it('counts as zero anything missing or unreadable in the counts', () => {
    expect(parseLastRun(JSON.stringify({ at: NOW, removed: { jobs: 2, audit: 'many', webhooks: -1 }, heldByHolds: 'some' }))).toEqual({ at: NOW, removed: counts({ jobs: 2 }), heldByHolds: 0 });
  });

  it('reads a run stored before retention holds existed as one that kept nothing back', () => {
    expect(parseLastRun(JSON.stringify({ at: NOW, removed: counts({ jobs: 1 }) }))).toEqual({ at: NOW, removed: counts({ jobs: 1 }), heldByHolds: 0 });
  });

  it('is null for anything that is not a stored run', () => {
    for (const text of ['', 'not json', 'null', '7', '{}', JSON.stringify({ at: 'yesterday', removed: {} }), JSON.stringify({ at: NOW }), JSON.stringify({ at: NOW, removed: 3 })]) {
      expect(parseLastRun(text), text).toBeNull();
    }
  });
});

describe('validatedRunId', () => {
  const run = (id: string, passed: boolean, finishedAt: number) => ({ id, passed, finishedAt });

  it('keeps the run that holds the validated versions: the last one that passed, wherever it is in the list', () => {
    expect(validatedRunId([run('a', true, NOW - 2 * DAY), run('c', false, NOW), run('b', true, NOW - DAY)])).toBe('b');
  });

  it('keeps no run while none has passed, or there are none', () => {
    expect(validatedRunId([run('a', false, NOW)])).toBeNull();
    expect(validatedRunId([])).toBeNull();
  });

  it('takes the later ID of two that passed and finished at the same moment, as the Validation card does', () => {
    expect(validatedRunId([run('b', true, NOW), run('a', true, NOW)])).toBe('b');
    expect(validatedRunId([run('a', true, NOW), run('b', true, NOW)])).toBe('b');
  });
});

describe('heldRepos', () => {
  it('keeps the repos whose hold is on, without whether it is', () => {
    expect(
      heldRepos([
        { project: 'Contoso Labs', repo: 'Contoso Web', held: true },
        { project: 'Contoso Labs', repo: 'Other', held: false },
        { project: 'Ops', repo: 'Infra', held: true },
      ]),
    ).toEqual([
      { project: 'Contoso Labs', repo: 'Contoso Web' },
      { project: 'Ops', repo: 'Infra' },
    ]);
    expect(heldRepos([])).toEqual([]);
  });
});

describe('appliedDetail', () => {
  it('records what a run removed, and how many jobs a hold kept back only when one did', () => {
    expect(appliedDetail(counts({ jobs: 2 }), 0)).toEqual(counts({ jobs: 2 }));
    expect(appliedDetail(counts({ jobs: 2 }), 5)).toEqual({ ...counts({ jobs: 2 }), heldByHolds: 5 });
  });
});

describe('orphanedWorkspaces', () => {
  const longAgo = NOW - WORKSPACE_GRACE_MS;
  const job = (id: string, status: string, finishedAt: number | null) => ({ id, status, finishedAt });

  it('removes the folder of a job that finished a while ago, however it ended', () => {
    const jobs = [job('a', 'succeeded', longAgo), job('b', 'failed', longAgo - DAY), job('c', 'cancelled', longAgo)];
    expect(orphanedWorkspaces(['a', 'b', 'c'], jobs, NOW)).toEqual(['a', 'b', 'c']);
  });

  it('leaves the folder of a job that is queued or running', () => {
    expect(orphanedWorkspaces(['a', 'b'], [job('a', 'queued', null), job('b', 'running', null)], NOW)).toEqual([]);
  });

  it('leaves the folder of a job that has only just finished, so the job can clean up itself', () => {
    expect(orphanedWorkspaces(['a'], [job('a', 'succeeded', longAgo + 1)], NOW)).toEqual([]);
  });

  it('leaves a folder it knows no job for, and a finished job with no finish time', () => {
    expect(orphanedWorkspaces(['stranger', 'a'], [job('a', 'failed', null)], NOW)).toEqual([]);
    expect(orphanedWorkspaces([], [job('a', 'failed', longAgo)], NOW)).toEqual([]);
  });
});

describe('parseRetentionCommand', () => {
  const problem = (command: 'retention' | 'set-retention' | 'purge', ...args: string[]) => {
    const asked = parseRetentionCommand(command, args);
    return asked.action === 'refuse' ? asked.problem : `accepted: ${asked.action}`;
  };

  it('shows the policy, and takes no arguments to do it', () => {
    expect(parseRetentionCommand('retention', [])).toEqual({ action: 'show' });
    expect(problem('retention', 'now')).toBe('Usage: factory retention');
  });

  it('applies the policy, or only checks it', () => {
    expect(parseRetentionCommand('purge', [])).toEqual({ action: 'purge', check: false });
    expect(parseRetentionCommand('purge', ['--check'])).toEqual({ action: 'purge', check: true });
    expect(problem('purge', '--now')).toBe('Usage: factory purge [--check]');
    expect(problem('purge', '--check', 'extra')).toBe('Usage: factory purge [--check]');
  });

  it('sets a period in days, or forever', () => {
    expect(parseRetentionCommand('set-retention', ['transcripts', '30'])).toEqual({ action: 'set', kind: 'transcripts', days: 30 });
    expect(parseRetentionCommand('set-retention', ['audit', 'forever'])).toEqual({ action: 'set', kind: 'audit', days: null });
  });

  it('refuses a period below the minimum for its kind', () => {
    expect(problem('set-retention', 'transcripts', '6')).toBe('The period for transcripts is a whole number of days, at least 7, or forever. Nothing was changed.');
    expect(problem('set-retention', 'jobs', '29')).toBe('The period for job records is a whole number of days, at least 30, or forever. Nothing was changed.');
    expect(problem('set-retention', 'webhooks', '0')).toBe('The period for webhook deliveries is a whole number of days, at least 7, or forever. Nothing was changed.');
    expect(problem('set-retention', 'audit', '89')).toBe('The period for the audit log is a whole number of days, at least 90, or forever. Nothing was changed.');
  });

  it('refuses a kind it does not know, what is not a period, and missing or extra arguments', () => {
    expect(problem('set-retention', 'logs', '90')).toBe('There is no kind "logs". The kinds are: transcripts, jobs, webhooks, audit.');
    expect(problem('set-retention', 'jobs', 'none')).toBe('"none" is not a period. Give a whole number of days, or "forever". Nothing was changed.');
    const usage = 'Usage: factory set-retention <transcripts|jobs|webhooks|audit> <days|forever>';
    expect(problem('set-retention')).toBe(usage);
    expect(problem('set-retention', 'jobs')).toBe(usage);
    expect(problem('set-retention', 'jobs', '30', '60')).toBe(usage);
    expect(problem('set-retention', ' ', '30')).toBe(usage);
    expect(problem('set-retention', 'jobs', ' ')).toBe(usage);
  });
});

describe('what the admin command prints', () => {
  it('shows every period, its minimum and what would be removed now', () => {
    const lines = retentionReport({ transcripts: 30, jobs: null, webhooks: 7, audit: 365 }, counts({ transcripts: 12, webhooks: 1, workspaces: 2 }), null);
    expect(lines).toEqual([
      'Transcripts:        kept for 30 days; 12 transcripts would be removed now (minimum 7 days)',
      'Job records:        kept forever (minimum 30 days)',
      'Webhook deliveries: kept for 7 days; 1 webhook delivery would be removed now (minimum 7 days)',
      'Audit log:          kept for 365 days; 0 audit entries would be removed now (minimum 90 days)',
      'Workspaces:         2 leftover workspaces of finished jobs would be removed now',
      'The policy has not been applied yet.',
      'Change a period with: factory set-retention <transcripts|jobs|webhooks|audit> <days|forever>',
    ]);
  });

  it('adds the notes and the last run', () => {
    const lines = retentionReport(periods({ jobs: 60 }), noCounts(), { at: NOW, removed: counts({ jobs: 4, audit: 1 }), heldByHolds: 0 });
    expect(lines.filter((line) => line.startsWith('Note: '))).toHaveLength(2);
    expect(lines).toContain('Last applied 2026-11-24T12:00:00.000Z: 4 job records, 1 audit entry removed.');
    expect(retentionReport(keepForever(), noCounts(), { at: NOW, removed: noCounts(), heldByHolds: 0 })).toContain('Last applied 2026-11-24T12:00:00.000Z: nothing removed.');
  });

  it('says how many jobs a retention hold keeps back now, and how many the last run kept back', () => {
    const lines = retentionReport(periods({ jobs: 60 }), noCounts(), { at: NOW, removed: counts({ jobs: 4 }), heldByHolds: 1 }, 0, 3);
    expect(lines).toContain('Note: 3 jobs are past the period but kept, with their transcript and instructions, because a retention hold is on for their repo.');
    expect(lines).toContain('Last applied 2026-11-24T12:00:00.000Z: 4 job records removed. 1 job was kept back by retention holds.');
    expect(retentionReport(keepForever(), noCounts(), { at: NOW, removed: noCounts(), heldByHolds: 2 })).toContain('Last applied 2026-11-24T12:00:00.000Z: nothing removed. 2 jobs were kept back by retention holds.');
  });

  it('says in every answer how many jobs a retention hold kept back', () => {
    const held = '2 jobs are past the period but kept, with their transcript and instructions, because a retention hold is on for their repo.';
    expect(purgeReport(counts({ transcripts: 1 }), true, 0, 2)).toEqual(['Applying the retention policy now would remove: 1 transcript.', held, 'Nothing was changed.']);
    expect(purgeReport(noCounts(), false, 0, 2)).toEqual(['Nothing was removed.', held]);
    expect(purgeReport(counts({ jobs: 1 }), false, 0, 2).slice(0, 2)).toEqual(['Removed: 1 job record.', held]);
  });

  it('reports what a check found without claiming to have removed it', () => {
    expect(purgeReport(counts({ transcripts: 2, audit: 40 }), true)).toEqual(['Applying the retention policy now would remove: 2 transcripts, 40 audit entries.', 'Nothing was changed.']);
    expect(purgeReport(noCounts(), true)).toEqual(['Applying the retention policy now would remove nothing.', 'Nothing was changed.']);
  });

  it('reports what was removed, that it is permanent, and that the file does not shrink', () => {
    const lines = purgeReport(counts({ jobs: 1, workspaces: 1 }), false);
    expect(lines[0]).toBe('Removed: 1 job record, 1 leftover workspace.');
    expect(lines[1]).toContain('cannot be undone');
    expect(lines[1]).toContain('does not shrink');
    expect(purgeReport(noCounts(), false)).toEqual(['Nothing to remove: no record is older than its retention period.']);
  });

  it('says what a newly set period means', () => {
    expect(periodSetMessage('transcripts', 30, periods({ transcripts: 30 }))).toEqual(['Transcripts older than 30 days are removed once a day, and when you run: factory purge']);
    expect(periodSetMessage('audit', 90, periods({ audit: 90 }))).toEqual(['Audit entries older than 90 days are removed once a day, and when you run: factory purge']);
    expect(periodSetMessage('jobs', null, keepForever())).toEqual(['Job records are kept forever.']);
    expect(periodSetMessage('audit', null, keepForever())).toEqual(['The audit log is kept forever.']);
  });

  it('follows a newly set period with what it does to the others', () => {
    const lines = periodSetMessage('jobs', 120, periods({ jobs: 120 }));
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe("Note: A job's transcript is removed with its record, so transcripts are removed after 120 days too, not kept forever.");
  });
});

describe('audit entries waiting for the export', () => {
  it('removes everything past the period when no export folder is set', () => {
    expect(removableThrough(120, null)).toBe(120);
  });

  it('removes nothing that has not been exported: it stops at the last exported entry', () => {
    expect(removableThrough(120, 80)).toBe(80);
    expect(removableThrough(120, 120)).toBe(120);
  });

  it('removes only what is past the period, however far the export has got', () => {
    expect(removableThrough(120, 500)).toBe(120);
  });

  it('removes nothing while nothing has been exported yet', () => {
    expect(removableThrough(120, 0)).toBeNull();
  });

  it('says in the report how many entries are waiting, and nothing when none are', () => {
    const waiting = retentionReport(periods({ audit: 90 }), counts({ audit: 3 }), null, 40);
    expect(waiting).toContain('Note: 40 audit entries are past the period but have not been exported yet, so they are kept until the next export.');
    expect(retentionReport(periods({ audit: 90 }), counts({ audit: 3 }), null).join('\n')).not.toContain('exported');
  });

  it('says so in what a purge and its preview answer', () => {
    const held = '2 audit entries are past the period but have not been exported yet, so they are kept until the next export.';
    expect(purgeReport(counts({ audit: 3 }), true, 2)).toEqual(['Applying the retention policy now would remove: 3 audit entries.', held, 'Nothing was changed.']);
    expect(purgeReport(counts({ audit: 3 }), false, 2)[1]).toBe(held);
    expect(purgeReport(counts(), false, 2)).toEqual(['Nothing was removed.', held]);
    expect(purgeReport(counts(), false)).toEqual(['Nothing to remove: no record is older than its retention period.']);
  });
});
