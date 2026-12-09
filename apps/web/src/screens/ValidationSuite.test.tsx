// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ReferenceSuiteLiveView, ReferenceSuitePlanView, UserRole } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { when } from '../format.js';
import { aboutText, deferred, fakeApi, projectSettingsView, refuse, renderAs, repoSettingsView, settingsView, setupUser, type Answer } from '../testing.js';
import { SuiteRunner } from './ValidationSuite.js';

const NOW = new Date(2026, 10, 27, 12, 0, 0).getTime();
const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

const SETTINGS = settingsView({
  projects: [
    projectSettingsView('Contoso Labs', [repoSettingsView('Contoso Web'), repoSettingsView('Sigil Reference'), repoSettingsView('Sigil Factory', { enabled: false })]),
    projectSettingsView('Old', [repoSettingsView('Kept')], { enabled: false }),
  ],
});

const plan = (over: Partial<ReferenceSuitePlanView> = {}): ReferenceSuitePlanView => ({
  project: 'Contoso Labs',
  repo: 'Contoso Web',
  text: 'The reference suite, in Contoso Labs / Contoso Web.\nIt would create 5 work items.',
  problems: [],
  blocked: null,
  timeoutMinutes: 60,
  fields: { requirement: [], bug: [] },
  ...over,
});

const live = (over: Partial<NonNullable<ReferenceSuiteLiveView['run']>> = {}): ReferenceSuiteLiveView => ({
  run: { project: 'Contoso Labs', repo: 'Contoso Web', startedBy: 'olga', startedAt: NOW - 10 * MINUTE, finishedAt: null, state: 'running', cancelledBy: null, exitCode: null, runId: 'gz0aa', lines: ['', 'Running, as run gz0aa:', '', '  ok    refine: passed'], ...over },
});

const IDLE: ReferenceSuiteLiveView = { run: null };

const show = async (routes: Record<string, Answer>, role: UserRole = 'admin') => {
  const reloadRuns = vi.fn();
  const api = fakeApi({ 'GET /api/validation/current': IDLE, 'GET /api/settings': SETTINGS, ...routes });
  renderAs(role, <SuiteRunner reloadRuns={reloadRuns} />);
  await waitFor(() => expect(api.sent('GET /api/validation/current').length).toBeGreaterThan(0));
  return { api, reloadRuns };
};

const card = () => within(screen.getByRole('region', { name: 'Run the suite' }));
const choose = async (repo: string) => {
  const user = setupUser();
  await user.selectOptions(await card().findByLabelText('Repo for the suite'), repo);
  return user;
};

describe('running the reference suite from the dashboard', () => {
  it('shows nothing until it knows whether a run is going', async () => {
    const pending = deferred<ReferenceSuiteLiveView>();
    const api = fakeApi({ 'GET /api/validation/current': () => pending.promise, 'GET /api/settings': SETTINGS });
    renderAs('admin', <SuiteRunner reloadRuns={() => undefined} />);

    expect(screen.queryByRole('region', { name: 'Run the suite' })).toBeNull();
    pending.resolve(IDLE);
    expect(await screen.findByRole('region', { name: 'Run the suite' })).toBeTruthy();
    expect(api.unanswered).toEqual([]);
  });

  it('says why it cannot tell whether a run is going', async () => {
    await show({ 'GET /api/validation/current': refuse(500, 'The run could not be read.') });

    expect((await screen.findByRole('alert')).textContent).toBe('The run could not be read.');
    expect(screen.queryByRole('region', { name: 'Run the suite' })).toBeNull();
  });

  it('offers only the repos switched on, in projects switched on', async () => {
    await show({});

    const options = within(await card().findByLabelText('Repo for the suite')).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Choose a repo', 'Contoso Labs / Contoso Web', 'Contoso Labs / Sigil Reference']);
    expect(await aboutText('Running the suite')).toContain('Only repos the factory has switched on are offered.');
  });

  it('says so when no repo is switched on, and offers nothing to run in', async () => {
    await show({ 'GET /api/settings': settingsView({ projects: [projectSettingsView('Contoso Labs', [repoSettingsView('Sigil Factory', { enabled: false })])] }) });

    expect(await card().findByText('No repo is switched on, so there is nowhere to run the suite. Switch one on in Settings.')).toBeTruthy();
    expect(card().queryByLabelText('Repo for the suite')).toBeNull();
    expect((card().getByRole('button', { name: 'Show the plan' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('says why the repos could not be read', async () => {
    await show({ 'GET /api/settings': refuse(500, 'The settings could not be read.') });

    expect((await card().findByRole('alert')).textContent).toBe('The settings could not be read.');
  });

  it('asks for a repo before it asks for the plan, and checks the time limit', async () => {
    const { api } = await show({});
    const user = setupUser();
    await card().findByLabelText('Repo for the suite');

    await user.click(card().getByRole('button', { name: 'Show the plan' }));
    expect(card().getByRole('alert').textContent).toBe('Choose the repo to run the suite in.');

    await choose('Contoso Labs / Contoso Web');
    await user.clear(card().getByLabelText('Minutes each case may take'));
    await user.type(card().getByLabelText('Minutes each case may take'), '0');
    await user.click(card().getByRole('button', { name: 'Show the plan' }));
    expect(card().getByRole('alert').textContent).toBe('The time limit is a whole number of minutes, from 1 to 1440.');
    expect(api.sent('POST /api/validation/plan')).toEqual([]);
  });

  it('shows the plan for the chosen repo, then starts the run with what was chosen', async () => {
    const { api, reloadRuns } = await show({ 'POST /api/validation/plan': plan({ timeoutMinutes: 90 }), 'POST /api/validation/start': live() });
    const user = await choose('Contoso Labs / Contoso Web');
    await user.clear(card().getByLabelText('Minutes each case may take'));
    await user.type(card().getByLabelText('Minutes each case may take'), '90');
    await user.click(card().getByRole('button', { name: 'Show the plan' }));

    const shown = within(await screen.findByRole('region', { name: 'The plan for Contoso Labs / Contoso Web' }));
    expect(shown.getByText(/It would create 5 work items\./)).toBeTruthy();
    expect(api.sent('POST /api/validation/plan').map((call) => call.body)).toEqual([{ project: 'Contoso Labs', repo: 'Contoso Web', timeoutMinutes: 90, fields: { requirement: [], bug: [] } }]);

    api.answer('GET /api/validation/current', live());
    await user.click(shown.getByLabelText('Leave the pull requests open'));
    expect(reloadRuns).not.toHaveBeenCalled();
    await user.click(shown.getByRole('button', { name: 'Start the run in Contoso Labs / Contoso Web' }));
    expect(api.sent('POST /api/validation/start').map((call) => call.body)).toEqual([{ project: 'Contoso Labs', repo: 'Contoso Web', timeoutMinutes: 90, fields: { requirement: [], bug: [] }, keep: true }]);
    expect(await screen.findByRole('region', { name: 'Run from the dashboard' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Run the suite' })).toBeNull();
    // The list of runs below is read again, once, to show the new run.
    expect(reloadRuns).toHaveBeenCalledTimes(1);
  });

  it('sends the fields given for each kind of work item with the plan, and starts the run with those the plan was made with', async () => {
    const fields = { requirement: [{ field: 'Custom.Team', value: 'Web' }], bug: [{ field: 'Custom.Team', value: 'Platform' }, { field: 'Custom.Found', value: 'Field' }] };
    const { api } = await show({ 'POST /api/validation/plan': plan({ fields }), 'POST /api/validation/start': live() });
    const user = await choose('Contoso Labs / Contoso Web');
    await user.type(card().getByLabelText('Fields for each story'), 'Custom.Team=Web');
    await user.type(card().getByLabelText('Fields for each bug'), 'Custom.Team = Platform{Enter}{Enter}Custom.Found=Field');
    await user.click(card().getByRole('button', { name: 'Show the plan' }));

    const shown = within(await screen.findByRole('region', { name: 'The plan for Contoso Labs / Contoso Web' }));
    expect(api.sent('POST /api/validation/plan').map((call) => call.body)).toEqual([{ project: 'Contoso Labs', repo: 'Contoso Web', timeoutMinutes: 60, fields }]);
    await user.click(shown.getByRole('button', { name: 'Start the run in Contoso Labs / Contoso Web' }));
    expect(api.sent('POST /api/validation/start').map((call) => call.body)).toEqual([{ project: 'Contoso Labs', repo: 'Contoso Web', timeoutMinutes: 60, fields, keep: false }]);
    expect(await aboutText('Fields for the suite’s work items')).toContain('--bug-field');
  });

  it('says what is wrong with a field before it asks for the plan', async () => {
    const { api } = await show({});
    const user = await choose('Contoso Labs / Contoso Web');
    await user.type(card().getByLabelText('Fields for each bug'), 'System.Title=Mine');
    await user.click(card().getByRole('button', { name: 'Show the plan' }));

    expect(card().getByRole('alert').textContent).toBe('Fields for each bug: System.Title is set by the suite itself, so a run cannot set it.');
    expect(api.sent('POST /api/validation/plan')).toEqual([]);
  });

  it('drops the plan when a field is changed, so that a run never starts with fields it was not planned with', async () => {
    await show({ 'POST /api/validation/plan': plan() });
    const user = await choose('Contoso Labs / Contoso Web');
    await user.click(card().getByRole('button', { name: 'Show the plan' }));
    await screen.findByRole('region', { name: 'The plan for Contoso Labs / Contoso Web' });

    await user.type(card().getByLabelText('Fields for each story'), 'C');
    expect(screen.queryByRole('region', { name: 'The plan for Contoso Labs / Contoso Web' })).toBeNull();
  });

  it('holds the start back while the plan has problems, and says what they are', async () => {
    await show({ 'POST /api/validation/plan': plan({ problems: ['The factory is not running.', 'The work item types are missing.'] }) });
    const user = await choose('Contoso Labs / Contoso Web');
    await user.click(card().getByRole('button', { name: 'Show the plan' }));

    const shown = within(await screen.findByRole('region', { name: 'The plan for Contoso Labs / Contoso Web' }));
    expect(within(shown.getByRole('alert')).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['The factory is not running.', 'The work item types are missing.']);
    expect((shown.getByRole('button', { name: 'Start the run in Contoso Labs / Contoso Web' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('holds the start back while another run is going, and says which', async () => {
    await show({ 'POST /api/validation/plan': plan({ blocked: 'Run gz0aa is under way in Contoso Labs/Sigil Reference. Only one runs at a time.' }) });
    const user = await choose('Contoso Labs / Contoso Web');
    await user.click(card().getByRole('button', { name: 'Show the plan' }));

    const shown = within(await screen.findByRole('region', { name: 'The plan for Contoso Labs / Contoso Web' }));
    expect(shown.getByRole('alert').textContent).toBe('Run gz0aa is under way in Contoso Labs/Sigil Reference. Only one runs at a time.');
    expect((shown.getByRole('button', { name: 'Start the run in Contoso Labs / Contoso Web' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('drops the plan when another repo is chosen', async () => {
    await show({ 'POST /api/validation/plan': plan() });
    const user = await choose('Contoso Labs / Contoso Web');
    await user.click(card().getByRole('button', { name: 'Show the plan' }));
    await screen.findByRole('region', { name: 'The plan for Contoso Labs / Contoso Web' });

    await user.selectOptions(card().getByLabelText('Repo for the suite'), 'Contoso Labs / Sigil Reference');
    expect(screen.queryByRole('region', { name: 'The plan for Contoso Labs / Contoso Web' })).toBeNull();
  });

  it('shows why the plan or the start was refused', async () => {
    const { api } = await show({ 'POST /api/validation/plan': refuse(409, 'Set the organization URL first (factory set-organization <url>).') });
    const user = await choose('Contoso Labs / Contoso Web');
    await user.click(card().getByRole('button', { name: 'Show the plan' }));
    expect((await card().findByRole('alert')).textContent).toBe('Set the organization URL first (factory set-organization <url>).');

    api.answer('POST /api/validation/plan', plan());
    api.answer('POST /api/validation/start', refuse(409, 'A run is under way in Contoso Labs/Sigil Reference, started by sam. Only one runs at a time.'));
    await user.click(card().getByRole('button', { name: 'Show the plan' }));
    await user.click(await card().findByRole('button', { name: 'Start the run in Contoso Labs / Contoso Web' }));
    expect((await card().findByText('A run is under way in Contoso Labs/Sigil Reference, started by sam. Only one runs at a time.')).getAttribute('role')).toBe('alert');
  });

  it('shows the run under way, what it has said, and cancels it', async () => {
    const { api, reloadRuns } = await show({ 'GET /api/validation/current': live(), 'POST /api/validation/cancel': live({ state: 'cancelling', cancelledBy: 'olga' }) });

    const running = within(await screen.findByRole('region', { name: 'Run from the dashboard' }));
    expect(running.getByText('Running')).toBeTruthy();
    expect(running.getByText('Run from the dashboard in Contoso Labs / Contoso Web')).toBeTruthy();
    expect(running.getByText(`Started ${when(NOW - 10 * MINUTE)} by olga.`, { exact: false })).toBeTruthy();
    expect(running.getByLabelText('What the run in Contoso Labs / Contoso Web has said').textContent).toBe('\nRunning, as run gz0aa:\n\n  ok    refine: passed');
    expect(screen.queryByRole('region', { name: 'Run the suite' })).toBeNull();

    api.answer('GET /api/validation/current', live({ state: 'cancelling', cancelledBy: 'olga' }));
    await setupUser().click(running.getByRole('button', { name: 'Cancel the run in Contoso Labs / Contoso Web' }));
    expect(api.sent('POST /api/validation/cancel')).toHaveLength(1);
    expect(await running.findByText('Cancelling')).toBeTruthy();
    expect((running.getByRole('button', { name: 'Cancel the run in Contoso Labs / Contoso Web' }) as HTMLButtonElement).disabled).toBe(true);
    expect(reloadRuns).toHaveBeenCalledTimes(1);
  });

  it('shows why the run could not be cancelled', async () => {
    await show({ 'GET /api/validation/current': live(), 'POST /api/validation/cancel': refuse(409, 'No run of the reference suite is under way here.') });

    const running = within(await screen.findByRole('region', { name: 'Run from the dashboard' }));
    await setupUser().click(running.getByRole('button', { name: 'Cancel the run in Contoso Labs / Contoso Web' }));
    expect((await running.findByRole('alert')).textContent).toBe('No run of the reference suite is under way here.');
  });

  it('shows the last run once it ended, with a link to its record, and offers another', async () => {
    await show({ 'GET /api/validation/current': live({ state: 'finished', finishedAt: NOW - MINUTE, exitCode: 1, cancelledBy: 'sam' }) });

    const last = within(await screen.findByRole('region', { name: 'Last run from the dashboard' }));
    expect(last.getByText('Cancelled')).toBeTruthy();
    expect(last.getByText(`ended ${when(NOW - MINUTE)}; cancelled by sam.`, { exact: false })).toBeTruthy();
    expect(last.getByRole('link', { name: 'Run gz0aa' }).getAttribute('href')).toBe('#/validation/gz0aa');
    expect(last.queryByRole('button', { name: /Cancel the run/ })).toBeNull();
    expect(screen.getByRole('region', { name: 'Run the suite' })).toBeTruthy();
  });

  it('shows a run that ended well as passed', async () => {
    await show({ 'GET /api/validation/current': live({ state: 'finished', finishedAt: NOW - MINUTE, exitCode: 0 }) });

    expect(within(await screen.findByRole('region', { name: 'Last run from the dashboard' })).getByText('Passed')).toBeTruthy();
  });

  it.each(['viewer', 'operator'] as const)('shows a %s the run and its output, with Cancel and the plan held back', async (role) => {
    const { api } = await show({ 'GET /api/validation/current': live() }, role);

    const cancel = (await screen.findByRole('button', { name: 'Cancel the run in Contoso Labs / Contoso Web' })) as HTMLButtonElement;
    expect([cancel.disabled, cancel.title]).toEqual([true, 'Only an administrator can do this.']);
    expect(screen.getByLabelText('What the run in Contoso Labs / Contoso Web has said')).toBeTruthy();
    await setupUser().click(cancel);
    expect(api.sent('POST /api/validation/cancel')).toEqual([]);
  });

  it.each(['viewer', 'operator'] as const)('shows a %s the plan held back, without the boxes it would fill', async (role) => {
    await show({}, role);

    const planButton = (await screen.findByRole('button', { name: 'Show the plan' })) as HTMLButtonElement;
    expect([planButton.disabled, planButton.title]).toEqual([true, 'Only an administrator can do this.']);
    expect(screen.queryByLabelText('Repo for the suite')).toBeNull();
    expect(screen.queryByLabelText('Minutes each case may take')).toBeNull();
  });
});
