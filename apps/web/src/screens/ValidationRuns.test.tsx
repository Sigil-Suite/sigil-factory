// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ReferenceCaseView, ReferenceRunDetailView, ReferenceRunsView, ReferenceRunSummary, RunningReferenceRunView, UserRole } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { when } from '../format.js';
import { aboutText, deferred, fakeApi, jobView, projectSettingsView, refuse, renderAs, repoSettingsView, settingsView, setupUser } from '../testing.js';
import { ValidationRun, ValidationRuns } from './ValidationRuns.js';

/** Noon in the viewer's own time zone. Only the clock is faked, so timers still run. */
const NOW = new Date(2026, 10, 27, 12, 0, 0).getTime();
const HOUR = 60 * 60 * 1000;
const SHA = '8de855dd851c8370e55a5d4f71118d649fbb882793f54c72664057fc491944cd';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

const run = (over: Partial<ReferenceRunSummary> = {}): ReferenceRunSummary => ({
  id: 'gywjx',
  startedAt: NOW - 3 * HOUR - 264_000,
  finishedAt: NOW - 3 * HOUR,
  ranBy: 'olga',
  project: 'Contoso Labs',
  repo: 'Sigil Reference',
  passed: true,
  reportSha256: SHA,
  validated: true,
  versions: { factory: { version: '0.2.0', commit: 'f7a7d63aaaabbbb' }, agentSdk: '0.3.330', claudeCode: '2.1.330', stages: { plan: { model: 'claude-opus-5-5', promptVersion: 'p-plan' } } },
  totals: { cases: { passed: 5, failed: 0, 'not attempted': 0, 'not covered': 0 }, checks: { passed: 23, failed: 0 }, costUsd: 0.84 },
  ...over,
});

const failedRun = run({
  id: 'gyv1l',
  startedAt: NOW - 26 * HOUR - 300_000,
  finishedAt: NOW - 26 * HOUR,
  passed: false,
  validated: false,
  reportSha256: 'cd'.repeat(32),
  totals: { cases: { passed: 4, failed: 1, 'not attempted': 0, 'not covered': 0 }, checks: { passed: 21, failed: 2 }, costUsd: 0.87 },
});

const going: RunningReferenceRunView = {
  id: 'gz0aa',
  project: 'Contoso Labs',
  repo: 'Sigil Reference',
  startedAt: NOW - HOUR,
  workItems: 1,
  jobs: [jobView({ id: 'cccccccc-0000-0000-0000-000000000001', stage: 'refine', status: 'running', workItemId: 301, costUsd: 0.12, referenceRunId: 'gz0aa' })],
  costUsd: 0.12,
  stopped: false,
};

const runs = (over: Partial<ReferenceRunsView> = {}): ReferenceRunsView => ({ running: [], runs: [run(), failedRun], ...over });

/** What the screen's other cards load: no run from the dashboard, and one repo switched on. Their own tests are in ValidationSuite.test.tsx. */
const SUITE_ROUTES = {
  'GET /api/validation/current': { run: null },
  'GET /api/settings': settingsView({ projects: [projectSettingsView('Contoso Labs', [repoSettingsView('Contoso Web')])] }),
};

const show = async (view: ReferenceRunsView, role: UserRole = 'viewer') => {
  const api = fakeApi({ ...SUITE_ROUTES, 'GET /api/validation/runs': view });
  renderAs(role, <ValidationRuns />);
  await waitFor(() => expect(screen.queryByText('Loading.')).toBeNull());
  return api;
};

const table = () => within(screen.getByRole('region', { name: 'Runs' }));
const rows = () => table().getAllByRole('row').slice(1);
const cells = (row: HTMLElement) => within(row).getAllByRole('cell');

describe('the Validation screen', () => {
  it('says it is loading until the runs arrive', async () => {
    const pending = deferred<ReferenceRunsView>();
    const api = fakeApi({ ...SUITE_ROUTES, 'GET /api/validation/runs': () => pending.promise });
    renderAs('viewer', <ValidationRuns />);

    expect(screen.getByRole('heading', { level: 1, name: 'Validation' })).toBeTruthy();
    expect(screen.getByText('Loading.')).toBeTruthy();

    pending.resolve(runs());
    expect(await screen.findByRole('region', { name: 'Runs' })).toBeTruthy();
    expect(screen.queryByText('Loading.')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('says how the suite is run when it never has been', async () => {
    await show({ running: [], runs: [] });

    expect(screen.getByText(/No run of the reference suite yet\. Start one above/).textContent).toBe(
      'No run of the reference suite yet. Start one above, or on the factory’s host with the admin command reference-suite; see the Validating playbook.',
    );
    expect(screen.queryByRole('region', { name: 'Runs' })).toBeNull();
  });

  it('shows why the runs could not be read', async () => {
    fakeApi({ ...SUITE_ROUTES, 'GET /api/validation/runs': refuse(500, 'The runs could not be read.') });
    renderAs('viewer', <ValidationRuns />);

    expect((await screen.findByRole('alert')).textContent).toBe('The runs could not be read.');
    expect(screen.queryByText('Loading.')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Runs' })).toBeNull();
  });

  it('lists every run, newest first, with when, how long, who, where, the result, the cases, the cost, the versions and the report’s hash', async () => {
    await show(runs());

    expect(table().getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Run', 'Finished', 'Took', 'Ran by', 'Project / repo', 'Result', 'Cases', 'Est. cost', 'Versions', 'Report SHA-256']);
    const [first, second] = rows();
    expect(cells(first!).map((cell) => cell.textContent)).toEqual([
      'gywjx',
      when(NOW - 3 * HOUR),
      '4m 24s',
      'olga',
      'Contoso Labs / Sigil Reference',
      'PassedValidated',
      '5 passed',
      '$0.84',
      'Factory 0.2.0 (f7a7d63), SDK 0.3.330, Claude Code 2.1.330i',
      '8de855dd851cCopy',
    ]);
    expect(cells(second!).map((cell) => cell.textContent).slice(5, 8)).toEqual(['Failed', '4 passed, 1 failed', '$0.87']);
    expect(table().getByRole('link', { name: 'Run gywjx' }).getAttribute('href')).toBe('#/validation/gywjx');
    expect(table().getByRole('link', { name: 'Run gyv1l' }).getAttribute('href')).toBe('#/validation/gyv1l');
  });

  it('gives the versions in full behind an Info button, and the whole SHA-256 to copy', async () => {
    await show(runs());

    expect(await aboutText('Versions of run gywjx')).toBe('Factory version 0.2.0, commit f7a7d63aaaabbbbAgent SDK 0.3.330Claude Code 2.1.330Plan: claude-opus-5-5, prompt p-plan');
    expect(within(rows()[0]!).getByTitle(SHA).textContent).toBe('8de855dd851c');

    const user = setupUser();
    await user.click(screen.getByRole('button', { name: 'Copy the SHA-256 of the report of run gywjx' }));
    expect(await navigator.clipboard.readText()).toBe(SHA);
    expect(within(rows()[0]!).getByRole('status').textContent).toBe('Copied');
  });

  it('says so when the browser will not copy, so the hash can be selected instead', async () => {
    await show(runs());
    const user = setupUser();
    // A browser that refuses the clipboard, as one does for a page served over plain HTTP from another host.
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('not allowed')) }, configurable: true });

    await user.click(screen.getByRole('button', { name: 'Copy the SHA-256 of the report of run gywjx' }));
    expect((await within(rows()[0]!).findByRole('status')).textContent).toBe('This browser cannot copy; select the text instead');

    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    await user.click(screen.getByRole('button', { name: 'Copy the SHA-256 of the report of run gyv1l' }));
    expect((await within(rows()[1]!).findByRole('status')).textContent).toBe('This browser cannot copy; select the text instead');
  });

  it('says a run whose stored report it cannot read has no totals', async () => {
    await show(runs({ runs: [run({ totals: null })] }));

    expect(cells(rows()[0]!).map((cell) => cell.textContent).slice(6, 8)).toEqual(['Report not readable', '–']);
  });

  it('shows a run still going at the top, since when, with its jobs so far', async () => {
    await show(runs({ running: [going] }));

    const card = within(screen.getByRole('region', { name: 'Run gz0aa, running' }));
    expect(card.getByText(`Running since ${when(NOW - HOUR)}`)).toBeTruthy();
    expect(card.getByText(/1 work item, 1 job so far, \$0\.12\./)).toBeTruthy();
    const jobs = within(card.getByRole('list', { name: 'Jobs of run gz0aa so far' }));
    expect(jobs.getByRole('link', { name: 'job-cccccccc' }).getAttribute('href')).toBe('#/jobs/cccccccc-0000-0000-0000-000000000001');
    expect(await aboutText('Run gz0aa, running')).toContain('until it records its report.');
    // It comes before the list of runs recorded.
    const regions = screen.getAllByRole('region').map((region) => region.getAttribute('aria-label'));
    expect(regions.indexOf('Run gz0aa, running')).toBeLessThan(regions.indexOf('Runs'));
  });

  it('shows a run that stopped without a report as stopped, not running', async () => {
    await show(runs({ running: [{ ...going, stopped: true, jobs: [] }] }));

    const card = within(screen.getByRole('region', { name: 'Run gz0aa, stopped' }));
    expect(card.getByText('Stopped')).toBeTruthy();
    expect(card.getByText(`Started ${when(NOW - HOUR)}, stopped without a report`)).toBeTruthy();
    expect(await aboutText('Run gz0aa, stopped')).toContain('nothing has happened in it for 20 minutes. Another run can then start.');
    expect(screen.queryByRole('region', { name: 'Run gz0aa, running' })).toBeNull();
  });

  it('shows a run going alone, without saying the suite never ran', async () => {
    await show(runs({ running: [{ ...going, jobs: [] }], runs: [] }));

    expect(screen.getByRole('region', { name: 'Run gz0aa, running' })).toBeTruthy();
    expect(screen.queryByText(/No run of the reference suite yet/)).toBeNull();
    expect(screen.queryByRole('list', { name: 'Jobs of run gz0aa so far' })).toBeNull();
  });

  it.each(['viewer', 'operator'] as const)('shows a %s the same, with the suite’s run held back', async (role) => {
    await show(runs({ running: [going] }), role);

    expect(rows()).toHaveLength(2);
    // Apart from copying a hash and explaining, the one button is the plan's, held back with why.
    const buttons = screen.getAllByRole('button').filter((button) => !button.getAttribute('aria-label')?.startsWith('Copy the SHA-256') && !button.getAttribute('aria-label')?.startsWith('About:'));
    expect(buttons.map((button) => [button.textContent, (button as HTMLButtonElement).disabled, button.title])).toEqual([['Show the plan', true, 'Only an administrator can do this.']]);
  });
});

const stageOf = (over: Partial<ReferenceCaseView['stages'][number]> = {}): ReferenceCaseView['stages'][number] => ({
  stage: 'plan',
  status: 'passed',
  jobId: 'aaaaaaaa-0000-0000-0000-000000000001',
  jobKept: true,
  durationMs: 60_000,
  costUsd: 0.2,
  model: 'claude-opus-5-5',
  promptVersion: 'p-plan',
  checks: [{ name: 'the stage succeeded', passed: true, detail: 'job aaaaaaaa' }],
  ...over,
});

const chain: ReferenceCaseView = {
  id: 'chain',
  title: 'A story through every stage',
  status: 'failed',
  reason: 'implement: the comment has a Summary: no Summary heading',
  workItem: { id: 41, type: 'User Story' },
  pullRequestId: 139,
  pullRequestUrl: 'https://dev.azure.com/example/Contoso%20Labs/_git/Sigil%20Reference/pullrequest/139',
  durationMs: 186_000,
  costUsd: 0.58,
  stages: [
    stageOf(),
    stageOf({
      stage: 'implement',
      status: 'failed',
      jobId: 'bbbbbbbb-0000-0000-0000-000000000002',
      jobKept: false,
      checks: [
        { name: 'the stage succeeded', passed: true, detail: 'job bbbbbbbb' },
        { name: 'the comment has a Summary', passed: false, detail: 'no Summary heading' },
      ],
    }),
    stageOf({ stage: 'review', status: 'not run', jobId: null, jobKept: false, checks: [] }),
  ],
  jobs: [jobView({ id: 'aaaaaaaa-0000-0000-0000-000000000001', workItemId: 41, stage: 'plan', status: 'succeeded', referenceRunId: 'gyu8j' })],
};

const triage: ReferenceCaseView = { id: 'triage', title: 'A bug', status: 'not covered', reason: 'the project has no Bug type', workItem: null, pullRequestId: null, pullRequestUrl: null, durationMs: 0, costUsd: 0, stages: [], jobs: [] };

const detail = (over: Partial<ReferenceRunDetailView> = {}): ReferenceRunDetailView => ({
  run: run({ id: 'gyu8j', passed: false, validated: false, totals: { cases: { passed: 0, failed: 1, 'not attempted': 0, 'not covered': 1 }, checks: { passed: 2, failed: 1 }, costUsd: 0.58 } }),
  report: {
    organizationUrl: 'https://dev.azure.com/example',
    fixtureVersion: '1',
    factory: { version: '0.2.0', commit: 'f7a7d63aaaabbbb' },
    agentSdk: '0.3.330',
    claudeCode: { bundled: '2.1.330', reported: ['2.1.330'] },
    cases: [chain, triage],
    notCovered: [{ stage: 'fix', reason: 'it needs a build that fails' }],
    sinceLastRun: { runId: 'gyt00', finishedAt: NOW - 48 * HOUR, changes: ['Case chain: passed then, failed now'] },
    cleanup: { kept: false, removed: ['pull request 139 in Sigil Reference (abandoned)'], leftBehind: [{ what: 'the branch factory/wi-41 in Sigil Reference', reason: 'HTTP 403' }] },
  },
  reportMatches: true,
  jobs: chain.jobs,
  ...over,
});

const ROUTE = 'GET /api/validation/runs/gyu8j';
const openRun = async (view: ReferenceRunDetailView, role: UserRole = 'viewer') => {
  const api = fakeApi({ [ROUTE]: view });
  renderAs(role, <ValidationRun id="gyu8j" />);
  await screen.findByRole('heading', { level: 1, name: 'Run gyu8j' });
  return api;
};
const caseCard = (id: string) => within(screen.getByRole('region', { name: `Case ${id}` }));

describe("a run's page", () => {
  it('says it is loading until the run arrives', async () => {
    const pending = deferred<ReferenceRunDetailView>();
    const api = fakeApi({ [ROUTE]: () => pending.promise });
    renderAs('viewer', <ValidationRun id="gyu8j" />);

    expect(screen.getByText('Loading.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Validation' }).getAttribute('href')).toBe('#/validation');

    pending.resolve(detail());
    expect(await screen.findByRole('heading', { level: 1, name: 'Run gyu8j' })).toBeTruthy();
    expect(screen.queryByText('Loading.')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('says why the run could not be read', async () => {
    fakeApi({ [ROUTE]: refuse(404, 'There is no run of the reference suite with that ID.') });
    renderAs('viewer', <ValidationRun id="gyu8j" />);

    expect((await screen.findByRole('alert')).textContent).toBe('There is no run of the reference suite with that ID.');
    expect(screen.queryByRole('link', { name: 'Download the report' })).toBeNull();
  });

  it('shows the result, who ran it, the versions and the whole SHA-256, and offers the report to download', async () => {
    await openRun(detail());

    expect(screen.getByRole('group', { name: 'Result' }).textContent).toBe('Failed');
    expect(screen.getByText(`Finished ${when(NOW - 3 * HOUR)} by olga, in Contoso Labs / Sigil Reference. Took 4m 24s, $0.58.`)).toBeTruthy();
    const report = within(screen.getByRole('region', { name: 'Report' }));
    expect(report.getByText(SHA)).toBeTruthy();
    expect(within(report.getByRole('list', { name: 'Versions' })).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Factory version 0.2.0, commit f7a7d63aaaabbbb',
      'Agent SDK 0.3.330',
      'Claude Code 2.1.330',
      'Plan: claude-opus-5-5, prompt p-plan',
    ]);
    expect(report.getByText('1 failed, 1 not covered; 1 of 3 checks failed.')).toBeTruthy();
    expect(await aboutText('Report SHA-256')).toContain('The download is that file again');
    const download = screen.getByRole('link', { name: 'Download the report' });
    expect(download.getAttribute('href')).toBe('/api/validation/runs/gyu8j/report');
    expect(download.getAttribute('download')).toBe('reference-suite-gyu8j.json');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says plainly when the report served does not have the SHA-256 the run recorded', async () => {
    await openRun(detail({ reportMatches: false }));

    expect(screen.getByRole('alert').textContent).toContain('does not have the SHA-256 the run recorded, so it is not the report the run wrote, byte for byte');
  });

  it('shows each case with its result, why it failed, its work item, its pull request and its jobs', async () => {
    await openRun(detail());

    const card = caseCard('chain');
    expect(card.getByRole('heading', { name: 'chain: A story through every stage' })).toBeTruthy();
    expect(card.getByRole('group', { name: 'Result of case chain' }).textContent).toBe('Failed');
    expect(card.getByText('implement: the comment has a Summary: no Summary heading')).toBeTruthy();
    expect(card.getByRole('link', { name: 'User Story #41' }).getAttribute('href')).toBe('#/work-items/Contoso%20Labs/41');
    expect(card.getByRole('link', { name: 'Pull request 139' }).getAttribute('href')).toBe(chain.pullRequestUrl);
    const jobs = within(card.getByRole('list', { name: 'Jobs of case chain' }));
    expect(jobs.getByRole('link', { name: 'job-aaaaaaaa' }).getAttribute('href')).toBe('#/jobs/aaaaaaaa-0000-0000-0000-000000000001');

    const other = caseCard('triage');
    expect(other.getByRole('group', { name: 'Result of case triage' }).textContent).toBe('Not covered');
    expect(other.getByText('the project has no Bug type')).toBeTruthy();
    expect(other.queryByRole('table')).toBeNull();
    expect(other.queryAllByRole('link')).toEqual([]);
  });

  it("shows each stage's checks, the reason of each that failed, and its job, or that the job was removed", async () => {
    await openRun(detail());

    const stages = within(caseCard('chain').getByRole('table', { name: 'Stages of case chain' }));
    const stageRows = stages.getAllByRole('row').slice(1);
    expect(stageRows.map((row) => cells(row).slice(0, 3).map((cell) => cell.textContent))).toEqual([
      ['Plan', 'Passed', 'job-aaaaaaaa'],
      ['Implement', 'Failed', 'job-bbbbbbbb (removed)'],
      ['Review', 'Not run', 'None'],
    ]);
    expect(stages.getByRole('link', { name: 'job-aaaaaaaa' }).getAttribute('href')).toBe('#/jobs/aaaaaaaa-0000-0000-0000-000000000001');
    expect(stages.queryByRole('link', { name: /job-bbbbbbbb/ })).toBeNull();
    expect(within(stages.getByRole('list', { name: 'Checks of Implement in case chain' })).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Passed: the stage succeeded',
      'Failed: the comment has a Summary: no Summary heading',
    ]);
  });

  it('shows what no case covered, what changed since the last run, and what was left behind', async () => {
    await openRun(detail());

    expect(within(screen.getByRole('region', { name: 'Not covered' })).getByText('Fix build: it needs a build that fails.')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Since run gyt00' })).getByText('Case chain: passed then, failed now')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Left behind' })).getByText('the branch factory/wi-41 in Sigil Reference (HTTP 403)')).toBeTruthy();
  });

  it('marks the run that holds the validated versions, and leaves out what it has none of', async () => {
    const passed = detail({ run: run({ id: 'gyu8j' }) });
    await openRun({ ...passed, report: { ...passed.report!, cases: [{ ...chain, status: 'passed', reason: null, pullRequestUrl: null, workItem: null, jobs: [] }], notCovered: [], sinceLastRun: null, cleanup: { kept: false, removed: [], leftBehind: [] } } });

    expect(screen.getByRole('group', { name: 'Result' }).textContent).toBe('PassedValidated');
    expect(caseCard('chain').getByRole('group', { name: 'Result of case chain' }).textContent).toBe('Passed');
    expect(caseCard('chain').getByText('Pull request 139')).toBeTruthy();
    expect(caseCard('chain').queryByRole('link', { name: 'Pull request 139' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Not covered' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Left behind' })).toBeNull();
  });

  it('says when the stored report cannot be read, and still offers it to download', async () => {
    await openRun(detail({ report: null, run: run({ id: 'gyu8j', totals: null }) }));

    expect(screen.getByText('The stored report is not one this version of the factory can read, so its cases cannot be shown. It can still be downloaded.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Download the report' })).toBeTruthy();
    expect(screen.queryByText(/checks failed/)).toBeNull();
  });

  it.each(['viewer', 'operator'] as const)('shows a %s everything, and nothing to change but the download', async (role) => {
    await openRun(detail(), role);

    expect(caseCard('chain').getByRole('table', { name: 'Stages of case chain' })).toBeTruthy();
    const buttons = screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'));
    expect(buttons.every((name) => name?.startsWith('Copy the SHA-256') || name?.startsWith('About:'))).toBe(true);
  });
});
