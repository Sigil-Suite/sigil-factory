// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@sigil-factory/shared';
import { ago, auditRunId, count, describeAudit, duration, errorParts, expiry, isAuditAction, jobStatusLabel, jobStatusTone, money, plural, planRows, shortId, stageLabel, startedBy, versionLine, waitingJobsNote, waitingText, when } from './format.js';
import { qrMatrix, qrPath } from './qr.js';
import { exitCodeOf, pluginsNotLoaded, toTranscript } from './transcript.js';

describe('formatting', () => {
  it('formats money, counts and durations', () => {
    expect(money(1.8)).toBe('$1.80');
    expect(count(48_210)).toBe('48,210');
    expect(count(1_940_000)).toBe('1.9M');
    expect(duration(null)).toBe('–');
    expect(duration(45_400)).toBe('45s');
    expect(duration(372_000)).toBe('6m 12s');
    expect(duration(3_780_000)).toBe('1h 03m');
  });

  it('writes a count with its noun, singular for one', () => {
    expect(plural(1, 'project')).toBe('1 project');
    expect(plural(0, 'project')).toBe('0 projects');
    expect(plural(2, 'job')).toBe('2 jobs');
    expect(plural(1, 'entry', 'entries')).toBe('1 entry');
    expect(plural(1234, 'entry', 'entries')).toBe('1,234 entries');
  });

  it('names stages and shortens job IDs', () => {
    expect(stageLabel('fix')).toBe('Fix build');
    // The labels say what the stage does: "Test" alone would read as running the tests.
    expect(stageLabel('test')).toBe('Add tests');
    expect(stageLabel('release-notes')).toBe('Release notes');
    expect(stageLabel('other')).toBe('other');
    expect(shortId('3f9a41c2-aaaa-bbbb')).toBe('job-3f9a41c2');
  });

  it('describes times relative to now', () => {
    const now = new Date(2026, 10, 23, 15, 0, 0);

    expect(when(new Date(2026, 10, 23, 14, 2).getTime(), now)).toBe('Today 14:02');
    expect(when(new Date(2026, 10, 22, 16, 12).getTime(), now)).toBe('Yesterday 16:12');
    expect(when(new Date(2026, 10, 9, 9, 5).getTime(), now)).toBe('9 Nov 09:05');
    expect(when(null, now)).toBe('–');
    expect(ago(now.getTime() - 12_000, now.getTime())).toBe('12 s ago');
    expect(ago(now.getTime() - 180_000, now.getTime())).toBe('3 min ago');
    expect(ago(null)).toBe('never');
    expect(ago(now.getTime() - 86_400_000, now.getTime())).toBe('1 day ago');
    expect(ago(now.getTime() - 3 * 86_400_000, now.getTime())).toBe('3 days ago');
  });
});

describe("a job's status, and what a running job waits for", () => {
  const waiting = { for: 'pipeline' as const, since: new Date(2026, 11, 6, 14, 5).getTime(), until: new Date(2026, 11, 6, 14, 50).getTime(), run: '20261206.3' };

  it('names each status', () => {
    expect((['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const).map((status) => jobStatusLabel({ status, waiting: null }))).toEqual(['Queued', 'Running', 'Succeeded', 'Failed', 'Cancelled']);
  });

  it('says a running job the server has waiting waits for the pipeline run, in the waiting style, and no other job', () => {
    expect(jobStatusLabel({ status: 'running', waiting })).toBe('Waiting for the pipeline run');
    expect(jobStatusTone({ status: 'running', waiting })).toBe('wait');
    expect(jobStatusTone({ status: 'running', waiting: null })).toBe('run');
    // Only a running job waits: one that ended is said to have ended, whatever its view still carries.
    expect(jobStatusLabel({ status: 'cancelled', waiting })).toBe('Cancelled');
    expect(jobStatusLabel({ status: 'succeeded', waiting })).toBe('Succeeded');
    expect(jobStatusTone({ status: 'succeeded', waiting })).toBe('ok');
    expect(jobStatusTone({ status: 'failed', waiting: null })).toBe('bad');
  });

  it('says which run a job waits for, since when and until when at the latest', () => {
    const now = new Date(2026, 11, 6, 14, 20);
    expect(waitingText(waiting, now)).toBe('Waiting for the pull request’s pipeline run 20261206.3 to finish, before the review is posted. Waiting since Today 14:05, until Today 14:50 at the latest.');
    expect(waitingText({ ...waiting, run: null }, now)).toBe(
      'Waiting for a pipeline run of the commit it reviewed to start on the pull request, before the review is posted. Waiting since Today 14:05, until Today 14:50 at the latest.',
    );
    // With no time given it is said as of now.
    expect(waitingText(waiting)).toContain('pipeline run 20261206.3 to finish');
  });

  it('counts the jobs that wait for their pipeline runs, and says nothing of none', () => {
    expect(waitingJobsNote(0)).toBeNull();
    expect(waitingJobsNote(-1)).toBeNull();
    expect(waitingJobsNote(1)).toBe('1 more waits for its pipeline run');
    expect(waitingJobsNote(3)).toBe('3 more wait for their pipeline runs');
  });
});

describe("a job's error on its page", () => {
  it('opens with the text before the first blank line, and keeps the rest', () => {
    expect(errorParts('`npm test` exited with code 1.\nPassed before it: `npm run lint`.\n\n```\nFAIL list.test.ts\n```')).toEqual({
      opening: '`npm test` exited with code 1.\nPassed before it: `npm run lint`.',
      rest: '```\nFAIL list.test.ts\n```',
    });
  });

  it('opens with the text before a code fence with no blank line before it, whatever the line endings', () => {
    expect(errorParts('The build failed:\r\n```\r\nerror[E0425]\r\n```\r\n')).toEqual({ opening: 'The build failed:', rest: '```\nerror[E0425]\n```' });
  });

  it('is all opening with nothing after it, or when it starts with a code fence, which would otherwise show nothing', () => {
    expect(errorParts('\nCancelled by ana.\n')).toEqual({ opening: 'Cancelled by ana.', rest: '' });
    expect(errorParts('```\nexit 1\n```')).toEqual({ opening: '```\nexit 1\n```', rest: '' });
  });
});

describe('expiry', () => {
  const now = Date.UTC(2026, 10, 23, 12);
  const days = (count: number) => now + count * 86_400_000;

  it('says nothing while the date is far off or unknown', () => {
    expect(expiry(null, now)).toBeNull();
    expect(expiry(days(15), now)).toBeNull();
  });

  it('warns in the last two weeks and reports an expired credential', () => {
    expect(expiry(days(14), now)).toEqual({ tone: 'wait', text: 'Expires in 14 days' });
    expect(expiry(days(0.5), now)).toEqual({ tone: 'wait', text: 'Expires within a day' });
    expect(expiry(now - 1, now)).toEqual({ tone: 'bad', text: 'Expired' });
  });
});

describe('auditRunId', () => {
  it('gives the run a reference-suite.run entry records, and nothing for any other entry', () => {
    expect(auditRunId({ action: 'reference-suite.run', detail: { runId: 'gywjx', passed: true } })).toBe('gywjx');
    expect(auditRunId({ action: 'reference-suite.run', detail: { runId: 7 } })).toBeNull();
    expect(auditRunId({ action: 'reference-suite.run', detail: null })).toBeNull();
    expect(auditRunId({ action: 'settings.repo', detail: { runId: 'gywjx' } })).toBeNull();
  });
});

describe('describeAudit', () => {
  it('puts entries into words', () => {
    expect(describeAudit({ action: 'settings.repo', target: 'Contoso Labs/Sandbox', detail: { enabled: true, setupCommands: ['npm ci', 'npm run build'], verifyCommands: undefined } })).toEqual({
      what: 'Changed the repo Contoso Labs/Sandbox',
      jobId: null,
      detail: 'enabled: true, setupCommands: npm ci && npm run build',
    });
    expect(describeAudit({ action: 'settings.guidance', target: 'every repository', detail: { level: 'factory', guidance: 'all, plan' } })).toEqual({
      what: 'Changed the guidance for every repository',
      jobId: null,
      detail: 'level: factory, guidance: all, plan',
    });
    expect(describeAudit({ action: 'job.cancel', target: '3f9a41c2-aaaa', detail: null })).toEqual({ what: 'Cancelled', jobId: '3f9a41c2-aaaa', detail: '' });
    // A button pressed in Slack is about its job, linked to like the dashboard's own.
    expect(describeAudit({ action: 'chat.retry', target: '3f9a41c2-bbbb', detail: null })).toEqual({ what: 'Retried from Slack', jobId: '3f9a41c2-bbbb', detail: '' });
    expect(describeAudit({ action: 'something.new', target: null, detail: null }).what).toBe('something.new');
  });

  it('has words for every action the server records', () => {
    for (const action of AUDIT_ACTIONS) {
      expect(describeAudit({ action, target: null, detail: null }).what, action).not.toBe(action);
    }
    expect(describeAudit({ action: 'credential.azure-devops-choice', target: 'service-principal', detail: null }).what).toBe('Set the Azure DevOps credential to service-principal');
    expect(describeAudit({ action: 'factory.stuck-tag', target: 'Contoso Labs#42', detail: null }).what).toBe('Cleared a running tag left with no job on Contoso Labs#42');
    expect(describeAudit({ action: 'factory.reference-file', target: 'Contoso Labs#7', detail: { kept: false, reason: 'type' } }).what).toBe('Fetched, or skipped, a reference file for a job from Contoso Labs#7');
  });

  it('describes changes to the branding, with the name and the colour old to new and never the image', () => {
    expect(describeAudit({ action: 'settings.branding', target: null, detail: { name: 'from Sigil Factory to Acme Forge', accent: 'from the default to #1A73E8' } })).toEqual({
      what: 'Changed the branding',
      jobId: null,
      detail: 'name: from Sigil Factory to Acme Forge, accent: from the default to #1A73E8',
    });
    expect(describeAudit({ action: 'settings.branding-logo', target: null, detail: { logo: 'replaced', type: 'png', bytes: 2048 } })).toEqual({ what: 'Changed the logo', jobId: null, detail: 'logo: replaced, type: png, bytes: 2048' });
    expect(describeAudit({ action: 'settings.branding-dark-logo', target: null, detail: { logo: 'added', type: 'webp', bytes: 512 } })).toEqual({ what: 'Changed the logo for dark mode', jobId: null, detail: 'logo: added, type: webp, bytes: 512' });
    expect(describeAudit({ action: 'settings.branding-logo', target: null, detail: { logo: 'removed' } })).toEqual({ what: 'Changed the logo', jobId: null, detail: 'logo: removed' });
    expect(describeAudit({ action: 'settings.branding-reset', target: null, detail: { name: 'from Acme Forge to Sigil Factory', logo: 'removed', darkLogo: 'removed' } })).toEqual({
      what: 'Reset the branding to Sigil Factory',
      jobId: null,
      detail: 'name: from Acme Forge to Sigil Factory, logo: removed, darkLogo: removed',
    });
  });

  it("describes a change to the factory's time zone, from the one before or from none", () => {
    expect(describeAudit({ action: 'settings.time-zone', target: 'America/New_York', detail: { from: null, to: 'America/New_York' } })).toEqual({
      what: "Set the factory's time zone to America/New_York",
      jobId: null,
      detail: 'from none set (UTC) to America/New_York',
    });
    expect(describeAudit({ action: 'settings.time-zone', target: 'Europe/Paris', detail: { from: 'America/New_York', to: 'Europe/Paris' } }).detail).toBe('from America/New_York to Europe/Paris');
  });

  it('describes automatic review, queued by the factory and changed by a person', () => {
    expect(describeAudit({ action: 'factory.auto-review', target: 'Contoso Labs#42', detail: { job: '3f9a41c2-aaaa', stage: 'review' } })).toEqual({
      what: 'Queued an automatic review of Contoso Labs#42',
      jobId: null,
      detail: 'job: 3f9a41c2-aaaa, stage: review',
    });
    expect(describeAudit({ action: 'settings.auto-review', target: 'automatic review on', detail: { enabled: true } }).what).toBe('Switched automatic review on');
  });

  it("describes the label on a pull request, an address job queued after a vote, and the switch for it", () => {
    expect(describeAudit({ action: 'factory.pull-request-label', target: 'Contoso Labs/Contoso Web!7', detail: { label: 'sigil-factory' } })).toEqual({
      what: 'Labelled pull request Contoso Labs/Contoso Web!7',
      jobId: null,
      detail: 'label: sigil-factory',
    });
    expect(describeAudit({ action: 'factory.auto-address', target: 'Contoso Labs#42', detail: { job: '3f9a41c2-aaaa', stage: 'address', vote: 'Ana Reviewer' } })).toEqual({
      what: 'Queued an address job after a vote, for Contoso Labs#42',
      jobId: null,
      detail: 'job: 3f9a41c2-aaaa, stage: address, vote: Ana Reviewer',
    });
    expect(describeAudit({ action: 'settings.auto-address', target: 'automatic address off', detail: { enabled: false } }).what).toBe('Switched automatic address off');
  });

  it('describes the change of how pull requests are opened, and names each way as the settings do', () => {
    expect(describeAudit({ action: 'settings.pr-open-as', target: 'pull requests opened ready for review', detail: { mode: 'ready' } })).toEqual({
      what: 'Switched to pull requests opened ready for review',
      jobId: null,
      detail: 'mode: ready',
    });
    expect(describeAudit({ action: 'settings.pr-open-as', target: 'pull requests opened as drafts', detail: { mode: 'draft' } }).what).toBe('Switched to pull requests opened as drafts');
  });
});

describe('isAuditAction', () => {
  it('tells a known action from one this version does not know', () => {
    expect(isAuditAction('credential.azure-devops-choice')).toBe(true);
    expect(isAuditAction('access.refused')).toBe(true);
    expect(isAuditAction('factory.stuck-tag')).toBe(true);
    expect(isAuditAction('something.else')).toBe(false);
    expect(isAuditAction('')).toBe(false);
  });
});

describe('describeAudit for the master key', () => {
  it('describes a rotation done with the admin command', () => {
    expect(
      describeAudit({
        action: 'master-key.rotate',
        target: null,
        detail: { oldKeyFingerprint: 'a1b2c3d4e5f60718', newKeyFingerprint: '0f1e2d3c4b5a6978', credentials: 3, authenticatorSecrets: 2, leftUnreadable: 0 },
      }),
    ).toEqual({
      what: 'Rotated the master key',
      jobId: null,
      detail: 'oldKeyFingerprint: a1b2c3d4e5f60718, newKeyFingerprint: 0f1e2d3c4b5a6978, credentials: 3, authenticatorSecrets: 2, leftUnreadable: 0',
    });
  });
});

describe('describeAudit for the retention policy', () => {
  it('says which period was changed, from what to what', () => {
    expect(describeAudit({ action: 'settings.retention', target: 'the audit log', detail: { from: 'forever', to: '365 days' } })).toEqual({
      what: 'Changed how long to keep the audit log',
      jobId: null,
      detail: 'from forever to 365 days',
    });
  });

  it('says what a run removed, leaving out what it did not', () => {
    expect(describeAudit({ action: 'retention.apply', target: null, detail: { transcripts: 12, jobs: 0, webhooks: 1, audit: 0, workspaces: 0 } })).toEqual({
      what: 'Removed records past their retention period',
      jobId: null,
      detail: '12 transcripts, 1 webhook delivery',
    });
    expect(describeAudit({ action: 'retention.apply', target: null, detail: { transcripts: 'many' } }).detail).toBe('nothing');
    expect(describeAudit({ action: 'retention.apply', target: null, detail: null }).detail).toBe('');
  });

  it('says how many audit entries were removed and the days they covered', () => {
    expect(
      describeAudit({ action: 'retention.audit', target: null, detail: { entries: 340, from: '2026-01-02T08:00:00.000Z', to: '2026-08-25T17:30:00.000Z', firstId: 1, lastId: 340 } }),
    ).toEqual({ what: 'Removed audit entries past their retention period', jobId: null, detail: '340 audit entries, written from 2026-01-02 to 2026-08-25' });
    expect(describeAudit({ action: 'retention.audit', target: null, detail: { entries: 1 } }).detail).toBe('1 audit entry, written from an unknown day to an unknown day');
  });
});

describe('startedBy', () => {
  it('names the person and the tag for a job someone started', () => {
    expect(startedBy({ automatic: false, stage: 'plan', triggeredBy: 'ana@example.com', triggerTag: 'factory:plan' })).toEqual({ who: 'ana@example.com', sentence: 'Triggered by ana@example.com with factory:plan' });
  });

  it('reads as automatic for a review the factory queued by itself', () => {
    expect(startedBy({ automatic: true, stage: 'review', triggeredBy: 'factory', triggerTag: 'factory:review' })).toEqual({
      who: 'Automatic',
      sentence: 'Started automatically after implement. It posts only high-severity findings; the rest are listed in its summary.',
    });
  });

  it('says an automatic review of a safety-critical repo posts every finding', () => {
    expect(startedBy({ automatic: true, stage: 'review', triggeredBy: 'factory', triggerTag: 'factory:review', safetyCritical: true })).toEqual({
      who: 'Automatic',
      sentence: 'Started automatically after implement. Its repo is safety-critical, so it posts every finding.',
    });
    expect(startedBy({ automatic: true, stage: 'review', triggeredBy: 'dashboard:ana', triggerTag: 'factory:review', safetyCritical: true }).sentence).toBe(
      'Automatic review, started again by dashboard:ana. Its repo is safety-critical, so it posts every finding.',
    );
    expect(startedBy({ automatic: true, stage: 'review', triggeredBy: 'factory', triggerTag: 'factory:review', safetyCritical: false }).sentence).toBe(
      'Started automatically after implement. It posts only high-severity findings; the rest are listed in its summary.',
    );
  });

  it('names the lowest severity a review posts, as the job ran with it, for an automatic review and one someone asked for', () => {
    expect(startedBy({ automatic: true, stage: 'review', triggeredBy: 'factory', triggerTag: 'factory:review', reviewPostSeverity: 'medium' }).sentence).toBe(
      'Started automatically after implement. It posts only findings of medium severity or higher; the rest are listed in its summary.',
    );
    expect(startedBy({ automatic: true, stage: 'review', triggeredBy: 'factory', triggerTag: 'factory:review', reviewPostSeverity: 'low' }).sentence).toBe('Started automatically after implement. It posts every finding.');
    expect(startedBy({ automatic: false, stage: 'review', triggeredBy: 'ana@example.com', triggerTag: 'factory:review', reviewPostSeverity: 'high' })).toEqual({
      who: 'ana@example.com',
      sentence: 'Triggered by ana@example.com with factory:review. It posts only high-severity findings; the rest are listed in its summary.',
    });
    expect(startedBy({ automatic: false, stage: 'review', triggeredBy: 'ana@example.com', triggerTag: 'factory:review', reviewPostSeverity: 'low', safetyCritical: true }).sentence).toBe(
      'Triggered by ana@example.com with factory:review. Its repo is safety-critical, so it posts every finding.',
    );
    // Where the list gives no severity, a review someone asked for is told by its tag alone.
    expect(startedBy({ automatic: false, stage: 'review', triggeredBy: 'ana@example.com', triggerTag: 'factory:review' }).sentence).toBe('Triggered by ana@example.com with factory:review');
  });

  it('says who started an automatic review again', () => {
    expect(startedBy({ automatic: true, stage: 'review', triggeredBy: 'dashboard:ana', triggerTag: 'factory:review' })).toEqual({
      who: 'Automatic, retried by dashboard:ana',
      sentence: 'Automatic review, started again by dashboard:ana. It posts only high-severity findings; the rest are listed in its summary.',
    });
  });

  it('says a fix the factory queued by itself was for a pull request in conflict, and who started it again', () => {
    expect(startedBy({ automatic: true, stage: 'fix', triggeredBy: 'factory', triggerTag: 'factory:fix' })).toEqual({
      who: 'Automatic',
      sentence: 'Started automatically: its pull request conflicts with the branch it merges into.',
    });
    expect(startedBy({ automatic: true, stage: 'fix', triggeredBy: 'dashboard:ana', triggerTag: 'factory:fix' })).toEqual({
      who: 'Automatic, retried by dashboard:ana',
      sentence: 'Automatic conflict fix, started again by dashboard:ana.',
    });
  });

  it('names whose Waiting for author vote started an address job, and who started it again', () => {
    expect(startedBy({ automatic: true, stage: 'address', triggeredBy: 'Ana Reviewer', triggerTag: 'factory:address' })).toEqual({
      who: 'Automatic, vote by Ana Reviewer',
      sentence: 'Started automatically: Ana Reviewer voted Waiting for author.',
    });
    expect(startedBy({ automatic: true, stage: 'address', triggeredBy: 'dashboard:ana', triggerTag: 'factory:address' })).toEqual({
      who: 'Automatic, retried by dashboard:ana',
      sentence: 'Automatic address, started again by dashboard:ana.',
    });
    // A retry from a button in Slack is a retry too, not a vote.
    expect(startedBy({ automatic: true, stage: 'address', triggeredBy: 'slack:ana@example.com', triggerTag: 'factory:address' }).who).toBe('Automatic, retried by slack:ana@example.com');
    // An address job someone asked for with the tag reads as any other job.
    expect(startedBy({ automatic: false, stage: 'address', triggeredBy: 'ana@example.com', triggerTag: 'factory:address' }).sentence).toBe('Triggered by ana@example.com with factory:address');
  });
});

describe('QR code', () => {
  const url = 'otpauth://totp/Sigil%20Factory:ana?secret=PZN3CJRFZAD5LUO6L2GRBLFXXR6DHEFK&issuer=Sigil%20Factory';

  it('is a square with the three corner markers every QR code has', () => {
    const matrix = qrMatrix(url);
    const size = matrix.length;

    expect(size).toBeGreaterThanOrEqual(21);
    expect(matrix.every((row) => row.length === size)).toBe(true);
    // A corner marker is a dark 7 by 7 ring; its top edge is seven dark squares, then a light one.
    for (const [row, column] of [[0, 0], [0, size - 7], [size - 7, 0]] as const) {
      expect(matrix[row]!.slice(column, column + 7), `${row},${column}`).toEqual(Array(7).fill(true));
      expect(matrix[row + 1]!.slice(column, column + 7)).toEqual([true, false, false, false, false, false, true]);
    }
    expect(matrix[size - 1]!.slice(size - 7).every(Boolean)).toBe(false);
  });

  it('differs for different text and draws one square per dark module', () => {
    const matrix = qrMatrix(url);

    expect(qrMatrix(`${url}x`)).not.toEqual(matrix);
    expect(qrPath(matrix).match(/M/g)).toHaveLength(matrix.flat().filter(Boolean).length);
    expect(qrPath(matrix).startsWith('M4 4h1v1h-1z')).toBe(true);
  });
});

describe('toTranscript', () => {
  const event = (seq: number, type: string, payload: unknown) => ({ seq, type, payload, createdAt: seq * 1_000 });

  it('marks where a run interrupted by a crash ended and the next began', () => {
    const entries = toTranscript([
      event(1, 'init', { model: 'claude-opus-5-5', tools: [] }),
      event(2, 'interrupted', { message: 'The factory stopped while this job was running.', interruptions: 1 }),
      event(3, 'init', { model: 'claude-opus-5-5', tools: [] }),
    ]);

    expect(entries.map((entry) => [entry.kind, entry.title, entry.text])).toEqual([
      ['System', 'Job started', 'Model claude-opus-5-5. Tools: none.'],
      ['System', 'Interrupted, started again', 'The factory stopped while this job was running.'],
      ['System', 'Job started', 'Model claude-opus-5-5. Tools: none.'],
    ]);
  });

  it("says which warm cache a job was given, or why it started cold, and what it was not given", () => {
    const key = 'd5ba549fe48b216cd87a337774e0c80e8769b6ad7f26b99a631e61618d408e36';
    const entries = toTranscript([
      event(1, 'warm-cache', { key, copyMs: 2_340, missing: ['ms-playwright'] }),
      event(2, 'warm-cache', { key: null, cold: 'no warm-up has filled a cache for the repo yet' }),
      event(3, 'warm-cache', { key, readOnly: false }),
      event(5, 'warm-cache', { key, copyMs: 400, cloned: true }),
      event(6, 'warm-cache', { key, copyMs: 312_000, cloned: false }),
    ]);

    expect(entries.map((entry) => [entry.title, entry.tone, entry.text])).toEqual([
      ['Warm cache', '', "Given the repo's warm cache d5ba549fe48b; its copies took 2.3 s.\nNot in the cache, so not given: ms-playwright."],
      ['Started cold', '', 'Started cold: no warm-up has filled a cache for the repo yet.'],
      ['Warm cache', 'bad', "Given the repo's warm cache d5ba549fe48b.\nNo sandbox runs here: nothing kept the paths read in the cache read-only."],
      ['Warm cache', '', "Given the repo's warm cache d5ba549fe48b; its copies took 0.4 s, as clones of the cache."],
      ['Warm cache', '', "Given the repo's warm cache d5ba549fe48b; its copies took 312.0 s, byte by byte, as the work folder's file system cannot clone files."],
    ]);
    expect(toTranscript([event(4, 'warm-cache', { key: null })])[0]!.text).toBe('Started cold: no cache.');
  });

  it("says which plugins of its repo's settings a job was given, from where and without what, and which it was not, with why (story 848)", () => {
    const commit = 'a'.repeat(40);
    const entries = toTranscript([
      event(1, 'plugins', { loaded: [{ plugin: 'lint@tools', from: 'https://github.com/contoso/tools.git', commit, path: 'plugins/lint', leftOut: ['hooks', 'MCP servers'] }, { plugin: 'deploy@tools', from: 'https://github.com/contoso/deploy.git', commit }], notLoaded: [] }),
      event(2, 'plugins', { loaded: [{ plugin: 'lint@tools', from: 'https://github.com/contoso/tools.git', commit }], notLoaded: [{ plugin: 'deploy@inhouse', code: 'clone-failed', reason: 'it could not be cloned' }, 'junk'] }),
      event(3, 'plugins', { loaded: [], notLoaded: [], problem: "the repo's .claude/settings.json is not valid JSON, so no plugin was read from it" }),
      // An event with nothing readable in it.
      event(4, 'plugins', { loaded: [{}], notLoaded: [{}] }),
      event(5, 'plugins', null),
    ]);

    expect(entries.map((entry) => [entry.title, entry.tone, entry.text])).toEqual([
      ['Plugins', '', 'Given lint@tools, from https://github.com/contoso/tools.git, plugins/lint at aaaaaaaaaaaa, without its hooks, MCP servers.\nGiven deploy@tools, from https://github.com/contoso/deploy.git at aaaaaaaaaaaa.'],
      ['Plugins not loaded', 'bad', 'Not given deploy@inhouse: it could not be cloned.\nGiven lint@tools, from https://github.com/contoso/tools.git at aaaaaaaaaaaa.'],
      ['Plugins not loaded', 'bad', "The repo's .claude/settings.json is not valid JSON, so no plugin was read from it."],
      ['Plugins not loaded', 'bad', 'Not given a plugin: no reason was given.\nGiven a plugin, from an unknown repo.'],
      ['Plugins', '', 'No plugin was declared.'],
    ]);
  });

  it('says which discovery tool the agent called, with what, what became of it and how much it was given (story 897)', () => {
    const entries = toTranscript([
      event(1, 'discovery', { tool: 'read_file', arguments: { repo: 'Contoso Docs', path: 'docs/a.md', from_line: 40 }, outcome: 'answered', characters: 16000, cut: true }),
      event(2, 'discovery', { tool: 'search_code', arguments: { query: 'widget' }, outcome: 'not-found', characters: 1, cut: false }),
      event(3, 'discovery', { tool: 'list_repos', arguments: { project: 'Contoso Labs', token: 'x' }, outcome: 'invalid', characters: 0, cut: false }),
      event(4, 'discovery', { tool: 'get_work_item', arguments: { id: 7 }, outcome: 'timed-out', characters: 0, cut: false }),
      event(5, 'discovery', { tool: 'list_repos', arguments: {}, outcome: 'refused', characters: 0, cut: false }),
      event(6, 'discovery', { tool: 'list_repos', arguments: {}, outcome: 'failed', characters: 0, cut: false }),
      event(7, 'discovery', { tool: 'list_repos', arguments: {}, outcome: 'limit', characters: 0, cut: false }),
      // An event from a later factory, or with nothing readable in it.
      event(8, 'discovery', { tool: 'list_wikis', arguments: ['x'], outcome: 'deferred' }),
      event(9, 'discovery', null),
    ]);

    expect(entries.map((entry) => [entry.kind, entry.title, entry.tone, entry.text])).toEqual([
      ['System', 'Discovery: read_file', '', 'Answered: 16,000 characters given, cut to the limits.\nArguments: repo "Contoso Docs", path "docs/a.md", from_line 40.'],
      ['System', 'Discovery: search_code', '', 'Nothing was there: 1 character given.\nArguments: query "widget".'],
      ['System', 'Discovery: list_repos', 'bad', 'Not called, as its arguments were not taken: 0 characters given.\nArguments: project "Contoso Labs", token "x".'],
      ['System', 'Discovery: get_work_item', 'bad', 'Given up, as Azure DevOps took too long: 0 characters given.\nArguments: id 7.'],
      ['System', 'Discovery: list_repos', '', 'Refused by Azure DevOps: 0 characters given.\nArguments: none.'],
      ['System', 'Discovery: list_repos', 'bad', 'Azure DevOps did not answer: 0 characters given.\nArguments: none.'],
      ['System', 'Discovery: list_repos', '', "Not called, as the job's discovery limit was reached: 0 characters given.\nArguments: none."],
      ['System', 'Discovery: list_wikis', '', 'Ended as deferred: 0 characters given.\nArguments: none.'],
      ['System', 'Discovery: a tool', '', 'Ended as unknown: 0 characters given.\nArguments: none.'],
    ]);
  });

  it("tells a search the factory asked nothing for apart from Azure DevOps's refusal", () => {
    const [entry] = toTranscript([event(1, 'discovery', { tool: 'search_code', arguments: { query: 'widget' }, outcome: 'no-search', characters: 0, cut: false })]);

    expect([entry!.tone, entry!.text]).toEqual(['', "Not searched, as the factory knows no address of the organization's search service: 0 characters given.\nArguments: query \"widget\"."]);
  });

  it("shows at most eight of a discovery call's arguments, each cut short, however many a record holds", () => {
    const many = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`field${index}`, index === 0 ? 'v'.repeat(5_000) : index]));
    const [entry] = toTranscript([event(1, 'discovery', { tool: 'list_repos', arguments: many, outcome: 'invalid', characters: 0, cut: false })]);
    const shown = entry!.text!.split('\n')[1]!;

    expect(shown).toBe(`Arguments: field0 "${'v'.repeat(298)}…, field1 1, field2 2, field3 3, field4 4, field5 5, field6 6, field7 7, and 2 more.`);
  });

  it('names the plugins Claude Code loaded where the job started, and nothing more when it loaded none', () => {
    expect(toTranscript([event(1, 'init', { model: 'claude-opus-5-5', tools: ['Read'], plugins: [{ name: 'lint', path: '/w/plugins/j/lint' }, {}] })])[0]!.text).toBe('Model claude-opus-5-5. Tools: Read. Plugins: lint, unnamed.');
    expect(toTranscript([event(1, 'init', { model: 'claude-opus-5-5', tools: ['Read'], plugins: [] })])[0]!.text).toBe('Model claude-opus-5-5. Tools: Read.');
  });

  it('says where the job started which plugins Claude Code could not load, and why, marked as a warning', () => {
    const [entry] = toTranscript([
      event(1, 'init', { model: 'claude-opus-5-5', tools: ['Read'], plugins: [{ name: 'lint' }], pluginErrors: [{ plugin: 'deploy', type: 'manifest-validation-error', message: 'bad manifest' }, { plugin: 'docs', type: 'path-not-found' }, {}] }),
    ]);

    expect([entry!.tone, entry!.text]).toEqual(['bad', 'Model claude-opus-5-5. Tools: Read. Plugins: lint. Plugins Claude Code could not load: deploy (bad manifest), docs (path-not-found), a plugin (no reason was given).']);
    expect(pluginsNotLoaded([event(1, 'init', { pluginErrors: [{ plugin: 'deploy', message: 'bad manifest' }] })])).toBe(true);
    expect(pluginsNotLoaded([event(1, 'init', { pluginErrors: [] })])).toBe(false);
  });

  it("marks a job whose plugins event says a plugin was not given, or its settings could not be read, and no other", () => {
    expect(pluginsNotLoaded([event(1, 'plugins', { loaded: [], notLoaded: [{ plugin: 'x@y', reason: 'gone' }] })])).toBe(true);
    expect(pluginsNotLoaded([event(1, 'plugins', { loaded: [], notLoaded: [], problem: 'not JSON' })])).toBe(true);
    expect(pluginsNotLoaded([event(1, 'plugins', { loaded: [{ plugin: 'x@y' }], notLoaded: [] }), event(2, 'plugins', null), event(3, 'warm-cache', { notLoaded: [{}] })])).toBe(false);
  });

  it("says what of the plan's sources an event that names none, or gives no reasons, comes to (story 898)", () => {
    const entries = toTranscript([
      event(1, 'sources', { stage: 'plan', pinned: [], notPinned: [] }),
      event(2, 'sources', { stage: 'plan', notPinned: [{ line: 'x' }] }),
      event(3, 'sources', { stage: 'implement' }),
      event(4, 'sources', { stage: 'review', skipped: [{ source: 'y', reason: 'something new' }, { source: 'z', reason: 'subfolder' }] }),
      event(5, 'sources', { stage: 'implement', skipped: [{ source: '/big', reason: 'not-listed', detail: 'and 3 more files and 0 subfolders not copied' }] }),
      event(6, 'sources', { stage: 'review', pinned: [], files: [], skipped: [{ source: 'the copies', reason: 'unrecorded' }] }),
    ]);

    expect(entries.map((entry) => [entry.tone, entry.title, entry.text])).toEqual([
      ['', 'Sources pinned', 'No source was named.'],
      ['bad', 'Sources not all pinned', 'Not pinned: x: no reason was given.'],
      ['', "The plan's sources", 'No source was copied.'],
      ['bad', 'Sources not all copied', 'Not copied: y: no reason was given.\nNot copied: z: a subfolder, which is a source of its own.'],
      ['bad', 'Sources not all copied', 'Not copied: /big: not listed one by one (and 3 more files and 0 subfolders not copied).'],
      ['bad', 'Sources not all copied', 'Not copied: the copies: no record of what implement was given.'],
    ]);
  });

  it("says which branch a job worked from when it was its Feature's branch, not the default branch, and whether the job created it", () => {
    const entries = toTranscript([
      event(1, 'target-branch', { branch: 'feature/670-feature-runs', defaultBranch: 'main', featureId: 670 }),
      event(2, 'target-branch', { branch: 'feature/670-feature-runs', defaultBranch: 'main', featureId: 670, created: true }),
      // As a version wrote it that took the branch from a setting of the repo, and one with nothing in it.
      event(3, 'target-branch', { branch: 'feature/export', defaultBranch: 'main' }),
      event(4, 'target-branch', {}),
    ]);

    expect(entries.map((entry) => [entry.kind, entry.title, entry.text])).toEqual([
      ['System', 'Feature branch', 'Worked from feature/670-feature-runs, the Feature branch of Feature #670, not the default branch main.'],
      ['System', 'Feature branch', 'Worked from feature/670-feature-runs, the Feature branch of Feature #670, not the default branch main.\nThe branch was not in the remote: this job created it from main.'],
      ['System', 'Feature branch', 'Worked from feature/export, not the default branch main.'],
      ['System', 'Feature branch', 'Worked from unknown, not the default branch unknown.'],
    ]);
  });

  it('turns stored events into transcript lines', () => {
    const entries = toTranscript([
      event(1, 'init', { model: 'claude-opus-5-5', tools: ['Read', 'Grep'] }),
      event(2, 'assistant', {
        content: [
          { type: 'thinking', thinking: '' },
          { type: 'text', text: ' I will read the service. ' },
          { type: 'tool_use', name: 'Read', input: { file_path: 'src/app/task.service.ts' } },
        ],
      }),
      event(3, 'user', { content: [{ type: 'tool_result', content: 'line 1\nline 2' }] }),
      event(4, 'assistant', { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test\necho done' } }] }),
      event(5, 'user', { content: [{ type: 'tool_result', is_error: true, content: [{ type: 'text', text: 'exit 1' }] }] }),
      event(6, 'result', { subtype: 'success', isError: false }),
    ]);

    expect(entries.map((entry) => [entry.kind, entry.title])).toEqual([
      ['System', 'Job started'],
      ['Assistant', 'Turn 1'],
      ['Tool call', 'Read src/app/task.service.ts'],
      ['Tool result', '2 lines'],
      ['Tool call', 'Bash npm test'],
      ['Tool result', 'Failed'],
      ['System', 'Run finished'],
    ]);
    expect(entries[0]!.text).toBe('Model claude-opus-5-5. Tools: Read, Grep.');
    expect(entries[1]!.text).toBe('I will read the service.');
    expect(entries[2]!.body).toContain('"file_path": "src/app/task.service.ts"');
    expect(entries[5]).toMatchObject({ tone: 'bad', body: 'exit 1' });
    expect(new Set(entries.map((entry) => entry.key)).size).toBe(entries.length);
  });

  it("shows each summary of the agent's thinking, folded, before what it led to, and not as a turn of its own", () => {
    const entries = toTranscript([
      // As the agent's SDK sends them: the thinking in a message of its own, then the call it led to.
      event(1, 'assistant', { content: [{ type: 'thinking', thinking: ' The service has no tests.\nI will read it first. ' }] }),
      event(2, 'assistant', { content: [{ type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: 'src/app/task.service.ts' } }] }),
      result(3, 'tool-1', 'export class TaskService {}', false),
      event(4, 'assistant', { content: [{ type: 'thinking', thinking: 'Done.' }, { type: 'text', text: 'It has none.' }] }),
      event(5, 'assistant', { content: [{ type: 'tool_use', id: 'tool-2', name: 'Write', input: { file_path: 'src/app/task.service.spec.ts' } }] }),
      result(6, 'tool-2', 'Written', false),
      // Thinking that was not shown, or was redacted, has nothing to show, and is still not a turn.
      event(7, 'assistant', { content: [{ type: 'thinking', thinking: '   ' }, { type: 'redacted_thinking' }] }),
      event(8, 'assistant', { content: [{ type: 'thinking' }] }),
      event(9, 'assistant', { content: [{ type: 'text', text: 'Added one.' }] }),
    ]);

    expect(entries.map((entry) => [entry.kind, entry.title])).toEqual([
      ['Thinking', '10 words'],
      ['Tool call', 'Read src/app/task.service.ts'],
      ['Tool result', '1 line'],
      ['Thinking', '1 word'],
      ['Assistant', 'Turn 2'],
      ['Tool call', 'Write src/app/task.service.spec.ts'],
      ['Tool result', '1 line'],
      ['Assistant', 'Turn 3'],
    ]);
    expect(entries[0]).toMatchObject({ tone: '', body: 'The service has no tests.\nI will read it first.' });
    expect(entries[0]!.text).toBeUndefined();
    expect(entries[3]!.body).toBe('Done.');
  });

  it("counts one reply of the agent as one turn, though the SDK sends its text and each tool call as messages of their own, as the job's turns are counted", () => {
    const entries = toTranscript([
      // One reply: what the agent says, then its call.
      event(1, 'assistant', { content: [{ type: 'text', text: 'I will run the tests.' }] }),
      bash(2, 'tool-1', 'npm test'),
      result(3, 'tool-1', 'Exit code 1\n1 failed'),
      // One reply of two calls at once, with no text.
      bash(4, 'tool-2', 'cat src/a.ts'),
      bash(5, 'tool-3', 'cat src/b.ts'),
      result(6, 'tool-2', 'a', false),
      result(7, 'tool-3', 'b', false),
      // The last reply.
      event(8, 'assistant', { content: [{ type: 'text', text: 'Fixed.' }] }),
    ]);

    expect(entries.filter((entry) => entry.kind === 'Assistant').map((entry) => [entry.title, entry.text])).toEqual([
      ['Turn 1', 'I will run the tests.'],
      ['Turn 3', 'Fixed.'],
    ]);
  });

  const bash = (seq: number, id: string, command: string) => event(seq, 'assistant', { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] });
  const result = (seq: number, id: string | undefined, content: unknown, isError = true) =>
    event(seq, 'user', { content: [{ type: 'tool_result', ...(id ? { tool_use_id: id } : {}), ...(isError ? { is_error: true } : {}), content }] });

  it('shows a command that returned a non-zero exit code as a finished call with the code as a note', () => {
    const entries = toTranscript([
      // A probe for files that are not there, and a formatter's check that found a file to format.
      bash(1, 'tool-1', 'ls; cat AGENTS.md CLAUDE.md CONTRIBUTING.md 2>/dev/null'),
      result(2, 'tool-1', 'Exit code 1\nREADME.md\nsrc'),
      bash(3, 'tool-2', 'npx prettier --check src'),
      result(4, 'tool-2', [{ type: 'text', text: 'Exit code 1\n[warn] src/app.ts\n[warn] Code style issues found in the above file.' }]),
      bash(5, 'tool-3', 'nosuchcommand'),
      result(6, 'tool-3', 'Exit code 127'),
    ]);

    expect(entries.filter((entry) => entry.kind === 'Tool result')).toMatchObject([
      { tone: '', title: '3 lines', note: 'exit code 1', body: 'Exit code 1\nREADME.md\nsrc' },
      { tone: '', title: '3 lines', note: 'exit code 1' },
      { tone: '', title: '1 line', note: 'exit code 127', body: 'Exit code 127' },
    ]);
  });

  it('keeps the failed mark on a call that failed for another reason, and adds no note to one that succeeded', () => {
    const entries = toTranscript([
      bash(1, 'tool-1', 'sleep 600'),
      result(2, 'tool-1', 'Command timed out after 2m 0s'),
      bash(3, 'tool-2', 'curl example.org'),
      result(4, 'tool-2', 'Permission to use Bash has been denied.'),
      event(5, 'assistant', { content: [{ type: 'tool_use', id: 'tool-3', name: 'Edit', input: { file_path: 'a.ts' } }] }),
      result(6, 'tool-3', 'Exit code 1\nString to replace not found in file.'),
      // A result whose call is not in the transcript cannot be read as a shell command's.
      result(7, 'tool-9', 'Exit code 1'),
      result(8, undefined, 'Exit code 1'),
      bash(9, 'tool-4', 'npm test'),
      result(10, 'tool-4', 'Exit code 1 is what the test prints', false),
    ]);

    const results = entries.filter((entry) => entry.kind === 'Tool result');
    expect(results.map((entry) => [entry.tone, entry.title, entry.note])).toEqual([
      ['bad', 'Failed', undefined],
      ['bad', 'Failed', undefined],
      ['bad', 'Failed', undefined],
      ['bad', 'Failed', undefined],
      ['bad', 'Failed', undefined],
      ['', '1 line', undefined],
    ]);
  });

  it('says what is missing instead of failing on an event that is short of something', () => {
    const long = 'x'.repeat(120);
    const entries = toTranscript([
      { seq: 1, type: 'init', payload: null, createdAt: 1_000 },
      event(2, 'assistant', { content: 'Plain text, not a list of blocks.' }),
      event(3, 'assistant', { content: [{ type: 'tool_use' }, { type: 'tool_use', name: 'Grep', input: { pattern: long } }, { type: 'text', text: '   ' }] }),
      event(4, 'assistant', {}),
      event(5, 'user', { content: [{ type: 'tool_result', content: '' }, { type: 'tool_result' }, { type: 'text', text: 'not a result' }] }),
      event(6, 'user', { content: [{ type: 'tool_result', content: [{ type: 'image', source: 'x' }, { type: 'text', text: 'after the image' }] }] }),
      event(7, 'result', { subtype: 'success', isError: true, errors: [] }),
      event(8, 'error', {}),
      event(9, 'progress', {}),
    ]);

    expect(entries.map((entry) => [entry.kind, entry.title, entry.text ?? entry.body])).toEqual([
      ['System', 'Job started', 'Model unknown. Tools: none.'],
      ['Assistant', 'Turn 1', 'Plain text, not a list of blocks.'],
      ['Tool call', 'Tool', '{}'],
      ['Tool call', `Grep ${'x'.repeat(90)}…`, JSON.stringify({ pattern: long }, null, 2)],
      ['Tool result', '1 line', '(no output)'],
      ['Tool result', '1 line', '(no output)'],
      ['Tool result', '2 lines', '{"type":"image","source":"x"}\nafter the image'],
      ['System', 'Run ended with an error', undefined],
      ['Error', 'Error', ''],
    ]);
  });

  it('shows failures and errors', () => {
    const entries = toTranscript([event(1, 'result', { subtype: 'error_max_turns', isError: true, errors: ['Too many turns'] }), event(2, 'error', { message: 'The job was cancelled' })]);

    expect(entries).toMatchObject([
      { kind: 'System', tone: 'bad', title: 'Run ended with an error', text: 'Too many turns' },
      { kind: 'Error', tone: 'bad', text: 'The job was cancelled' },
    ]);
  });
});

describe('exitCodeOf', () => {
  it('gives the code of a shell command that ran and did not return 0', () => {
    expect(exitCodeOf('Bash', true, 'Exit code 1\nREADME.md')).toBe(1);
    expect(exitCodeOf('Bash', true, 'Exit code 1')).toBe(1);
    expect(exitCodeOf('Bash', true, 'Exit code 127\nbash: nosuchcommand: command not found')).toBe(127);
    expect(exitCodeOf('Bash', true, 'Exit code 2\r\nusage')).toBe(2);
    // The content as a list of blocks, which the agent's SDK also sends.
    expect(exitCodeOf('Bash', true, [{ type: 'text', text: 'Exit code 1\n[warn] src/app.ts' }])).toBe(1);
  });

  it('gives nothing for a result that is an error for another reason, or no error at all', () => {
    // Exit code 0 is never an error by itself: something else went wrong.
    expect(exitCodeOf('Bash', true, 'Exit code 0\nok')).toBeNull();
    expect(exitCodeOf('Bash', true, 'Command timed out after 2m 0s')).toBeNull();
    expect(exitCodeOf('Bash', true, 'Permission to use Bash has been denied.')).toBeNull();
    expect(exitCodeOf('Bash', true, 'The command failed.\nExit code 1')).toBeNull();
    expect(exitCodeOf('Bash', true, 'Exit code 1 was returned')).toBeNull();
    expect(exitCodeOf('Bash', true, 'exit code 1')).toBeNull();
    expect(exitCodeOf('Bash', true, 'Exit code x')).toBeNull();
    expect(exitCodeOf('Bash', true, '')).toBeNull();
    expect(exitCodeOf('Bash', true, undefined)).toBeNull();
    expect(exitCodeOf('Bash', true, [{ type: 'image' }])).toBeNull();
    // Not marked as an error.
    expect(exitCodeOf('Bash', false, 'Exit code 1')).toBeNull();
    expect(exitCodeOf('Bash', undefined, 'Exit code 1')).toBeNull();
    // Another tool, or a call that is not known.
    expect(exitCodeOf('Edit', true, 'Exit code 1')).toBeNull();
    expect(exitCodeOf(undefined, true, 'Exit code 1')).toBeNull();
  });
});

describe('describeAudit for tamper evidence', () => {
  it('says that the chain was started and that the earlier entries were sealed after the fact', () => {
    expect(describeAudit({ action: 'audit.chain-start', target: null, detail: { sealed: 340, firstId: 1, lastId: 340 } })).toEqual({
      what: 'Started the hash chain of the audit log',
      jobId: null,
      detail: '340 entries written before the chain existed were sealed after the fact',
    });
    expect(describeAudit({ action: 'audit.chain-start', target: null, detail: { sealed: 1 } }).detail).toBe('1 entry written before the chain existed was sealed after the fact');
  });

  it('says what was exported and where', () => {
    expect(describeAudit({ action: 'audit.export', target: null, detail: { folder: '/mnt/audit', files: 1, entries: 1200, firstId: 41, lastId: 1240 } })).toEqual({
      what: 'Exported new audit entries',
      jobId: null,
      detail: '1,200 entries (41 to 1240) to /mnt/audit',
    });
  });

  it('says what a failed check found', () => {
    expect(describeAudit({ action: 'audit.verify-failed', target: null, detail: { problem: 'edited', entry: 12, message: 'Entry 12 does not match its hash: it was changed after it was written.' } })).toEqual({
      what: 'The audit log failed its check',
      jobId: null,
      detail: 'Entry 12 does not match its hash: it was changed after it was written.',
    });
    expect(describeAudit({ action: 'audit.verify-failed', target: null, detail: { problem: 'gap' } }).detail).toBe('gap');
    expect(describeAudit({ action: 'audit.verify-failed', target: null, detail: {} }).detail).toBe('');
  });

  it('says what the export folder was changed from and to', () => {
    expect(describeAudit({ action: 'settings.audit-export', target: null, detail: { from: 'off', to: '/mnt/audit' } })).toEqual({ what: 'Changed the audit export folder', jobId: null, detail: 'from off to /mnt/audit' });
  });
});

describe('versionLine', () => {
  it('gives the version and the short commit', () => {
    expect(versionLine({ version: '1.2.0', commit: 'bb8b4256c0ffee' })).toBe('Sigil Factory 1.2.0 · bb8b425');
  });

  it('gives the version alone for a checkout with no commit, and nothing where no version is known', () => {
    expect(versionLine({ version: '1.2.0', commit: null })).toBe('Sigil Factory 1.2.0');
    expect(versionLine({ version: null, commit: 'bb8b425' })).toBeNull();
  });
});

describe('the plan rows of a job', () => {
  const plan = { id: 1053, type: 'Plan', rev: 3, state: 'Draft', url: 'https://ado.test/1053', superseded: null };

  it('names the plan a plan job wrote, with its state, and the one it superseded', () => {
    expect(planRows({ plan: { ...plan, role: 'wrote' } })).toEqual([{ label: 'Plan', text: 'Plan #1053 (Draft)', url: 'https://ado.test/1053' }]);
    expect(planRows({ plan: { ...plan, role: 'wrote', superseded: { id: 1050, type: 'Plan', url: null } } })).toEqual([
      { label: 'Plan', text: 'Plan #1053 (Draft)', url: 'https://ado.test/1053' },
      { label: 'Superseded', text: 'Plan #1050', url: null },
    ]);
  });

  it('names the plan and revision an implement job built from', () => {
    expect(planRows({ plan: { ...plan, role: 'built', state: 'Approved' } })).toEqual([{ label: 'Built from', text: 'Plan #1053, revision 3, approved', url: 'https://ado.test/1053' }]);
  });

  it("says a plan kept only in the comment is in the work item's comment, as the job's record says", () => {
    expect(planRows({ plan: { role: 'comment' } })).toEqual([{ label: 'Plan', text: "In the work item's comment", url: null }]);
  });

  it('has no row for a job with no record of a plan, such as a plan job from before it was kept', () => {
    expect(planRows({ plan: null })).toEqual([]);
  });
});
