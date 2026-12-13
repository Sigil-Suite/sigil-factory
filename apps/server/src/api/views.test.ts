// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { builtInDefaults, daysUpTo, type AuditIntegrityView } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import type { AuditRow, JobEventRow, JobRow } from '../db/schema.js';
import { credentialViewsOf } from './credentials.js';
import { BEARER_REFUSED } from '../ado/client.js';
import {
  adoCredentialInUse,
  adoTestResult,
  readerTestResult,
  analyticsByDay,
  auditEntryView,
  auditExportRows,
  healthView,
  jobDetailView,
  jobEventView,
  jobExportEvents,
  jobExportRows,
  jobPlanView,
  jobStreamState,
  jobWaitView,
  jobView,
  jobViewIn,
  logoUrl,
  overviewView,
  pullRequestUrl,
  retentionView,
  setupStatus,
  workItemDetailView,
  workItemListView,
  workItemSummary,
  workItemUrl,
  type FactorySnapshot,
} from './views.js';
import { machineCapacity, machineResources, perJobNeeds } from '../host/capacity.js';

const ORG = 'https://dev.azure.com/example';
const T0 = Date.UTC(2026, 10, 24, 12);
const DAY = 86_400_000;
const HOUR = 3_600_000;

const job = (overrides: Partial<JobRow> = {}): JobRow => ({
  id: 'job-0001-aaaa',
  project: 'Contoso Labs',
  workItemId: 42,
  workItemTitle: 'Add export',
  workItemType: 'User Story',
  repo: 'Contoso Web',
  stage: 'implement',
  status: 'succeeded',
  triggeredBy: 'owner@example.com',
  triggerTag: 'factory:implement',
  triggeredAt: T0,
  automatic: false,
  promptVersion: 'v1',
  model: 'claude-opus-5-5',
  repoCommit: 'abc',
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
  startedAt: T0 + 1000,
  finishedAt: T0 + 61_000,
  transcriptRemovedAt: null,
  feedbackComments: null,
  previousJobId: null,
  instructionsSha256: null,
  taskSha256: null,
  settings: null,
  resultComment: null,
  holdoutOutput: null,
  referenceRunId: null,
  featureRunId: null,
  featureRunReportedAt: null,
  waitingSince: null,
  waitingFor: null,
  waitedMs: 0,
  plan: null,
  ...overrides,
});

const stopped: FactorySnapshot = { running: false, reason: 'no Azure DevOps credential is stored', concurrency: 2, pollIntervalMs: 30_000, busy: 0, lastPoll: null, lastDiscovery: null };
const running: FactorySnapshot = {
  running: true,
  reason: null,
  concurrency: 3,
  pollIntervalMs: 15_000,
  busy: 1,
  lastPoll: { finishedAt: T0, errors: 2 },
  lastDiscovery: { finishedAt: T0 - 1000, projects: 4, repos: 9, errors: 1 },
};

describe('jobs', () => {
  it('shows a job without the fields that are only for the server', () => {
    const view = jobView(job());

    expect(view).toMatchObject({ id: 'job-0001-aaaa', stage: 'implement', status: 'succeeded', costUsd: 1.5, pullRequestId: 7, notBefore: null });
    expect(view).not.toHaveProperty('triggeredAt');
    expect(Object.keys(view)).toHaveLength(35);
    expect(view.workItemType).toBe('User Story');
  });

  it("names the run of the reference suite a job is part of, and none for real work", () => {
    expect(jobView(job()).referenceRunId).toBeNull();
    expect(jobView(job({ referenceRunId: 'gywjx' })).referenceRunId).toBe('gywjx');
  });

  it('names the Feature run a job is part of, from the runs read for the page, and none for a job of no run', () => {
    const runs = new Map([['run-1', { id: 'run-1', featureId: 70, featureTitle: 'Export' }]]);
    expect(jobView(job({ featureRunId: 'run-1' })).featureRun).toBeNull();
    expect(jobViewIn(job({ featureRunId: 'run-1' }), runs).featureRun).toEqual({ id: 'run-1', featureId: 70, featureTitle: 'Export' });
    expect(jobViewIn(job({ featureRunId: 'run-2' }), runs).featureRun).toBeNull();
    expect(jobViewIn(job({ featureRunId: null }), runs).featureRun).toBeNull();
  });

  it("says what a running job waits for, from the server's record of the wait, and nothing at any other time", () => {
    const waitingFor = { kind: 'pipeline' as const, run: '20261206.3', until: T0 + 45 * 60_000 };
    expect(jobView(job()).waiting).toBeNull();
    expect(jobView(job({ status: 'running', waitingSince: T0, waitingFor })).waiting).toEqual({ for: 'pipeline', since: T0, until: T0 + 45 * 60_000, run: '20261206.3' });
    // The run of the commit reviewed has not appeared yet.
    expect(jobWaitView({ status: 'running', waitingSince: T0, waitingFor: { ...waitingFor, run: null } })).toEqual({ for: 'pipeline', since: T0, until: T0 + 45 * 60_000, run: null });
    // A job that is not running waits for nothing, whatever its row still says; nor does one with half a record.
    for (const status of ['queued', 'succeeded', 'failed', 'cancelled']) {
      expect(jobWaitView({ status, waitingSince: T0, waitingFor }), status).toBeNull();
    }
    expect(jobWaitView({ status: 'running', waitingSince: null, waitingFor })).toBeNull();
    expect(jobWaitView({ status: 'running', waitingSince: T0, waitingFor: null })).toBeNull();
  });

  it("gives the plan a plan job wrote, with its page and the plan it superseded", () => {
    const wrote = { role: 'wrote' as const, id: 1053, type: 'Plan', rev: 2, state: 'Draft', superseded: null };
    expect(jobPlanView(wrote, 'Contoso Labs', ORG)).toEqual({ ...wrote, url: `${ORG}/Contoso%20Labs/_workitems/edit/1053`, superseded: null });
    expect(jobPlanView({ ...wrote, superseded: { id: 1050, type: 'Plan' } }, 'Contoso Labs', ORG)).toMatchObject({ superseded: { id: 1050, type: 'Plan', url: `${ORG}/Contoso%20Labs/_workitems/edit/1050` } });
    // A record kept before the superseded plan was named has none.
    expect(jobPlanView({ role: 'wrote', id: 1053, type: 'Plan', rev: 2, state: 'Draft' }, 'Contoso Labs', ORG)).toMatchObject({ superseded: null });
  });

  it('gives the plan an implement job built from, and no link while the organization is not known', () => {
    const built = { role: 'built' as const, id: 1053, type: 'Plan', rev: 3, state: 'Approved' };
    expect(jobPlanView(built, 'Contoso Labs', null)).toEqual({ ...built, url: null, superseded: null });
  });

  it("gives a plan job's record that its plan is only in the comment", () => {
    expect(jobPlanView({ role: 'comment' }, 'Contoso Labs', ORG)).toEqual({ role: 'comment' });
  });

  it('gives no plan to a job that kept none, and carries a kept one in the job detail', () => {
    expect(jobPlanView(null, 'Contoso Labs', ORG)).toBeNull();
    expect(jobDetailView(job(), ORG, 5).plan).toBeNull();
    expect(jobDetailView(job({ stage: 'plan', plan: { role: 'wrote', id: 1053, type: 'Plan', rev: 1, state: 'Draft' } }), ORG, 5).plan).toMatchObject({ role: 'wrote', id: 1053, url: `${ORG}/Contoso%20Labs/_workitems/edit/1053` });
  });

  it('says whether the factory started the job by itself', () => {
    expect(jobView(job()).automatic).toBe(false);
    expect(jobView(job({ stage: 'review', triggeredBy: 'factory', triggerTag: 'factory:review', automatic: true }))).toMatchObject({ automatic: true, triggeredBy: 'factory' });
  });

  it('links a job to its work item and pull request, and gives its limits', () => {
    expect(jobDetailView(job(), ORG, 5)).toMatchObject({
      maxCostUsd: 5,
      workItemUrl: 'https://dev.azure.com/example/Contoso%20Labs/_workitems/edit/42',
      pullRequestUrl: 'https://dev.azure.com/example/Contoso%20Labs/_git/Contoso%20Web/pullrequest/7',
    });
    // A job with no settings kept: the implement stage's built-in limit.
    expect(jobDetailView(job(), ORG, 5).maxTurns).toBe(300);
  });

  it('gives the turn limit the job ran with, from the settings kept with it, not the built-in one', () => {
    const ranWith = (values: Record<string, unknown>, stage = 'implement') => job({ stage, settings: { values, guidance: {}, setupCommands: [], verifyCommands: [] } });

    expect(jobDetailView(ranWith({ turnLimitImplement: 450, turnLimitPlan: 20 }), ORG, 5).maxTurns).toBe(450);
    expect(jobDetailView(ranWith({ turnLimitImplement: 450, turnLimitPlan: 20 }, 'plan'), ORG, 5).maxTurns).toBe(20);
    expect(jobDetailView(ranWith({ turnLimitReleaseNotes: 12 }, 'release-notes'), ORG, 5).maxTurns).toBe(12);
    // Kept from before the limits were settings, or with a value that cannot be a limit: the stage's built-in limit.
    expect(jobDetailView(ranWith({}), ORG, 5).maxTurns).toBe(300);
    expect(jobDetailView(ranWith({}, 'review'), ORG, 5).maxTurns).toBe(60);
    expect(jobDetailView(ranWith({ turnLimitImplement: '450' }), ORG, 5).maxTurns).toBe(300);
    expect(jobDetailView(ranWith({ turnLimitImplement: 0 }), ORG, 5).maxTurns).toBe(300);
  });

  it('gives a job that has not started the turn limit in force for its repo, which it will be read with', () => {
    const inForce = { ...builtInDefaults(), turnLimitImplement: 500 };
    const kept = job({ settings: { values: { turnLimitImplement: 450 }, guidance: {}, setupCommands: [], verifyCommands: [] } });

    expect(jobDetailView(job({ status: 'queued' }), ORG, 5, false, new Map(), inForce).maxTurns).toBe(500);
    // Given the values in force, they decide, even over settings kept from an earlier start.
    expect(jobDetailView(kept, ORG, 5, false, new Map(), inForce).maxTurns).toBe(500);
    expect(jobDetailView(job({ stage: 'deploy' }), ORG, 5, false, new Map(), inForce).maxTurns).toBe(0);
  });

  it('gives no links while the organization is unknown, no pull request link without one, and no turn limit for a stage it does not know', () => {
    expect(jobDetailView(job(), null, null)).toMatchObject({ workItemUrl: null, pullRequestUrl: null, maxCostUsd: null });
    expect(jobDetailView(job({ pullRequestId: null }), ORG, null).pullRequestUrl).toBeNull();
    expect(jobDetailView(job({ stage: 'deploy' }), ORG, null).maxTurns).toBe(0);
    expect(workItemUrl(null, 'P', 1)).toBeNull();
    expect(pullRequestUrl(ORG, 'A B', 'x/y', 3)).toBe('https://dev.azure.com/example/A%20B/_git/x%2Fy/pullrequest/3');
  });

  it('says whether the job ran with its repo safety-critical, by the settings kept with it', () => {
    const ranWith = (values: Record<string, unknown>) => job({ settings: { values, guidance: {}, setupCommands: [], verifyCommands: [] } });

    expect(jobDetailView(ranWith({ safetyCritical: true }), ORG, 5).safetyCritical).toBe(true);
    expect(jobDetailView(ranWith({ safetyCritical: false }), ORG, 5).safetyCritical).toBe(false);
    // From before the switch, or with no settings kept at all.
    expect(jobDetailView(ranWith({}), ORG, 5).safetyCritical).toBe(false);
    expect(jobDetailView(job({ settings: {} }), ORG, 5).safetyCritical).toBe(false);
    expect(jobDetailView(job(), ORG, 5).safetyCritical).toBe(false);
    // The list view does not carry it.
    expect(jobView(ranWith({ safetyCritical: true }))).not.toHaveProperty('safetyCritical');

    // The lowest severity a review posts, as the job ran with it: High from before the setting, with none kept, or with a value no longer known.
    expect(jobDetailView(ranWith({ reviewPostSeverity: 'medium' }), ORG, 5).reviewPostSeverity).toBe('medium');
    expect(jobDetailView(ranWith({ reviewPostSeverity: 'low' }), ORG, 5).reviewPostSeverity).toBe('low');
    expect(jobDetailView(ranWith({}), ORG, 5).reviewPostSeverity).toBe('high');
    expect(jobDetailView(ranWith({ reviewPostSeverity: 'critical' }), ORG, 5).reviewPostSeverity).toBe('high');
    expect(jobDetailView(job(), ORG, 5).reviewPostSeverity).toBe('high');
    expect(jobView(ranWith({ reviewPostSeverity: 'low' }))).not.toHaveProperty('reviewPostSeverity');
  });

  it('says when a job’s transcript was removed under the retention policy, and null while it is kept', () => {
    expect(jobDetailView(job(), ORG, 5).transcriptRemovedAt).toBeNull();
    expect(jobDetailView(job({ transcriptRemovedAt: T0 + 90_000 }), ORG, 5).transcriptRemovedAt).toBe(T0 + 90_000);
    // The list view does not carry it.
    expect(jobView(job({ transcriptRemovedAt: T0 }))).not.toHaveProperty('transcriptRemovedAt');
  });

  it('says a job was a rerun with feedback and of how many comments, and names the previous job only while it is kept', () => {
    const rerun = job({ stage: 'plan', feedbackComments: 3, previousJobId: 'job-0000-earlier' });

    expect(jobDetailView(job(), ORG, 5).rerun).toBeNull();
    expect(jobDetailView(rerun, ORG, 5, true).rerun).toEqual({ feedbackComments: 3, previousJobId: 'job-0000-earlier' });
    // Removed under the retention policy since, or never asked about.
    expect(jobDetailView(rerun, ORG, 5, false).rerun).toEqual({ feedbackComments: 3, previousJobId: null });
    expect(jobDetailView(rerun, ORG, 5).rerun).toEqual({ feedbackComments: 3, previousJobId: null });
    // A rerun with no new comments is still a rerun; one revised from the work item's comment had no job to name.
    expect(jobDetailView(job({ feedbackComments: 0, previousJobId: null }), ORG, 5, false).rerun).toEqual({ feedbackComments: 0, previousJobId: null });
    // The list view does not carry it.
    expect(jobView(rerun)).not.toHaveProperty('rerun');
  });

  it('shows a transcript event, and writes one to an export with its time as text', () => {
    const event: JobEventRow = { id: 1, jobId: 'job-1', seq: 4, type: 'assistant', payload: { text: 'hello' }, createdAt: T0 };

    expect(jobEventView(event)).toEqual({ seq: 4, type: 'assistant', payload: { text: 'hello' }, createdAt: T0 });
    expect(jobExportEvents([event])).toEqual([{ seq: 4, type: 'assistant', at: '2026-11-24T12:00:00.000Z', payload: { text: 'hello' } }]);
  });

  it("shows and exports the summary of the agent's thinking with the rest of its message", () => {
    const payload = { content: [{ type: 'thinking', thinking: 'Checking the tests first.' }, { type: 'text', text: 'Running them.' }], parentToolUseId: null };
    const event: JobEventRow = { id: 2, jobId: 'job-1', seq: 5, type: 'assistant', payload, createdAt: T0 };

    expect(jobEventView(event).payload).toEqual(payload);
    expect(jobExportEvents([event])[0]!.payload).toEqual(payload);
  });

  it('sends the job on the live stream again only when something a viewer sees has changed', () => {
    const state = jobStreamState(job());
    expect(jobStreamState(job({ sessionId: 'another' }))).toBe(state);
    const waitingFor = { kind: 'pipeline' as const, run: null, until: T0 + HOUR };
    // A wait that starts, and the run it waits for once that appears, are sent too.
    expect(jobStreamState(job({ waitingSince: T0, waitingFor: { ...waitingFor, run: '20261206.3' } }))).not.toBe(jobStreamState(job({ waitingSince: T0, waitingFor })));
    for (const change of [{ status: 'failed' }, { numTurns: 10 }, { costUsd: 1.6 }, { attempts: 1 }, { waitingSince: T0, waitingFor }]) {
      expect(jobStreamState(job(change)), JSON.stringify(change)).not.toBe(state);
    }
  });

  it('writes times as text in a job export, and leaves a missing time empty', () => {
    const [row] = jobExportRows([jobView(job({ finishedAt: null }))]);
    expect(row).toMatchObject({ createdAt: '2026-11-24T12:00:00.000Z', startedAt: '2026-11-24T12:00:01.000Z', finishedAt: '', notBefore: '', costUsd: 1.5 });
  });
});

describe('work items', () => {
  const row = { project: 'Contoso Labs', workItemId: 42, jobs: 2, costUsd: 3, lastActivityAt: T0 };
  const history = [job({ id: 'first', stage: 'plan', workItemTitle: 'Add export', workItemType: 'Bug', costUsd: 1 }), job({ id: 'second', stage: 'implement', status: 'failed', workItemTitle: null, workItemType: null, costUsd: 2, repo: 'Sigil Factory' })];

  it('summarises an item by its latest job, with the title and the type it was last seen with', () => {
    expect(workItemSummary(row, history)).toEqual({ ...row, title: 'Add export', type: 'Bug', repo: 'Sigil Factory', latest: { id: 'second', stage: 'implement', status: 'failed', automatic: false, notBefore: null }, referenceRunId: null });
    expect(workItemSummary(row, [job({ workItemTitle: null })])?.title).toBeNull();
    // A job from before types were kept has none.
    expect(workItemSummary(row, [job({ workItemType: null })])?.type).toBeNull();
  });

  it('names the run of the reference suite that made the item, as any of its jobs carries it', () => {
    expect(workItemSummary(row, [job({ id: 'first', referenceRunId: 'gywjx' }), job({ id: 'second' })])?.referenceRunId).toBe('gywjx');
  });

  it('says when the latest job is an automatic review, and when a postponed one may run again', () => {
    expect(workItemSummary(row, [...history, job({ id: 'third', stage: 'review', status: 'queued', automatic: true, notBefore: T0 + 60_000 })])?.latest).toEqual({
      id: 'third',
      stage: 'review',
      status: 'queued',
      automatic: true,
      notBefore: T0 + 60_000,
    });
  });

  it('leaves out an item with no jobs, or whose latest stage this version does not know', () => {
    expect(workItemSummary(row, [])).toBeNull();
    expect(workItemSummary(row, [...history, job({ stage: 'deploy' })])).toBeNull();
  });

  it('builds the list from the jobs of every item at once, giving each item its own', () => {
    const other = { project: 'Sigil Docs', workItemId: 42, jobs: 1, costUsd: 0.5, lastActivityAt: T0 - 1000 };
    const mixed = [job({ id: 'other', project: 'Sigil Docs', stage: 'refine', repo: 'Sigil Docs' }), ...history];

    const list = workItemListView([row, other], mixed, 2);

    expect(list.total).toBe(2);
    expect(list.items).toEqual([workItemSummary(row, history), workItemSummary(other, [mixed[0]!])]);
    expect(list.items.map((item) => item.latest.id)).toEqual(['second', 'other']);
    expect(workItemListView([], [], 0)).toEqual({ items: [], total: 0 });
  });

  it('does not count an item the list leaves out, so the total is more than the list only when items are past its limit', () => {
    const unknown = { project: 'Contoso Labs', workItemId: 7, jobs: 1, costUsd: 0, lastActivityAt: T0 };
    const jobs = [...history, job({ id: 'newer-version', workItemId: 7, stage: 'deploy' })];

    expect(workItemListView([row, unknown], jobs, 2)).toMatchObject({ items: [{ workItemId: 42 }], total: 1 });
    // 250 items have jobs and the list holds the 100 most recent, one of which is left out.
    expect(workItemListView([row, unknown], jobs, 250).total).toBe(249);
    // An item whose jobs were removed between the two queries is left out the same way.
    expect(workItemListView([row, unknown], history, 2)).toMatchObject({ items: [{ workItemId: 42 }], total: 1 });
  });

  it('shows an item with every job, their total cost and a link', () => {
    const view = workItemDetailView('Contoso Labs', history, ORG);

    expect(view).toMatchObject({ project: 'Contoso Labs', workItemId: 42, title: 'Add export', repo: 'Sigil Factory', costUsd: 3, workItemUrl: 'https://dev.azure.com/example/Contoso%20Labs/_workitems/edit/42' });
    expect(view?.jobs.map((entry) => entry.id)).toEqual(['first', 'second']);
    expect(workItemDetailView('Contoso Labs', history, null)?.workItemUrl).toBeNull();
    expect(workItemDetailView('Contoso Labs', [], ORG)).toBeNull();
  });
});

describe('overview and health', () => {
  it('counts today and says whether the factory runs', () => {
    expect(overviewView({ running: 2, waiting: 1, queued: 3, today: { succeeded: 4, failed: 2, costUsd: 7.5 }, referenceSuiteToday: 0.84, paused: true, drain: { startedAt: T0, deadline: T0 + 1_800_000, by: 'ana', reason: 'Upgrade' }, factory: running, timeZone: 'America/New_York' })).toEqual({
      running: 2,
      waiting: 1,
      queued: 3,
      succeededToday: 4,
      failedToday: 2,
      spendTodayUsd: 7.5,
      referenceSuiteSpendTodayUsd: 0.84,
      concurrency: 3,
      paused: true,
      drain: { startedAt: T0, deadline: T0 + 1_800_000, by: 'ana', reason: 'Upgrade' },
      factory: { running: true, reason: null },
      lastPollAt: T0,
      timeZone: 'America/New_York',
      timeZoneSet: true,
    });
    expect(overviewView({ running: 0, waiting: 0, queued: 0, today: { succeeded: 0, failed: 0, costUsd: 0 }, referenceSuiteToday: 0, paused: false, drain: null, factory: stopped, timeZone: null })).toMatchObject({
      factory: { running: false, reason: 'no Azure DevOps credential is stored' },
      lastPollAt: null,
      concurrency: 2,
    });
  });

  it('counts today in UTC until a time zone is set, and says that none is', () => {
    expect(overviewView({ running: 0, waiting: 0, queued: 0, today: { succeeded: 0, failed: 0, costUsd: 0 }, referenceSuiteToday: 0, paused: false, drain: null, factory: stopped, timeZone: null })).toMatchObject({ timeZone: 'UTC', timeZoneSet: false });
  });

  const NOT_CHECKED: AuditIntegrityView = { verification: null, export: { folder: null, lastExport: null, lastRunAt: null, failure: null } };
  const capacity = machineCapacity(machineResources({ hostCpus: 8, hostMemoryBytes: 16 * 2 ** 30, cpuMax: null, memoryMax: null }), perJobNeeds([]));
  const parts = { capacity, paused: false, drain: null, webhooks: { configured: false, lastReceivedAt: null, receivedLastDay: 0 }, credentials: [], limits: { maxCostPerJobUsd: 5, dailyCostCapUsd: null }, spendTodayUsd: 2, timeZone: 'Asia/Kolkata', queue: [job({ id: 'q', status: 'queued' })], problems: [job({ id: 'p', status: 'failed' })], audit: NOT_CHECKED, planTypes: { checkedAt: T0, projects: [{ project: 'Contoso Labs', type: 'Plan', found: 'type' as const, error: null }] }, slack: { state: 'connected' as const, missing: [], since: T0, lastError: null } };

  it('reports workers, the poller and discovery of a running factory', () => {
    const view = healthView({ ...parts, factory: running, credentialStoreUnlocked: true });

    expect(view).toMatchObject({
      factory: { running: true, reason: null },
      workers: { busy: 1, concurrency: 3 },
      capacity,
      poller: { lastPollAt: T0, intervalMs: 15_000, lastErrors: 2 },
      discovery: { lastRefreshAt: T0 - 1000, projects: 4, repos: 9, errors: 1 },
      credentialStore: 'unlocked',
      limits: { maxCostPerJobUsd: 5, dailyCostCapUsd: null },
      spendTodayUsd: 2,
      timeZone: 'Asia/Kolkata',
      audit: NOT_CHECKED,
      planTypes: { checkedAt: T0, projects: [{ project: 'Contoso Labs', type: 'Plan', found: 'type', error: null }] },
      slack: { state: 'connected', missing: [], since: T0, lastError: null },
    });
    expect(view.queue.map((entry) => entry.id)).toEqual(['q']);
    expect(view.problems.map((entry) => entry.id)).toEqual(['p']);
  });

  it('reports zeros for a factory that is not running, and a locked store', () => {
    expect(healthView({ ...parts, factory: stopped, credentialStoreUnlocked: false })).toMatchObject({
      workers: { busy: 0, concurrency: 2 },
      poller: { lastPollAt: null, intervalMs: 30_000, lastErrors: 0 },
      discovery: { lastRefreshAt: null, projects: 0, repos: 0, errors: 0 },
      credentialStore: 'locked',
      drain: null,
    });
    expect(healthView({ ...parts, drain: { startedAt: T0, deadline: T0 + 1_800_000, by: 'ana', reason: 'Upgrade' }, factory: running, credentialStoreUnlocked: true }).drain).toEqual({ startedAt: T0, deadline: T0 + 1_800_000, by: 'ana', reason: 'Upgrade' });
  });
});

describe('setup status', () => {
  const credential = (name: string, readable = true) => ({ name, stored: true, readable, hint: '', updatedAt: T0, expiresAt: null });
  const done = {
    organizationUrl: ORG,
    credentials: [credential('azure-devops-pat'), credential('claude-subscription-token')],
    anyoneAllowed: false,
    allowedUsers: ['owner@example.com'],
    projects: [{ enabled: true, repos: [{ enabled: true }] }],
    factory: { running: true, reason: null },
  };

  it('is complete when every step is done', () => {
    expect(setupStatus(done)).toEqual({ organization: true, azureDevOpsToken: true, claudeCredential: true, allowedUser: true, repoEnabled: true, complete: true, factory: { running: true, reason: null } });
  });

  it('names each step that is still to do', () => {
    expect(setupStatus({ ...done, organizationUrl: null })).toMatchObject({ organization: false, complete: false });
    expect(setupStatus({ ...done, credentials: [credential('claude-api-key')] })).toMatchObject({ azureDevOpsToken: false, claudeCredential: true, complete: false });
    expect(setupStatus({ ...done, credentials: [credential('azure-devops-pat')] })).toMatchObject({ claudeCredential: false, complete: false });
    expect(setupStatus({ ...done, allowedUsers: [] })).toMatchObject({ allowedUser: false, complete: false });
    expect(setupStatus({ ...done, allowedUsers: [], anyoneAllowed: true })).toMatchObject({ allowedUser: true, complete: true });
  });

  it('counts the Azure DevOps step done only with the credential that was chosen', () => {
    const principal = credential('azure-devops-service-principal');
    expect(setupStatus({ ...done, azureDevOpsChoice: 'service-principal' }).azureDevOpsToken).toBe(false);
    expect(setupStatus({ ...done, credentials: [principal, credential('claude-api-key')], azureDevOpsChoice: 'service-principal' })).toMatchObject({ azureDevOpsToken: true, complete: true });
    expect(setupStatus({ ...done, credentials: [principal, credential('claude-api-key')] }).azureDevOpsToken).toBe(false);
  });

  it('does not count a credential it cannot read, or a repo whose project is off', () => {
    expect(setupStatus({ ...done, credentials: [credential('azure-devops-pat', false), credential('claude-api-key')] }).azureDevOpsToken).toBe(false);
    expect(setupStatus({ ...done, projects: [{ enabled: false, repos: [{ enabled: true }] }, { enabled: true, repos: [{ enabled: false }] }] }).repoEnabled).toBe(false);
  });
});

describe('testing an Azure DevOps credential', () => {
  it('says how many projects a credential that was accepted can see', () => {
    expect(adoTestResult('pat', ORG, { projects: 1 })).toEqual({ outcome: 'passed', message: `Azure DevOps accepted the token. It can see 1 project in ${ORG}.` });
    expect(adoTestResult('service-principal', ORG, { projects: 3 })).toEqual({ outcome: 'passed', message: `Microsoft Entra issued a token for the app, and Azure DevOps accepted it. It can see 3 projects in ${ORG}.` });
  });

  it('says what a refusal means for a token, and for the app', () => {
    for (const status of [401, 203]) {
      expect(adoTestResult('pat', ORG, { status }).message).toBe('Azure DevOps refused the token. It may have expired, been revoked, or belong to another organization.');
      expect(adoTestResult('service-principal', ORG, { status })).toEqual({ outcome: 'failed', message: `${BEARER_REFUSED}.` });
    }
    expect(adoTestResult('pat', ORG, { status: 403 }).message).toBe('Azure DevOps accepted the token but it may not list projects. Check its scopes.');
    expect(adoTestResult('service-principal', ORG, { status: 403 }).message).toContain('Add it to the projects the factory works in, in the Contributors group.');
  });

  it('says when Azure DevOps could not be reached, with its status if it answered', () => {
    expect(adoTestResult('pat', ORG, { status: 500 })).toEqual({ outcome: 'failed', message: 'Azure DevOps could not be reached (it answered 500).' });
    expect(adoTestResult('service-principal', ORG, { status: null })).toEqual({ outcome: 'failed', message: 'Azure DevOps could not be reached.' });
  });
});

describe('testing the reader', () => {
  it('passes a reader that was checked, with a warning when it can write, and fails one whose access could not be told', () => {
    const at = 0;
    expect(readerTestResult({ state: 'read-only', owner: 'Reader (reader@example.com)', message: 'It has no write permission.', checkedAt: at })).toEqual({
      outcome: 'passed',
      message: 'Azure DevOps accepted it as Reader (reader@example.com). It has no write permission.',
    });
    expect(readerTestResult({ state: 'can-write', owner: null, message: 'The token can write.', checkedAt: at })).toEqual({ outcome: 'passed', message: 'Azure DevOps accepted it. Warning: The token can write.' });
    expect(readerTestResult({ state: 'unknown', owner: null, message: 'Whether it can write could not be told: busy.', checkedAt: at })).toEqual({ outcome: 'failed', message: 'Whether it can write could not be told: busy.' });
    expect(readerTestResult(null)).toEqual({ outcome: 'failed', message: 'It is not stored.' });
  });
});

describe('the Azure DevOps credential in use', () => {
  const entry = (name: string, over: { stored?: boolean; readable?: boolean } = {}) => ({ name, stored: true, readable: true, hint: '', updatedAt: T0, expiresAt: null, ...over });
  const both = [entry('azure-devops-pat'), entry('azure-devops-service-principal')];

  it('is the chosen one when it is stored and can be read', () => {
    expect(adoCredentialInUse('pat', both)).toBe('azure-devops-pat');
    expect(adoCredentialInUse('service-principal', both)).toBe('azure-devops-service-principal');
  });

  it('is nothing when the chosen one is missing or unreadable, however usable the other is', () => {
    expect(adoCredentialInUse('service-principal', [entry('azure-devops-pat')])).toBeNull();
    expect(adoCredentialInUse('pat', [entry('azure-devops-pat', { readable: false }), entry('azure-devops-service-principal')])).toBeNull();
    expect(adoCredentialInUse('service-principal', [entry('azure-devops-pat'), entry('azure-devops-service-principal', { stored: false })])).toBeNull();
  });
});

describe('credentials', () => {
  it('lists every credential the factory uses, stored or not, and never one it does not know', () => {
    const views = credentialViewsOf([
      { name: 'azure-devops-pat', hint: 'wxyz', readable: true, updatedAt: T0, expiresAt: T0 + DAY, createdAt: T0 },
      { name: 'slack-webhook-url', hint: 'abcd', readable: true, updatedAt: T0, expiresAt: null, createdAt: T0 },
    ] as Parameters<typeof credentialViewsOf>[0]);

    expect(views.map((view) => view.name).sort()).toEqual(['azure-devops-pat', 'azure-devops-reader', 'azure-devops-service-principal', 'claude-api-key', 'claude-subscription-token', 'slack-app-token', 'slack-bot-token']);
    expect(views.find((view) => view.name === 'azure-devops-pat')).toEqual({ name: 'azure-devops-pat', stored: true, hint: 'wxyz', readable: true, updatedAt: T0, expiresAt: T0 + DAY });
    expect(views.find((view) => view.name === 'claude-api-key')).toEqual({ name: 'claude-api-key', stored: false, hint: '', readable: false, updatedAt: null, expiresAt: null });
  });
});

describe('audit', () => {
  const entry: AuditRow = { id: 3, at: T0, actor: 'ana', action: 'settings.limits', target: null, detail: { maxCostPerJobUsd: 5 }, chainVersion: null, prevHash: null, hash: null };

  it('shows an entry as stored, and writes its time as text in an export', () => {
    expect(auditEntryView(entry)).toEqual({ id: 3, at: T0, actor: 'ana', action: 'settings.limits', target: null, detail: { maxCostPerJobUsd: 5 } });
    expect(auditExportRows([entry])).toEqual([{ id: 3, at: '2026-11-24T12:00:00.000Z', actor: 'ana', action: 'settings.limits', target: null, detail: { maxCostPerJobUsd: 5 } }]);
  });
});

describe('retention', () => {
  const forever = { transcripts: null, jobs: null, webhooks: null, audit: null };

  it('shows the periods with the minimum for each kind, and no last run before the first', () => {
    expect(retentionView(forever, null)).toEqual({ periods: forever, minimumDays: { transcripts: 7, jobs: 30, webhooks: 7, audit: 90 }, notes: [], lastRun: null });
  });

  it('carries the last run and what the periods do to each other', () => {
    const lastRun = { at: T0, removed: { transcripts: 2, jobs: 1, webhooks: 0, audit: 0, workspaces: 0 }, heldByHolds: 3 };
    const view = retentionView({ ...forever, transcripts: 60, jobs: 30 }, lastRun);

    expect(view.periods).toEqual({ transcripts: 60, jobs: 30, webhooks: null, audit: null });
    expect(view.lastRun).toEqual(lastRun);
    expect(view.notes).toHaveLength(2);
    expect(view.notes[0]).toContain('transcripts are removed after 30 days too');
  });
});

describe('analytics', () => {
  const today = Date.UTC(2026, 10, 24);
  const finished = (at: number, costUsd = 1, referenceRunId: string | null = null) => ({ finishedAt: at, costUsd, referenceRunId });

  it('has one entry for every day, with zeros where nothing finished', () => {
    const days = daysUpTo(today + 12 * HOUR, 3, 'UTC');

    expect(analyticsByDay(days, [finished(today - DAY + HOUR, 2), finished(today - 2 * HOUR, 0.5)])).toEqual([
      { day: '2026-11-22', jobs: 0, costUsd: 0, referenceSuiteCostUsd: 0 },
      { day: '2026-11-23', jobs: 2, costUsd: 2.5, referenceSuiteCostUsd: 0 },
      { day: '2026-11-24', jobs: 0, costUsd: 0, referenceSuiteCostUsd: 0 },
    ]);
  });

  it("counts the reference suite's jobs apart from real work, in the day they finished", () => {
    const days = daysUpTo(today + 12 * HOUR, 2, 'UTC');

    expect(analyticsByDay(days, [finished(today - DAY + HOUR, 2), finished(today - DAY + 2 * HOUR, 0.75, 'gywjx'), finished(today + HOUR, 0.25, 'gywjx')])).toEqual([
      { day: '2026-11-23', jobs: 1, costUsd: 2, referenceSuiteCostUsd: 0.75 },
      { day: '2026-11-24', jobs: 0, costUsd: 0, referenceSuiteCostUsd: 0.25 },
    ]);
  });

  it('leaves out a job that finished before the first day, or has no finish time', () => {
    expect(analyticsByDay(daysUpTo(today, 1, 'UTC'), [finished(today - 1), { finishedAt: null, costUsd: 9, referenceRunId: null }])).toEqual([{ day: '2026-11-24', jobs: 0, costUsd: 0, referenceSuiteCostUsd: 0 }]);
  });

  it("counts a job in the day of the factory's time zone it finished in", () => {
    // 23:30 in New York on 23 November is 04:30 UTC on the 24th.
    const lateEvening = Date.UTC(2026, 10, 24, 4, 30);
    const days = daysUpTo(Date.UTC(2026, 10, 24, 18), 2, 'America/New_York');

    expect(analyticsByDay(days, [finished(lateEvening, 3)])).toEqual([
      { day: '2026-11-23', jobs: 1, costUsd: 3, referenceSuiteCostUsd: 0 },
      { day: '2026-11-24', jobs: 0, costUsd: 0, referenceSuiteCostUsd: 0 },
    ]);
    expect(analyticsByDay(daysUpTo(Date.UTC(2026, 10, 24, 18), 2, 'UTC'), [finished(lateEvening, 3)]).map((entry) => entry.jobs)).toEqual([0, 1]);
  });

  it('gives the day the clocks go back its 25 hours, and no more', () => {
    // In New York 1 November 2026 runs from 04:00 UTC to 05:00 UTC the next day.
    const days = daysUpTo(Date.UTC(2026, 10, 2, 12), 2, 'America/New_York');

    expect(analyticsByDay(days, [finished(Date.UTC(2026, 10, 1, 4)), finished(Date.UTC(2026, 10, 2, 4, 59)), finished(Date.UTC(2026, 10, 2, 5))]).map((entry) => entry.jobs)).toEqual([2, 1]);
  });
});

describe('logoUrl', () => {
  it('gives the address of each logo with its version', () => {
    expect(logoUrl('light', '0123abcd')).toBe('/api/branding/logo?v=0123abcd');
    expect(logoUrl('light', 'a b')).toBe('/api/branding/logo?v=a%20b');
    expect(logoUrl('dark', '0123abcd')).toBe('/api/branding/dark-logo?v=0123abcd');
  });
});
