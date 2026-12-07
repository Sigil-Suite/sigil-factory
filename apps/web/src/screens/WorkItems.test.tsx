// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS, type BulkStartResult, type JobView, type RecordExport, type SettingsView, type WorkItemDetailView, type WorkItemList } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred, fakeApi, jobView, projectSettingsView, refuse, renderAs, settingsView, setupUser, type FakeApi } from '../testing.js';
import { WorkItemPipeline, WorkItems } from './WorkItems.js';

// The tests here use the controls, so they are an administrator unless a test says who else is looking.
const render = (ui: ReactElement) => renderAs('admin', ui);

/** A fixed moment long ago in the viewer's own time zone, so it always reads `5 Mar 09:30`. */
const MARCH_5 = new Date(2024, 2, 5, 9, 30).getTime();

const job = (over: Partial<JobView> = {}): JobView =>
  jobView({
    status: 'succeeded',
    model: 'claude-opus-5-5',
    costUsd: 0.5,
    inputTokens: 100,
    outputTokens: 50,
    numTurns: 7,
    durationMs: 372_000,
    createdAt: MARCH_5,
    startedAt: MARCH_5,
    finishedAt: MARCH_5,
    ...over,
  });

const project = (name: string, enabled: boolean): SettingsView['projects'][number] => projectSettingsView(name, [], { enabled });

const settings = (projects: SettingsView['projects']): SettingsView => settingsView({ projects, defaultModel: 'claude-opus-5-5' });

const twoProjects = settings([project('Contoso Web', true), project('Switched Off', false), project('Other Project', true)]);

const list: WorkItemList = {
  items: [
    { project: 'Contoso Web', workItemId: 101, title: 'Add export', type: 'User Story', repo: 'sandbox-api', latest: { id: 'aaaaaaaa-1', stage: 'implement', status: 'running', automatic: false, notBefore: null }, jobs: 3, costUsd: 1.75, lastActivityAt: MARCH_5, referenceRunId: null },
    { project: 'Other Project', workItemId: 7, title: null, type: null, repo: 'web', latest: { id: 'bbbbbbbb-1', stage: 'fix', status: 'failed', automatic: false, notBefore: null }, jobs: 1, costUsd: 0.2, lastActivityAt: MARCH_5, referenceRunId: null },
  ],
  total: 2,
};

describe('WorkItems', () => {
  it('shows no rows and no empty message while the list has not arrived', async () => {
    const pending = deferred<WorkItemList>();
    const api = fakeApi({ 'GET /api/work-items': () => pending.promise, 'GET /api/settings': twoProjects });
    render(<WorkItems />);

    expect(screen.getByRole('heading', { name: 'Work items' })).toBeTruthy();
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(1);
    expect(screen.queryByText('No work items yet. Tag one with factory:plan to start.')).toBeNull();
    expect(screen.getByText('Loading.')).toBeTruthy();

    pending.resolve({ items: [], total: 0 });
    expect(await screen.findByText('No work items yet. Tag one with factory:plan to start.')).toBeTruthy();
    expect(screen.queryByText('Loading.')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('shows the reason when the server refuses the list', async () => {
    fakeApi({ 'GET /api/work-items': refuse(500, 'The database is not available.'), 'GET /api/settings': twoProjects });
    render(<WorkItems />);

    expect((await screen.findByRole('alert')).textContent).toBe('The database is not available.');
    expect(screen.queryByText('No work items yet. Tag one with factory:plan to start.')).toBeNull();
    expect(screen.queryByText('Loading.')).toBeNull();
  });

  it('lists each work item with its latest stage, status, jobs, cost and last activity', async () => {
    const api = fakeApi({ 'GET /api/work-items': list, 'GET /api/settings': twoProjects });
    render(<WorkItems />);

    const first = (await screen.findByRole('link', { name: 'User Story #101 Add export' })).closest('tr')!;
    const cells = within(first).getAllByRole('cell').map((cell) => cell.textContent);
    expect(cells).toEqual(['User Story #101 Add exportContoso Web / sandbox-api', 'Implement', 'Running', '3', '$1.75', '5 Mar 09:30', 'Export']);

    const second = screen.getByRole('link', { name: 'Work item #7' }).closest('tr')!;
    expect(within(second).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['Work item #7 Other Project / web', 'Fix build', 'Failed', '1', '$0.20', '5 Mar 09:30', 'Export']);
    expect(screen.queryByText('No work items yet. Tag one with factory:plan to start.')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('words a postponed job and marks an automatic review as the board does', async () => {
    const postponed: WorkItemList = {
      items: [
        { ...list.items[0]!, latest: { id: 'aaaaaaaa-1', stage: 'implement', status: 'queued', automatic: false, notBefore: MARCH_5 + 60_000 } },
        { ...list.items[1]!, latest: { id: 'bbbbbbbb-1', stage: 'review', status: 'succeeded', automatic: true, notBefore: null } },
        { ...list.items[1]!, workItemId: 8, latest: { id: 'cccccccc-1', stage: 'plan', status: 'queued', automatic: false, notBefore: null } },
      ],
      total: 3,
    };
    fakeApi({ 'GET /api/work-items': postponed, 'GET /api/settings': twoProjects });
    render(<WorkItems />);

    const cellsOf = (link: string) =>
      within(screen.getByRole('link', { name: link }).closest('tr')!)
        .getAllByRole('cell')
        .slice(1, 3)
        .map((cell) => cell.textContent);
    await screen.findByRole('link', { name: 'User Story #101 Add export' });
    // A job put back after a usage limit is not simply queued, here as on the board and under Jobs.
    expect(cellsOf('User Story #101 Add export')).toEqual(['Implement', 'Waiting to retry']);
    expect(cellsOf('Work item #7')).toEqual(['Review', 'Succeeded Automatic']);
    expect(cellsOf('Work item #8')).toEqual(['Plan', 'Queued']);
  });

  it('links each work item to its own page, with the project name made safe for an address', async () => {
    fakeApi({ 'GET /api/work-items': list, 'GET /api/settings': twoProjects });
    render(<WorkItems />);

    expect((await screen.findByRole('link', { name: 'User Story #101 Add export' })).getAttribute('href')).toBe('#/work-items/Contoso%20Web/101');
    expect(screen.getByRole('link', { name: 'Work item #7' }).getAttribute('href')).toBe('#/work-items/Other%20Project/7');
  });
});

describe('WorkItems: the list and the board', () => {
  const EMPTY = 'No work items yet. Tag one with factory:plan to start.';
  const VIEW_KEY = 'sf-work-items-view';
  afterEach(() => localStorage.clear());

  const show = (answer: unknown = list, address = '') => {
    window.location.hash = address;
    const api = fakeApi({ 'GET /api/work-items': answer, 'GET /api/settings': twoProjects });
    const user = setupUser();
    render(<WorkItems />);
    return { api, user };
  };
  const pressed = () => within(screen.getByRole('group', { name: 'View' })).getAllByRole('button').map((button) => `${button.textContent}: ${button.getAttribute('aria-pressed')}`);

  it('shows the list until the board is chosen', async () => {
    show();

    await screen.findByRole('link', { name: 'User Story #101 Add export' });
    expect(pressed()).toEqual(['List: true', 'Board: false']);
    expect(screen.getByRole('table')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Implement' })).toBeNull();
  });

  it('switches to the board, puts it in the address and remembers it in the browser', async () => {
    const { api, user } = show();
    await screen.findByRole('link', { name: 'User Story #101 Add export' });

    await user.click(screen.getByRole('button', { name: 'Board' }));

    expect(within(screen.getByRole('region', { name: 'Implement' })).getByRole('link', { name: 'User Story #101 Add export' }).getAttribute('href')).toBe('#/work-items/Contoso%20Web/101');
    expect(within(screen.getByRole('region', { name: 'Fix build' })).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByRole('table')).toBeNull();
    expect(pressed()).toEqual(['List: false', 'Board: true']);
    expect(window.location.hash).toBe('#/work-items/board');
    expect(localStorage.getItem(VIEW_KEY)).toBe('board');
    expect(screen.getByText(/by the stage of its latest job/)).toBeTruthy();
    // The same work items, shown another way: nothing is asked for again.
    expect(api.sent('GET /api/work-items')).toHaveLength(1);
  });

  it('switches back to the list, and puts and remembers that too', async () => {
    const { user } = show(list, '#/work-items/board');
    await screen.findByRole('region', { name: 'Implement' });

    await user.click(screen.getByRole('button', { name: 'List' }));

    expect(await screen.findByRole('table')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Implement' })).toBeNull();
    expect(pressed()).toEqual(['List: true', 'Board: false']);
    expect(window.location.hash).toBe('#/work-items/list');
    expect(localStorage.getItem(VIEW_KEY)).toBe('list');
  });

  it('opens on the board when that was the choice last time', async () => {
    localStorage.setItem(VIEW_KEY, 'board');
    show(list, '#/work-items');

    expect(await screen.findByRole('region', { name: 'Implement' })).toBeTruthy();
    expect(pressed()).toEqual(['List: false', 'Board: true']);
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('shows the view the address names, whatever was chosen last time', async () => {
    localStorage.setItem(VIEW_KEY, 'board');
    show(list, '#/work-items/list');

    await screen.findByRole('link', { name: 'User Story #101 Add export' });
    expect(screen.getByRole('table')).toBeTruthy();
    expect(pressed()).toEqual(['List: true', 'Board: false']);
    // Following a link is not a choice: what was remembered stays.
    expect(localStorage.getItem(VIEW_KEY)).toBe('board');
  });

  it('opens a shared board link on the board in a browser that remembers nothing', async () => {
    show(list, '#/work-items/board');

    expect(await screen.findByRole('region', { name: 'Fix build' })).toBeTruthy();
    expect(pressed()).toEqual(['List: false', 'Board: true']);
    expect(localStorage.getItem(VIEW_KEY)).toBeNull();
  });

  it('follows the address when it changes, as the back button changes it', async () => {
    show(list, '#/work-items/board');
    await screen.findByRole('region', { name: 'Implement' });

    window.location.hash = '#/work-items/list';

    expect(await screen.findByRole('table')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Implement' })).toBeNull();
  });

  it('still switches views in a browser that refuses to remember anything', async () => {
    const refusing = () => {
      throw new Error('Storage is not available.');
    };
    vi.stubGlobal('localStorage', { getItem: refusing, setItem: refusing, clear: () => undefined });
    const { user } = show();
    await screen.findByRole('link', { name: 'User Story #101 Add export' });
    expect(pressed()).toEqual(['List: true', 'Board: false']);

    await user.click(screen.getByRole('button', { name: 'Board' }));

    expect(screen.getByRole('region', { name: 'Implement' })).toBeTruthy();
    expect(window.location.hash).toBe('#/work-items/board');
  });

  it('says the board is loading, with no columns, until the work items arrive', async () => {
    const pending = deferred<WorkItemList>();
    const { api } = show(() => pending.promise, '#/work-items/board');

    expect(screen.getByText('Loading.')).toBeTruthy();
    expect(screen.queryAllByRole('region')).toEqual([]);
    expect(screen.queryByText(EMPTY)).toBeNull();

    pending.resolve(list);
    expect(await screen.findByRole('region', { name: 'Implement' })).toBeTruthy();
    expect(screen.queryByText('Loading.')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('says there are no work items yet on the board, in place of nine empty columns', async () => {
    show({ items: [], total: 0 } satisfies WorkItemList, '#/work-items/board');

    expect(await screen.findByText(EMPTY)).toBeTruthy();
    expect(screen.queryAllByRole('region')).toEqual([]);
    expect(screen.queryByText('Loading.')).toBeNull();
  });

  it('shows the reason on the board when the server refuses the work items', async () => {
    show(refuse(500, 'The database is not available.'), '#/work-items/board');

    expect((await screen.findByRole('alert')).textContent).toBe('The database is not available.');
    expect(screen.queryByText('Loading.')).toBeNull();
    expect(screen.queryByText(EMPTY)).toBeNull();
    expect(screen.queryAllByRole('region')).toEqual([]);
  });

  it('says in both views when the server holds more work items than it sent', async () => {
    const { user } = show({ ...list, total: 240 } satisfies WorkItemList, '#/work-items/board');
    const note = 'Only the 2 most recently active of 240 work items are shown.';

    expect(await screen.findByText(note)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'List' }));
    await screen.findByRole('table');
    expect(screen.getByText(note)).toBeTruthy();
  });

  it('says nothing about a limit when every work item was sent', async () => {
    show(list, '#/work-items/board');

    await screen.findByRole('region', { name: 'Implement' });
    expect(screen.queryByText(/most recently active of/)).toBeNull();
  });

  it('keeps starting several at once on the board', async () => {
    const { api, user } = show({ ...list }, '#/work-items/board');
    api.answer('POST /api/work-items/start-many', { results: [{ workItemId: 12, workItemType: 'User Story', started: true, jobId: 'abcdef12-3456', reason: null }] } satisfies BulkStartResult);
    await screen.findByRole('region', { name: 'Implement' });

    await user.click(screen.getByText('Triage, refine or plan several work items at once'));
    await within(screen.getByLabelText('Project', { selector: 'form select' })).findByRole('option', { name: 'Contoso Web' });
    await user.type(screen.getByLabelText('Work item IDs'), '12');
    await user.click(screen.getByRole('button', { name: 'Start 1' }));

    expect((await screen.findByRole('status')).textContent).toBe('StartedUser Story #12job-abcdef12');
    expect(api.sent('POST /api/work-items/start-many')[0]!.body).toMatchObject({ workItemIds: [12], stage: 'refine' });
  });
});

describe('WorkItems: starting several at once', () => {
  const open = async (routes: Record<string, unknown> = {}, loaded: SettingsView = twoProjects) => {
    const api = fakeApi({ 'GET /api/work-items': { items: [], total: 0 } satisfies WorkItemList, 'GET /api/settings': loaded, ...routes });
    const user = setupUser();
    render(<WorkItems />);
    await user.click(screen.getByText('Triage, refine or plan several work items at once'));
    await waitFor(() => expect(api.sent('GET /api/settings')).toHaveLength(1));
    return { api, user };
  };

  it('offers the projects that are switched on and the three stages that only read, refine chosen', async () => {
    await open();

    const projects = await screen.findByLabelText('Project');
    await within(projects).findByRole('option', { name: 'Contoso Web' });
    expect(within(projects).getAllByRole('option').map((option) => option.textContent)).toEqual(['Contoso Web', 'Other Project']);
    expect(projects).toHaveProperty('value', 'Contoso Web');
    expect(within(screen.getByLabelText('Stage')).getAllByRole('option').map((option) => option.textContent)).toEqual(['Triage', 'Refine', 'Plan']);
    expect(screen.getByLabelText('Stage')).toHaveProperty('value', 'refine');
    expect(screen.getByText(/At most 50 at a time\./)).toBeTruthy();
  });

  it('cannot start until an ID is typed, then says how many it will start', async () => {
    const { user } = await open();
    await within(screen.getByLabelText('Project')).findByRole('option', { name: 'Contoso Web' });

    expect(screen.getByRole('button', { name: 'Start' })).toHaveProperty('disabled', true);
    await user.type(screen.getByLabelText('Work item IDs'), '101, 102 and 102; #105');

    expect(screen.getByRole('button', { name: 'Start 3' })).toHaveProperty('disabled', false);
  });

  it('sends the chosen project, the stage and each ID once, and shows what happened to each item', async () => {
    const outcome: BulkStartResult = {
      results: [
        { workItemId: 101, workItemType: 'User Story', started: true, jobId: 'abcdef12-3456-7890-abcd-ef1234567890', reason: null },
        { workItemId: 102, workItemType: null, started: false, jobId: null, reason: 'A job is already running for this work item.' },
        { workItemId: 105, workItemType: null, started: false, jobId: null, reason: 'The work item was not found.' },
      ],
    };
    const { api, user } = await open({ 'POST /api/work-items/start-many': outcome });
    await within(screen.getByLabelText('Project')).findByRole('option', { name: 'Other Project' });

    await user.selectOptions(screen.getByLabelText('Project'), 'Other Project');
    await user.selectOptions(screen.getByLabelText('Stage'), 'Plan');
    await user.type(screen.getByLabelText('Work item IDs'), '101, 102, 102 105');
    await user.click(screen.getByRole('button', { name: 'Start 3' }));

    const results = within(await screen.findByRole('status')).getAllByRole('listitem');
    expect(api.sent('POST /api/work-items/start-many')).toEqual([{ method: 'POST', path: '/api/work-items/start-many', body: { project: 'Other Project', workItemIds: [101, 102, 105], stage: 'plan' } }]);
    expect(results.map((result) => result.textContent)).toEqual(['StartedUser Story #101job-abcdef12', 'Not startedWork item #102A job is already running for this work item.', 'Not startedWork item #105The work item was not found.']);
    expect(within(results[0]!).getByRole('link', { name: 'job-abcdef12' }).getAttribute('href')).toBe('#/jobs/abcdef12-3456-7890-abcd-ef1234567890');
    expect(within(results[1]!).queryByRole('link')).toBeNull();
    expect(screen.getByLabelText('Work item IDs')).toHaveProperty('value', '');
    expect(screen.getByRole('button', { name: 'Start' })).toHaveProperty('disabled', true);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('starts refine in the first project when nothing else is chosen', async () => {
    const { api, user } = await open({ 'POST /api/work-items/start-many': { results: [] } satisfies BulkStartResult });
    await within(screen.getByLabelText('Project')).findByRole('option', { name: 'Contoso Web' });

    await user.type(screen.getByLabelText('Work item IDs'), '12');
    await user.click(screen.getByRole('button', { name: 'Start 1' }));

    await screen.findByRole('status');
    expect(api.sent('POST /api/work-items/start-many')[0]!.body).toEqual({ project: 'Contoso Web', workItemIds: [12], stage: 'refine' });
  });

  it('triages many bugs at once', async () => {
    const { api, user } = await open({ 'POST /api/work-items/start-many': { results: [{ workItemId: 201, workItemType: 'User Story', started: true, jobId: 'abcdef12-3456', reason: null }] } satisfies BulkStartResult });
    await within(screen.getByLabelText('Project')).findByRole('option', { name: 'Contoso Web' });

    await user.selectOptions(screen.getByLabelText('Stage'), 'Triage');
    await user.type(screen.getByLabelText('Work item IDs'), '201 202');
    await user.click(screen.getByRole('button', { name: 'Start 2' }));

    await screen.findByRole('status');
    expect(api.sent('POST /api/work-items/start-many')[0]!.body).toEqual({ project: 'Contoso Web', workItemIds: [201, 202], stage: 'triage' });
  });

  it('shows the reason when the server refuses, and keeps the IDs so they can be sent again', async () => {
    const { user } = await open({ 'POST /api/work-items/start-many': refuse(403, 'Only an operator can start jobs.') });
    await within(screen.getByLabelText('Project')).findByRole('option', { name: 'Contoso Web' });

    await user.type(screen.getByLabelText('Work item IDs'), '101 102');
    await user.click(screen.getByRole('button', { name: 'Start 2' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Only an operator can start jobs.');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByLabelText('Work item IDs')).toHaveProperty('value', '101 102');
    expect(screen.getByRole('button', { name: 'Start 2' })).toHaveProperty('disabled', false);
  });

  it('cannot start more than 50 at a time', async () => {
    const { user } = await open();
    await within(screen.getByLabelText('Project')).findByRole('option', { name: 'Contoso Web' });
    const ids = (howMany: number) => Array.from({ length: howMany }, (_, index) => index + 1).join(' ');

    await user.click(screen.getByLabelText('Work item IDs'));
    await user.paste(ids(51));
    expect(screen.getByRole('button', { name: 'Start 51' })).toHaveProperty('disabled', true);

    await user.clear(screen.getByLabelText('Work item IDs'));
    await user.paste(ids(50));
    expect(screen.getByRole('button', { name: 'Start 50' })).toHaveProperty('disabled', false);
  });

  it('says so and cannot start when no project is switched on', async () => {
    const { user } = await open({}, settings([project('Switched Off', false)]));

    expect(await screen.findByText('No project is switched on yet.')).toBeTruthy();
    await user.type(screen.getByLabelText('Work item IDs'), '101');
    expect(within(screen.getByLabelText('Project')).queryAllByRole('option')).toEqual([]);
    expect(screen.getByRole('button', { name: 'Start 1' })).toHaveProperty('disabled', true);
  });
});

describe('WorkItems: by role', () => {
  const SEVERAL = 'Triage, refine or plan several work items at once';

  it('leaves starting several at once out for a viewer, who could not send it, and does not read the settings for it', async () => {
    const api = fakeApi({ 'GET /api/work-items': list, 'GET /api/settings': twoProjects });
    renderAs('viewer', <WorkItems />);

    await screen.findByRole('link', { name: 'User Story #101 Add export' });
    expect(screen.queryByText(SEVERAL)).toBeNull();
    expect(screen.queryByLabelText('Work item IDs')).toBeNull();
    expect(api.sent('GET /api/settings')).toEqual([]);
    // The list itself is the same for everyone.
    expect(screen.getAllByRole('row')).toHaveLength(3);
    expect(api.unanswered).toEqual([]);
  });

  it.each(['operator', 'admin'] as const)('offers starting several at once to an %s', async (role) => {
    fakeApi({ 'GET /api/work-items': list, 'GET /api/settings': twoProjects });
    renderAs(role, <WorkItems />);

    await screen.findByRole('link', { name: 'User Story #101 Add export' });
    expect(screen.getByText(SEVERAL)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy();
  });

  it('leaves it out for a viewer on the board too', async () => {
    window.location.hash = '#/work-items/board';
    fakeApi({ 'GET /api/work-items': list, 'GET /api/settings': twoProjects });
    renderAs('viewer', <WorkItems />);

    await screen.findByRole('region', { name: 'Implement' });
    expect(screen.queryByText(SEVERAL)).toBeNull();
  });
});

describe('WorkItems: exporting the record of an item', () => {
  const EXPORTED: RecordExport = { fileName: 'sigil-factory-record-contoso-web-work-item-101-0123456789ab.json', sha256: '0123456789ab'.padEnd(64, '0'), bytes: 1_234, content: '{}\n' };
  let saved: string[];

  beforeEach(() => {
    saved = [];
    // jsdom makes no object URLs and does not download: the file's name is caught here instead.
    URL.createObjectURL = vi.fn(() => 'blob:record');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(URL, 'createObjectURL');
    Reflect.deleteProperty(URL, 'revokeObjectURL');
  });

  it('exports the record of the item on its row, saves the file and says its hash', async () => {
    const api = fakeApi({ 'GET /api/work-items': list, 'GET /api/settings': twoProjects, 'POST /api/records/export': EXPORTED });
    const user = setupUser();
    render(<WorkItems />);

    await user.click(await screen.findByRole('button', { name: 'Export the record of work item #7' }));

    expect((await screen.findByRole('status')).textContent).toBe(`Saved ${EXPORTED.fileName} (1,234 bytes). Its SHA-256 is ${EXPORTED.sha256}, which the audit log records with the export.`);
    expect(api.sent('POST /api/records/export').map((call) => call.body)).toEqual([{ project: 'Other Project', workItemId: 7 }]);
    expect(saved).toEqual([EXPORTED.fileName]);
    expect(api.unanswered).toEqual([]);
  });

  it('shows why the server refused, and saves nothing', async () => {
    fakeApi({ 'GET /api/work-items': list, 'GET /api/settings': twoProjects, 'POST /api/records/export': refuse(404, 'The factory has no jobs for work item 101 in Contoso Web.') });
    const user = setupUser();
    render(<WorkItems />);

    await user.click(await screen.findByRole('button', { name: 'Export the record of User Story #101' }));

    expect((await screen.findByRole('alert')).textContent).toBe('The factory has no jobs for work item 101 in Contoso Web.');
    expect(saved).toEqual([]);
  });

  it('shows a viewer the export disabled on every row, and why', async () => {
    fakeApi({ 'GET /api/work-items': list });
    renderAs('viewer', <WorkItems />);

    for (const name of ['User Story #101', 'work item #7']) {
      const button = await screen.findByRole('button', { name: `Export the record of ${name}` });
      expect(button.hasAttribute('disabled')).toBe(true);
      expect(button.getAttribute('title')).toBe(ROLE_REFUSALS.operator);
    }
  });

  it.each(['operator', 'admin'] as const)('offers the export to an %s', async (role) => {
    fakeApi({ 'GET /api/work-items': list, 'GET /api/settings': twoProjects });
    renderAs(role, <WorkItems />);

    expect((await screen.findByRole('button', { name: 'Export the record of User Story #101' })).hasAttribute('disabled')).toBe(false);
  });
});

describe('WorkItemPipeline', () => {
  const ROUTE = 'GET /api/work-items/Contoso%20Web/101';
  const REFINE = job({ id: '11111111-aaaa', stage: 'refine', status: 'succeeded', costUsd: 0.25, numTurns: 4, durationMs: 45_000 });
  const PLAN_FAILED = job({ id: '22222222-bbbb', stage: 'plan', status: 'failed', costUsd: 0.5, numTurns: 9, durationMs: 372_000, triggeredBy: 'ben@example.com' });
  const PLAN_AGAIN = job({ id: '33333333-cccc', stage: 'plan', status: 'succeeded', costUsd: 1, numTurns: 12, durationMs: 3_780_000 });
  const detail: WorkItemDetailView = {
    project: 'Contoso Web',
    workItemId: 101,
    title: 'Add export',
    type: 'User Story',
    repo: 'sandbox-api',
    workItemUrl: 'https://dev.azure.com/example/Contoso%20Web/_workitems/edit/101',
    costUsd: 1.75,
    jobs: [REFINE, PLAN_FAILED, PLAN_AGAIN],
  };
  const show = () => render(<WorkItemPipeline project="Contoso Web" id={101} />);
  /** The card of one stage, found by the stage's name. */
  const card = (stage: string) => within(screen.getByRole('region', { name: 'Stages' })).getByRole('group', { name: stage });

  it('says it is loading, with a way back to the list, until the work item arrives', async () => {
    const pending = deferred<WorkItemDetailView>();
    const api = fakeApi({ [ROUTE]: () => pending.promise });
    show();

    expect(screen.getByText('Loading.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Work items' }).getAttribute('href')).toBe('#/work-items');
    expect(screen.queryByRole('heading')).toBeNull();

    // Until the work item arrives its type is not known, so the way back names it by its number.
    expect(screen.getByText('/ #101', { exact: false })).toBeTruthy();

    pending.resolve(detail);
    expect(await screen.findByRole('heading', { name: 'User Story #101 Add export' })).toBeTruthy();
    expect(screen.queryByText('Loading.')).toBeNull();
    expect(screen.getByText('/ User Story #101', { exact: false })).toBeTruthy();
    expect(api.calls.map((call) => call.path)).toEqual(['/api/work-items/Contoso%20Web/101']);
  });

  it('shows the reason instead of loading when the server refuses the work item', async () => {
    fakeApi({ [ROUTE]: refuse(500, 'The work item could not be read.') });
    show();

    expect((await screen.findByRole('alert')).textContent).toBe('The work item could not be read.');
    expect(screen.queryByText('Loading.')).toBeNull();
    expect(screen.getByRole('link', { name: 'Work items' })).toBeTruthy();
  });

  it('shows the work item, where it lives, how many jobs it had and what they cost', async () => {
    const api = fakeApi({ [ROUTE]: detail });
    show();

    expect(await screen.findByRole('heading', { name: 'User Story #101 Add export' })).toBeTruthy();
    expect(screen.getByText('Contoso Web / sandbox-api')).toBeTruthy();
    expect(screen.getByText('3 jobs, $1.75 estimated')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Open in Azure DevOps' });
    expect(link.getAttribute('href')).toBe('https://dev.azure.com/example/Contoso%20Web/_workitems/edit/101');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('counts one job as a job, and leaves the Azure DevOps link out when the address is not known', async () => {
    fakeApi({ [ROUTE]: { ...detail, title: null, workItemUrl: null, costUsd: 0.25, jobs: [REFINE] } satisfies WorkItemDetailView });
    show();

    expect(await screen.findByRole('heading', { name: 'User Story #101' })).toBeTruthy();
    expect(screen.getByText('1 job, $0.25 estimated')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Open in Azure DevOps' })).toBeNull();
  });

  it('shows every stage with its latest job, how often it ran, and stages that have not run', async () => {
    fakeApi({ [ROUTE]: detail });
    show();
    await screen.findByRole('heading', { name: 'User Story #101 Add export' });

    const stages = screen.getByRole('region', { name: 'Stages' });
    expect(within(stages).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Run: Triage', 'Run again: Refine', 'Run again: Plan', 'Run: Implement', 'Run: Review', 'Run: Fix build', 'Run: Address review', 'Run: Add tests', 'Run: Release notes']);
    expect(card('Refine').textContent).toBe('RefineSucceededjob-111111115 Mar 09:30Run again');
    expect(card('Plan').textContent).toBe('PlanSucceededjob-33333333, 2 runs5 Mar 09:30Run again');
    expect(within(card('Plan')).getByRole('link', { name: 'job-33333333' }).getAttribute('href')).toBe('#/jobs/33333333-cccc');
    for (const name of ['Triage', 'Implement', 'Review', 'Fix build', 'Address review', 'Add tests', 'Release notes']) {
      expect(card(name).textContent).toBe(`${name}Not runNo job yetRun`);
    }
    expect(within(stages).getAllByRole('button').every((button) => !(button as HTMLButtonElement).disabled)).toBe(true);
  });

  it('shows a review the factory started by itself as automatic in the run history', async () => {
    const review = job({ id: '55555555-eeee', stage: 'review', triggeredBy: 'factory', triggerTag: 'factory:review', automatic: true });
    fakeApi({ [ROUTE]: { ...detail, jobs: [REFINE, review] } satisfies WorkItemDetailView });
    show();

    const row = await screen.findByRole('row', { name: /job-55555555/ });
    expect(within(row).getAllByRole('cell')[3]!.textContent).toBe('Automatic');
  });

  it('lists every job, newest first, with who started it, its turns, cost and duration', async () => {
    fakeApi({ [ROUTE]: { ...detail, jobs: [REFINE, PLAN_FAILED, PLAN_AGAIN, job({ id: '44444444-dddd', stage: 'implement', status: 'cancelled', costUsd: 0, numTurns: 0, durationMs: null, startedAt: null, finishedAt: null })] } satisfies WorkItemDetailView });
    show();

    expect(await screen.findByRole('heading', { name: 'Run history' })).toBeTruthy();
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(within(rows[0]!).getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Job', 'Stage', 'Status', 'Started by', 'Turns', 'Est. cost', 'Duration', 'Started']);
    expect(rows.slice(1).map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent))).toEqual([
      ['job-44444444', 'Implement', 'Cancelled', 'ana@example.com', '0', '$0.00', '–', 'Waiting'],
      ['job-33333333', 'Plan', 'Succeeded', 'ana@example.com', '12', '$1.00', '1h 03m', '5 Mar 09:30'],
      ['job-22222222', 'Plan', 'Failed', 'ben@example.com', '9', '$0.50', '6m 12s', '5 Mar 09:30'],
      ['job-11111111', 'Refine', 'Succeeded', 'ana@example.com', '4', '$0.25', '45s', '5 Mar 09:30'],
    ]);
    expect(within(rows[3]!).getByRole('link', { name: 'job-22222222' }).getAttribute('href')).toBe('#/jobs/22222222-bbbb');
  });

  it('starts a stage for this work item, then shows the new job and holds the other stages', async () => {
    const queued = job({ id: '55555555-eeee', stage: 'implement', status: 'queued', startedAt: null, finishedAt: null, durationMs: null });
    const api: FakeApi = fakeApi({
      [ROUTE]: detail,
      'POST /api/work-items/start': () => {
        api.answer(ROUTE, { ...detail, jobs: [...detail.jobs, queued] } satisfies WorkItemDetailView);
        return { id: queued.id };
      },
    });
    const user = setupUser();
    show();

    await user.click(await screen.findByRole('button', { name: 'Run: Implement' }));

    expect(await screen.findByText('A job is running or queued for this work item, so another stage cannot start yet.')).toBeTruthy();
    expect(api.sent('POST /api/work-items/start')).toEqual([{ method: 'POST', path: '/api/work-items/start', body: { project: 'Contoso Web', workItemId: 101, stage: 'implement' } }]);
    expect(card('Implement').textContent).toContain('Queuedjob-55555555');
    expect(within(screen.getByRole('region', { name: 'Stages' })).getAllByRole('button').every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('runs a stage again with the same request', async () => {
    const api = fakeApi({ [ROUTE]: detail, 'POST /api/work-items/start': { id: 'x' } });
    const user = setupUser();
    show();

    await user.click(await screen.findByRole('button', { name: 'Run again: Plan' }));

    await waitFor(() => expect(api.sent(ROUTE)).toHaveLength(2));
    expect(api.sent('POST /api/work-items/start')[0]!.body).toEqual({ project: 'Contoso Web', workItemId: 101, stage: 'plan' });
  });

  it('cannot start a stage while the server has not answered the last start', async () => {
    const pending = deferred<{ id: string }>();
    const api = fakeApi({ [ROUTE]: detail, 'POST /api/work-items/start': () => pending.promise });
    const user = setupUser();
    show();

    await user.click(await screen.findByRole('button', { name: 'Run: Review' }));
    expect(screen.getByRole('button', { name: 'Run: Review' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Run again: Plan' })).toHaveProperty('disabled', true);

    pending.resolve({ id: 'x' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run: Review' })).toHaveProperty('disabled', false));
    expect(api.sent('POST /api/work-items/start')).toHaveLength(1);
  });

  it('shows the reason when the server refuses to start a stage, and lets the user try again', async () => {
    const api = fakeApi({ [ROUTE]: detail, 'POST /api/work-items/start': refuse(403, 'Only an operator can start jobs.') });
    const user = setupUser();
    show();

    await user.click(await screen.findByRole('button', { name: 'Run: Review' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Only an operator can start jobs.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run: Review' })).toHaveProperty('disabled', false));
    expect(card('Review').textContent).toBe('ReviewNot runNo job yetRun');
    expect(api.sent(ROUTE)).toHaveLength(1);
  });

  it('shows a viewer every stage, with running one disabled and the reason on the button', async () => {
    const api = fakeApi({ [ROUTE]: detail });
    const user = setupUser();
    renderAs('viewer', <WorkItemPipeline project="Contoso Web" id={101} />);
    await screen.findByRole('heading', { name: 'User Story #101 Add export' });

    const buttons = within(screen.getByRole('region', { name: 'Stages' })).getAllByRole('button') as HTMLButtonElement[];
    expect(buttons).toHaveLength(9);
    expect(buttons.map((button) => [button.disabled, button.title])).toEqual(Array(9).fill([true, ROLE_REFUSALS.operator]));
    expect(card('Plan').textContent).toBe('PlanSucceededjob-33333333, 2 runs5 Mar 09:30Run again');
    await user.click(screen.getByRole('button', { name: 'Run: Implement' }));
    expect(api.calls.filter((call) => call.method === 'POST')).toEqual([]);
    // No job is running, so that is not what holds the stages.
    expect(screen.queryByText('A job is running or queued for this work item, so another stage cannot start yet.')).toBeNull();
  });

  it('lets an operator run a stage', async () => {
    const api = fakeApi({ [ROUTE]: detail, 'POST /api/work-items/start': { job: job({ id: '44444444-dddd', stage: 'implement', status: 'queued' }) } });
    const user = setupUser();
    renderAs('operator', <WorkItemPipeline project="Contoso Web" id={101} />);
    await screen.findByRole('heading', { name: 'User Story #101 Add export' });

    const run = screen.getByRole('button', { name: 'Run: Implement' }) as HTMLButtonElement;
    expect([run.disabled, run.title]).toEqual([false, '']);
    await user.click(run);

    await waitFor(() => expect(api.sent('POST /api/work-items/start')).toEqual([{ method: 'POST', path: '/api/work-items/start', body: { project: 'Contoso Web', workItemId: 101, stage: 'implement' } }]));
  });

  it('holds every stage and says why while a job for the work item is running', async () => {
    fakeApi({ [ROUTE]: { ...detail, jobs: [REFINE, job({ id: '66666666-ffff', stage: 'plan', status: 'running', finishedAt: null, durationMs: null })] } satisfies WorkItemDetailView });
    show();

    expect(await screen.findByText('A job is running or queued for this work item, so another stage cannot start yet.')).toBeTruthy();
    expect(card('Plan').textContent).toContain('PlanRunningjob-66666666');
    expect(within(screen.getByRole('region', { name: 'Stages' })).getAllByRole('button').every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
  });
});

describe("WorkItems: the reference suite's work items", () => {
  it('labels an item of the suite in the list, linking to its run', async () => {
    fakeApi({ 'GET /api/work-items': { ...list, items: [{ ...list.items[0]!, referenceRunId: 'gywjx' }, list.items[1]!] }, 'GET /api/settings': twoProjects });
    window.location.hash = '#/work-items/list';
    render(<WorkItems />);

    const row = await screen.findByRole('row', { name: /User Story #101/ });
    expect(within(row).getByRole('link', { name: 'Reference suite, run gywjx' }).getAttribute('href')).toBe('#/validation/gywjx');
    expect(screen.getAllByRole('link', { name: /Reference suite/ })).toHaveLength(1);
  });

  it("labels a work item's page when its jobs are the suite's", async () => {
    const jobs = [job({ id: '11111111-aaaa', stage: 'refine', status: 'succeeded', referenceRunId: 'gywjx' })];
    fakeApi({ 'GET /api/work-items/Contoso%20Web/101': { project: 'Contoso Web', workItemId: 101, title: 'Add export', type: 'User Story', repo: 'sandbox-api', workItemUrl: null, costUsd: 0, jobs } satisfies WorkItemDetailView });
    render(<WorkItemPipeline project="Contoso Web" id={101} />);

    expect((await screen.findByRole('link', { name: 'Reference suite, run gywjx' })).getAttribute('href')).toBe('#/validation/gywjx');
  });
});
