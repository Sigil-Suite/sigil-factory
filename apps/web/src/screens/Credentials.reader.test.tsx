// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS, type CredentialsView, type CredentialTestResult, type CredentialView, type ReaderAccessView, type ReaderView } from '@sigil-factory/shared';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { deferred, fakeApi, refuse, renderAs, setupUser } from '../testing.js';
import { CHECKING_POLL_MS, Credentials } from './Credentials.js';

const DAY_MS = 86_400_000;
const CHANGED_AT = new Date(2023, 10, 14, 22, 13).getTime();
const TENANT = '11111111-2222-4333-8444-555555555555';
const CLIENT = '66666666-7777-4888-9999-000000000000';
const OWNER = 'Reader (reader@example.com)';

const credential = (name: string, over: Partial<CredentialView> = {}): CredentialView => ({ name, stored: false, hint: '', readable: true, updatedAt: null, expiresAt: null, ...over });
const storedReader = (over: Partial<CredentialView> = {}) => credential('azure-devops-reader', { stored: true, hint: 'QRST', updatedAt: CHANGED_AT, ...over });

const READ_ONLY: ReaderAccessView = { state: 'read-only', owner: OWNER, message: 'Its scopes do not let it change work items or code.', checkedAt: CHANGED_AT };
const CAN_WRITE: ReaderAccessView = { state: 'can-write', owner: OWNER, message: 'The token can write: its scopes let it change work items and code.', checkedAt: CHANGED_AT };
const asPat = (access: ReaderAccessView): ReaderView => ({ kind: 'pat', servicePrincipal: null, access });

/** The factory's own token stored, and the reader as given. */
const view = (reader: CredentialView = credential('azure-devops-reader'), shown: ReaderView | null = null, over: Partial<CredentialsView> = {}): CredentialsView => ({
  available: true,
  organizationUrl: 'https://dev.azure.com/test-org',
  credentials: [credential('azure-devops-pat', { stored: true, hint: 'alue', updatedAt: CHANGED_AT }), credential('azure-devops-service-principal'), reader, credential('claude-api-key')],
  claudeChoice: 'auto',
  claudeInUse: null,
  azureDevOpsChoice: 'pat',
  azureDevOpsInUse: 'azure-devops-pat',
  servicePrincipal: null,
  reader: shown,
  factory: { running: true, reason: null },
  ...over,
});

const readerCard = () => screen.findByRole('region', { name: 'Azure DevOps reader' });
const held = (element: HTMLElement) => [(element as HTMLButtonElement).disabled, element.title];

describe('the reader card', () => {
  it('waits for the server, then offers only to store a reader while none is stored', async () => {
    const pending = deferred<CredentialsView>();
    fakeApi({ 'GET /api/credentials': () => pending.promise });
    renderAs('admin', <Credentials />);

    expect(screen.getByText('Loading.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Azure DevOps reader' })).toBeNull();
    pending.resolve(view());

    const region = within(await readerCard());
    expect(region.getByText('Not stored')).toBeTruthy();
    expect(region.getByText(/used only by discovery to read other repos, work items, wikis and pipeline runs, and never given to an agent: a personal access token with only Code \(Read\), Work Items \(Read\), Wiki \(Read\) and Build \(Read\)/)).toBeTruthy();
    expect(region.getByRole('button', { name: 'Store a reader credential' })).toHaveProperty('disabled', false);
    expect(region.queryByRole('button', { name: 'Test the reader credential' })).toBeNull();
    expect(region.queryByText('Kind')).toBeNull();
  });

  it('is not shown when the server refuses the load', async () => {
    fakeApi({ 'GET /api/credentials': refuse(500, 'The credentials could not be read.') });
    renderAs('admin', <Credentials />);

    expect((await screen.findByRole('alert')).textContent).toBe('The credentials could not be read.');
    expect(screen.queryByRole('region', { name: 'Azure DevOps reader' })).toBeNull();
  });

  it('shows a token with no write access found by its kind, owner, last characters and expiry, without a warning, and never calls it read-only', async () => {
    const expiresAt = Date.now() + 60 * DAY_MS;
    fakeApi({ 'GET /api/credentials': view(storedReader({ expiresAt }), asPat(READ_ONLY)) });
    renderAs('admin', <Credentials />);

    const region = within(await readerCard());
    expect(region.getByText('No write access found')).toBeTruthy();
    expect(region.getByText('Personal access token')).toBeTruthy();
    expect(region.getByText(OWNER)).toBeTruthy();
    expect(region.getByText('…QRST')).toBeTruthy();
    expect(region.getByText(READ_ONLY.message)).toBeTruthy();
    expect(region.queryByRole('alert')).toBeNull();
    expect(region.queryByText(/read-only/i)).toBeNull();
    for (const name of ['Test the reader credential', 'Replace the reader credential', 'Delete the reader credential']) {
      expect(region.getByRole('button', { name })).toHaveProperty('disabled', false);
    }
  });

  it('warns of a token that expires within two weeks, as it warns of the factory’s own', async () => {
    fakeApi({ 'GET /api/credentials': view(storedReader({ expiresAt: Date.now() + 5 * DAY_MS - 60_000 }), asPat(READ_ONLY)) });
    renderAs('admin', <Credentials />);

    expect(within(await readerCard()).getByText('Expires in 5 days')).toBeTruthy();
  });

  it('flags a reader that can write, saying what it can do, and keeps it', async () => {
    fakeApi({ 'GET /api/credentials': view(storedReader(), asPat(CAN_WRITE)) });
    renderAs('admin', <Credentials />);

    const region = within(await readerCard());
    expect(region.getByText('Can write')).toBeTruthy();
    expect(region.getByRole('alert').textContent).toBe(CAN_WRITE.message);
    expect(region.queryByText('No write access found')).toBeNull();
  });

  it('shows a service principal by its IDs, and that its access is still being checked', async () => {
    const checking: ReaderAccessView = { state: 'checking', owner: null, message: 'Checking whether it can write.', checkedAt: null };
    fakeApi({ 'GET /api/credentials': view(storedReader({ hint: 't~Zz' }), { kind: 'service-principal', servicePrincipal: { tenantId: TENANT, clientId: CLIENT, method: 'secret', thumbprint: null, subject: null }, access: checking }) });
    renderAs('admin', <Credentials />);

    const region = within(await readerCard());
    expect(region.getByText('Service principal')).toBeTruthy();
    expect(region.getByText(TENANT)).toBeTruthy();
    expect(region.getByText(CLIENT)).toBeTruthy();
    expect(region.getByText('A client secret ending in …t~Zz')).toBeTruthy();
    expect(region.getByText('Checking access')).toBeTruthy();
    expect(region.getByText('Not known yet')).toBeTruthy();
    expect(region.getByText('Checking whether it can write.')).toBeTruthy();
  });

  it('reads the screen again while its access is being checked, shows what was found, and then stops', async () => {
    const checking: ReaderAccessView = { state: 'checking', owner: null, message: 'Checking whether it can write.', checkedAt: null };
    let asked = 0;
    const api = fakeApi({ 'GET /api/credentials': () => view(storedReader(), asPat(++asked < 3 ? checking : READ_ONLY)) });
    renderAs('admin', <Credentials />);

    const region = within(await readerCard());
    expect(region.getByText('Checking access')).toBeTruthy();
    expect(await region.findByText('No write access found', undefined, { timeout: 4 * CHECKING_POLL_MS })).toBeTruthy();
    const reads = api.sent('GET /api/credentials').length;
    expect(reads).toBe(3);
    await new Promise((resolve) => setTimeout(resolve, 2 * CHECKING_POLL_MS));
    expect(api.sent('GET /api/credentials')).toHaveLength(reads);
  });

  it('says when its access could not be told', async () => {
    const unknown: ReaderAccessView = { state: 'unknown', owner: null, message: 'Whether it can write could not be told: Azure DevOps could not be reached.', checkedAt: CHANGED_AT };
    fakeApi({ 'GET /api/credentials': view(storedReader(), asPat(unknown)) });
    renderAs('admin', <Credentials />);

    const region = within(await readerCard());
    expect(region.getByText('Access not known')).toBeTruthy();
    expect(region.getByText(unknown.message)).toBeTruthy();
  });

  it('stores a token with its kind, expiry day and the password, then shows what its check found and not the token', async () => {
    const api = fakeApi({ 'GET /api/credentials': view(), 'POST /api/credentials/azure-devops-reader': view(storedReader(), asPat(CAN_WRITE)) });
    const user = setupUser();
    renderAs('admin', <Credentials />);

    const region = within(await readerCard());
    await user.click(region.getByRole('button', { name: 'Store a reader credential' }));
    expect(region.getByRole('radio', { name: 'A personal access token' })).toHaveProperty('checked', true);
    expect(region.getByLabelText('Personal access token')).toHaveProperty('type', 'password');
    await user.type(region.getByLabelText('Personal access token'), 'test-reader-token');
    await user.type(region.getByLabelText('Expiry date, if it has one (optional)'), '2027-03-01');
    await user.type(region.getByLabelText('Your password, to confirm'), 'test-password');
    await user.click(region.getByRole('button', { name: 'Store' }));

    expect(await region.findByText('Can write')).toBeTruthy();
    expect(api.sent('POST /api/credentials/azure-devops-reader')).toEqual([
      { method: 'POST', path: '/api/credentials/azure-devops-reader', body: { kind: 'pat', value: 'test-reader-token', expiresOn: '2027-03-01', password: 'test-password' } },
    ]);
    expect(document.body.textContent).not.toContain('test-reader-token');
    expect(api.unanswered).toEqual([]);
  });

  it('stores a service principal with the boxes the factory’s own takes', async () => {
    const api = fakeApi({ 'GET /api/credentials': view(), 'POST /api/credentials/azure-devops-reader': view(storedReader(), asPat(READ_ONLY)) });
    const user = setupUser();
    renderAs('admin', <Credentials />);

    const region = within(await readerCard());
    await user.click(region.getByRole('button', { name: 'Store a reader credential' }));
    await user.click(region.getByRole('radio', { name: 'A service principal' }));
    expect(region.queryByLabelText('Personal access token')).toBeNull();
    await user.type(region.getByLabelText('Directory (tenant) ID'), TENANT);
    await user.type(region.getByLabelText('Application (client) ID'), CLIENT);
    await user.type(region.getByLabelText('Client secret (its value, not its ID)'), 'test-secret-value');
    await user.type(region.getByLabelText('Your password, to confirm'), 'test-password');
    await user.click(region.getByRole('button', { name: 'Store' }));

    expect(await region.findByText('No write access found')).toBeTruthy();
    expect(api.sent('POST /api/credentials/azure-devops-reader')).toEqual([
      { method: 'POST', path: '/api/credentials/azure-devops-reader', body: { kind: 'service-principal', tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: 'test-secret-value', secretExpiresOn: null, password: 'test-password' } },
    ]);
  });

  it('shows the reason when the server refuses to store it, and keeps the form open', async () => {
    fakeApi({ 'GET /api/credentials': view(), 'POST /api/credentials/azure-devops-reader': refuse(400, 'A token is one line. Nothing was stored.') });
    const user = setupUser();
    renderAs('admin', <Credentials />);

    const region = within(await readerCard());
    await user.click(region.getByRole('button', { name: 'Store a reader credential' }));
    await user.type(region.getByLabelText('Personal access token'), 'test-reader-token');
    await user.type(region.getByLabelText('Your password, to confirm'), 'test-password');
    await user.click(region.getByRole('button', { name: 'Store' }));

    expect((await region.findByRole('alert')).textContent).toBe('A token is one line. Nothing was stored.');
    expect(region.getByLabelText('Personal access token')).toHaveProperty('value', 'test-reader-token');
    expect(region.getByText('Not stored')).toBeTruthy();
  });

  it('starts a replacement as the kind that is stored, never from its secret', async () => {
    fakeApi({ 'GET /api/credentials': view(storedReader(), { kind: 'service-principal', servicePrincipal: { tenantId: TENANT, clientId: CLIENT, method: 'secret', thumbprint: null, subject: null }, access: READ_ONLY }) });
    const user = setupUser();
    renderAs('admin', <Credentials />);

    const region = within(await readerCard());
    await user.click(region.getByRole('button', { name: 'Replace the reader credential' }));

    expect(region.getByRole('radio', { name: 'A service principal' })).toHaveProperty('checked', true);
    expect(region.getByLabelText('Application (client) ID')).toHaveProperty('value', CLIENT);
    expect(region.getByLabelText('Client secret (its value, not its ID)')).toHaveProperty('value', '');
  });

  it('tests it, showing the warning the check found', async () => {
    const api = fakeApi({
      'GET /api/credentials': view(storedReader(), asPat(CAN_WRITE)),
      'POST /api/credentials/azure-devops-reader/test': { outcome: 'passed', message: `Azure DevOps accepted it as ${OWNER}. Warning: ${CAN_WRITE.message}` } satisfies CredentialTestResult,
    });
    const user = setupUser();
    renderAs('admin', <Credentials />);

    const region = within(await readerCard());
    await user.click(region.getByRole('button', { name: 'Test the reader credential' }));

    expect((await region.findByRole('status')).textContent).toBe(`Test passed Azure DevOps accepted it as ${OWNER}. Warning: ${CAN_WRITE.message}`);
    expect(api.sent('POST /api/credentials/azure-devops-reader/test')).toHaveLength(1);
  });

  it('deletes it after asking for the password, saying discovery then has nothing to read with', async () => {
    const api = fakeApi({ 'GET /api/credentials': view(storedReader(), asPat(READ_ONLY)), 'POST /api/credentials/azure-devops-reader/delete': view() });
    const user = setupUser();
    renderAs('admin', <Credentials />);

    const region = within(await readerCard());
    await user.click(region.getByRole('button', { name: 'Delete the reader credential' }));
    expect(region.getByText('Delete the reader credential? Discovery has nothing to read with until another is stored. This cannot be undone.')).toBeTruthy();
    await user.type(region.getByLabelText('Your password, to confirm'), 'test-password');
    await user.click(region.getByRole('button', { name: 'Delete' }));

    expect(await region.findByText('Not stored')).toBeTruthy();
    expect(api.sent('POST /api/credentials/azure-devops-reader/delete')).toEqual([{ method: 'POST', path: '/api/credentials/azure-devops-reader/delete', body: { password: 'test-password' } }]);
  });

  it.each(['viewer', 'operator'] as const)('shows a %s the reader and what it can do, with storing, replacing and deleting it disabled and why', async (role) => {
    const api = fakeApi({ 'GET /api/credentials': view(storedReader(), asPat(CAN_WRITE)) });
    const user = setupUser();
    renderAs(role, <Credentials />);

    const region = within(await readerCard());
    expect(region.getByText('Can write')).toBeTruthy();
    expect(region.getByText(OWNER)).toBeTruthy();
    for (const name of ['Replace the reader credential', 'Delete the reader credential']) {
      expect(held(region.getByRole('button', { name })), name).toEqual([true, ROLE_REFUSALS.admin]);
      await user.click(region.getByRole('button', { name }));
    }
    expect(screen.queryByLabelText('Your password, to confirm')).toBeNull();
    expect(held(region.getByRole('button', { name: 'Test the reader credential' }))).toEqual(role === 'viewer' ? [true, ROLE_REFUSALS.operator] : [false, '']);
    expect(api.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it.each(['viewer', 'operator'] as const)('does not let a %s store a reader, and says why', async (role) => {
    fakeApi({ 'GET /api/credentials': view() });
    renderAs(role, <Credentials />);

    expect(held(within(await readerCard()).getByRole('button', { name: 'Store a reader credential' }))).toEqual([true, ROLE_REFUSALS.admin]);
  });
});
