// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STOPPED_RUN_MINUTES } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import type { JobRow, ReferenceRunItemRow, ReferenceRunRow } from '../db/schema.js';
import { NOT_COVERED } from './cases.js';
import { runDetailView, runningRuns, runsView, runSummary } from './history.js';
import { buildReport, validatedVersionsOf, type CaseReport, type ReferenceReport } from './report.js';

const T0 = Date.UTC(2026, 10, 26, 9, 0, 0);
const HOUR = 3_600_000;
const MINUTE = 60_000;
const ORG = 'https://dev.azure.com/example';

const job = (over: Partial<JobRow> = {}): JobRow => ({
  id: 'job-plan',
  project: 'Contoso Labs',
  workItemId: 41,
  workItemTitle: 'Count the tasks left (reference suite gywjx)',
  workItemType: 'User Story',
  repo: 'Reference',
  stage: 'plan',
  status: 'succeeded',
  triggeredBy: 'ana@example.com',
  triggerTag: 'factory:plan',
  triggeredAt: T0,
  automatic: false,
  promptVersion: 'p-plan',
  model: 'claude-opus-5-5',
  repoCommit: null,
  sessionId: null,
  branch: null,
  pullRequestId: null,
  error: null,
  costUsd: 0.25,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  numTurns: 4,
  durationMs: 60_000,
  peakMemoryMb: null,
  cpuSeconds: null,
  attempts: 0,
  notBefore: null,
  interruptions: 0,
  createdAt: T0,
  startedAt: T0,
  finishedAt: T0 + 60_000,
  transcriptRemovedAt: null,
  feedbackComments: null,
  previousJobId: null,
  instructionsSha256: null,
  taskSha256: null,
  settings: null,
  resultComment: null,
  holdoutOutput: null,
  referenceRunId: 'gywjx',
  featureRunId: null,
  featureRunReportedAt: null,
  waitingSince: null,
  waitingFor: null,
  waitedMs: 0,
  plan: null,
  ...over,
});

const chain = (over: Partial<CaseReport> = {}): CaseReport => ({
  id: 'chain',
  title: 'A story through every stage',
  status: 'failed',
  reason: 'implement: the comment has a Summary: no Summary heading',
  workItem: { id: 41, type: 'User Story' },
  pullRequestId: 7,
  durationMs: 600_000,
  costUsd: 0.75,
  stages: [
    { stage: 'plan', status: 'passed', jobId: 'job-plan', durationMs: 60_000, costUsd: 0.25, model: 'claude-opus-5-5', promptVersion: 'p-plan', claudeCodeVersion: '2.1.330', checks: [{ name: 'the stage succeeded', passed: true, detail: 'job job-plan' }] },
    {
      stage: 'implement',
      status: 'failed',
      jobId: 'job-gone',
      durationMs: 120_000,
      costUsd: 0.5,
      model: 'claude-opus-5-5',
      promptVersion: 'p-implement',
      claudeCodeVersion: '2.1.330',
      checks: [
        { name: 'the stage succeeded', passed: true, detail: 'job job-gone' },
        { name: 'the comment has a Summary', passed: false, detail: 'no Summary heading' },
      ],
    },
  ],
  ...over,
});

const report = (over: { runId?: string; passed?: boolean; cases?: CaseReport[] } = {}): ReferenceReport =>
  buildReport({
    runId: over.runId ?? 'gywjx',
    startedAt: T0,
    finishedAt: T0 + HOUR,
    ranBy: 'olga',
    organizationUrl: ORG,
    project: 'Contoso Labs',
    repo: 'Reference',
    fixtureVersion: '1',
    factory: { version: '0.2.0', commit: 'f7a7d63' },
    agentSdk: '0.3.330',
    bundledClaudeCode: '2.1.330',
    cases: over.cases ?? [chain(), chain({ id: 'triage', title: 'A bug', status: 'not covered', reason: 'the project has no Bug type', workItem: null, pullRequestId: null, durationMs: 0, costUsd: 0, stages: [] })],
    neverCovered: NOT_COVERED,
    last: null,
    cleanup: { kept: false, removed: [], leftBehind: [] },
  });

const row = (over: Partial<ReferenceRunRow> & { stored?: ReferenceReport | Record<string, unknown> } = {}): ReferenceRunRow => {
  const { stored, ...rest } = over;
  const value = stored ?? report({ runId: rest.id ?? 'gywjx' });
  return {
    id: 'gywjx',
    startedAt: T0,
    finishedAt: T0 + HOUR,
    ranBy: 'olga',
    project: 'Contoso Labs',
    repo: 'Reference',
    passed: false,
    reportSha256: 'ab'.repeat(32),
    versions: validatedVersionsOf(report()) as unknown as Record<string, unknown>,
    report: value as unknown as Record<string, unknown>,
    ...rest,
  };
};

const item = (over: Partial<ReferenceRunItemRow> = {}): ReferenceRunItemRow => ({ runId: 'gz001', project: 'Contoso Labs', repo: 'Reference', workItemId: 51, createdAt: T0 + 2 * HOUR, ...over });

describe('runSummary', () => {
  it('gives a run with its totals and versions from the stored report, and whether it holds the validated versions', () => {
    const summary = runSummary(row({ passed: true }), 'gywjx');

    expect(summary).toMatchObject({ id: 'gywjx', startedAt: T0, finishedAt: T0 + HOUR, ranBy: 'olga', project: 'Contoso Labs', repo: 'Reference', passed: true, reportSha256: 'ab'.repeat(32), validated: true });
    expect(summary.totals).toEqual({ cases: { passed: 0, failed: 1, 'not attempted': 0, 'not covered': 1 }, checks: { passed: 2, failed: 1 }, costUsd: 0.75 });
    expect(summary.versions).toMatchObject({ factory: { commit: 'f7a7d63' }, agentSdk: '0.3.330', claudeCode: '2.1.330' });
    expect(runSummary(row(), 'other').validated).toBe(false);
  });

  it('gives no totals for a report this factory cannot read', () => {
    expect(runSummary(row({ stored: { format: 'something-else' } }), null).totals).toBeNull();
  });
});

describe('runningRuns', () => {
  it('makes one run of the work items of a run with no report, from its first, with its jobs so far and what they cost', () => {
    const items = [item({ workItemId: 51 }), item({ workItemId: 52, createdAt: T0 + 3 * HOUR })];
    const running = runningRuns(items, [job({ id: 'a', referenceRunId: 'gz001', workItemId: 51, costUsd: 0.5 }), job({ id: 'b', referenceRunId: 'gz001', workItemId: 52, costUsd: 0.25 }), job({ id: 'c', referenceRunId: 'other' })], T0 + 3 * HOUR);

    expect(running).toHaveLength(1);
    expect(running[0]).toMatchObject({ id: 'gz001', project: 'Contoso Labs', repo: 'Reference', startedAt: T0 + 2 * HOUR, workItems: 2, costUsd: 0.75 });
    expect(running[0]!.jobs.map((each) => each.id)).toEqual(['a', 'b']);
  });

  it('takes the earliest work item as the start, whatever the order, and lists the newest run first', () => {
    const running = runningRuns([item({ runId: 'old', createdAt: T0 + 5 * HOUR }), item({ runId: 'old', workItemId: 52, createdAt: T0 }), item({ runId: 'new', createdAt: T0 + 4 * HOUR }), item({ runId: 'same', createdAt: T0 + 4 * HOUR })], [job({ referenceRunId: null })], T0 + 4 * HOUR);

    expect(running.map((run) => [run.id, run.startedAt])).toEqual([
      ['same', T0 + 4 * HOUR],
      ['new', T0 + 4 * HOUR],
      ['old', T0],
    ]);
  });

  it(`counts a run as stopped once none of its jobs is going and nothing has happened in it for ${STOPPED_RUN_MINUTES} minutes`, () => {
    const quiet = STOPPED_RUN_MINUTES * MINUTE;
    const items = [item({ createdAt: T0 })];
    const ended = job({ referenceRunId: 'gz001', status: 'failed', createdAt: T0 + MINUTE, finishedAt: T0 + 2 * MINUTE });
    const stopped = (jobs: ReturnType<typeof job>[], now: number) => runningRuns(items, jobs, now)[0]!.stopped;

    expect(stopped([ended], T0 + 2 * MINUTE + quiet - 1)).toBe(false);
    expect(stopped([ended], T0 + 2 * MINUTE + quiet)).toBe(true);
    // A job still queued or running keeps it going, however long it has been.
    expect(stopped([ended, job({ id: 'q', referenceRunId: 'gz001', status: 'queued', createdAt: T0 })], T0 + 10 * HOUR)).toBe(false);
    expect(stopped([ended, job({ id: 'r', referenceRunId: 'gz001', status: 'running', createdAt: T0 })], T0 + 10 * HOUR)).toBe(false);
    // A run that has made a work item and no job yet counts from the work item.
    expect(stopped([], T0 + quiet - 1)).toBe(false);
    expect(stopped([], T0 + quiet)).toBe(true);
  });
});

describe('runsView', () => {
  it('lists every run newest first, the last one that passed as the validated one, with the runs still going', () => {
    const view = runsView(
      [row({ id: 'a', passed: true, finishedAt: T0 }), row({ id: 'c', passed: false, finishedAt: T0 + 2 * HOUR }), row({ id: 'b', passed: true, finishedAt: T0 + HOUR }), row({ id: 'd', passed: false, finishedAt: T0 + 2 * HOUR })],
      [item()],
      [],
      T0,
    );

    expect(view.runs.map((run) => [run.id, run.validated])).toEqual([
      ['d', false],
      ['c', false],
      ['b', true],
      ['a', false],
    ]);
    expect(view.running.map((run) => run.id)).toEqual(['gz001']);
  });

  it('is empty when the suite has never run', () => {
    expect(runsView([], [], [], T0)).toEqual({ running: [], runs: [] });
  });
});

describe('runDetailView', () => {
  const jobs = [job(), job({ id: 'job-other-item', workItemId: 99 })];

  it("gives each case with its checks, its work item's jobs and its pull request, and the run's jobs", () => {
    const view = runDetailView(row({ passed: true }), [row({ passed: true })], jobs, true);

    expect(view.run.validated).toBe(true);
    expect(view.reportMatches).toBe(true);
    expect(view.jobs.map((each) => each.id)).toEqual(['job-plan', 'job-other-item']);
    const [first, second] = view.report!.cases;
    expect(first).toMatchObject({ id: 'chain', status: 'failed', reason: 'implement: the comment has a Summary: no Summary heading', workItem: { id: 41, type: 'User Story' }, pullRequestId: 7, pullRequestUrl: `${ORG}/Contoso%20Labs/_git/Reference/pullrequest/7` });
    expect(first!.jobs.map((each) => each.id)).toEqual(['job-plan']);
    expect(first!.stages.map((stage) => [stage.stage, stage.status, stage.jobId, stage.jobKept])).toEqual([
      ['plan', 'passed', 'job-plan', true],
      ['implement', 'failed', 'job-gone', false],
    ]);
    expect(first!.stages[1]!.checks).toEqual([
      { name: 'the stage succeeded', passed: true, detail: 'job job-gone' },
      { name: 'the comment has a Summary', passed: false, detail: 'no Summary heading' },
    ]);
    expect(second).toMatchObject({ id: 'triage', status: 'not covered', reason: 'the project has no Bug type', workItem: null, pullRequestUrl: null, jobs: [] });
    expect(view.report).toMatchObject({ organizationUrl: ORG, fixtureVersion: '1', factory: { version: '0.2.0', commit: 'f7a7d63' }, agentSdk: '0.3.330', claudeCode: { bundled: '2.1.330', reported: ['2.1.330'] }, sinceLastRun: null });
    // The suite's own list alone: the triage case ran no stage, so it adds none.
    expect(view.report!.notCovered.map((entry) => entry.stage)).toEqual(['fix']);
  });

  it('says when the served report does not have the recorded hash, and gives no cases for a report it cannot read', () => {
    const view = runDetailView(row({ stored: { format: 'something-else' } }), [], [], false);
    expect(view.reportMatches).toBe(false);
    expect(view.report).toBeNull();
    expect(view.run.validated).toBe(false);
  });

  it('gives no pull request link while the report names no organization', () => {
    const stored = { ...report(), organizationUrl: '' };
    expect(runDetailView(row({ stored }), [], [], true).report!.cases[0]!.pullRequestUrl).toBeNull();
  });
});
