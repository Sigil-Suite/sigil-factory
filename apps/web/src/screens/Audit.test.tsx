// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AuditEntryView, AuditIntegrityView, AuditVerification, AuditView } from '@sigil-factory/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { when } from '../format.js';
import { deferred, fakeApi, INTEGRITY_ROUTES, NOT_CHECKED, refuse, setupUser, type ApiCall, type FakeApi } from '../testing.js';
import { Audit } from './Audit.js';

/** Noon on 15 June 2026 in the machine's own zone, which the log's times are shown in. */
const AT = new Date(2026, 5, 15, 12, 0, 0).getTime();

const entries: AuditEntryView[] = [
  { id: 3, at: AT, actor: 'ana', action: 'job.cancel', target: 'abcdef1234567890', detail: { reason: 'stuck', note: null } },
  { id: 2, at: AT - 60_000, actor: 'factory', action: 'factory.push', target: 'sandbox', detail: { branch: 'factory/42', commands: ['npm test', 'npm run lint'], skipped: [] } },
  { id: 1, at: AT - 120_000, actor: 'setup', action: 'account.create', target: 'ana', detail: null },
];

const none: AuditView = { entries: [], total: 0 };

/** A log of 120 entries served a page at a time, as the server pages it. */
const long = (call: ApiCall): AuditView => {
  const offset = Number(new URLSearchParams(call.path.split('?')[1]).get('offset'));
  const all = Array.from({ length: 120 }, (_, index): AuditEntryView => ({ id: 120 - index, at: AT - index * 1000, actor: `user-${index + 1}`, action: 'queue.pause', target: null, detail: null }));
  return { entries: all.slice(offset, offset + 50), total: 120 };
};

/** The query the screen last asked the audit log for. */
const asked = (api: FakeApi) => api.sent('GET /api/audit').at(-1)?.path;
const askedFor = (api: FakeApi, path: string) => waitFor(() => expect(asked(api)).toBe(path));
const exportLink = () => screen.getByRole('link', { name: 'Export as CSV' });

describe('Audit', () => {
  it('shows no rows while it is loading, then the entries', async () => {
    const pending = deferred<AuditView>();
    const api = fakeApi({ 'GET /api/audit': () => pending.promise, ...INTEGRITY_ROUTES });
    render(<Audit />);

    expect(screen.getByRole('heading', { name: 'Audit log' })).toBeTruthy();
    expect(screen.getAllByRole('row')).toHaveLength(1);
    expect(screen.queryByText('Nothing has been recorded yet.')).toBeNull();
    // Whether there are entries is not known yet, so the line under the list does not say there are none.
    expect(within(screen.getByRole('region', { name: 'Entries' })).getByText('Loading.')).toBeTruthy();
    expect(screen.queryByText('No entries')).toBeNull();
    expect(screen.getByRole('button', { name: 'Newer' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Older' })).toHaveProperty('disabled', true);

    pending.resolve({ entries, total: 3 });
    expect(await screen.findByText('Showing 1 to 3 of 3')).toBeTruthy();
    expect(screen.queryByText('Loading.')).toBeNull();
    expect(screen.getAllByRole('row')).toHaveLength(4);
    expect(api.sent('GET /api/audit')).toEqual([{ method: 'GET', path: '/api/audit?limit=50&offset=0', body: undefined }]);
    expect(api.unanswered).toEqual([]);
  });

  it('says nothing has been recorded when the log is empty', async () => {
    fakeApi({ 'GET /api/audit': none, ...INTEGRITY_ROUTES });
    render(<Audit />);

    expect(await screen.findByText('Nothing has been recorded yet.')).toBeTruthy();
    expect(screen.getByText('No entries')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Newer' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Older' })).toHaveProperty('disabled', true);
  });

  it('shows the reason when the server refuses the log', async () => {
    fakeApi({ 'GET /api/audit': refuse(500, 'The audit log could not be read.'), ...INTEGRITY_ROUTES });
    render(<Audit />);

    expect((await screen.findByRole('alert')).textContent).toBe('The audit log could not be read.');
    expect(screen.queryByText('Nothing has been recorded yet.')).toBeNull();
    expect(screen.getAllByRole('row')).toHaveLength(1);
    // The log was refused, which is neither "none" nor "on its way".
    expect(screen.queryByText('No entries')).toBeNull();
    expect(screen.queryByText('Loading.')).toBeNull();
  });

  it('says in words who did what, with a link to the job when there is one', async () => {
    fakeApi({ 'GET /api/audit': { entries, total: 3 }, ...INTEGRITY_ROUTES });
    render(<Audit />);
    await screen.findByText('Showing 1 to 3 of 3');

    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['When', 'Who', 'What', 'Details']);
    const [, cancelled, pushed, created] = screen.getAllByRole('row').map((row) => within(row).queryAllByRole('cell').map((cell) => cell.textContent));
    expect(cancelled!.slice(1)).toEqual(['ana', 'Cancelled job-abcdef12', 'reason: stuck']);
    expect(cancelled![0]).toBe('15 Jun 2026, 12:00:00');
    expect(pushed!.slice(1)).toEqual(['factory', 'Pushed a branch to sandbox', 'branch: factory/42, commands: npm test && npm run lint, skipped: none']);
    expect(created!.slice(1)).toEqual(['setup', 'Created the first account ana', '']);

    const links = screen.getAllByRole('link').filter((link) => link !== exportLink());
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['job-abcdef12', '#/jobs/abcdef1234567890']]);
  });

  it('asks for what was typed in the search box, without the spaces around it', async () => {
    const api = fakeApi({ 'GET /api/audit': none, ...INTEGRITY_ROUTES });
    const user = setupUser();
    render(<Audit />);

    await user.type(screen.getByLabelText('Search'), ' job cancel ');
    await askedFor(api, '/api/audit?limit=50&offset=0&q=job+cancel');
    expect(await screen.findByText('Nothing matches these filters.')).toBeTruthy();
    expect(screen.queryByText('Nothing has been recorded yet.')).toBeNull();
  });

  it('asks for what people did, or what the factory did, when Who is chosen', async () => {
    const api = fakeApi({ 'GET /api/audit': none, ...INTEGRITY_ROUTES });
    const user = setupUser();
    render(<Audit />);
    expect(within(screen.getByLabelText('Who')).getAllByRole('option').map((option) => option.textContent)).toEqual(['Everyone', 'People', 'The factory']);

    await user.selectOptions(screen.getByLabelText('Who'), 'People');
    await askedFor(api, '/api/audit?limit=50&offset=0&who=people');
    await user.selectOptions(screen.getByLabelText('Who'), 'The factory');
    await askedFor(api, '/api/audit?limit=50&offset=0&who=factory');
    await user.selectOptions(screen.getByLabelText('Who'), 'Everyone');
    await askedFor(api, '/api/audit?limit=50&offset=0');
  });

  it('asks for a range of days, and sends every filter together', async () => {
    const api = fakeApi({ 'GET /api/audit': none, ...INTEGRITY_ROUTES });
    const user = setupUser();
    render(<Audit />);

    await user.type(screen.getByLabelText('From'), '2026-06-01');
    await askedFor(api, '/api/audit?limit=50&offset=0&from=2026-06-01');
    await user.type(screen.getByLabelText('To'), '2026-06-30');
    await askedFor(api, '/api/audit?limit=50&offset=0&from=2026-06-01&to=2026-06-30');

    await user.selectOptions(screen.getByLabelText('Who'), 'People');
    await user.type(screen.getByLabelText('Search'), 'ana');
    await askedFor(api, '/api/audit?limit=50&offset=0&q=ana&who=people&from=2026-06-01&to=2026-06-30');
    expect(api.unanswered).toEqual([]);
  });

  it('exports the whole log as CSV, or only what the filters match', async () => {
    fakeApi({ 'GET /api/audit': none, ...INTEGRITY_ROUTES });
    const user = setupUser();
    render(<Audit />);

    expect(exportLink().getAttribute('href')).toBe('/api/audit/export?format=csv');
    expect(exportLink().hasAttribute('download')).toBe(true);

    await user.type(screen.getByLabelText('Search'), 'job cancel');
    await user.selectOptions(screen.getByLabelText('Who'), 'The factory');
    await user.type(screen.getByLabelText('From'), '2026-06-01');
    await user.type(screen.getByLabelText('To'), '2026-06-30');

    expect(exportLink().getAttribute('href')).toBe('/api/audit/export?format=csv&q=job+cancel&who=factory&from=2026-06-01&to=2026-06-30');
  });

  it('pages through the log 50 entries at a time, newest first', async () => {
    const api = fakeApi({ 'GET /api/audit': long, ...INTEGRITY_ROUTES });
    const user = setupUser();
    render(<Audit />);

    expect(await screen.findByText('Showing 1 to 50 of 120')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Newer' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('cell', { name: 'user-1' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Older' }));
    await askedFor(api, '/api/audit?limit=50&offset=50');
    expect(await screen.findByRole('cell', { name: 'user-51' })).toBeTruthy();
    expect(screen.getByText('Showing 51 to 100 of 120')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Newer' })).toHaveProperty('disabled', false);

    await user.click(screen.getByRole('button', { name: 'Older' }));
    await askedFor(api, '/api/audit?limit=50&offset=100');
    expect(await screen.findByText('Showing 101 to 120 of 120')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Older' })).toHaveProperty('disabled', true);

    await user.click(screen.getByRole('button', { name: 'Newer' }));
    await askedFor(api, '/api/audit?limit=50&offset=50');
    expect(await screen.findByText('Showing 51 to 100 of 120')).toBeTruthy();
    expect(api.unanswered).toEqual([]);
  });

  it('goes back to the newest entries when a filter changes', async () => {
    const api = fakeApi({ 'GET /api/audit': long, ...INTEGRITY_ROUTES });
    const user = setupUser();
    render(<Audit />);
    await screen.findByText('Showing 1 to 50 of 120');

    await user.click(screen.getByRole('button', { name: 'Older' }));
    await askedFor(api, '/api/audit?limit=50&offset=50');
    await user.selectOptions(screen.getByLabelText('Who'), 'People');
    await askedFor(api, '/api/audit?limit=50&offset=0&who=people');

    await user.click(screen.getByRole('button', { name: 'Older' }));
    await askedFor(api, '/api/audit?limit=50&offset=50&who=people');
    await user.type(screen.getByLabelText('Search'), 'x');
    await askedFor(api, '/api/audit?limit=50&offset=0&q=x&who=people');

    await user.click(screen.getByRole('button', { name: 'Older' }));
    await user.type(screen.getByLabelText('From'), '2026-06-01');
    await askedFor(api, '/api/audit?limit=50&offset=0&q=x&who=people&from=2026-06-01');

    await user.click(screen.getByRole('button', { name: 'Older' }));
    await user.type(screen.getByLabelText('To'), '2026-06-30');
    await askedFor(api, '/api/audit?limit=50&offset=0&q=x&who=people&from=2026-06-01&to=2026-06-30');
  });
});

describe('Audit: tamper evidence', () => {
  const INTEGRITY = 'GET /api/audit/integrity';
  const VERIFY = 'GET /api/audit/verify';
  const CHECKED_AT = AT - 3_600_000;
  const verification = (over: Partial<AuditVerification> = {}): AuditVerification => ({ at: CHECKED_AT, ok: true, entries: 120, firstId: 1, lastId: 120, start: { kind: 'origin', firstId: 1 }, problem: null, against: null, ...over });
  const integrity = (over: Partial<AuditVerification> | null = {}, exported: Partial<AuditIntegrityView['export']> = {}): AuditIntegrityView => ({
    verification: over === null ? null : verification(over),
    export: { ...NOT_CHECKED.export, ...exported },
  });
  const show = async (view: AuditIntegrityView, routes: Record<string, unknown> = {}) => {
    const api = fakeApi({ 'GET /api/audit': none, [INTEGRITY]: view, ...routes });
    const user = setupUser();
    render(<Audit />);
    const card = within(screen.getByRole('region', { name: 'Tamper evidence' }));
    await waitFor(() => expect(card.getByRole('button', { name: 'Check now' })).toHaveProperty('disabled', false));
    return { api, user, card };
  };
  const checkNow = () => screen.getByRole('button', { name: 'Check now' });

  it('shows no status and cannot be checked while it is loading', async () => {
    const pending = deferred<AuditIntegrityView>();
    fakeApi({ 'GET /api/audit': none, [INTEGRITY]: () => pending.promise });
    render(<Audit />);
    const card = within(screen.getByRole('region', { name: 'Tamper evidence' }));

    expect(card.getByRole('heading', { name: 'Tamper evidence' })).toBeTruthy();
    expect(card.queryByRole('status')).toBeNull();
    expect(checkNow()).toHaveProperty('disabled', true);

    pending.resolve(NOT_CHECKED);
    expect((await card.findByRole('status')).textContent).toBe('The audit log has not been checked yet. It is checked a minute after the service starts, and then once a day.');
    expect(checkNow()).toHaveProperty('disabled', false);
  });

  it('says plainly what the chain does not prove', async () => {
    const { card } = await show(NOT_CHECKED);

    expect(card.getByText(/Someone who can write to the database could rewrite the whole chain; only comparing with the exported copy shows that\./)).toBeTruthy();
  });

  it('shows the reason when the server refuses the status', async () => {
    fakeApi({ 'GET /api/audit': none, [INTEGRITY]: refuse(500, 'The status could not be read.') });
    render(<Audit />);

    expect((await within(screen.getByRole('region', { name: 'Tamper evidence' })).findByRole('alert')).textContent).toBe('The status could not be read.');
    expect(checkNow()).toHaveProperty('disabled', true);
  });

  it('says that every entry checks out, how many, and when that was checked', async () => {
    const { card, api } = await show(integrity());

    expect(card.getByRole('status').textContent).toBe(`All 120 entries check out. Checked ${when(CHECKED_AT)}.`);
    expect(card.queryByRole('alert')).toBeNull();
    // Looking at the screen does not start a check.
    expect(api.sent(VERIFY)).toEqual([]);
    expect(api.unanswered).toEqual([]);
  });

  it('says where a log starts after the retention policy removed entries', async () => {
    const { card } = await show(integrity({ entries: 80, firstId: 41, start: { kind: 'pruned', firstId: 41, removed: 40, removedAt: AT, interrupted: false } }));

    expect(card.getByRole('status').textContent).toContain('All 80 entries check out. The log starts at entry 41; 40 earlier entries were removed under the retention policy on 15 Jun 2026.');
  });

  it('says what is wrong and at which entry, as an alert', async () => {
    const { card } = await show(integrity({ ok: false, start: null, problem: { kind: 'edited', id: 12 } }));

    expect(card.getByRole('alert').textContent).toBe(`Entry 12 does not match its hash: it was changed after it was written. Checked ${when(CHECKED_AT)}.`);
    expect(card.queryByRole('status')).toBeNull();
  });

  it('checks now when asked, and shows the new result', async () => {
    const { card, user, api } = await show(NOT_CHECKED, { [VERIFY]: integrity({ at: AT, entries: 3 }) });

    await user.click(checkNow());

    expect((await card.findByText(/All 3 entries check out\./)).textContent).toBe(`All 3 entries check out. Checked ${when(AT)}.`);
    expect(api.sent(VERIFY)).toEqual([{ method: 'GET', path: '/api/audit/verify', body: undefined }]);
    expect(api.unanswered).toEqual([]);
  });

  it('cannot be asked twice while a check is running', async () => {
    const pending = deferred<AuditIntegrityView>();
    const { card, user, api } = await show(NOT_CHECKED, { [VERIFY]: () => pending.promise });

    await user.click(checkNow());
    const checking = card.getByRole('button', { name: 'Checking' });
    expect(checking).toHaveProperty('disabled', true);
    await user.click(checking);
    expect(api.sent(VERIFY)).toHaveLength(1);

    pending.resolve(integrity({ ok: false, start: null, problem: { kind: 'gap', id: 9, previousId: 6 } }));
    expect((await card.findByRole('alert')).textContent).toContain('Entries 7 to 8 are missing.');
    expect(checkNow()).toHaveProperty('disabled', false);
  });

  it('shows the reason when the server refuses a check, and keeps the last result', async () => {
    const { card, user } = await show(integrity(), { [VERIFY]: refuse(500, 'The database is busy.') });

    await user.click(checkNow());

    expect((await card.findByRole('alert')).textContent).toBe('The database is busy.');
    expect(card.getByRole('status').textContent).toContain('All 120 entries check out.');
    expect(checkNow()).toHaveProperty('disabled', false);
  });

  it('says the log is not exported, and how an administrator sets a folder, when none is set', async () => {
    const { card } = await show(integrity());

    expect(card.getByText('The log is not exported. An administrator can set an export folder on the server with the admin command: factory set-audit-export <folder>')).toBeTruthy();
    // The folder is a path on the server: it is shown here, never set here.
    expect(card.queryByRole('textbox')).toBeNull();
  });

  it('shows where the log is exported and when it last was', async () => {
    const { card } = await show(integrity({ against: { folder: '/mnt/audit', files: 2, entries: 118 } }, { folder: '/mnt/audit', lastExport: { at: CHECKED_AT, lastId: 118, entries: 6, files: 1 }, lastRunAt: CHECKED_AT }));

    expect(card.getByRole('status').textContent).toContain('The database agrees with the 118 entries exported to /mnt/audit.');
    expect(card.getByText(/Exported once a day to/).textContent).toBe(`Exported once a day to /mnt/audit. Last exported ${when(CHECKED_AT)}, up to entry 118.`);
    expect(card.queryByRole('alert')).toBeNull();
  });

  it('says so when nothing has been exported to the folder yet', async () => {
    const { card } = await show(integrity({}, { folder: '/mnt/audit' }));

    expect(card.getByText(/Exported once a day to/).textContent).toBe('Exported once a day to /mnt/audit. Nothing has been exported there yet.');
  });

  it('shows a failed export as an alert, with the reason', async () => {
    const { card } = await show(integrity({}, { folder: '/mnt/audit', failure: { at: CHECKED_AT, message: 'The export folder /mnt/audit cannot be read: it is not there.' } }));

    expect(card.getByRole('alert').textContent).toBe(`The last export failed, ${when(CHECKED_AT)}: The export folder /mnt/audit cannot be read: it is not there.`);
    // The check of the chain is still shown as it was.
    expect(card.getByRole('status').textContent).toContain('All 120 entries check out.');
  });
});

describe('Audit: a run of the reference suite', () => {
  it('links the entry of a run to the run on the Validation screen', async () => {
    const run: AuditEntryView = { id: 9, at: AT, actor: 'admin-command', action: 'reference-suite.run', target: 'Contoso Labs/Sigil Reference', detail: { runId: 'gywjx', ranBy: 'olga', passed: true, reportSha256: 'ab'.repeat(32) } };
    fakeApi({ 'GET /api/audit': { entries: [run, ...entries], total: 4 }, ...INTEGRITY_ROUTES });
    render(<Audit />);

    const row = await screen.findByRole('row', { name: /Ran the reference suite/ });
    expect(within(row).getByRole('link', { name: 'Run gywjx of the reference suite' }).getAttribute('href')).toBe('#/validation/gywjx');
    // No other entry has a link to a run.
    expect(screen.getAllByRole('link', { name: /of the reference suite/ })).toHaveLength(1);
  });
});
