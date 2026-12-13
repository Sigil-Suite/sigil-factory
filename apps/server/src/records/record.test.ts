// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { AuditRow, FactoryPullRequestRow, JobEventRow, JobRow } from '../db/schema.js';
import {
  agentToldView,
  assembleRecord,
  auditAbout,
  answerOf,
  claudeCodeVersionOf,
  credentialProblem,
  EXPORT_RECORD_USAGE,
  exportAuditDetail,
  exportedLines,
  factoryVersionFrom,
  jobsOfPullRequest,
  NOT_READ,
  nothingForSubject,
  notToldWhy,
  parseExportRecordArgs,
  parseRecordSubject,
  pullRequestTarget,
  RECORD_FORMAT,
  recordAzureDevOps,
  recordFileName,
  recordText,
  secretValues,
  subjectTarget,
  subjectText,
  triggerOf,
  workItemTarget,
  type RecordInput,
} from './record.js';

const T0 = Date.UTC(2026, 10, 24, 12);
const MINUTE = 60_000;
const SHA = 'a'.repeat(64);
const TASK_SHA = 'b'.repeat(64);

const job = (overrides: Partial<JobRow> = {}): JobRow => ({
  id: 'job-1',
  project: 'Contoso Labs',
  workItemId: 42,
  workItemTitle: 'Add export',
  workItemType: 'User Story',
  repo: 'Contoso Web',
  stage: 'implement',
  status: 'succeeded',
  triggeredBy: 'ana@example.com',
  triggerTag: 'factory:implement',
  triggeredAt: T0,
  automatic: false,
  promptVersion: 'v1+guid',
  model: 'claude-opus-5-5',
  repoCommit: 'abc123',
  sessionId: 'session-1',
  branch: 'factory/wi-42',
  pullRequestId: 7,
  error: null,
  costUsd: 1.5,
  inputTokens: 100,
  outputTokens: 20,
  cacheReadTokens: 5,
  cacheWriteTokens: 3,
  numTurns: 9,
  durationMs: 60_000,
  peakMemoryMb: null,
  cpuSeconds: null,
  attempts: 0,
  notBefore: null,
  interruptions: 0,
  createdAt: T0,
  startedAt: T0 + MINUTE,
  finishedAt: T0 + 2 * MINUTE,
  transcriptRemovedAt: null,
  feedbackComments: null,
  previousJobId: null,
  instructionsSha256: SHA,
  taskSha256: TASK_SHA,
  settings: { setupCommands: ['npm ci'], verifyCommands: ['npm test'], values: { maxCostPerJobUsd: 5 } },
  referenceRunId: null,
  resultComment: '## Implemented\n\nVerification passed: `npm test`.',
  holdoutOutput: null,
  featureRunId: null,
  featureRunReportedAt: null,
  waitingSince: null,
  waitingFor: null,
  waitedMs: 0,
  plan: null,
  ...overrides,
});

const event = (jobId: string, seq: number, type: string, payload: unknown): JobEventRow => ({ id: seq, jobId, seq, type, payload, createdAt: T0 + MINUTE + seq * 1_000 });

const audit = (id: number, overrides: Partial<AuditRow> = {}): AuditRow => ({
  id,
  at: T0 + id * 1_000,
  actor: 'factory',
  action: 'factory.comment',
  target: 'Contoso Labs#42',
  detail: null,
  chainVersion: 1,
  prevHash: 'p',
  hash: `h${id}`,
  ...overrides,
});

const pullRequest = (overrides: Partial<FactoryPullRequestRow> = {}): FactoryPullRequestRow => ({
  project: 'Contoso Labs',
  repo: 'Contoso Web',
  pullRequestId: 7,
  workItemId: 42,
  branch: 'factory/wi-42',
  openedAt: T0 + 2 * MINUTE,
  status: 'active',
  checkedAt: null,
  failures: 0,
  settledAt: null,
  votes: {},
  conflict: null,
  ...overrides,
});

const TEXTS = new Map([
  [SHA, 'You are the implement stage.\n\n## Guidance for this repo\nUse tabs.'],
  [TASK_SHA, 'Work item 42 in the project "Contoso Labs" is ready for the implement stage.'],
]);

const input = (overrides: Partial<RecordInput> = {}): RecordInput => ({
  subject: { project: 'Contoso Labs', workItemId: 42 },
  jobs: [job()],
  events: new Map([['job-1', [event('job-1', 1, 'init', { model: 'claude-opus-5-5', claudeCodeVersion: '2.1.330' }), event('job-1', 2, 'result', { subtype: 'success' })]]]),
  texts: TEXTS,
  audit: [],
  pullRequests: [],
  factory: { version: '0.1.0', commit: 'deadbeef' },
  exportedAt: T0 + 60 * MINUTE,
  exportedBy: 'ana',
  ...overrides,
});

describe('triggerOf', () => {
  it('reads a tag, with who added it', () => {
    expect(triggerOf(job())).toEqual({ how: 'tag', by: 'ana@example.com', tag: 'factory:implement', triggeredBy: 'ana@example.com', automatic: false, at: '2026-11-24T12:00:00.000Z' });
  });

  it('reads a stage started from the dashboard, and a retry, with the user', () => {
    expect(triggerOf(job({ triggeredBy: 'ben (dashboard)' }))).toMatchObject({ how: 'dashboard', by: 'ben' });
    expect(triggerOf(job({ triggeredBy: 'dashboard:carla' }))).toMatchObject({ how: 'retry', by: 'carla' });
    expect(triggerOf(job({ stage: 'review', automatic: true, triggeredBy: 'dashboard:carla' }))).toMatchObject({ how: 'retry', by: 'carla', automatic: true });
  });

  it('reads a stage started from a button in Slack, and a retry from one, with the email the person was matched by', () => {
    expect(triggerOf(job({ triggeredBy: 'ana@example.com (Slack)' }))).toMatchObject({ how: 'slack', by: 'ana@example.com' });
    expect(triggerOf(job({ triggeredBy: 'slack:ana@example.com' }))).toMatchObject({ how: 'retry', by: 'ana@example.com (Slack)' });
    expect(triggerOf(job({ stage: 'address', automatic: true, triggeredBy: 'slack:ana@example.com' }))).toMatchObject({ how: 'retry', automatic: true });
  });

  it('reads an automatic review, which nobody started, and an address job a vote started, with the voters', () => {
    expect(triggerOf(job({ stage: 'review', automatic: true, triggeredBy: 'factory', triggerTag: 'factory:review' }))).toMatchObject({ how: 'automatic-review', by: null, tag: 'factory:review', automatic: true });
    expect(triggerOf(job({ stage: 'address', automatic: true, triggeredBy: 'Ana and Ben' }))).toMatchObject({ how: 'vote', by: 'Ana and Ben' });
  });
});

describe('answerOf', () => {
  it("reads the agent's report from the last result event with text", () => {
    expect(answerOf([event('j', 1, 'result', { text: 'First.' }), event('j', 2, 'assistant', { text: 'no' }), event('j', 3, 'result', { text: 'Second.' })])).toBe('Second.');
    expect(answerOf([event('j', 1, 'result', { text: 'Kept.' }), event('j', 2, 'result', { subtype: 'error_max_turns' })])).toBe('Kept.');
  });

  it('is null without a result that carries text, and when the transcript is gone', () => {
    expect(answerOf([event('j', 1, 'result', { text: '  ' }), event('j', 2, 'result', null), event('j', 3, 'result', 'text')])).toBeNull();
    expect(answerOf([])).toBeNull();
  });
});

describe('claudeCodeVersionOf', () => {
  it('reads the version from the last init event the SDK stored', () => {
    expect(claudeCodeVersionOf([event('j', 1, 'init', { claudeCodeVersion: '2.1.1' }), event('j', 2, 'assistant', {}), event('j', 3, 'init', { claudeCodeVersion: '2.1.2' })])).toBe('2.1.2');
  });

  it('is null without an init that carries one, and when the transcript is gone', () => {
    expect(claudeCodeVersionOf([event('j', 1, 'init', { model: 'm' }), event('j', 2, 'init', { claudeCodeVersion: '' }), event('j', 3, 'init', null), event('j', 4, 'init', 'text')])).toBeNull();
    expect(claudeCodeVersionOf([])).toBeNull();
  });
});

describe('jobsOfPullRequest', () => {
  const pr = pullRequest({ settledAt: T0 + 100 * MINUTE });

  it('takes the jobs that record the pull request, and the failed ones of a stage that acts on it while it was open', () => {
    const implement = job({ id: 'implement', createdAt: T0 });
    const review = job({ id: 'review', stage: 'review', createdAt: T0 + 10 * MINUTE });
    const failedFix = job({ id: 'failed-fix', stage: 'fix', pullRequestId: null, status: 'failed', createdAt: T0 + 20 * MINUTE });
    expect(jobsOfPullRequest(pr, [implement, review, failedFix]).map((found) => found.id)).toEqual(['implement', 'review', 'failed-fix']);
  });

  it('leaves out another pull request, another repo, a stage that does not act on one, and a job queued before it opened or after it settled', () => {
    const jobs = [
      job({ id: 'other-pr', pullRequestId: 8 }),
      job({ id: 'other-repo', repo: 'Other' }),
      job({ id: 'other-project', project: 'Other' }),
      job({ id: 'plan', stage: 'plan', pullRequestId: null, createdAt: T0 + 10 * MINUTE }),
      job({ id: 'unknown', stage: 'dance', pullRequestId: null, createdAt: T0 + 10 * MINUTE }),
      job({ id: 'before', stage: 'review', pullRequestId: null, createdAt: T0 }),
      job({ id: 'after', stage: 'review', pullRequestId: null, createdAt: T0 + 200 * MINUTE }),
    ];
    expect(jobsOfPullRequest(pr, jobs)).toEqual([]);
    expect(jobsOfPullRequest(pullRequest(), [job({ id: 'still-open', stage: 'review', pullRequestId: null, createdAt: T0 + 200 * MINUTE })]).map((found) => found.id)).toEqual(['still-open']);
  });
});

describe('the names of a subject', () => {
  it('names a work item and a pull request as the audit log does', () => {
    expect(workItemTarget('Contoso Labs', 42)).toBe('Contoso Labs#42');
    expect(pullRequestTarget({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 })).toBe('Contoso Labs/Contoso Web!7');
    expect(subjectTarget({ project: 'Contoso Labs', workItemId: 42 })).toBe('Contoso Labs#42');
    expect(subjectTarget({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 })).toBe('Contoso Labs/Contoso Web!7');
  });

  it('says it in words, and what is said when the factory has nothing for it', () => {
    expect(subjectText({ project: 'Contoso Labs', workItemId: 42 })).toBe('work item 42 in Contoso Labs');
    expect(nothingForSubject({ project: 'Contoso Labs', workItemId: 42 })).toBe('The factory has no jobs for work item 42 in Contoso Labs.');
    expect(nothingForSubject({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 })).toBe('The factory did not open pull request 7 of Contoso Web in Contoso Labs, so it keeps no record of it.');
  });
});

describe('auditAbout', () => {
  const about = { targets: new Set(['Contoso Labs#42', 'Contoso Labs/Contoso Web!7']), jobIds: new Set(['job-1']), workItem: { project: 'Contoso Labs', id: 42 } };

  it('takes an entry that names the subject, one of its pull requests or one of its jobs', () => {
    expect(auditAbout(audit(1), about)).toBe(true);
    expect(auditAbout(audit(2, { target: 'Contoso Labs/Contoso Web!7' }), about)).toBe(true);
    expect(auditAbout(audit(3, { target: 'job-1', action: 'job.cancel' }), about)).toBe(true);
    expect(auditAbout(audit(4, { target: 'Contoso Labs/Contoso Web', action: 'factory.push', detail: { branch: 'b', job: 'job-1' } }), about)).toBe(true);
    expect(auditAbout(audit(5, { target: 'old-job', action: 'job.retry', detail: { newJob: 'job-1' } }), about)).toBe(true);
  });

  it('takes an entry whose detail names the work item, in its project', () => {
    expect(auditAbout(audit(6, { target: 'job-9', action: 'job.start', detail: { project: 'Contoso Labs', workItemId: 42, stage: 'plan' } }), about)).toBe(true);
    expect(auditAbout(audit(7, { target: 'Contoso Labs/Contoso Web!9', action: 'factory.pull-request', detail: { workItemId: 42 } }), about)).toBe(true);
  });

  it('leaves out everything else', () => {
    expect(auditAbout(audit(8, { target: 'Contoso Labs#43' }), about)).toBe(false);
    expect(auditAbout(audit(9, { target: null }), about)).toBe(false);
    expect(auditAbout(audit(10, { target: 'job-9', detail: { project: 'Other', workItemId: 42 } }), about)).toBe(false);
    expect(auditAbout(audit(11, { target: 'Other/Repo!9', detail: { workItemId: 42 } }), about)).toBe(false);
    expect(auditAbout(audit(12, { target: null, detail: { workItemId: 42 } }), about)).toBe(false);
    expect(auditAbout(audit(13, { target: 'job-9', detail: { project: 'Contoso Labs', workItemId: 43 } }), about)).toBe(false);
    expect(auditAbout(audit(14, { target: 'job-9', detail: { project: 'Contoso Labs', workItemId: 42 } }), { ...about, workItem: null })).toBe(false);
  });
});

describe('what the agent was told', () => {
  it('says why it is not on record: not started, the agent not run, or a job from before', () => {
    expect(notToldWhy({ status: 'queued', startedAt: null, settings: null })).toBe('The job has not started, so its agent has been told nothing yet.');
    expect(notToldWhy({ status: 'running', startedAt: T0, settings: {} })).toBe('The agent has not been started yet.');
    expect(notToldWhy({ status: 'failed', startedAt: T0, settings: {} })).toBe('The agent was not started for this job, so it was told nothing.');
    expect(notToldWhy({ status: 'succeeded', startedAt: T0, settings: null })).toMatch(/^This job ran before the factory kept what its agent was told, so that is not on record\. It is not rebuilt/);
  });

  it('shows the texts with their hashes on the Job detail screen', () => {
    expect(agentToldView(job(), TEXTS)).toEqual({ kept: true, instructions: { sha256: SHA, text: TEXTS.get(SHA) }, task: { sha256: TASK_SHA, text: TEXTS.get(TASK_SHA) } });
    expect(agentToldView(job({ instructionsSha256: null }), TEXTS)).toEqual({ kept: true, instructions: null, task: { sha256: TASK_SHA, text: TEXTS.get(TASK_SHA) } });
  });

  it('says so when nothing was kept, or a text it refers to is gone', () => {
    expect(agentToldView(job({ taskSha256: null, instructionsSha256: null, settings: null }), TEXTS)).toEqual({ kept: false, why: notToldWhy({ status: 'succeeded', startedAt: T0, settings: null }) });
    const gone = { kept: false, why: 'What the agent was told was stored, but its text is no longer on record.' };
    expect(agentToldView(job(), new Map([[SHA, 'x']]))).toEqual(gone);
    expect(agentToldView(job(), new Map([[TASK_SHA, 'x']]))).toEqual(gone);
  });
});

describe('assembleRecord', () => {
  it('holds the format, the subject, who exported it and when, and the factory that did', () => {
    const record = assembleRecord(input());
    expect(record).toMatchObject({
      format: RECORD_FORMAT,
      kind: 'work-item',
      subject: { project: 'Contoso Labs', workItemId: 42 },
      exported: { at: '2026-11-24T13:00:00.000Z', by: 'ana' },
      factory: { name: 'Sigil Factory', version: '0.1.0', commit: 'deadbeef' },
      notes: [],
    });
  });

  it('holds every field of a job, and each text once at the top', () => {
    const second = job({ id: 'job-2', stage: 'review', createdAt: T0 + 5 * MINUTE, error: 'It broke.', status: 'failed', feedbackComments: 2, previousJobId: 'job-0', transcriptRemovedAt: T0 + 30 * MINUTE });
    const record = assembleRecord(input({ jobs: [second, job()] }));

    expect(record.jobs.map((entry) => entry.id)).toEqual(['job-1', 'job-2']);
    expect(record.jobs[0]).toEqual({
      id: 'job-1',
      stage: 'implement',
      status: 'succeeded',
      trigger: { how: 'tag', by: 'ana@example.com', tag: 'factory:implement', triggeredBy: 'ana@example.com', automatic: false, at: '2026-11-24T12:00:00.000Z' },
      queuedAt: '2026-11-24T12:00:00.000Z',
      startedAt: '2026-11-24T12:01:00.000Z',
      finishedAt: '2026-11-24T12:02:00.000Z',
      workItem: { project: 'Contoso Labs', id: 42, title: 'Add export', type: 'User Story' },
      repo: 'Contoso Web',
      commit: 'abc123',
      branch: 'factory/wi-42',
      pullRequestId: 7,
      model: 'claude-opus-5-5',
      claudeCodeVersion: '2.1.330',
      promptVersion: 'v1+guid',
      settings: { setupCommands: ['npm ci'], verifyCommands: ['npm test'], values: { maxCostPerJobUsd: 5 } },
      commands: { setup: ['npm ci'], verification: ['npm test'] },
      told: { kept: true, instructions: SHA, task: TASK_SHA },
      postedResult: '## Implemented\n\nVerification passed: `npm test`.',
      outcome: { error: null, attempts: 0, interruptions: 0, rerun: null },
      usage: { costUsd: 1.5, inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 3, numTurns: 9, durationMs: 60_000 },
      transcript: {
        removedAt: null,
        events: [
          { seq: 1, type: 'init', at: '2026-11-24T12:01:01.000Z', payload: { model: 'claude-opus-5-5', claudeCodeVersion: '2.1.330' } },
          { seq: 2, type: 'result', at: '2026-11-24T12:01:02.000Z', payload: { subtype: 'success' } },
        ],
      },
    });
    expect(record.jobs[1]).toMatchObject({ outcome: { error: 'It broke.', rerun: { feedbackComments: 2, previousJobId: 'job-0' } }, claudeCodeVersion: null, transcript: { removedAt: '2026-11-24T12:30:00.000Z', events: [] } });
    expect(record.texts).toEqual(Object.fromEntries(TEXTS));
    expect(Object.keys(record.texts)).toEqual([SHA, TASK_SHA]);
    expect(record.notes).toEqual([
      "The transcript of 1 job was removed under the retention policy; its record, cost and outcome are kept, and so is the Claude Code version only while the transcript was.",
    ]);
  });

  it('says plainly which jobs ran before the factory kept what their agent was told, and does not rebuild it', () => {
    const old = { instructionsSha256: null, taskSha256: null, settings: null, resultComment: null };
    const record = assembleRecord(input({ jobs: [job({ id: 'old-1', ...old }), job({ id: 'old-2', ...old, transcriptRemovedAt: T0 }), job({ id: 'queued', ...old, status: 'queued', startedAt: null, createdAt: T0 + 1 })] }));

    expect(record.jobs[0]).toMatchObject({ settings: null, commands: null, postedResult: null, told: { kept: false } });
    expect(record.texts).toEqual({});
    expect(record.notes).toEqual([
      '2 jobs ran before the factory kept what its agent was told and the settings it ran with: those are not on record for them, and are not rebuilt.',
      'The transcript of 1 job was removed under the retention policy; its record, cost and outcome are kept, and so is the Claude Code version only while the transcript was.',
    ]);
    expect(assembleRecord(input({ jobs: [job({ id: 'old', ...old })] })).notes[0]).toBe('1 job ran before the factory kept what its agent was told and the settings it ran with: those are not on record for it, and are not rebuilt.');
    expect(assembleRecord(input({ jobs: [job({ transcriptRemovedAt: T0 }), job({ id: 'job-2', transcriptRemovedAt: T0 })] })).notes).toEqual([
      'The transcript of 2 jobs were removed under the retention policy; their record, cost and outcome are kept, and so is the Claude Code version only while the transcript was.',
    ]);
  });

  it('takes a job without stored commands as having none, and keeps a text used twice once', () => {
    const record = assembleRecord(input({ jobs: [job({ settings: { values: {} } }), job({ id: 'job-2', instructionsSha256: null })] }));
    expect(record.jobs[0]!.commands).toEqual({ setup: [], verification: [] });
    expect(record.jobs[1]!.told).toEqual({ kept: true, instructions: null, task: TASK_SHA });
    expect(Object.keys(record.texts)).toEqual([SHA, TASK_SHA]);
  });

  it('holds the audit entries about the work item and its pull requests, oldest first, and no others', () => {
    const entries = [audit(3, { target: 'Contoso Labs/Contoso Web!7', action: 'factory.pull-request-comment' }), audit(1), audit(2, { target: 'Contoso Labs#43' }), audit(4, { target: 'job-1', action: 'job.cancel', actor: 'ben', detail: { reason: 'x' } })];
    const record = assembleRecord(input({ audit: entries, pullRequests: [{ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 }] }));
    expect(record.audit).toEqual([
      { id: 1, at: '2026-11-24T12:00:01.000Z', actor: 'factory', action: 'factory.comment', target: 'Contoso Labs#42', detail: null, hash: 'h1' },
      { id: 3, at: '2026-11-24T12:00:03.000Z', actor: 'factory', action: 'factory.pull-request-comment', target: 'Contoso Labs/Contoso Web!7', detail: null, hash: 'h3' },
      { id: 4, at: '2026-11-24T12:00:04.000Z', actor: 'ben', action: 'job.cancel', target: 'job-1', detail: { reason: 'x' }, hash: 'h4' },
    ]);
  });

  it('describes a pull request from the factory’s record of it, and holds only the entries about it', () => {
    const subject = { project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 };
    const record = assembleRecord(input({ subject, pullRequest: pullRequest({ status: 'completed', settledAt: T0 + 90 * MINUTE }), audit: [audit(1), audit(2, { target: 'Contoso Labs/Contoso Web!7' })] }));
    expect(record.kind).toBe('pull-request');
    expect(record.subject).toEqual({ ...subject, workItemId: 42, branch: 'factory/wi-42', openedAt: '2026-11-24T12:02:00.000Z', status: 'completed', settledAt: '2026-11-24T13:30:00.000Z' });
    expect(record.audit.map((entry) => entry.id)).toEqual([2]);
    expect(assembleRecord(input({ subject, pullRequest: pullRequest() })).subject).toMatchObject({ settledAt: null });
    expect(assembleRecord(input({ subject })).subject).toEqual(subject);
  });

  it('orders jobs queued at the same moment by their ID, and gives a job without events an empty transcript', () => {
    const record = assembleRecord(input({ jobs: [job({ id: 'job-b' }), job({ id: 'job-a' })], events: new Map() }));
    expect(record.jobs.map((entry) => [entry.id, entry.transcript.events.length])).toEqual([
      ['job-a', 0],
      ['job-b', 0],
    ]);
  });

  it("carries the summary of the agent's thinking with the transcript, as it was stored", () => {
    const thinking = { content: [{ type: 'thinking', thinking: 'The service has no tests, so I will add one first.' }, { type: 'text', text: 'Adding a test.' }], parentToolUseId: null };
    const record = assembleRecord(input({ events: new Map([['job-1', [event('job-1', 1, 'assistant', thinking)]]]) }));

    expect(record.jobs[0]!.transcript.events).toEqual([{ seq: 1, type: 'assistant', at: '2026-11-24T12:01:01.000Z', payload: thinking }]);
    expect(recordText(record)).toContain('"thinking": "The service has no tests, so I will add one first."');
  });

  it('is written as indented JSON ending with a line break', () => {
    const record = assembleRecord(input());
    const text = recordText(record);
    expect(text.endsWith('}\n')).toBe(true);
    expect(text.startsWith('{\n  "format": 1,\n  "kind": "work-item",')).toBe(true);
    expect(JSON.parse(text)).toEqual(record);
  });
});

describe('what the record read from Azure DevOps', () => {
  const ana = { id: 'id-ana', name: 'ana@example.com', displayName: 'Ana', kind: 'person' as const };
  const merge = { mergeStatus: 'succeeded' as const, sourceCommit: null, targetBranch: 'main' };
  const plan = { project: 'Contoso Labs', id: 77, rev: 4, type: 'Plan', title: 'Plan: Add export', state: 'Approved', tags: ['factory:plan-item'], description: '1. Add it.', markdown: true, url: 'https://dev.azure.com/org/Contoso%20Labs/_workitems/edit/77' };

  it('says it was not read when no read was asked for, and why when the read failed', () => {
    expect(recordAzureDevOps(undefined)).toEqual({ read: false, why: NOT_READ });
    expect(recordAzureDevOps({ read: false, why: 'Azure DevOps was not read: the factory is not running' })).toEqual({ read: false, why: 'Azure DevOps was not read: the factory is not running' });
    expect(assembleRecord(input()).azureDevOps).toEqual({ read: false, why: NOT_READ });
  });

  it("holds each plan's revisions and approvals, and each pull request's reviewers and who closed it", () => {
    const at = (minute: number) => new Date(T0 + minute * MINUTE).toISOString();
    const read = recordAzureDevOps({
      read: true,
      at: T0,
      plans: [
        {
          item: plan,
          changes: [
            { rev: 1, at: at(1), by: { ...ana, name: 'factory@example.com' }, state: { from: null, to: 'Draft' }, edited: true },
            { rev: 2, at: at(2), by: ana, state: null, edited: true },
            { rev: 3, at: at(3), by: ana, state: { from: 'Draft', to: 'Approved' }, edited: false },
            { rev: 4, at: at(4), by: null, state: null, edited: false },
          ],
        },
      ],
      pullRequests: [
        {
          project: 'Contoso Labs',
          repo: 'Contoso Web',
          pullRequestId: 7,
          state: { ...merge, status: 'completed', reviewers: [{ id: 'r1', name: 'Ben', uniqueName: 'ben@example.com', vote: 10 }], closed: { by: { id: 'b', name: 'Ben', uniqueName: 'ben@example.com' }, at: at(9) } },
        },
        { project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 8, state: { ...merge, status: 'abandoned', reviewers: [], closed: { by: { id: 'c', name: 'Cy', uniqueName: '' }, at: at(10) } } },
        { project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 9, state: { ...merge, status: 'active', reviewers: [], closed: null } },
      ],
    });

    expect(read).toEqual({
      read: true,
      at: new Date(T0).toISOString(),
      plans: [
        {
          id: 77,
          type: 'Plan',
          title: 'Plan: Add export',
          state: 'Approved',
          url: plan.url,
          revisions: [
            { rev: 1, at: at(1), by: 'factory@example.com', state: { from: null, to: 'Draft' }, edited: true },
            { rev: 2, at: at(2), by: 'ana@example.com', state: null, edited: true },
            { rev: 3, at: at(3), by: 'ana@example.com', state: { from: 'Draft', to: 'Approved' }, edited: false },
            { rev: 4, at: at(4), by: null, state: null, edited: false },
          ],
          approvals: [{ rev: 3, at: at(3), by: 'ana@example.com' }],
        },
      ],
      pullRequests: [
        { project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7, status: 'completed', reviewers: [{ name: 'Ben', uniqueName: 'ben@example.com', vote: 10 }], closed: { by: 'ben@example.com', at: at(9) } },
        { project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 8, status: 'abandoned', reviewers: [], closed: { by: 'Cy', at: at(10) } },
        { project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 9, status: 'active', reviewers: [], closed: null },
      ],
    });
  });
});

describe('the credential check', () => {
  const text = recordText(assembleRecord(input({ events: new Map([['job-1', [event('job-1', 1, 'user', { content: 'token sk-ant-secret-1234567890 and "quoted\\value"' })]]]) })));

  it('passes a record with no stored credential in it', () => {
    expect(credentialProblem(text, [{ name: 'claude-api-key', values: ['sk-ant-other-0987654321'] }])).toBeNull();
    expect(credentialProblem(text, [])).toBeNull();
    expect(credentialProblem(text, [{ name: 'empty', values: [''] }])).toBeNull();
  });

  it('refuses a record that holds a credential’s value, naming the credential and not the value', () => {
    const problem = credentialProblem(text, [{ name: 'azure-devops-pat', values: ['nothing-like-it'] }, { name: 'claude-api-key', values: ['sk-ant-secret-1234567890'] }]);
    expect(problem).toBe(
      'The record was not exported: it contains the value of the stored credential "claude-api-key". Nothing was written. Find where it appears in the jobs\' transcripts or results, and replace the credential, which has been seen.',
    );
    expect(problem).not.toContain('sk-ant-secret');
  });

  it('finds a value as JSON writes it, with its quotes and back slashes escaped', () => {
    expect(credentialProblem(text, [{ name: 'webhook-secret', values: ['"quoted\\value"'] }])).toMatch(/"webhook-secret"/);
  });

  it('refuses when a credential could not be read, since the record could not be checked for it', () => {
    expect(credentialProblem(text, [{ name: 'claude-api-key', unreadable: 'no master key is configured' }])).toBe(
      'The record was not exported: the stored credential "claude-api-key" could not be read (no master key is configured), so the record could not be checked for its value. Store it again or delete it, then export again.',
    );
  });

  it('checks the whole value of a credential that is one value', () => {
    expect(secretValues('claude-api-key', 'sk-ant-1')).toEqual(['sk-ant-1']);
  });

  it('checks the service principal’s secret, or its private key and each long line of it, and not its IDs', () => {
    const principal = { version: 1, tenantId: 'tenant-id', clientId: 'client-id' };
    expect(secretValues('azure-devops-service-principal', JSON.stringify({ ...principal, method: 'secret', secret: 'Abc8Q~secret' }))).toEqual(['Abc8Q~secret']);
    const line = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7';
    const privateKey = `-----BEGIN PRIVATE KEY-----\r\n${line}\nshort\n-----END PRIVATE KEY-----`;
    expect(secretValues('azure-devops-service-principal', JSON.stringify({ ...principal, method: 'certificate', privateKey, certificate: 'CERT' }))).toEqual([privateKey, line]);
  });

  it('checks the whole value of a service principal it cannot read', () => {
    expect(secretValues('azure-devops-service-principal', 'not json')).toEqual(['not json']);
  });

  it("checks the reader's token, or its service principal's secret or private key, not the kind it is sealed with, and the whole of one it cannot read", () => {
    expect(secretValues('azure-devops-reader', JSON.stringify({ version: 1, kind: 'pat', token: 'reader-pat-1' }))).toEqual(['reader-pat-1']);
    const principal = { version: 1, tenantId: 'tenant-id', clientId: 'client-id', method: 'secret', secret: 'Abc8Q~reader' };
    expect(secretValues('azure-devops-reader', JSON.stringify({ version: 1, kind: 'service-principal', principal }))).toEqual(['Abc8Q~reader']);
    expect(secretValues('azure-devops-reader', 'not json')).toEqual(['not json']);
  });
});

describe('the file', () => {
  it('is named for the subject, with the first 12 characters of its hash', () => {
    expect(recordFileName({ project: 'Contoso Labs', workItemId: 42 }, '0123456789abcdef')).toBe('sigil-factory-record-contoso-labs-work-item-42-0123456789ab.json');
    expect(recordFileName({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 }, '0123456789abcdef')).toBe('sigil-factory-record-contoso-labs-contoso-web-pull-request-7-0123456789ab.json');
  });

  it('makes a name safe for a file, and short', () => {
    expect(recordFileName({ project: '../Ünïcode //', workItemId: 1 }, SHA)).toBe(`sigil-factory-record-n-code-work-item-1-${'a'.repeat(12)}.json`);
    expect(recordFileName({ project: '***', workItemId: 1 }, SHA)).toBe(`sigil-factory-record-unnamed-work-item-1-${'a'.repeat(12)}.json`);
    expect(recordFileName({ project: `${'a'.repeat(39)} b`, workItemId: 1 }, SHA)).toBe(`sigil-factory-record-${'a'.repeat(39)}-work-item-1-${'a'.repeat(12)}.json`);
  });

  it('is recorded in the audit log with what it is, its hash and its size', () => {
    expect(exportAuditDetail({ project: 'Contoso Labs', workItemId: 42 }, { sha256: SHA, bytes: 1200, jobs: 3, fileName: 'f.json' })).toEqual({ project: 'Contoso Labs', workItemId: 42, file: 'f.json', sha256: SHA, bytes: 1200, jobs: 3 });
  });
});

describe('factoryVersionFrom', () => {
  it('reads the version and the commit from the install package', () => {
    expect(factoryVersionFrom({ version: '0.2.0', commit: 'abc' }, { version: '0.1.0' })).toEqual({ version: '0.2.0', commit: 'abc' });
  });

  it('takes the version from package.json in a checkout, which knows no commit', () => {
    expect(factoryVersionFrom(null, { version: '0.1.0' })).toEqual({ version: '0.1.0', commit: null });
    expect(factoryVersionFrom({ version: '', commit: null }, 'not an object')).toEqual({ version: null, commit: null });
  });
});

describe('parseRecordSubject', () => {
  it('reads a work item and a pull request', () => {
    expect(parseRecordSubject({ project: ' Contoso Labs ', workItemId: 42 })).toEqual({ ok: true, value: { project: 'Contoso Labs', workItemId: 42 } });
    expect(parseRecordSubject({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 })).toEqual({ ok: true, value: { project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 } });
  });

  it('refuses what is not one or the other', () => {
    expect(parseRecordSubject({ workItemId: 42 })).toEqual({ ok: false, error: 'Give the project.' });
    expect(parseRecordSubject({ project: '  ', workItemId: 42 })).toEqual({ ok: false, error: 'Give the project.' });
    expect(parseRecordSubject({ project: 'P' })).toMatchObject({ ok: false, error: expect.stringMatching(/^Give either a work item/) });
    expect(parseRecordSubject({ project: 'P', workItemId: 1, pullRequestId: 2, repo: 'R' })).toMatchObject({ ok: false });
    expect(parseRecordSubject({ project: 'P', workItemId: 0 })).toEqual({ ok: false, error: 'The work item is a whole number above 0.' });
    expect(parseRecordSubject({ project: 'P', workItemId: '42' })).toEqual({ ok: false, error: 'The work item is a whole number above 0.' });
    expect(parseRecordSubject({ project: 'P', pullRequestId: 1.5, repo: 'R' })).toEqual({ ok: false, error: 'The pull request is a whole number above 0.' });
    expect(parseRecordSubject({ project: 'P', pullRequestId: 7 })).toEqual({ ok: false, error: 'Give the repo of the pull request.' });
  });
});

describe('parseExportRecordArgs', () => {
  it('reads a work item, a pull request, and where to write the file', () => {
    expect(parseExportRecordArgs(['--project', 'Contoso Labs', '--work-item', '42'])).toEqual({ ok: true, subject: { project: 'Contoso Labs', workItemId: 42 }, out: null });
    expect(parseExportRecordArgs(['--pull-request', '7', '--repo', 'Contoso Web', '--project', 'Contoso Labs', '--out', 'pr.json'])).toEqual({
      ok: true,
      subject: { project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 },
      out: 'pr.json',
    });
  });

  it('refuses an unknown option, one without its value, or one given twice, with the usage', () => {
    for (const args of [['--project'], ['--project', 'P', '--work-item', '1', '--force', 'yes'], ['--project', 'P', '--project', 'Q', '--work-item', '1']]) {
      expect(parseExportRecordArgs(args), args.join(' ')).toEqual({ ok: false, problem: EXPORT_RECORD_USAGE });
    }
  });

  it('refuses what does not name one work item or one pull request, saying why', () => {
    expect(parseExportRecordArgs(['--project', 'P', '--work-item', '1', '--repo', 'R'])).toEqual({ ok: false, problem: `--repo goes with --pull-request. ${EXPORT_RECORD_USAGE}` });
    expect(parseExportRecordArgs(['--project', 'P', '--work-item', 'forty-two'])).toEqual({ ok: false, problem: `The work item is a whole number above 0. ${EXPORT_RECORD_USAGE}` });
    expect(parseExportRecordArgs(['--work-item', '42'])).toEqual({ ok: false, problem: `Give the project. ${EXPORT_RECORD_USAGE}` });
  });

  it('says what it wrote, with the hash', () => {
    expect(exportedLines({ project: 'Contoso Labs', workItemId: 42 }, '/tmp/r.json', { sha256: SHA, bytes: 12_345, jobs: 1 })).toEqual([
      'Wrote the record of work item 42 in Contoso Labs to /tmp/r.json: 1 job, 12,345 bytes.',
      `SHA-256: ${SHA}`,
      'The export is recorded in the audit log with this hash. Keep the hash with the file: it shows the file has not changed since.',
    ]);
    expect(exportedLines({ project: 'Contoso Labs', repo: 'R', pullRequestId: 7 }, 'f', { sha256: SHA, bytes: 1, jobs: 2 })[0]).toBe('Wrote the record of pull request 7 of R in Contoso Labs to f: 2 jobs, 1 bytes.');
  });
});
