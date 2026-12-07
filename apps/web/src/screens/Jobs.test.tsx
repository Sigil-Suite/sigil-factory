// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { JobList, JobView, Overview, ProjectSettingsView, SettingsView, SetupStatus, UserRole } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { when } from '../format.js';
import { deferred, fakeApi, jobView, projectSettingsView, refuse, renderAs, repoSettingsView, settingsView, setupUser, type Answer, type ApiCall, type FakeApi } from '../testing.js';
import { useHashRoute } from '../ui.js';
import { Jobs } from './Jobs.js';

// Nothing on the screen sends a change, so the tests look as a viewer, in UTC unless a test says otherwise.
const render = (ui: ReactElement) => renderAs('viewer', ui);

const job = (changes: Partial<JobView> = {}): JobView =>
  jobView({
    id: 'abcdef1234567890',
    project: 'Alpha',
    workItemId: 42,
    workItemTitle: 'Add login',
    repo: 'api',
    stage: 'implement',
    status: 'succeeded',
    triggeredBy: 'ana',
    triggerTag: 'factory:implement',
    model: 'claude-test',
    promptVersion: 'v3',
    repoCommit: '0123456789abcdef',
    sessionId: 'sess-1234-xyz',
    branch: 'factory/42',
    pullRequestId: 7,
    costUsd: 1.5,
    inputTokens: 1000,
    outputTokens: 200,
    numTurns: 12,
    durationMs: 372_000,
    createdAt: 1_780_000_000_000,
    startedAt: 1_780_000_060_000,
    finishedAt: 1_780_000_432_000,
    ...changes,
  });

const overview: Overview = { running: 2, waiting: 0, queued: 5, succeededToday: 7, failedToday: 1, spendTodayUsd: 12.34, referenceSuiteSpendTodayUsd: 0, concurrency: 4, paused: false, drain: null, factory: { running: true, reason: null }, lastPollAt: 1_780_000_000_000, timeZone: 'UTC', timeZoneSet: false };

const project = (name: string, repos: string[]): ProjectSettingsView => projectSettingsView(name, repos.map((repo) => repoSettingsView(repo)));

const settings: SettingsView = settingsView({ projects: [project('Alpha', ['web', 'api']), project('Beta', ['web', 'docs'])], factory: { allowedUsers: ['ana'] }, defaultModel: 'claude-test' });

const ready: SetupStatus = { organization: true, azureDevOpsToken: true, claudeCredential: true, allowedUser: true, repoEnabled: true, complete: true, factory: { running: true, reason: null } };

const none: JobList = { jobs: [], total: 0 };

/** The four things the screen loads, with the ones a test cares about replaced. */
const routes = (changes: Record<string, Answer> = {}): Record<string, Answer> => ({
  'GET /api/overview': overview,
  'GET /api/jobs': none,
  'GET /api/settings': settings,
  'GET /api/setup/status': ready,
  ...changes,
});

/** The query the screen last asked the job list for. */
const asked = (api: FakeApi) => api.sent('GET /api/jobs').at(-1)?.path;
const askedFor = (api: FakeApi, path: string) => waitFor(() => expect(asked(api)).toBe(path));

/** A list of 60 jobs served a page at a time, as the server pages it. */
const sixty = (call: ApiCall): JobList => {
  const offset = Number(new URLSearchParams(call.path.split('?')[1]).get('offset'));
  const all = Array.from({ length: 60 }, (_, index) => job({ id: `${String(index + 1).padStart(8, '0')}-rest`, workItemId: 100 + index }));
  return { jobs: all.slice(offset, offset + 25), total: 60 };
};

describe('Jobs', () => {
  it('shows dashes for the counts and no rows while it is loading', async () => {
    const jobs = deferred<JobList>();
    const counts = deferred<Overview>();
    const api = fakeApi(routes({ 'GET /api/jobs': () => jobs.promise, 'GET /api/overview': () => counts.promise }));
    render(<Jobs />);

    expect(screen.getByRole('heading', { name: 'Jobs' })).toBeTruthy();
    const today = screen.getByRole('region', { name: 'Today' });
    expect(today.textContent).toContain('Running–');
    expect(today.textContent).toContain('Queued–');
    expect(today.textContent).toContain('Estimated spend today–');
    expect(screen.getAllByRole('row')).toHaveLength(1);
    expect(screen.queryByText('No jobs yet. Tag a work item with factory:plan to start one.')).toBeNull();
    // Whether there are jobs is not known yet, so the line under the list does not say there are none.
    expect(screen.getByText('Loading.')).toBeTruthy();
    expect(screen.queryByText('No jobs to show')).toBeNull();
    expect(screen.getByRole('button', { name: 'Previous' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Next' })).toHaveProperty('disabled', true);

    jobs.resolve({ jobs: [job()], total: 1 });
    counts.resolve(overview);
    expect(await screen.findByRole('link', { name: 'job-abcdef12' })).toBeTruthy();
    expect(screen.queryByText('Loading.')).toBeNull();
    expect(screen.getByText('Showing 1 to 1 of 1 job')).toBeTruthy();
    await waitFor(() => expect(today.textContent).toContain('Running2of 4 worker slots'));
    expect(api.unanswered).toEqual([]);
  });

  it('asks for the first 25 jobs with no filters', async () => {
    const api = fakeApi(routes());
    render(<Jobs />);

    await screen.findByText('No jobs to show');
    await askedFor(api, '/api/jobs?limit=25&offset=0');
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
    expect(api.unanswered).toEqual([]);
  });

  it('says how to start a job when there are none at all', async () => {
    fakeApi(routes());
    render(<Jobs />);

    expect(await screen.findByText('No jobs yet. Tag a work item with factory:plan to start one.')).toBeTruthy();
    expect(screen.getByText('No jobs to show')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Previous' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Next' })).toHaveProperty('disabled', true);
  });

  it('shows the reason when the server refuses the job list', async () => {
    fakeApi(routes({ 'GET /api/jobs': refuse(500, 'The job list could not be read.') }));
    render(<Jobs />);

    expect((await screen.findByRole('alert')).textContent).toBe('The job list could not be read.');
    expect(screen.queryByText('No jobs yet. Tag a work item with factory:plan to start one.')).toBeNull();
    // The list was refused, which is neither "none" nor "on its way".
    expect(screen.queryByText('No jobs to show')).toBeNull();
    expect(screen.queryByText('Loading.')).toBeNull();
  });

  it('shows the reason when the server refuses the counts, ahead of any other refusal', async () => {
    fakeApi(routes({ 'GET /api/overview': refuse(500, 'The counts could not be read.'), 'GET /api/jobs': refuse(500, 'The job list could not be read.') }));
    render(<Jobs />);

    expect((await screen.findByRole('alert')).textContent).toBe('The counts could not be read.');
    expect(screen.getByRole('region', { name: 'Today' }).textContent).toContain('Running–');
  });

  it('shows today’s counts', async () => {
    fakeApi(routes());
    render(<Jobs />);

    const today = screen.getByRole('region', { name: 'Today' });
    await waitFor(() => expect(today.textContent).toContain('Running2of 4 worker slots'));
    expect(today.textContent).toContain('Queued5next starts when a slot frees');
    expect(today.textContent).toContain('Succeeded today7their work items await review');
    expect(today.textContent).toContain('Failed today1retry from the job, or re-add the tag');
    expect(today.textContent).toContain('Estimated spend today$12.34at API rates');
    // Each figure is a group named for what it counts.
    expect(within(today).getAllByRole('group').map((tile) => tile.getAttribute('aria-label'))).toEqual(['Running', 'Queued', 'Succeeded today', 'Failed today', 'Estimated spend today']);
    expect(within(today).getByRole('group', { name: 'Queued' }).textContent).toBe('Queued5next starts when a slot frees');
  });

  it('counts one worker slot as one worker slot', async () => {
    fakeApi(routes({ 'GET /api/overview': { ...overview, running: 1, concurrency: 1 } satisfies Overview }));
    render(<Jobs />);

    const today = screen.getByRole('region', { name: 'Today' });
    await waitFor(() => expect(within(today).getByRole('group', { name: 'Running' }).textContent).toBe('Running1of 1 worker slot'));
  });

  it('says the queue is paused when it is', async () => {
    fakeApi(routes({ 'GET /api/overview': { ...overview, paused: true } }));
    render(<Jobs />);

    expect(await screen.findByText('the queue is paused')).toBeTruthy();
    expect(screen.queryByText('next starts when a slot frees')).toBeNull();
  });

  it('marks a review the factory started by itself as automatic', async () => {
    fakeApi(routes({ 'GET /api/jobs': { jobs: [job({ stage: 'review', triggeredBy: 'factory', triggerTag: 'factory:review', automatic: true }), job({ id: 'fedcba9876543210', stage: 'review' })], total: 2 } }));
    render(<Jobs />);

    const stageOf = (row: HTMLElement) => within(row).getAllByRole('cell')[5]!.textContent;
    expect(stageOf(await screen.findByRole('row', { name: /job-abcdef12/ }))).toBe('Review (automatic)');
    expect(stageOf(screen.getByRole('row', { name: /job-fedcba98/ }))).toBe('Review');
  });

  it('lists each job with links to the job, to its work item and to the Feature run it is part of', async () => {
    const started = job();
    const waiting = job({ id: 'fedcba9876543210', project: 'Beta Team', workItemId: 43, workItemTitle: null, workItemType: null, repo: 'docs', stage: 'fix', status: 'queued', numTurns: 0, costUsd: 0, durationMs: null, startedAt: null, finishedAt: null, featureRun: { id: 'run-1', featureId: 70, featureTitle: 'Export' } });
    const api = fakeApi(routes({ 'GET /api/jobs': { jobs: [started, waiting], total: 2 } }));
    render(<Jobs />);

    const first = await screen.findByRole('row', { name: /job-abcdef12/ });
    expect(within(first).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['job-abcdef12', 'User Story #42 Add login', '', 'Alpha', 'api', 'Implement', 'Succeeded', '12', '$1.50', '6m 12s', when(started.startedAt)]);
    expect(within(first).getByRole('link', { name: 'job-abcdef12' }).getAttribute('href')).toBe('#/jobs/abcdef1234567890');
    expect(within(first).getByRole('link', { name: 'User Story #42 Add login' }).getAttribute('href')).toBe('#/work-items/Alpha/42');
    expect(within(first).queryByRole('link', { name: /Feature run/ })).toBeNull();

    const second = screen.getByRole('row', { name: /job-fedcba98/ });
    expect(within(second).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['job-fedcba98', 'Work item #43 ', 'Feature #70', 'Beta Team', 'docs', 'Fix build', 'Queued', '0', '$0.00', '–', 'Waiting']);
    expect(within(second).getByRole('link', { name: 'Work item #43' }).getAttribute('href')).toBe('#/work-items/Beta%20Team/43');
    expect(within(second).getByRole('link', { name: 'Feature run of Feature #70 Export' }).getAttribute('href')).toBe('#/feature-runs/Beta%20Team/70');

    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Job', 'Work item', 'Feature run', 'Project', 'Repo', 'Stage', 'Status', 'Turns', 'Est. cost', 'Duration', 'Started']);
    expect(screen.getByText('Showing 1 to 2 of 2 jobs')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next' })).toHaveProperty('disabled', true);
    expect(api.unanswered).toEqual([]);
  });

  describe("the reference suite's jobs", () => {
    it("labels a job of the reference suite, linking to its run, and no other", async () => {
      fakeApi(routes({ 'GET /api/jobs': { jobs: [job({ referenceRunId: 'gywjx' }), job({ id: 'fedcba9876543210' })], total: 2 } }));
      render(<Jobs />);

      const suite = await screen.findByRole('row', { name: /job-abcdef12/ });
      expect(within(suite).getByRole('link', { name: 'Reference suite, run gywjx' }).getAttribute('href')).toBe('#/validation/gywjx');
      expect(within(suite).getAllByRole('cell')[1]!.textContent).toBe('User Story #42 Add login Reference suite');
      expect(within(screen.getByRole('row', { name: /job-fedcba98/ })).queryByRole('link', { name: /Reference suite/ })).toBeNull();
    });

    it('leaves them out unless the filter, kept in the address, asks for them', async () => {
      const api = fakeApi(routes());
      const user = setupUser();
      render(<Jobs />);

      const filter = screen.getByRole('switch', { name: 'Show reference suite jobs' });
      expect(filter).toHaveProperty('checked', false);
      await askedFor(api, '/api/jobs?limit=25&offset=0');

      await user.click(filter);
      expect(window.location.hash).toBe('#/jobs?suite=shown');
    });

    it('asks for them at the address that asks for them, keeping the other filters and going back to the first page', async () => {
      const api = fakeApi(routes({ 'GET /api/jobs': sixty }));
      const user = setupUser();
      // The screen as the app shows it: given the address, which the filter changes.
      const Routed = () => <Jobs route={useHashRoute()} />;
      render(<Routed />);
      await user.click(screen.getByRole('button', { name: 'Failed' }));
      await user.click(await screen.findByRole('button', { name: 'Next' }));
      await askedFor(api, '/api/jobs?limit=25&offset=25&status=failed');

      await user.click(screen.getByRole('switch', { name: 'Show reference suite jobs' }));
      await waitFor(() => expect(screen.getByRole('switch', { name: 'Show reference suite jobs' })).toHaveProperty('checked', true));
      await askedFor(api, '/api/jobs?limit=25&offset=0&status=failed&suite=shown');

      await user.click(screen.getByRole('switch', { name: 'Show reference suite jobs' }));
      await askedFor(api, '/api/jobs?limit=25&offset=0&status=failed');
      expect(window.location.hash).toBe('#/jobs');
    });

    it('starts with the filter on at the address that asks for it', async () => {
      const api = fakeApi(routes());
      render(<Jobs route="/jobs?suite=shown" />);

      expect(screen.getByRole('switch', { name: 'Show reference suite jobs' })).toHaveProperty('checked', true);
      await askedFor(api, '/api/jobs?limit=25&offset=0&suite=shown');
    });

    it("says only that no jobs match while the filter shows the suite's", async () => {
      fakeApi(routes());
      render(<Jobs route="/jobs?suite=shown" />);

      expect(await screen.findByText('No jobs match these filters.')).toBeTruthy();
    });

    it("shows the suite's spend today apart from real work's", async () => {
      fakeApi(routes({ 'GET /api/overview': { ...overview, referenceSuiteSpendTodayUsd: 3.2 } satisfies Overview }));
      render(<Jobs />);

      const spend = within(screen.getByRole('region', { name: 'Today' })).getByRole('group', { name: 'Estimated spend today' });
      await waitFor(() => expect(spend.textContent).toBe('Estimated spend today$12.34at API ratesReference suite: $3.20'));
    });
  });

  it('says a job put back after a usage limit is waiting to retry', async () => {
    fakeApi(routes({ 'GET /api/jobs': { jobs: [job({ status: 'queued', notBefore: 1_780_000_900_000, attempts: 1, startedAt: null, durationMs: null })], total: 1 } }));
    render(<Jobs />);

    const row = await screen.findByRole('row', { name: /job-abcdef12/ });
    expect(within(row).getByText('Waiting to retry')).toBeTruthy();
    expect(within(row).queryByText('Queued')).toBeNull();
  });

  it('says a review the server has waiting for its pipeline run is waiting, not running, and no other job', async () => {
    const waiting = { for: 'pipeline' as const, since: 1_780_000_300_000, until: 1_780_002_760_000, run: '20261206.3' };
    fakeApi(
      routes({
        'GET /api/jobs': {
          jobs: [
            job({ id: '11111111-wait', stage: 'review', status: 'running', durationMs: null, finishedAt: null, waiting }),
            job({ id: '22222222-runs', stage: 'review', status: 'running', durationMs: null, finishedAt: null }),
          ],
          total: 2,
        },
      }),
    );
    render(<Jobs />);

    const waits = await screen.findByRole('row', { name: /job-11111111/ });
    expect(within(waits).getByText('Waiting for the pipeline run')).toBeTruthy();
    expect(within(waits).queryByText('Running')).toBeNull();
    const runs = screen.getByRole('row', { name: /job-22222222/ });
    expect(within(runs).getByText('Running')).toBeTruthy();
    expect(within(runs).queryByText('Waiting for the pipeline run')).toBeNull();
  });

  it('counts the jobs that wait for their pipeline runs under the worker slots, not in them', async () => {
    fakeApi(routes({ 'GET /api/overview': { ...overview, running: 3, waiting: 1, concurrency: 2 } satisfies Overview }));
    const first = render(<Jobs />);

    const running = () => within(screen.getByRole('region', { name: 'Today' })).getByRole('group', { name: 'Running' });
    await waitFor(() => expect(running().textContent).toBe('Running2of 2 worker slots1 more waits for its pipeline run'));
    first.unmount();

    fakeApi(routes({ 'GET /api/overview': { ...overview, running: 3, waiting: 2, concurrency: 2 } satisfies Overview }));
    render(<Jobs />);
    await waitFor(() => expect(running().textContent).toBe('Running1of 2 worker slots2 more wait for their pipeline runs'));
  });

  it('asks for one status when its button is pressed, and for all of them again with All', async () => {
    const api = fakeApi(routes());
    const user = setupUser();
    render(<Jobs />);
    const statuses = screen.getByRole('group', { name: 'Filter by status' });
    expect(within(statuses).getAllByRole('button').map((button) => button.textContent)).toEqual(['All', 'Queued', 'Running', 'Succeeded', 'Failed', 'Cancelled']);

    await user.click(within(statuses).getByRole('button', { name: 'Failed' }));
    await askedFor(api, '/api/jobs?limit=25&offset=0&status=failed');
    expect(within(statuses).getByRole('button', { name: 'Failed' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(statuses).getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('false');
    expect(await screen.findByText('No jobs match these filters.')).toBeTruthy();

    await user.click(within(statuses).getByRole('button', { name: 'All' }));
    await askedFor(api, '/api/jobs?limit=25&offset=0');
    expect(within(statuses).getByRole('button', { name: 'Failed' }).getAttribute('aria-pressed')).toBe('false');
    expect(api.unanswered).toEqual([]);
  });

  it('asks for one stage when it is chosen', async () => {
    const api = fakeApi(routes());
    const user = setupUser();
    render(<Jobs />);
    expect(within(screen.getByLabelText('Stage')).getAllByRole('option').map((option) => option.textContent)).toEqual(['All stages', 'Triage', 'Refine', 'Plan', 'Implement', 'Review', 'Fix build', 'Address review', 'Add tests', 'Release notes']);

    await user.selectOptions(screen.getByLabelText('Stage'), 'Address review');
    await askedFor(api, '/api/jobs?limit=25&offset=0&stage=address');

    await user.selectOptions(screen.getByLabelText('Stage'), 'All stages');
    await askedFor(api, '/api/jobs?limit=25&offset=0');
  });

  it('asks for what was typed in the search box, without the spaces around it', async () => {
    const api = fakeApi(routes());
    const user = setupUser();
    render(<Jobs />);

    await user.type(screen.getByLabelText('Search'), '  add login ');
    await askedFor(api, '/api/jobs?limit=25&offset=0&q=add+login');
    expect(await screen.findByText('No jobs match these filters.')).toBeTruthy();

    await user.clear(screen.getByLabelText('Search'));
    await askedFor(api, '/api/jobs?limit=25&offset=0');
    expect(await screen.findByText('No jobs yet. Tag a work item with factory:plan to start one.')).toBeTruthy();
  });

  it('sends every filter together', async () => {
    const api = fakeApi(routes());
    const user = setupUser();
    render(<Jobs />);
    await screen.findByRole('option', { name: 'Alpha' });

    await user.click(screen.getByRole('button', { name: 'Running' }));
    await user.selectOptions(screen.getByLabelText('Stage'), 'Review');
    await user.selectOptions(screen.getByLabelText('Project'), 'Alpha');
    await user.selectOptions(screen.getByLabelText('Repo'), 'api');
    await user.type(screen.getByLabelText('Search'), '42');

    await askedFor(api, '/api/jobs?limit=25&offset=0&status=running&stage=review&project=Alpha&repo=api&q=42');
    expect(api.unanswered).toEqual([]);
  });

  it('offers every repo until a project is chosen, then only that project’s repos', async () => {
    const api = fakeApi(routes());
    const user = setupUser();
    render(<Jobs />);
    await screen.findByRole('option', { name: 'Alpha' });
    const names = (label: string) => within(screen.getByLabelText(label)).getAllByRole('option').map((option) => option.textContent);

    expect(names('Project')).toEqual(['All projects', 'Alpha', 'Beta']);
    expect(names('Repo')).toEqual(['All repos', 'api', 'docs', 'web']);

    await user.selectOptions(screen.getByLabelText('Project'), 'Beta');
    await askedFor(api, '/api/jobs?limit=25&offset=0&project=Beta');
    expect(names('Repo')).toEqual(['All repos in the project', 'docs', 'web']);
  });

  it('clears the chosen repo when a project that does not contain it is chosen', async () => {
    const api = fakeApi(routes());
    const user = setupUser();
    render(<Jobs />);
    await screen.findByRole('option', { name: 'api' });

    await user.selectOptions(screen.getByLabelText('Repo'), 'api');
    await askedFor(api, '/api/jobs?limit=25&offset=0&repo=api');

    await user.selectOptions(screen.getByLabelText('Project'), 'Beta');
    await askedFor(api, '/api/jobs?limit=25&offset=0&project=Beta');
    expect(screen.getByLabelText('Repo')).toHaveProperty('value', '');
    expect(api.sent('GET /api/jobs').filter((call) => call.path.includes('project=Beta') && call.path.includes('repo='))).toEqual([]);
  });

  it('keeps the chosen repo when the chosen project contains it, and when the project is cleared', async () => {
    const api = fakeApi(routes());
    const user = setupUser();
    render(<Jobs />);
    await screen.findByRole('option', { name: 'web' });

    await user.selectOptions(screen.getByLabelText('Repo'), 'web');
    await user.selectOptions(screen.getByLabelText('Project'), 'Alpha');
    await askedFor(api, '/api/jobs?limit=25&offset=0&project=Alpha&repo=web');
    expect(screen.getByLabelText('Repo')).toHaveProperty('value', 'web');

    await user.selectOptions(screen.getByLabelText('Project'), 'Beta');
    await askedFor(api, '/api/jobs?limit=25&offset=0&project=Beta&repo=web');

    await user.selectOptions(screen.getByLabelText('Project'), 'All projects');
    await askedFor(api, '/api/jobs?limit=25&offset=0&repo=web');
    expect(screen.getByLabelText('Repo')).toHaveProperty('value', 'web');
  });

  it('still lets jobs be filtered when the server refuses the settings, with no projects or repos to choose', async () => {
    const api = fakeApi(routes({ 'GET /api/settings': refuse(500, 'The settings could not be read.') }));
    const user = setupUser();
    render(<Jobs />);

    await screen.findByText('No jobs to show');
    await waitFor(() => expect(api.sent('GET /api/settings')).toHaveLength(1));
    expect(within(screen.getByLabelText('Project')).getAllByRole('option').map((option) => option.textContent)).toEqual(['All projects']);
    expect(within(screen.getByLabelText('Repo')).getAllByRole('option').map((option) => option.textContent)).toEqual(['All repos']);
    expect(screen.queryByRole('alert')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Cancelled' }));
    await askedFor(api, '/api/jobs?limit=25&offset=0&status=cancelled');
  });

  it('pages through the jobs 25 at a time', async () => {
    const api = fakeApi(routes({ 'GET /api/jobs': sixty }));
    const user = setupUser();
    render(<Jobs />);

    expect(await screen.findByText('Showing 1 to 25 of 60 jobs')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Previous' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('link', { name: 'job-00000001' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await askedFor(api, '/api/jobs?limit=25&offset=25');
    expect(await screen.findByRole('link', { name: 'job-00000026' })).toBeTruthy();
    expect(screen.getByText('Showing 26 to 50 of 60 jobs')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Previous' })).toHaveProperty('disabled', false);

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await askedFor(api, '/api/jobs?limit=25&offset=50');
    expect(await screen.findByText('Showing 51 to 60 of 60 jobs')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next' })).toHaveProperty('disabled', true);

    await user.click(screen.getByRole('button', { name: 'Previous' }));
    await askedFor(api, '/api/jobs?limit=25&offset=25');
    expect(await screen.findByText('Showing 26 to 50 of 60 jobs')).toBeTruthy();
    expect(api.unanswered).toEqual([]);
  });

  it('goes back to the first page when a filter changes', async () => {
    const api = fakeApi(routes({ 'GET /api/jobs': sixty }));
    const user = setupUser();
    render(<Jobs />);
    await screen.findByText('Showing 1 to 25 of 60 jobs');

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await askedFor(api, '/api/jobs?limit=25&offset=25');
    await user.click(screen.getByRole('button', { name: 'Succeeded' }));
    await askedFor(api, '/api/jobs?limit=25&offset=0&status=succeeded');

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await askedFor(api, '/api/jobs?limit=25&offset=25&status=succeeded');
    await user.selectOptions(screen.getByLabelText('Stage'), 'Plan');
    await askedFor(api, '/api/jobs?limit=25&offset=0&status=succeeded&stage=plan');

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await askedFor(api, '/api/jobs?limit=25&offset=25&status=succeeded&stage=plan');
    await user.selectOptions(screen.getByLabelText('Project'), 'Alpha');
    await askedFor(api, '/api/jobs?limit=25&offset=0&status=succeeded&stage=plan&project=Alpha');

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.selectOptions(screen.getByLabelText('Repo'), 'api');
    await askedFor(api, '/api/jobs?limit=25&offset=0&status=succeeded&stage=plan&project=Alpha&repo=api');

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.type(screen.getByLabelText('Search'), '7');
    await askedFor(api, '/api/jobs?limit=25&offset=0&status=succeeded&stage=plan&project=Alpha&repo=api&q=7');
  });

  it('shows the getting-started checklist above the jobs until the factory is set up', async () => {
    fakeApi(routes({ 'GET /api/setup/status': { ...ready, repoEnabled: false, complete: false } }));
    render(<Jobs />);

    const checklist = await screen.findByRole('region', { name: 'Getting started' });
    expect(within(checklist).getByRole('link', { name: 'Open Settings' }).getAttribute('href')).toBe('#/settings');
  });

  describe("the factory's time zone", () => {
    /** The screen as `role` with a browser in `browser`, once the cards have their counts. */
    const shown = async (counts: Partial<Overview>, role: UserRole, browser: string) => {
      fakeApi(routes({ 'GET /api/overview': { ...overview, ...counts } }));
      renderAs(role, <Jobs />, { timeZone: browser });
      await waitFor(() => expect(screen.getByRole('region', { name: 'Today' }).textContent).toContain('Succeeded today7'));
    };
    const note = () => screen.queryByRole('note')?.textContent ?? null;
    const link = () => screen.queryByRole('link', { name: "Set the factory's time zone" });

    it("says which zone today is in for someone whose own zone is another", async () => {
      await shown({ timeZone: 'Asia/Kolkata', timeZoneSet: true }, 'viewer', 'America/New_York');

      expect(note()).toBe("Days in Asia/Kolkata, the factory's time zone.");
      expect(link()).toBeNull();
    });

    it('says nothing of the zone to someone whose own zone it is, under any of its names', async () => {
      await shown({ timeZone: 'America/New_York', timeZoneSet: true }, 'admin', 'US/Eastern');

      expect(note()).toBeNull();
    });

    it("tells an administrator outside UTC, while no zone is set, that today is UTC's, and where to set the factory's", async () => {
      await shown({ timeZone: 'UTC', timeZoneSet: false }, 'admin', 'America/New_York');

      expect(note()).toBe("Today is counted in UTC, not in your time zone (America/New_York). Set the factory's time zone");
      expect(link()?.getAttribute('href')).toBe('#/settings/factory/time-zone');
    });

    it.each(['viewer', 'operator'] as const)('tells a %s outside UTC only the zone while none is set, with nothing to set', async (role) => {
      await shown({ timeZone: 'UTC', timeZoneSet: false }, role, 'America/New_York');

      expect(note()).toBe("Days in UTC, the factory's time zone.");
      expect(link()).toBeNull();
    });

    it('says nothing to an administrator in UTC while no zone is set', async () => {
      await shown({ timeZone: 'UTC', timeZoneSet: false }, 'admin', 'UTC');

      expect(note()).toBeNull();
      expect(link()).toBeNull();
    });

    it("tells an administrator only the zone once one is set, though it is not theirs", async () => {
      await shown({ timeZone: 'UTC', timeZoneSet: true }, 'admin', 'America/New_York');

      expect(note()).toBe("Days in UTC, the factory's time zone.");
      expect(link()).toBeNull();
    });
  });
});
