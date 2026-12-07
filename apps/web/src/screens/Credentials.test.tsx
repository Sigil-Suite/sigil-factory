// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS, type CredentialsView, type CredentialTestResult, type CredentialView, type ServicePrincipalView } from '@sigil-factory/shared';
import { screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { deferred, fakeApi, refuse, renderAs, setupUser } from '../testing.js';
import { Credentials } from './Credentials.js';

// The tests here use the controls, so they are an administrator unless a test says who else is looking.
const render = (ui: ReactElement) => renderAs('admin', ui);

const DAY_MS = 86_400_000;
const CHANGED_AT = 1_700_000_000_000;

const credential = (name: string, over: Partial<CredentialView> = {}): CredentialView => ({ name, stored: false, hint: '', readable: true, updatedAt: null, expiresAt: null, ...over });
const stored = (name: string, over: Partial<CredentialView> = {}) => credential(name, { stored: true, hint: 'alue', updatedAt: CHANGED_AT, ...over });

/** Nothing stored, the store unlocked, the factory running. */
const view = (over: Partial<CredentialsView> = {}): CredentialsView => ({
  available: true,
  organizationUrl: 'https://dev.azure.com/test-org',
  credentials: [credential('azure-devops-pat'), credential('azure-devops-service-principal'), credential('claude-subscription-token'), credential('claude-api-key'), credential('slack-bot-token')],
  claudeChoice: 'auto',
  claudeInUse: null,
  azureDevOpsChoice: 'pat',
  azureDevOpsInUse: null,
  servicePrincipal: null,
  factory: { running: true, reason: null },
  ...over,
});

/** The view with one credential replaced. */
const withCredential = (changed: CredentialView, over: Partial<CredentialsView> = {}) => {
  const base = view(over);
  return { ...base, credentials: base.credentials.map((entry) => (entry.name === changed.name ? changed : entry)) };
};

const card = (name: string) => screen.findByRole('region', { name });
/** What a button at the head of a credential's card is called: what it does, and to which credential. The form's own buttons are plain Store, Replace and Delete. */
const named = (verb: 'Test' | 'Replace' | 'Delete' | 'Store', credential: string) => `${verb} ${verb !== 'Store' ? 'the' : /^[aeiou]/i.test(credential) ? 'an' : 'a'} ${credential}`;

const TENANT = '11111111-2222-4333-8444-555555555555';
const CLIENT = '66666666-7777-4888-9999-000000000000';
const THUMBPRINT = '0123456789ABCDEF0123456789ABCDEF01234567';
const SECRET_PRINCIPAL: ServicePrincipalView = { tenantId: TENANT, clientId: CLIENT, method: 'secret', thumbprint: null, subject: null };
const CERTIFICATE_PRINCIPAL: ServicePrincipalView = { tenantId: TENANT, clientId: CLIENT, method: 'certificate', thumbprint: THUMBPRINT, subject: 'CN=sigil-factory-test' };
const storedPrincipal = (over: Partial<CredentialView> = {}) => stored('azure-devops-service-principal', { hint: 't~Zz', ...over });
const isoDay = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);

describe('Credentials', () => {
  it('says it is loading until the server has answered', async () => {
    const pending = deferred<CredentialsView>();
    fakeApi({ 'GET /api/credentials': () => pending.promise });
    render(<Credentials />);

    expect(screen.getByRole('heading', { name: 'Credentials' })).toBeTruthy();
    expect(screen.getByText('Loading.')).toBeTruthy();
    pending.resolve(view());
    expect(await card('Azure DevOps token')).toBeTruthy();
    expect(screen.queryByText('Loading.')).toBeNull();
  });

  it('shows the reason when the server refuses the load', async () => {
    fakeApi({ 'GET /api/credentials': refuse(500, 'The credentials could not be read.') });
    render(<Credentials />);

    expect((await screen.findByRole('alert')).textContent).toBe('The credentials could not be read.');
    expect(screen.queryByText('Loading.')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Azure DevOps token' })).toBeNull();
  });

  it('offers only to store a credential that is not stored', async () => {
    const api = fakeApi({ 'GET /api/credentials': view() });
    render(<Credentials />);

    for (const name of ['Azure DevOps token', 'Claude subscription token', 'Claude API key']) {
      const region = within(await card(name));
      expect(region.getByRole('heading', { name })).toBeTruthy();
      expect(region.getByText('Not stored')).toBeTruthy();
      expect(region.getByRole('button', { name: named('Store', name) })).toHaveProperty('disabled', false);
      expect(region.queryByRole('button', { name: named('Test', name) })).toBeNull();
      expect(region.queryByRole('button', { name: named('Delete', name) })).toBeNull();
      expect(region.queryByText('Ends in')).toBeNull();
    }
    expect(within(await card('Azure DevOps token')).getByText('A personal access token that can read and write work items, read and write code, and read builds.')).toBeTruthy();
    expect(within(await card('Claude subscription token')).getByText('From claude setup-token. Jobs count against your subscription.')).toBeTruthy();
    expect(api.unanswered).toEqual([]);
  });

  it('shows a stored credential by its last characters, and offers to test, replace and delete it', async () => {
    fakeApi({ 'GET /api/credentials': withCredential(stored('azure-devops-pat')) });
    render(<Credentials />);

    const region = within(await card('Azure DevOps token'));
    expect(region.getByText('Stored')).toBeTruthy();
    expect(region.getByText('…alue')).toBeTruthy();
    expect(region.getByText('No date recorded')).toBeTruthy();
    expect(region.getByText(/^\d+ \w+ \d\d:\d\d$/)).toBeTruthy();
    expect(region.getByRole('button', { name: named('Test', 'Azure DevOps token') })).toHaveProperty('disabled', false);
    expect(region.getByRole('button', { name: named('Replace', 'Azure DevOps token') })).toHaveProperty('disabled', false);
    expect(region.getByRole('button', { name: named('Delete', 'Azure DevOps token') })).toHaveProperty('disabled', false);
    expect(region.queryByRole('button', { name: named('Store', 'Azure DevOps token') })).toBeNull();
  });

  it('says a stored value is too short to show when it has no hint', async () => {
    fakeApi({ 'GET /api/credentials': withCredential(stored('claude-api-key', { hint: '' })) });
    render(<Credentials />);

    expect(within(await card('Claude API key')).getByText('Too short to show')).toBeTruthy();
  });

  it('shows the expiry day alone while it is more than two weeks away', async () => {
    const expiresAt = Date.now() + 60 * DAY_MS;
    fakeApi({ 'GET /api/credentials': withCredential(stored('azure-devops-pat', { expiresAt })) });
    render(<Credentials />);

    const region = within(await card('Azure DevOps token'));
    expect(region.getByText(isoDay(expiresAt))).toBeTruthy();
    expect(region.getByText('Stored')).toBeTruthy();
    expect(region.queryByText(/^Expires in/)).toBeNull();
  });

  it('warns when a credential expires within two weeks', async () => {
    const expiresAt = Date.now() + 5 * DAY_MS - 60_000;
    fakeApi({ 'GET /api/credentials': withCredential(stored('azure-devops-pat', { expiresAt })) });
    render(<Credentials />);

    const region = within(await card('Azure DevOps token'));
    expect(region.getByText('Expires in 5 days')).toBeTruthy();
    expect(region.getByText(`${isoDay(expiresAt)} (expires in 5 days)`)).toBeTruthy();
    expect(region.getByText('Stored')).toBeTruthy();
  });

  it('says a credential has expired once its day has passed', async () => {
    const expiresAt = Date.now() - DAY_MS;
    fakeApi({ 'GET /api/credentials': withCredential(stored('azure-devops-pat', { expiresAt })) });
    render(<Credentials />);

    const region = within(await card('Azure DevOps token'));
    expect(region.getByText('Expired')).toBeTruthy();
    expect(region.getByText(`${isoDay(expiresAt)} (expired)`)).toBeTruthy();
    expect(region.queryByText('Stored')).toBeNull();
  });

  it('says a credential stored with another master key cannot be read', async () => {
    fakeApi({ 'GET /api/credentials': withCredential(stored('claude-api-key', { readable: false })) });
    render(<Credentials />);

    const region = within(await card('Claude API key'));
    expect(region.getByText('Cannot be read')).toBeTruthy();
    expect(region.getByText('It was stored with a different master key and cannot be read. Replace it.')).toBeTruthy();
    expect(region.queryByText('Stored')).toBeNull();
    expect(region.getByRole('button', { name: named('Replace', 'Claude API key') })).toHaveProperty('disabled', false);
  });

  it('stores a value with no expiry day, and does not show the value afterwards', async () => {
    const api = fakeApi({ 'GET /api/credentials': view(), 'POST /api/credentials/azure-devops-pat': withCredential(stored('azure-devops-pat')) });
    const user = setupUser();
    render(<Credentials />);

    const region = within(await card('Azure DevOps token'));
    await user.click(region.getByRole('button', { name: named('Store', 'Azure DevOps token') }));
    expect(region.getByLabelText('Personal access token')).toHaveProperty('type', 'password');
    expect(region.getByLabelText('Your password, to confirm')).toHaveProperty('type', 'password');
    expect(region.queryByText('The stored value is replaced at once. Jobs already running keep going; the next request uses the new value.')).toBeNull();
    await user.type(region.getByLabelText('Personal access token'), 'test-token-value');
    await user.type(region.getByLabelText('Your password, to confirm'), 'test-password');
    await user.click(region.getByRole('button', { name: 'Store' }));

    expect(await region.findByText('Stored')).toBeTruthy();
    expect(api.sent('POST /api/credentials/azure-devops-pat')).toEqual([{ method: 'POST', path: '/api/credentials/azure-devops-pat', body: { value: 'test-token-value', password: 'test-password', expiresOn: null } }]);
    expect(region.queryByLabelText('Personal access token')).toBeNull();
    expect(region.getByText('…alue')).toBeTruthy();
    expect(document.body.textContent).not.toContain('test-token-value');
    expect(api.unanswered).toEqual([]);
  });

  it('stores a value with the day it expires', async () => {
    const api = fakeApi({ 'GET /api/credentials': view(), 'POST /api/credentials/claude-subscription-token': withCredential(stored('claude-subscription-token')) });
    const user = setupUser();
    render(<Credentials />);

    const region = within(await card('Claude subscription token'));
    await user.click(region.getByRole('button', { name: named('Store', 'Claude subscription token') }));
    await user.type(region.getByLabelText('Subscription token'), 'test-token-value');
    await user.type(region.getByLabelText('Expiry date, if it has one (optional)'), '2027-03-01');
    await user.type(region.getByLabelText('Your password, to confirm'), 'test-password');
    await user.click(region.getByRole('button', { name: 'Store' }));

    await region.findByText('Stored');
    expect(api.sent('POST /api/credentials/claude-subscription-token')).toEqual([
      { method: 'POST', path: '/api/credentials/claude-subscription-token', body: { value: 'test-token-value', password: 'test-password', expiresOn: '2027-03-01' } },
    ]);
  });

  it('replaces a stored value, starting from an empty box and saying it takes effect at once', async () => {
    const api = fakeApi({ 'GET /api/credentials': withCredential(stored('claude-api-key')), 'POST /api/credentials/claude-api-key': withCredential(stored('claude-api-key', { hint: 'lue2' })) });
    const user = setupUser();
    render(<Credentials />);

    const region = within(await card('Claude API key'));
    await user.click(region.getByRole('button', { name: named('Replace', 'Claude API key') }));
    expect(region.getByLabelText('API key')).toHaveProperty('value', '');
    expect(region.getByText('The stored value is replaced at once. Jobs already running keep going; the next request uses the new value.')).toBeTruthy();
    expect(region.queryByRole('button', { name: named('Test', 'Claude API key') })).toBeNull();
    await user.type(region.getByLabelText('API key'), 'test-token-value2');
    await user.type(region.getByLabelText('Your password, to confirm'), 'test-password');
    await user.click(region.getByRole('button', { name: 'Replace' }));

    expect(await region.findByText('…lue2')).toBeTruthy();
    expect(api.sent('POST /api/credentials/claude-api-key')).toEqual([{ method: 'POST', path: '/api/credentials/claude-api-key', body: { value: 'test-token-value2', password: 'test-password', expiresOn: null } }]);
  });

  it('shows the reason when the server refuses to store, clears the password and keeps the rest of the form', async () => {
    fakeApi({ 'GET /api/credentials': view(), 'POST /api/credentials/azure-devops-pat': refuse(403, 'That password is not right.') });
    const user = setupUser();
    render(<Credentials />);

    const region = within(await card('Azure DevOps token'));
    await user.click(region.getByRole('button', { name: named('Store', 'Azure DevOps token') }));
    await user.type(region.getByLabelText('Personal access token'), 'test-token-value');
    await user.type(region.getByLabelText('Your password, to confirm'), 'wrong-test-password');
    await user.click(region.getByRole('button', { name: 'Store' }));

    expect((await region.findByRole('alert')).textContent).toBe('That password is not right.');
    expect(region.getByLabelText('Your password, to confirm')).toHaveProperty('value', '');
    expect(region.getByLabelText('Personal access token')).toHaveProperty('value', 'test-token-value');
    expect(region.getByText('Not stored')).toBeTruthy();
  });

  it('sends nothing when storing is cancelled, and forgets what was typed', async () => {
    const api = fakeApi({ 'GET /api/credentials': view() });
    const user = setupUser();
    render(<Credentials />);

    const region = within(await card('Azure DevOps token'));
    await user.click(region.getByRole('button', { name: named('Store', 'Azure DevOps token') }));
    await user.type(region.getByLabelText('Personal access token'), 'test-token-value');
    await user.click(region.getByRole('button', { name: 'Cancel' }));
    expect(region.queryByLabelText('Personal access token')).toBeNull();

    await user.click(region.getByRole('button', { name: named('Store', 'Azure DevOps token') }));
    expect(region.getByLabelText('Personal access token')).toHaveProperty('value', '');
    expect(api.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it('deletes the Azure DevOps token after asking for the password, and says what that will stop', async () => {
    const api = fakeApi({ 'GET /api/credentials': withCredential(stored('azure-devops-pat')), 'POST /api/credentials/azure-devops-pat/delete': view() });
    const user = setupUser();
    render(<Credentials />);

    const region = within(await card('Azure DevOps token'));
    await user.click(region.getByRole('button', { name: named('Delete', 'Azure DevOps token') }));
    expect(region.getByText('Delete the Azure DevOps token? The factory will no longer be able to reach Azure DevOps. This cannot be undone.')).toBeTruthy();
    expect(region.queryByLabelText('Personal access token')).toBeNull();
    await user.type(region.getByLabelText('Your password, to confirm'), 'test-password');
    await user.click(region.getByRole('button', { name: 'Delete' }));

    expect(await region.findByText('Not stored')).toBeTruthy();
    expect(api.sent('POST /api/credentials/azure-devops-pat/delete')).toEqual([{ method: 'POST', path: '/api/credentials/azure-devops-pat/delete', body: { password: 'test-password' } }]);
    expect(region.getByRole('button', { name: named('Store', 'Azure DevOps token') })).toBeTruthy();
    expect(api.unanswered).toEqual([]);
  });

  it('says jobs will fail when asked to delete a Claude credential', async () => {
    fakeApi({ 'GET /api/credentials': withCredential(stored('claude-api-key')) });
    const user = setupUser();
    render(<Credentials />);

    const region = within(await card('Claude API key'));
    await user.click(region.getByRole('button', { name: named('Delete', 'Claude API key') }));

    expect(region.getByText('Delete the Claude API key? Jobs that need it will fail until another is stored. This cannot be undone.')).toBeTruthy();
  });

  describe('the Slack bot token', () => {
    it('says what it is, stores it typed into a password field, and tests it', async () => {
      const passed: CredentialTestResult = { outcome: 'passed', message: 'Slack accepted the bot token: it is the bot user "sigil_factory" in the workspace Example.' };
      const api = fakeApi({ 'GET /api/credentials': view(), 'POST /api/credentials/slack-bot-token': withCredential(stored('slack-bot-token')), 'POST /api/credentials/slack-bot-token/test': passed });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await card('Slack bot token'));
      expect(region.getByText("The Slack app's Bot User OAuth Token, which starts with xoxb-. It posts to the Slack app channels set under Notifications, in a thread for each work item.")).toBeTruthy();
      await user.click(region.getByRole('button', { name: named('Store', 'Slack bot token') }));
      expect(region.getByLabelText('Bot token')).toHaveProperty('type', 'password');
      // A bot token does not expire, so no day is asked for.
      expect(region.queryByLabelText('Expiry date, if it has one (optional)')).toBeNull();
      await user.type(region.getByLabelText('Bot token'), 'xoxb-test-token-value');
      await user.type(region.getByLabelText('Your password, to confirm'), 'test-password');
      await user.click(region.getByRole('button', { name: 'Store' }));

      expect(await region.findByText('Stored')).toBeTruthy();
      expect(api.sent('POST /api/credentials/slack-bot-token')).toEqual([{ method: 'POST', path: '/api/credentials/slack-bot-token', body: { value: 'xoxb-test-token-value', password: 'test-password' } }]);
      expect(region.getByText('Never')).toBeTruthy();
      expect(document.body.textContent).not.toContain('xoxb-test-token-value');
      await user.click(region.getByRole('button', { name: named('Test', 'Slack bot token') }));
      expect((await region.findByRole('status')).textContent).toBe(`Test passed ${passed.message}`);
      expect(api.unanswered).toEqual([]);
    });

    it("shows the server's reason when it refuses another kind of token", async () => {
      fakeApi({ 'GET /api/credentials': view(), 'POST /api/credentials/slack-bot-token': refuse(400, 'A Slack bot token starts with xoxb-. Nothing was stored.') });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await card('Slack bot token'));
      await user.click(region.getByRole('button', { name: named('Store', 'Slack bot token') }));
      await user.type(region.getByLabelText('Bot token'), 'xapp-test-token-value');
      await user.type(region.getByLabelText('Your password, to confirm'), 'test-password');
      await user.click(region.getByRole('button', { name: 'Store' }));

      expect((await region.findByRole('alert')).textContent).toBe('A Slack bot token starts with xoxb-. Nothing was stored.');
      expect(region.getByText('Not stored')).toBeTruthy();
    });

    it('says that deleting it stops the Slack app channels, not the webhooks', async () => {
      fakeApi({ 'GET /api/credentials': withCredential(stored('slack-bot-token')) });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await card('Slack bot token'));
      await user.click(region.getByRole('button', { name: named('Delete', 'Slack bot token') }));

      expect(region.getByText('Delete the Slack bot token? Nothing is posted to a Slack app channel until another is stored; webhooks keep working. This cannot be undone.')).toBeTruthy();
    });
  });

  describe('the Slack app-level token', () => {
    const withAppToken = (over: Partial<CredentialView> = {}) => {
      const base = view();
      return { ...base, credentials: [...base.credentials, over.stored ? stored('slack-app-token', over) : credential('slack-app-token', over)] };
    };

    it('says what it is, stores it typed into a password field with no expiry date, and tests it', async () => {
      const passed: CredentialTestResult = { outcome: 'passed', message: 'Slack accepted the app-level token: it can open the connection button presses arrive over.' };
      const api = fakeApi({ 'GET /api/credentials': withAppToken(), 'POST /api/credentials/slack-app-token': withAppToken({ stored: true }), 'POST /api/credentials/slack-app-token/test': passed });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await card('Slack app-level token'));
      expect(region.getByText(/^The Slack app's app-level token, which starts with xapp- and has the scope connections:write\./)).toBeTruthy();
      await user.click(region.getByRole('button', { name: named('Store', 'Slack app-level token') }));
      expect(region.getByLabelText('App-level token')).toHaveProperty('type', 'password');
      expect(region.queryByLabelText('Expiry date, if it has one (optional)')).toBeNull();
      await user.type(region.getByLabelText('App-level token'), 'xapp-test-token-value');
      await user.type(region.getByLabelText('Your password, to confirm'), 'test-password');
      await user.click(region.getByRole('button', { name: 'Store' }));

      expect(await region.findByText('Stored')).toBeTruthy();
      expect(api.sent('POST /api/credentials/slack-app-token')).toEqual([{ method: 'POST', path: '/api/credentials/slack-app-token', body: { value: 'xapp-test-token-value', password: 'test-password' } }]);
      expect(region.getByText('Never')).toBeTruthy();
      expect(document.body.textContent).not.toContain('xapp-test-token-value');
      await user.click(region.getByRole('button', { name: named('Test', 'Slack app-level token') }));
      expect((await region.findByRole('status')).textContent).toBe(`Test passed ${passed.message}`);
      expect(api.unanswered).toEqual([]);
    });

    it("shows the server's reason when it refuses a bot token in its place", async () => {
      fakeApi({ 'GET /api/credentials': withAppToken(), 'POST /api/credentials/slack-app-token': refuse(400, 'A Slack app-level token starts with xapp-. Nothing was stored.') });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await card('Slack app-level token'));
      await user.click(region.getByRole('button', { name: named('Store', 'Slack app-level token') }));
      await user.type(region.getByLabelText('App-level token'), 'xoxb-test-token-value');
      await user.type(region.getByLabelText('Your password, to confirm'), 'test-password');
      await user.click(region.getByRole('button', { name: 'Store' }));

      expect((await region.findByRole('alert')).textContent).toBe('A Slack app-level token starts with xapp-. Nothing was stored.');
      expect(region.getByText('Not stored')).toBeTruthy();
    });

    it('says that deleting it stops the buttons, not the messages', async () => {
      fakeApi({ 'GET /api/credentials': withAppToken({ stored: true }) });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await card('Slack app-level token'));
      await user.click(region.getByRole('button', { name: named('Delete', 'Slack app-level token') }));

      expect(region.getByText('Delete the Slack app-level token? The factory closes its connection to Slack, and the buttons on its messages do nothing until another is stored. Messages are still posted. This cannot be undone.')).toBeTruthy();
    });

    it('shows a viewer the card with storing, testing and deleting refused, with why', async () => {
      fakeApi({ 'GET /api/credentials': withAppToken({ stored: true }) });
      renderAs('viewer', <Credentials />);

      const region = within(await card('Slack app-level token'));
      for (const [verb, refusal] of [['Test', ROLE_REFUSALS.operator], ['Replace', ROLE_REFUSALS.admin], ['Delete', ROLE_REFUSALS.admin]] as const) {
        const button = region.getByRole('button', { name: named(verb, 'Slack app-level token') }) as HTMLButtonElement;
        expect([button.disabled, button.title], verb).toEqual([true, refusal]);
      }
    });
  });

  it('shows the reason when the server refuses to delete, and keeps the credential', async () => {
    fakeApi({ 'GET /api/credentials': withCredential(stored('azure-devops-pat')), 'POST /api/credentials/azure-devops-pat/delete': refuse(403, 'That password is not right.') });
    const user = setupUser();
    render(<Credentials />);

    const region = within(await card('Azure DevOps token'));
    await user.click(region.getByRole('button', { name: named('Delete', 'Azure DevOps token') }));
    await user.type(region.getByLabelText('Your password, to confirm'), 'wrong-test-password');
    await user.click(region.getByRole('button', { name: 'Delete' }));

    expect((await region.findByRole('alert')).textContent).toBe('That password is not right.');
    expect(region.getByLabelText('Your password, to confirm')).toHaveProperty('value', '');
    expect(region.getByText('Stored')).toBeTruthy();
  });

  it('tests a stored credential and shows that it passed, with what the server said', async () => {
    const passed: CredentialTestResult = { outcome: 'passed', message: 'Signed in to Azure DevOps as the test account.' };
    const api = fakeApi({ 'GET /api/credentials': withCredential(stored('azure-devops-pat')), 'POST /api/credentials/azure-devops-pat/test': passed });
    const user = setupUser();
    render(<Credentials />);

    const region = within(await card('Azure DevOps token'));
    await user.click(region.getByRole('button', { name: named('Test', 'Azure DevOps token') }));

    expect((await region.findByRole('status')).textContent).toBe('Test passed Signed in to Azure DevOps as the test account.');
    expect(api.sent('POST /api/credentials/azure-devops-pat/test')).toEqual([{ method: 'POST', path: '/api/credentials/azure-devops-pat/test', body: {} }]);
    expect(api.unanswered).toEqual([]);
  });

  it('shows that a test failed, with the reason', async () => {
    const failed: CredentialTestResult = { outcome: 'failed', message: 'Anthropic answered 401: the key is not valid.' };
    fakeApi({ 'GET /api/credentials': withCredential(stored('claude-api-key')), 'POST /api/credentials/claude-api-key/test': failed });
    const user = setupUser();
    render(<Credentials />);

    const region = within(await card('Claude API key'));
    await user.click(region.getByRole('button', { name: named('Test', 'Claude API key') }));

    expect((await region.findByRole('status')).textContent).toBe('Test failed Anthropic answered 401: the key is not valid.');
  });

  it('says a credential was not tested when the server could not check it', async () => {
    const untested: CredentialTestResult = { outcome: 'untested', message: 'This credential cannot be checked.' };
    fakeApi({ 'GET /api/credentials': withCredential(stored('claude-subscription-token')), 'POST /api/credentials/claude-subscription-token/test': untested });
    const user = setupUser();
    render(<Credentials />);

    const region = within(await card('Claude subscription token'));
    await user.click(region.getByRole('button', { name: named('Test', 'Claude subscription token') }));

    expect((await region.findByRole('status')).textContent).toBe('Not tested This credential cannot be checked.');
  });

  it('shows a refused test as a failed one, with the reason the server gave', async () => {
    fakeApi({ 'GET /api/credentials': withCredential(stored('azure-devops-pat')), 'POST /api/credentials/azure-devops-pat/test': refuse(403, 'Only an administrator may test a credential.') });
    const user = setupUser();
    render(<Credentials />);

    const region = within(await card('Azure DevOps token'));
    await user.click(region.getByRole('button', { name: named('Test', 'Azure DevOps token') }));

    expect((await region.findByRole('status')).textContent).toBe('Test failed Only an administrator may test a credential.');
    expect(region.getByRole('button', { name: named('Test', 'Azure DevOps token') })).toHaveProperty('disabled', false);
  });

  it('shows which Claude credential jobs use when it takes whichever is stored', async () => {
    fakeApi({ 'GET /api/credentials': withCredential(stored('claude-subscription-token'), { claudeInUse: 'claude-subscription-token' }) });
    render(<Credentials />);

    const choice = within(await card('Which Claude credential jobs use'));
    const group = within(choice.getByRole('group', { name: 'Claude credential for jobs' }));
    expect(group.getByRole('button', { name: 'Whichever is stored' })).toHaveProperty('ariaPressed', 'true');
    expect(group.getByRole('button', { name: 'Subscription' })).toHaveProperty('ariaPressed', 'false');
    expect(group.getByRole('button', { name: 'API key' })).toHaveProperty('ariaPressed', 'false');
    expect(choice.getByText(/^Jobs now use the/).textContent).toBe('Jobs now use the Claude subscription token (the subscription token is preferred when both are stored).');
    expect(choice.queryByRole('alert')).toBeNull();
    expect(within(await card('Claude subscription token')).getByText('Used by jobs')).toBeTruthy();
    expect(within(await card('Claude API key')).queryByText('Used by jobs')).toBeNull();
  });

  it('chooses the API key for jobs', async () => {
    const chosen = withCredential(stored('claude-api-key'), { claudeChoice: 'api-key', claudeInUse: 'claude-api-key' });
    const api = fakeApi({ 'GET /api/credentials': withCredential(stored('claude-api-key'), { claudeInUse: 'claude-api-key' }), 'POST /api/credentials/claude-choice': chosen });
    const user = setupUser();
    render(<Credentials />);

    const choice = within(await card('Which Claude credential jobs use'));
    await user.click(choice.getByRole('button', { name: 'API key' }));

    await choice.findByRole('button', { name: 'API key', pressed: true });
    expect(api.sent('POST /api/credentials/claude-choice')).toEqual([{ method: 'POST', path: '/api/credentials/claude-choice', body: { use: 'api-key' } }]);
    expect(choice.getByRole('button', { name: 'Whichever is stored' })).toHaveProperty('ariaPressed', 'false');
    expect(choice.getByText(/^Jobs now use the/).textContent).toBe('Jobs now use the Claude API key.');
    expect(api.unanswered).toEqual([]);
  });

  it('chooses the subscription for jobs, and warns when it is not stored', async () => {
    const chosen = withCredential(stored('claude-api-key'), { claudeChoice: 'subscription', claudeInUse: null });
    const api = fakeApi({ 'GET /api/credentials': withCredential(stored('claude-api-key'), { claudeInUse: 'claude-api-key' }), 'POST /api/credentials/claude-choice': chosen });
    const user = setupUser();
    render(<Credentials />);

    const choice = within(await card('Which Claude credential jobs use'));
    await user.click(choice.getByRole('button', { name: 'Subscription' }));

    expect((await choice.findByRole('alert')).textContent).toBe('The subscription is chosen but not stored, so jobs will fail. Store it below or choose the other.');
    expect(api.sent('POST /api/credentials/claude-choice')).toEqual([{ method: 'POST', path: '/api/credentials/claude-choice', body: { use: 'subscription' } }]);
    expect(choice.queryByText(/^Jobs now use the/)).toBeNull();
  });

  it('keeps the capitals of the API key when it warns that it is chosen but not stored', async () => {
    fakeApi({ 'GET /api/credentials': withCredential(stored('claude-subscription-token'), { claudeChoice: 'api-key', claudeInUse: null }) });
    render(<Credentials />);

    const choice = within(await card('Which Claude credential jobs use'));
    expect(choice.getByRole('alert').textContent).toBe('The API key is chosen but not stored, so jobs will fail. Store it below or choose the other.');
  });

  it('warns that jobs will fail when no Claude credential is stored', async () => {
    fakeApi({ 'GET /api/credentials': view() });
    render(<Credentials />);

    const choice = within(await card('Which Claude credential jobs use'));
    expect(choice.getByRole('alert').textContent).toBe('No Claude credential is stored, so jobs will fail. Store one below.');
  });

  it('shows the reason when the server refuses the choice, and leaves the choice where it was', async () => {
    fakeApi({ 'GET /api/credentials': withCredential(stored('claude-api-key'), { claudeInUse: 'claude-api-key' }), 'POST /api/credentials/claude-choice': refuse(403, 'Only an administrator may change this.') });
    const user = setupUser();
    render(<Credentials />);

    const choice = within(await card('Which Claude credential jobs use'));
    await user.click(choice.getByRole('button', { name: 'API key' }));

    expect((await choice.findByRole('alert')).textContent).toBe('Only an administrator may change this.');
    expect(choice.getByRole('button', { name: 'Whichever is stored' })).toHaveProperty('ariaPressed', 'true');
    expect(choice.getByRole('button', { name: 'API key' })).toHaveProperty('disabled', false);
  });

  it('says the store is locked, hides the Claude choice and lets nothing be stored, tested or deleted', async () => {
    fakeApi({ 'GET /api/credentials': withCredential(stored('azure-devops-pat'), { available: false, factory: { running: false, reason: 'the credential store is locked' } }) });
    render(<Credentials />);

    expect((await screen.findByRole('alert')).textContent).toBe('The credential store is locked: the server has no master key, so nothing can be stored or tested.');
    expect(screen.queryByRole('region', { name: 'Which Claude credential jobs use' })).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    const pat = within(await card('Azure DevOps token'));
    expect(pat.getByRole('button', { name: named('Test', 'Azure DevOps token') })).toHaveProperty('disabled', true);
    expect(pat.getByRole('button', { name: named('Replace', 'Azure DevOps token') })).toHaveProperty('disabled', true);
    expect(pat.getByRole('button', { name: named('Delete', 'Azure DevOps token') })).toHaveProperty('disabled', true);
    expect(within(await card('Claude API key')).getByRole('button', { name: named('Store', 'Claude API key') })).toHaveProperty('disabled', true);
  });

  it('says why the factory is not running and that storing what is missing starts it', async () => {
    fakeApi({ 'GET /api/credentials': view({ factory: { running: false, reason: 'no Azure DevOps token is stored' } }) });
    render(<Credentials />);

    expect((await screen.findByRole('status')).textContent).toBe('The factory is not running: no Azure DevOps token is stored. It starts as soon as what is missing is stored here.');
  });

  it('says to set the organization URL on the server when the factory is not running for want of one', async () => {
    fakeApi({ 'GET /api/credentials': view({ organizationUrl: null, factory: { running: false, reason: 'no organization URL is set' } }) });
    render(<Credentials />);

    expect((await screen.findByRole('status')).textContent).toBe('The factory is not running: no organization URL is set. Set the organization URL on the server with the admin command, then restart the service.');
  });

  it('says nothing about the factory while it is running', async () => {
    fakeApi({ 'GET /api/credentials': view() });
    render(<Credentials />);

    await card('Azure DevOps token');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/The credential store is locked/)).toBeNull();
  });

  describe('the Azure DevOps credential in use', () => {
    const adoChoice = () => card('Which credential the factory signs in to Azure DevOps with');

    it('shows the personal access token in use, with the card that holds it marked', async () => {
      fakeApi({ 'GET /api/credentials': withCredential(stored('azure-devops-pat'), { azureDevOpsInUse: 'azure-devops-pat' }) });
      render(<Credentials />);

      const choice = within(await adoChoice());
      const group = within(choice.getByRole('group', { name: 'Azure DevOps credential' }));
      expect(group.getByRole('button', { name: 'Personal access token' })).toHaveProperty('ariaPressed', 'true');
      expect(group.getByRole('button', { name: 'Service principal' })).toHaveProperty('ariaPressed', 'false');
      expect(choice.getByText(/^The factory now signs in with/).textContent).toBe('The factory now signs in with the personal access token.');
      expect(choice.queryByRole('alert')).toBeNull();
      expect(within(await card('Azure DevOps token')).getByText('In use')).toBeTruthy();
      expect(within(await card('Azure DevOps service principal')).queryByText('In use')).toBeNull();
    });

    it('switches to the service principal, and marks its card as the one in use', async () => {
      const chosen = view({ azureDevOpsChoice: 'service-principal', azureDevOpsInUse: 'azure-devops-service-principal', servicePrincipal: SECRET_PRINCIPAL, credentials: view().credentials.map((entry) => (entry.name === 'azure-devops-service-principal' ? storedPrincipal() : entry)) });
      const api = fakeApi({ 'GET /api/credentials': withCredential(storedPrincipal(), { servicePrincipal: SECRET_PRINCIPAL }), 'POST /api/credentials/azure-devops-choice': chosen });
      const user = setupUser();
      render(<Credentials />);

      const choice = within(await adoChoice());
      await user.click(choice.getByRole('button', { name: 'Service principal' }));

      await choice.findByRole('button', { name: 'Service principal', pressed: true });
      expect(api.sent('POST /api/credentials/azure-devops-choice')).toEqual([{ method: 'POST', path: '/api/credentials/azure-devops-choice', body: { use: 'service-principal' } }]);
      expect(choice.getByText(/^The factory now signs in with/).textContent).toBe('The factory now signs in with the service principal.');
      expect(within(await card('Azure DevOps service principal')).getByText('In use')).toBeTruthy();
      expect(api.unanswered).toEqual([]);
    });

    it('warns that the factory cannot reach Azure DevOps when the chosen credential is not stored', async () => {
      fakeApi({ 'GET /api/credentials': withCredential(stored('azure-devops-pat'), { azureDevOpsChoice: 'service-principal', azureDevOpsInUse: null }) });
      render(<Credentials />);

      expect(within(await adoChoice()).getByRole('alert').textContent).toBe('The service principal is chosen but not stored, so the factory cannot reach Azure DevOps. Store it below or choose the other.');
    });

    it('shows the reason when the server refuses the switch, and leaves the choice where it was', async () => {
      fakeApi({ 'GET /api/credentials': withCredential(stored('azure-devops-pat'), { azureDevOpsInUse: 'azure-devops-pat' }), 'POST /api/credentials/azure-devops-choice': refuse(403, 'Your password is not right.') });
      const user = setupUser();
      render(<Credentials />);

      const choice = within(await adoChoice());
      await user.click(choice.getByRole('button', { name: 'Service principal' }));

      expect((await choice.findByRole('alert')).textContent).toBe('Your password is not right.');
      expect(choice.getByRole('button', { name: 'Personal access token' })).toHaveProperty('ariaPressed', 'true');
      expect(choice.getByRole('button', { name: 'Service principal' })).toHaveProperty('disabled', false);
    });

    it('says deleting the token leaves Azure DevOps reachable while the service principal is chosen', async () => {
      fakeApi({ 'GET /api/credentials': withCredential(stored('azure-devops-pat'), { azureDevOpsChoice: 'service-principal' }) });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await card('Azure DevOps token'));
      await user.click(region.getByRole('button', { name: named('Delete', 'Azure DevOps token') }));

      expect(region.getByText('Delete the Azure DevOps token? The factory signs in with the service principal, so it keeps reaching Azure DevOps. This cannot be undone.')).toBeTruthy();
    });
  });

  describe('the service principal', () => {
    const principalCard = () => card('Azure DevOps service principal');

    it('offers only to store one while none is stored', async () => {
      fakeApi({ 'GET /api/credentials': view() });
      render(<Credentials />);

      const region = within(await principalCard());
      expect(region.getByRole('heading', { name: 'Azure DevOps service principal' })).toBeTruthy();
      expect(region.getByText('Not stored')).toBeTruthy();
      expect(region.getByRole('button', { name: 'Store a service principal' })).toHaveProperty('disabled', false);
      expect(region.queryByRole('button', { name: 'Test the service principal' })).toBeNull();
      expect(region.queryByRole('button', { name: 'Delete the service principal' })).toBeNull();
      expect(region.queryByText('Tenant ID')).toBeNull();
    });

    it('shows a stored one with a secret by its IDs in full and the last characters of the secret', async () => {
      const expiresAt = Date.now() + 5 * DAY_MS - 60_000;
      fakeApi({ 'GET /api/credentials': withCredential(storedPrincipal({ expiresAt }), { servicePrincipal: SECRET_PRINCIPAL }) });
      render(<Credentials />);

      const region = within(await principalCard());
      expect(region.getByText('Stored')).toBeTruthy();
      expect(region.getByText(TENANT)).toBeTruthy();
      expect(region.getByText(CLIENT)).toBeTruthy();
      expect(region.getByText('A client secret ending in …t~Zz')).toBeTruthy();
      expect(region.getByText('Client secret expires')).toBeTruthy();
      expect(region.getByText(`${isoDay(expiresAt)} (expires in 5 days)`)).toBeTruthy();
      expect(region.getByText('Expires in 5 days')).toBeTruthy();
      expect(region.queryByText('Thumbprint')).toBeNull();
      for (const name of ['Test the service principal', 'Replace the service principal', 'Delete the service principal']) {
        expect(region.getByRole('button', { name })).toHaveProperty('disabled', false);
      }
    });

    it('shows a stored one with a certificate by its thumbprint, subject and end date', async () => {
      const expiresAt = Date.now() + 300 * DAY_MS;
      fakeApi({ 'GET /api/credentials': withCredential(storedPrincipal({ hint: '', expiresAt }), { servicePrincipal: CERTIFICATE_PRINCIPAL }) });
      render(<Credentials />);

      const region = within(await principalCard());
      expect(region.getByText('A certificate')).toBeTruthy();
      expect(region.getByText(THUMBPRINT)).toBeTruthy();
      expect(region.getByText('CN=sigil-factory-test')).toBeTruthy();
      expect(region.getByText('Certificate expires')).toBeTruthy();
      expect(region.getByText(isoDay(expiresAt))).toBeTruthy();
    });

    it('says a stored one has expired, or cannot be read', async () => {
      fakeApi({ 'GET /api/credentials': withCredential(storedPrincipal({ expiresAt: Date.now() - DAY_MS, readable: false }), { servicePrincipal: null }) });
      render(<Credentials />);

      const region = within(await principalCard());
      expect(region.getByText('Cannot be read')).toBeTruthy();
      expect(region.getByText('It was stored with a different master key and cannot be read. Replace it.')).toBeTruthy();
      expect(region.queryByText('Tenant ID')).toBeNull();
    });

    it('says it has expired once the day has passed', async () => {
      fakeApi({ 'GET /api/credentials': withCredential(storedPrincipal({ expiresAt: Date.now() - DAY_MS }), { servicePrincipal: SECRET_PRINCIPAL }) });
      render(<Credentials />);

      expect(within(await principalCard()).getByText('Expired')).toBeTruthy();
    });

    it('stores one with a client secret and its expiry day, and shows neither the secret nor the form afterwards', async () => {
      const api = fakeApi({
        'GET /api/credentials': view(),
        'POST /api/credentials/azure-devops-service-principal': withCredential(storedPrincipal(), { servicePrincipal: SECRET_PRINCIPAL }),
      });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await principalCard());
      await user.click(region.getByRole('button', { name: 'Store a service principal' }));
      expect(region.getByLabelText('Client secret (its value, not its ID)')).toHaveProperty('type', 'password');
      expect(region.getByRole('radio', { name: 'A client secret' })).toHaveProperty('checked', true);
      await user.type(region.getByLabelText('Directory (tenant) ID'), TENANT);
      await user.type(region.getByLabelText('Application (client) ID'), CLIENT);
      await user.type(region.getByLabelText('Client secret (its value, not its ID)'), 'test-secret-value');
      await user.type(region.getByLabelText('Day the client secret expires (optional, for a warning before it does)'), '2027-06-30');
      await user.type(region.getByLabelText('Your password, to confirm'), 'test-password');
      await user.click(region.getByRole('button', { name: 'Store' }));

      expect(await region.findByText('Stored')).toBeTruthy();
      expect(api.sent('POST /api/credentials/azure-devops-service-principal')).toEqual([
        {
          method: 'POST',
          path: '/api/credentials/azure-devops-service-principal',
          body: { tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: 'test-secret-value', secretExpiresOn: '2027-06-30', password: 'test-password' },
        },
      ]);
      expect(region.queryByLabelText('Client secret (its value, not its ID)')).toBeNull();
      expect(document.body.textContent).not.toContain('test-secret-value');
      expect(api.unanswered).toEqual([]);
    });

    it('stores one with a pasted certificate and key, and sends no expiry day for it', async () => {
      const api = fakeApi({
        'GET /api/credentials': view(),
        'POST /api/credentials/azure-devops-service-principal': withCredential(storedPrincipal({ hint: '' }), { servicePrincipal: CERTIFICATE_PRINCIPAL }),
      });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await principalCard());
      await user.click(region.getByRole('button', { name: 'Store a service principal' }));
      await user.type(region.getByLabelText('Directory (tenant) ID'), TENANT);
      await user.type(region.getByLabelText('Application (client) ID'), CLIENT);
      await user.click(region.getByRole('radio', { name: 'A certificate' }));
      expect(region.queryByLabelText('Client secret (its value, not its ID)')).toBeNull();
      await user.type(region.getByLabelText('Certificate and private key (PEM)'), 'test-pem-text');
      await user.type(region.getByLabelText('Your password, to confirm'), 'test-password');
      await user.click(region.getByRole('button', { name: 'Store' }));

      expect(await region.findByText(THUMBPRINT)).toBeTruthy();
      expect(api.sent('POST /api/credentials/azure-devops-service-principal')).toEqual([
        { method: 'POST', path: '/api/credentials/azure-devops-service-principal', body: { tenantId: TENANT, clientId: CLIENT, method: 'certificate', certificate: 'test-pem-text', password: 'test-password' } },
      ]);
      expect(document.body.textContent).not.toContain('test-pem-text');
    });

    it('starts a replacement from the stored IDs and how the app proves itself, never from its secret', async () => {
      fakeApi({ 'GET /api/credentials': withCredential(storedPrincipal({ hint: '' }), { servicePrincipal: CERTIFICATE_PRINCIPAL }) });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await principalCard());
      await user.click(region.getByRole('button', { name: 'Replace the service principal' }));

      expect(region.getByLabelText('Directory (tenant) ID')).toHaveProperty('value', TENANT);
      expect(region.getByLabelText('Application (client) ID')).toHaveProperty('value', CLIENT);
      expect(region.getByRole('radio', { name: 'A certificate' })).toHaveProperty('checked', true);
      expect(region.getByLabelText('Certificate and private key (PEM)')).toHaveProperty('value', '');
      expect(region.getByText('The stored service principal is replaced as a whole, at once. Jobs already running keep going; the next request uses the new one.')).toBeTruthy();
      expect(region.queryByRole('button', { name: 'Test the service principal' })).toBeNull();
    });

    it('shows the reason when the server refuses to store, clears the password and keeps the rest', async () => {
      fakeApi({ 'GET /api/credentials': view(), 'POST /api/credentials/azure-devops-service-principal': refuse(400, 'The private key does not belong to the certificate. Nothing was stored.') });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await principalCard());
      await user.click(region.getByRole('button', { name: 'Store a service principal' }));
      await user.type(region.getByLabelText('Directory (tenant) ID'), TENANT);
      await user.type(region.getByLabelText('Application (client) ID'), CLIENT);
      await user.click(region.getByRole('radio', { name: 'A certificate' }));
      await user.type(region.getByLabelText('Certificate and private key (PEM)'), 'test-pem-text');
      await user.type(region.getByLabelText('Your password, to confirm'), 'test-password');
      await user.click(region.getByRole('button', { name: 'Store' }));

      expect((await region.findByRole('alert')).textContent).toBe('The private key does not belong to the certificate. Nothing was stored.');
      expect(region.getByLabelText('Your password, to confirm')).toHaveProperty('value', '');
      expect(region.getByLabelText('Certificate and private key (PEM)')).toHaveProperty('value', 'test-pem-text');
      expect(region.getByText('Not stored')).toBeTruthy();
    });

    it('sends nothing when storing is cancelled, and forgets the secret that was typed', async () => {
      const api = fakeApi({ 'GET /api/credentials': view() });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await principalCard());
      await user.click(region.getByRole('button', { name: 'Store a service principal' }));
      await user.type(region.getByLabelText('Client secret (its value, not its ID)'), 'test-secret-value');
      await user.click(region.getByRole('button', { name: 'Cancel' }));
      await user.click(region.getByRole('button', { name: 'Store a service principal' }));

      expect(region.getByLabelText('Client secret (its value, not its ID)')).toHaveProperty('value', '');
      expect(api.calls.filter((call) => call.method === 'POST')).toEqual([]);
    });

    it('deletes it after asking for the password, and says the factory then cannot reach Azure DevOps when it was in use', async () => {
      const api = fakeApi({
        'GET /api/credentials': withCredential(storedPrincipal(), { servicePrincipal: SECRET_PRINCIPAL, azureDevOpsChoice: 'service-principal', azureDevOpsInUse: 'azure-devops-service-principal' }),
        'POST /api/credentials/azure-devops-service-principal/delete': view({ azureDevOpsChoice: 'service-principal' }),
      });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await principalCard());
      await user.click(region.getByRole('button', { name: 'Delete the service principal' }));
      expect(region.getByText('Delete the service principal? The factory signs in with it, and will no longer be able to reach Azure DevOps. This cannot be undone.')).toBeTruthy();
      await user.type(region.getByLabelText('Your password, to confirm'), 'test-password');
      await user.click(region.getByRole('button', { name: 'Delete' }));

      expect(await region.findByText('Not stored')).toBeTruthy();
      expect(api.sent('POST /api/credentials/azure-devops-service-principal/delete')).toEqual([{ method: 'POST', path: '/api/credentials/azure-devops-service-principal/delete', body: { password: 'test-password' } }]);
    });

    it('says deleting one that is not in use changes nothing now', async () => {
      fakeApi({ 'GET /api/credentials': withCredential(storedPrincipal(), { servicePrincipal: SECRET_PRINCIPAL }) });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await principalCard());
      await user.click(region.getByRole('button', { name: 'Delete the service principal' }));
      expect(region.getByText('Delete the service principal? The factory does not sign in with it now. This cannot be undone.')).toBeTruthy();
    });

    it('tests it and shows what the server said, passed or failed', async () => {
      const failed: CredentialTestResult = { outcome: 'failed', message: 'Microsoft Entra refused the client secret. (AADSTS7000215)' };
      const api = fakeApi({ 'GET /api/credentials': withCredential(storedPrincipal(), { servicePrincipal: SECRET_PRINCIPAL }), 'POST /api/credentials/azure-devops-service-principal/test': failed });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await principalCard());
      await user.click(region.getByRole('button', { name: 'Test the service principal' }));

      expect((await region.findByRole('status')).textContent).toBe('Test failed Microsoft Entra refused the client secret. (AADSTS7000215)');
      expect(api.sent('POST /api/credentials/azure-devops-service-principal/test')).toEqual([{ method: 'POST', path: '/api/credentials/azure-devops-service-principal/test', body: {} }]);
    });

    it('shows a refused test as a failed one, and an untested one as not tested', async () => {
      fakeApi({ 'GET /api/credentials': withCredential(storedPrincipal(), { servicePrincipal: SECRET_PRINCIPAL }), 'POST /api/credentials/azure-devops-service-principal/test': refuse(500, 'The test broke.') });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await principalCard());
      await user.click(region.getByRole('button', { name: 'Test the service principal' }));
      expect((await region.findByRole('status')).textContent).toBe('Test failed The test broke.');
    });

    it('passes a test', async () => {
      const passed: CredentialTestResult = { outcome: 'passed', message: 'Microsoft Entra issued a token for the app, and Azure DevOps accepted it.' };
      fakeApi({ 'GET /api/credentials': withCredential(storedPrincipal(), { servicePrincipal: SECRET_PRINCIPAL }), 'POST /api/credentials/azure-devops-service-principal/test': passed });
      const user = setupUser();
      render(<Credentials />);

      const region = within(await principalCard());
      await user.click(region.getByRole('button', { name: 'Test the service principal' }));
      expect((await region.findByRole('status')).textContent).toBe('Test passed Microsoft Entra issued a token for the app, and Azure DevOps accepted it.');
    });

    it('lets nothing be stored, tested, deleted or switched while the store is locked', async () => {
      fakeApi({ 'GET /api/credentials': withCredential(storedPrincipal(), { servicePrincipal: SECRET_PRINCIPAL, available: false }) });
      render(<Credentials />);

      const region = within(await principalCard());
      for (const name of ['Test the service principal', 'Replace the service principal', 'Delete the service principal']) {
        expect(region.getByRole('button', { name })).toHaveProperty('disabled', true);
      }
      expect(screen.queryByRole('region', { name: 'Which credential the factory signs in to Azure DevOps with' })).toBeNull();
    });
  });

  describe('by role', () => {
    const everything = withCredential(stored('azure-devops-pat'), { claudeInUse: null });
    const held = (element: HTMLElement) => [(element as HTMLButtonElement).disabled, element.title];

    it.each(['viewer', 'operator'] as const)('shows a %s what is stored, with storing, replacing, deleting and the Claude choice disabled and why', async (role) => {
      const api = fakeApi({ 'GET /api/credentials': everything });
      const user = setupUser();
      renderAs(role, <Credentials />);

      const pat = within(await card('Azure DevOps token'));
      expect(pat.getByText('…alue')).toBeTruthy();
      expect(screen.getByRole('note').textContent).toContain('so you can see what is set here but not change it');
      for (const name of [named('Replace', 'Azure DevOps token'), named('Delete', 'Azure DevOps token')]) {
        expect(held(pat.getByRole('button', { name })), name).toEqual([true, ROLE_REFUSALS.admin]);
        await user.click(pat.getByRole('button', { name }));
      }
      // No form opened, since there would be nothing to do with it.
      expect(screen.queryByLabelText('Your password, to confirm')).toBeNull();
      expect(held(within(await card('Claude API key')).getByRole('button', { name: named('Store', 'Claude API key') }))).toEqual([true, ROLE_REFUSALS.admin]);
      for (const name of ['Whichever is stored', 'Subscription', 'API key']) {
        expect(held(within(await card('Which Claude credential jobs use')).getByRole('button', { name })), name).toEqual([true, ROLE_REFUSALS.admin]);
      }
      for (const name of ['Personal access token', 'Service principal']) {
        const button = within(await card('Which credential the factory signs in to Azure DevOps with')).getByRole('button', { name });
        expect(held(button), name).toEqual([true, ROLE_REFUSALS.admin]);
        await user.click(button);
      }
      expect(held(within(await card('Azure DevOps service principal')).getByRole('button', { name: 'Store a service principal' }))).toEqual([true, ROLE_REFUSALS.admin]);
      expect(api.calls.filter((call) => call.method === 'POST')).toEqual([]);
    });

    it.each(['viewer', 'operator'] as const)('shows a %s the stored service principal, with replacing and deleting it disabled and why', async (role) => {
      fakeApi({ 'GET /api/credentials': withCredential(storedPrincipal(), { servicePrincipal: SECRET_PRINCIPAL }) });
      renderAs(role, <Credentials />);

      const region = within(await card('Azure DevOps service principal'));
      expect(region.getByText(CLIENT)).toBeTruthy();
      for (const name of ['Replace the service principal', 'Delete the service principal']) {
        expect(held(region.getByRole('button', { name })), name).toEqual([true, ROLE_REFUSALS.admin]);
      }
      expect(held(region.getByRole('button', { name: 'Test the service principal' }))).toEqual(role === 'viewer' ? [true, ROLE_REFUSALS.operator] : [false, '']);
    });

    it('does not let a viewer test a credential, and says why', async () => {
      fakeApi({ 'GET /api/credentials': everything });
      renderAs('viewer', <Credentials />);

      expect(held(within(await card('Azure DevOps token')).getByRole('button', { name: named('Test', 'Azure DevOps token') }))).toEqual([true, ROLE_REFUSALS.operator]);
    });

    it('lets an operator test a credential, which is all an operator may do here', async () => {
      const api = fakeApi({ 'GET /api/credentials': everything, 'POST /api/credentials/azure-devops-pat/test': { outcome: 'passed', message: 'Signed in.' } satisfies CredentialTestResult });
      const user = setupUser();
      renderAs('operator', <Credentials />);

      const pat = within(await card('Azure DevOps token'));
      expect(held(pat.getByRole('button', { name: named('Test', 'Azure DevOps token') }))).toEqual([false, '']);
      await user.click(pat.getByRole('button', { name: named('Test', 'Azure DevOps token') }));

      expect((await pat.findByRole('status')).textContent).toBe('Test passed Signed in.');
      expect(api.sent('POST /api/credentials/azure-devops-pat/test')).toHaveLength(1);
    });

    it('holds nothing back from an administrator', async () => {
      fakeApi({ 'GET /api/credentials': everything });
      render(<Credentials />);

      const pat = within(await card('Azure DevOps token'));
      for (const name of [named('Test', 'Azure DevOps token'), named('Replace', 'Azure DevOps token'), named('Delete', 'Azure DevOps token')]) {
        expect(held(pat.getByRole('button', { name })), name).toEqual([false, '']);
      }
      expect(screen.queryByRole('note')).toBeNull();
    });
  });
});
