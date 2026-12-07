// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FeatureRunView, UserRole } from '@sigil-factory/shared';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { deferred, fakeApi, featureRunStoryView, featureRunView, jobView, refuse, renderAs } from '../testing.js';
import { FeatureRun, progressText } from './FeatureRun.js';

const PATH = 'GET /api/feature-runs/Contoso%20Web/70';
const show = (role: UserRole = 'viewer') => renderAs(role, <FeatureRun project="Contoso Web" featureId={70} />);
const region = (name: string) => screen.getByRole('region', { name });

/** A run that has merged one story, is building the next, stopped at none, and parked a third with one that depends on it. */
const building: FeatureRunView = featureRunView({
  totals: { jobs: 7, costUsd: 3.456 },
  featureJobs: [jobView({ id: 'f0000000-0000', workItemId: 70, stage: 'plan', status: 'succeeded' })],
  stories: [
    featureRunStoryView({ id: 72, title: 'Export as CSV', state: 'Resolved', progress: 'merged', pullRequestId: 172, pullRequestUrl: 'https://dev.azure.com/acme/pr/172', jobs: [jobView({ id: 'a7200000-0001', workItemId: 72, stage: 'implement', status: 'succeeded' })] }),
    featureRunStoryView({ id: 71, title: 'Choose the columns', state: 'Active', progress: 'building', step: 'review', pullRequestId: 171, pullRequestUrl: null, jobs: [jobView({ id: 'a7100000-0001', workItemId: 71, stage: 'review', status: 'running' })] }),
    featureRunStoryView({ id: 73, title: 'Export as Excel', state: 'Active', progress: 'parked', step: 'implement', stuck: 'its implement step failed' }),
    featureRunStoryView({ id: 74, title: 'Excel styles', progress: 'parked', dependsOn: 73 }),
    featureRunStoryView({ id: 75, title: 'Old idea', state: 'Removed', progress: 'left-out', url: null }),
  ],
});

describe('FeatureRun', () => {
  it('says it is loading until the run is read, then shows it', async () => {
    const pending = deferred<FeatureRunView>();
    fakeApi({ [PATH]: () => pending.promise });
    show();

    expect(screen.getByText('Loading the Feature run.')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    pending.resolve(building);
    expect(await screen.findByRole('heading', { name: 'Feature run: Export' })).toBeTruthy();
    expect(screen.queryByText('Loading the Feature run.')).toBeNull();
  });

  it('shows the reason when the server refuses the run, as for a Feature with none', async () => {
    fakeApi({ [PATH]: refuse(404, 'The factory has no run of this Feature.') });
    show();

    expect((await screen.findByRole('alert')).textContent).toBe('The factory has no run of this Feature.');
    expect(screen.queryByRole('region', { name: 'Running total' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Jobs' }).getAttribute('href')).toBe('#/');
  });

  it('shows a run that has built nothing yet: no branch, no Plan, no stories, nothing spent', async () => {
    fakeApi({ [PATH]: featureRunView({ phase: 'refine', state: 'waiting', branch: null, branchUrl: null, plan: null }) });
    show();

    const stands = within(await screen.findByRole('group', { name: 'Where the run stands' }));
    expect(stands.getByText('Waiting for a person')).toBeTruthy();
    expect(stands.getByText('Phase: Refine')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Jobs run' })).getByText('0')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Estimated cost so far' })).getByText('$0.00')).toBeTruthy();
    expect(within(region('Feature branch')).getByText('None yet: the Feature branch is made when implement starts.')).toBeTruthy();
    expect(within(region('Feature branch')).getByText('No Plan is approved yet.')).toBeTruthy();
    expect(within(region('Feature branch')).getByText(/No pull request into the default branch yet/)).toBeTruthy();
    expect(within(region('Stories in build order')).getByText('The run has no stories yet.')).toBeTruthy();
    expect(within(region('Stories in build order')).queryByRole('table')).toBeNull();
    expect(within(region('Parked stories')).getByText('No story is parked.')).toBeTruthy();
    expect(within(region('Bugs the run fixes')).getByText(/None: a bug under the Feature is fixed in the run/)).toBeTruthy();
    expect(within(region('Undecided bugs')).getByText('No bug under the Feature is waiting for a decision.')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    expect(within(region("The Feature's own jobs")).getByText(/None: the Feature's refine and plan/)).toBeTruthy();
  });

  it('shows the phase and state, the running total, the Feature branch and the Plan', async () => {
    fakeApi({ [PATH]: building });
    show();

    const stands = within(await screen.findByRole('group', { name: 'Where the run stands' }));
    expect(stands.getByText('Running')).toBeTruthy();
    expect(stands.getByText('Phase: Implement')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Feature #70' }).getAttribute('href')).toBe(building.featureUrl);
    expect(within(screen.getByRole('group', { name: 'Jobs run' })).getByText('7')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Estimated cost so far' })).getByText('$3.46')).toBeTruthy();
    expect(within(region('Feature branch')).getByRole('link', { name: 'feature/70-export' }).getAttribute('href')).toBe(building.branchUrl);
    expect(within(region('Feature branch')).getByRole('link', { name: 'Plan #90' }).getAttribute('href')).toBe(building.plan!.url);
  });

  it('shows the pull request into the default branch once the run has opened it', async () => {
    fakeApi({ [PATH]: featureRunView({ phase: 'review', state: 'waiting', pullRequest: { id: 300, url: 'https://dev.azure.com/acme/pr/300' } }) });
    show();

    const branch = within(await screen.findByRole('region', { name: 'Feature branch' }));
    expect(branch.getByRole('link', { name: 'Pull request 300' }).getAttribute('href')).toBe('https://dev.azure.com/acme/pr/300');
    expect(within(screen.getByRole('group', { name: 'Where the run stands' })).getByText('Phase: Review')).toBeTruthy();
    expect(branch.queryByText(/factory:auto has started/)).toBeNull();
  });

  it('says when factory:auto took the Plan as written and how many rounds it started on the pull request (story 680)', async () => {
    fakeApi({
      [PATH]: featureRunView({
        phase: 'fix',
        state: 'running',
        plan: { id: 90, type: 'Plan', approvedBy: '', withoutApproval: true, url: null },
        pullRequest: { id: 300, url: 'https://dev.azure.com/acme/pr/300' },
        autoRounds: 2,
      }),
    });
    show();

    const branch = within(await screen.findByRole('region', { name: 'Feature branch' }));
    expect(branch.getByText(/as written: factory:auto took it with plan approval off, approved by nobody\./)).toBeTruthy();
    expect(branch.queryByText(/approved by \./)).toBeNull();
    expect(branch.getByText(/factory:auto has started 2 fix and address rounds on it\./)).toBeTruthy();
  });

  it('lists the stories in build order, with their State, where each stands, its pull request and its jobs', async () => {
    fakeApi({ [PATH]: building });
    show();

    const table = within(await screen.findByRole('table'));
    expect(table.getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Story', 'State', 'In the run', 'Pull request', 'Jobs']);
    const rows = table.getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell')[0]!.textContent)).toEqual(['#72 Export as CSV', '#71 Choose the columns', '#73 Export as Excel', '#74 Excel styles', '#75 Old idea']);
    expect(rows.map((row) => within(row).getAllByRole('cell')[2]!.textContent)).toEqual([
      'Merged into the Feature branch',
      'Building: review',
      'Parkedits implement step failed',
      'Parked: depends on #73',
      'Left out',
    ]);
    const merged = within(rows[0]!);
    expect(merged.getByRole('link', { name: 'Pull request 172' }).getAttribute('href')).toBe('https://dev.azure.com/acme/pr/172');
    expect(merged.getByRole('link', { name: 'job-a7200000: Implement, Succeeded' }).getAttribute('href')).toBe('#/jobs/a7200000-0001');
    expect(within(rows[1]!).getByText('Pull request 171')).toBeTruthy();
    expect(within(rows[1]!).queryByRole('link', { name: 'Pull request 171' })).toBeNull();
    expect(within(rows[2]!).getAllByRole('cell')[3]!.textContent).toBe('None yet');
    expect(within(rows[4]!).queryByRole('link', { name: /Old idea/ })).toBeNull();
  });

  it('lists the parked stories with why, and the Feature’s own jobs', async () => {
    fakeApi({ [PATH]: building });
    show();

    const parked = within(await screen.findByRole('region', { name: 'Parked stories' }));
    expect(parked.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['#73 Export as Excel: its implement step failed', '#74 Excel styles: depends on #73, which is stuck']);
    expect(within(region("The Feature's own jobs")).getByRole('link', { name: 'job-f0000000: Plan, Succeeded' })).toBeTruthy();
  });

  it("says a job of the run that waits for its pull request's pipeline run is waiting, not running", async () => {
    const waiting = { for: 'pipeline' as const, since: 1_780_000_300_000, until: 1_780_002_760_000, run: '20261206.3' };
    fakeApi({
      [PATH]: featureRunView({
        featureJobs: [jobView({ id: 'f0000000-0001', workItemId: 70, stage: 'review', status: 'running', waiting }), jobView({ id: 'f0000000-0002', workItemId: 70, stage: 'release-notes', status: 'running' })],
      }),
    });
    show();

    const own = within(await screen.findByRole('region', { name: "The Feature's own jobs" }));
    expect(own.getByRole('link', { name: 'job-f0000000: Review, Waiting for the pipeline run' })).toBeTruthy();
    expect(own.getByText('Waiting for the pipeline run')).toBeTruthy();
    expect(own.getByRole('link', { name: 'job-f0000000: Release notes, Running' })).toBeTruthy();
  });

  it('lists the bugs the run fixes, parks one that is stuck, and lists the bugs nobody has decided on with whether each was triaged', async () => {
    fakeApi({
      [PATH]: featureRunView({
        bugs: [
          featureRunStoryView({ id: 82, title: 'Crash on empty', type: 'Bug', state: 'Active', progress: 'building', step: 'fix', pullRequestId: 182, pullRequestUrl: null, jobs: [jobView({ id: 'b8200000-0001', workItemId: 82, stage: 'implement', status: 'running' })] }),
          featureRunStoryView({ id: 83, title: 'Wrong totals', type: 'Bug', state: 'Active', progress: 'parked', step: 'review', stuck: 'its review step failed' }),
        ],
        undecidedBugs: [
          { id: 80, title: 'Slow export', state: 'New', url: 'https://dev.azure.com/acme/Contoso%20Web/_workitems/edit/80', triaged: true },
          { id: 81, title: 'Typo', state: 'New', url: null, triaged: false },
        ],
      }),
    });
    show();

    const bugs = within(await screen.findByRole('region', { name: 'Bugs the run fixes' }));
    expect(bugs.getAllByRole('columnheader')[0]!.textContent).toBe('Bug');
    const rows = bugs.getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell')[2]!.textContent)).toEqual(['Building: fix', 'Parkedits review step failed']);
    expect(within(rows[0]!).getByRole('link', { name: 'job-b8200000: Implement, Running' })).toBeTruthy();
    expect(within(region('Parked stories')).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['#83 Wrong totals: its review step failed']);
    const undecided = within(region('Undecided bugs'));
    expect(undecided.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['#80 Slow export, New: triaged', '#81 Typo, New: not triaged yet']);
    expect(undecided.getByRole('link', { name: '#80 Slow export' }).getAttribute('href')).toBe('https://dev.azure.com/acme/Contoso%20Web/_workitems/edit/80');
    expect(undecided.queryByRole('link', { name: '#81 Typo' })).toBeNull();
  });

  it('says why no further story starts: the Plan taken back, or the factory paused', async () => {
    fakeApi({ [PATH]: featureRunView({ planWithdrawn: true, held: true }) });
    show();

    const stories = within(await screen.findByRole('region', { name: 'Stories in build order' }));
    expect(stories.getAllByRole('status').map((note) => note.textContent)).toEqual([
      'The run starts no further story: its Plan was taken back from Approved. Approve it again to carry on.',
      "The factory's queue is paused or draining, so the next story starts once it is not.",
    ]);
  });

  it('shows a viewer and an operator the same page, with nothing that changes the run', async () => {
    for (const role of ['viewer', 'operator'] as const) {
      fakeApi({ [PATH]: building });
      const { unmount } = show(role);
      expect(await screen.findByRole('heading', { name: 'Feature run: Export' })).toBeTruthy();
      expect(screen.queryByRole('button')).toBeNull();
      unmount();
    }
  });
});

describe('progressText', () => {
  it('names where a story stands, and the step it stopped at', () => {
    expect(progressText({ progress: 'not-started', step: null, dependsOn: null })).toBe('Not started');
    expect(progressText({ progress: 'stopped', step: 'check', dependsOn: null })).toBe('Stopped at the check of its plan');
    expect(progressText({ progress: 'stopped', step: null, dependsOn: null })).toBe('Stopped at its build');
    expect(progressText({ progress: 'building', step: 'merge', dependsOn: null })).toBe('Building: the merge into the Feature branch');
  });
});
