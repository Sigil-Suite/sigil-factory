// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { NewAccountView, SetupStatus } from '@sigil-factory/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import { Profiler } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { deferred, fakeApi, refuse, setupUser, type User } from '../testing.js';
import { GettingStarted, Setup } from './Setup.js';

const created: NewAccountView = { username: 'ana', totpSecret: 'JBSWY3DPEHPK3PXP', otpauthUrl: 'otpauth://totp/Sigil%20Factory:ana?secret=JBSWY3DPEHPK3PXP&issuer=Sigil%20Factory' };

const show = () => {
  const onDone = vi.fn();
  render(<Setup themeClass="sf" mode="system" onMode={() => undefined} onDone={onDone} />);
  return { onDone };
};

const fill = async (user: User, again = 'correct horse battery') => {
  await user.type(screen.getByLabelText('Setup code'), 'AAAAA-BBBBB-CCCCC-DDDDD');
  await user.type(screen.getByLabelText('Username'), 'ana');
  await user.type(screen.getByLabelText('Password (at least 12 characters)'), 'correct horse battery');
  await user.type(screen.getByLabelText('The same password again'), again);
};

describe('Setup', () => {
  it('asks for the setup code, a username and the password twice', () => {
    fakeApi();
    show();

    expect(screen.getByRole('heading', { name: 'Set up Sigil Factory' })).toBeTruthy();
    expect(screen.getByLabelText('Setup code')).toHaveProperty('required', true);
    expect(screen.getByLabelText('Username')).toHaveProperty('required', true);
    expect(screen.getByLabelText('Password (at least 12 characters)')).toHaveProperty('type', 'password');
    expect(screen.getByLabelText('Password (at least 12 characters)')).toHaveProperty('minLength', 12);
    expect(screen.getByLabelText('The same password again')).toHaveProperty('type', 'password');
    expect(screen.getByRole('button', { name: 'Create the account' })).toHaveProperty('disabled', false);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not ask the server when the two passwords differ, and says so', async () => {
    const api = fakeApi();
    const user = setupUser();
    show();

    await fill(user, 'correct horse battery!');
    await user.click(screen.getByRole('button', { name: 'Create the account' }));

    expect(screen.getByRole('alert').textContent).toBe('The two passwords are not the same.');
    expect(api.calls).toEqual([]);
  });

  it('sends the code, the username and the password, then shows the authenticator secret once', async () => {
    const api = fakeApi({ 'POST /api/setup/account': created });
    const user = setupUser();
    const { onDone } = show();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create the account' }));

    expect(await screen.findByRole('heading', { name: 'Add your authenticator app' })).toBeTruthy();
    expect(api.sent('POST /api/setup/account')).toEqual([{ method: 'POST', path: '/api/setup/account', body: { code: 'AAAAA-BBBBB-CCCCC-DDDDD', username: 'ana', password: 'correct horse battery' } }]);
    expect(await screen.findByRole('img', { name: 'QR code to scan with an authenticator app' })).toBeTruthy();
    expect(screen.getByLabelText('Authenticator secret').textContent).toBe('JBSWY3DPEHPK3PXP');
    expect(screen.getByRole('link', { name: 'open it there' }).getAttribute('href')).toBe(created.otpauthUrl);
    expect(screen.queryByLabelText('Setup code')).toBeNull();
    expect(onDone).not.toHaveBeenCalled();
    expect(api.unanswered).toEqual([]);
  });

  it('goes on to sign in when the owner says the authenticator app is set', async () => {
    fakeApi({ 'POST /api/setup/account': created });
    const user = setupUser();
    const { onDone } = show();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create the account' }));
    await user.click(await screen.findByRole('button', { name: 'I have added it. Continue to sign in' }));

    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('says it is creating the account while the server has not answered', async () => {
    const pending = deferred<NewAccountView>();
    const api = fakeApi({ 'POST /api/setup/account': () => pending.promise });
    const user = setupUser();
    show();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create the account' }));

    expect(screen.getByRole('button', { name: 'Creating the account' })).toHaveProperty('disabled', true);
    pending.resolve(created);
    expect(await screen.findByRole('heading', { name: 'Add your authenticator app' })).toBeTruthy();
    expect(api.sent('POST /api/setup/account')).toHaveLength(1);
  });

  it('shows the reason when the server refuses, and keeps what was typed', async () => {
    fakeApi({ 'POST /api/setup/account': refuse(403, 'The setup code is not right.') });
    const user = setupUser();
    show();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create the account' }));

    expect((await screen.findByRole('alert')).textContent).toBe('The setup code is not right.');
    expect(screen.getByRole('heading', { name: 'Set up Sigil Factory' })).toBeTruthy();
    expect(screen.getByLabelText('Setup code')).toHaveProperty('value', 'AAAAA-BBBBB-CCCCC-DDDDD');
    expect(screen.getByLabelText('Username')).toHaveProperty('value', 'ana');
    expect(screen.getByLabelText('Password (at least 12 characters)')).toHaveProperty('value', 'correct horse battery');
    expect(screen.getByRole('button', { name: 'Create the account' })).toHaveProperty('disabled', false);
  });

  it('clears an earlier refusal when the account is then created', async () => {
    const api = fakeApi({ 'POST /api/setup/account': refuse(403, 'The setup code is not right.') });
    const user = setupUser();
    show();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create the account' }));
    await screen.findByRole('alert');
    api.answer('POST /api/setup/account', created);
    await user.click(screen.getByRole('button', { name: 'Create the account' }));

    expect(await screen.findByRole('heading', { name: 'Add your authenticator app' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.sent('POST /api/setup/account')).toHaveLength(2);
  });
});

const status = (done: Partial<SetupStatus> = {}): SetupStatus => ({
  organization: false,
  azureDevOpsToken: false,
  claudeCredential: false,
  allowedUser: false,
  repoEnabled: false,
  complete: false,
  factory: { running: false, reason: 'No organization is set.' },
  ...done,
});

describe('GettingStarted', () => {
  /**
   * Renders the checklist and says when it has rendered again after it was first drawn: once
   * the answer to its request has reached it. It draws nothing both before and after an
   * answer that hides it, so the page alone cannot tell the two apart.
   */
  const renderCounted = () => {
    const updates: string[] = [];
    render(
      <Profiler id="GettingStarted" onRender={(_id, phase) => void updates.push(phase)}>
        <GettingStarted />
      </Profiler>,
    );
    return { answered: () => waitFor(() => expect(updates).toContain('update')) };
  };

  it('shows nothing while the checklist is loading', async () => {
    const pending = deferred<SetupStatus>();
    const api = fakeApi({ 'GET /api/setup/status': () => pending.promise });
    render(<GettingStarted />);

    await waitFor(() => expect(api.sent('GET /api/setup/status')).toHaveLength(1));
    expect(screen.queryByRole('region', { name: 'Getting started' })).toBeNull();

    pending.resolve(status());
    expect(await screen.findByRole('region', { name: 'Getting started' })).toBeTruthy();
  });

  it('lists the five steps, the first of them marked as next, each with a link to where it is done', async () => {
    const api = fakeApi({ 'GET /api/setup/status': status() });
    render(<GettingStarted />);

    const checklist = await screen.findByRole('region', { name: 'Getting started' });
    expect(within(checklist).getByRole('heading', { name: 'Getting started' })).toBeTruthy();
    expect(within(checklist).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'NextSay which Azure DevOps organization to work inOpen Settings',
      'To doStore an Azure DevOps token or service principalOpen Credentials',
      'To doStore a Claude subscription token or API keyOpen Credentials',
      'To doAdd the people whose tags may start jobsOpen Settings',
      'To doTurn on a project and a repoOpen Settings',
    ]);
    expect(within(checklist).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['#/settings', '#/credentials', '#/credentials', '#/settings/factory/access', '#/settings']);
    expect(api.unanswered).toEqual([]);
  });

  it('marks finished steps as done without a link, and the first unfinished one as next', async () => {
    fakeApi({ 'GET /api/setup/status': status({ organization: true, azureDevOpsToken: true, allowedUser: true }) });
    render(<GettingStarted />);

    const checklist = await screen.findByRole('region', { name: 'Getting started' });
    expect(within(checklist).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'DoneSay which Azure DevOps organization to work in',
      'DoneStore an Azure DevOps token or service principal',
      'NextStore a Claude subscription token or API keyOpen Credentials',
      'DoneAdd the people whose tags may start jobs',
      'To doTurn on a project and a repoOpen Settings',
    ]);
    const links = within(checklist).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Open Credentials', 'Open Settings']);
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['#/credentials', '#/settings']);
  });

  it('disappears once the factory has all it needs', async () => {
    const api = fakeApi({ 'GET /api/setup/status': status({ organization: true, azureDevOpsToken: true, claudeCredential: true, allowedUser: true, repoEnabled: true, complete: true, factory: { running: true, reason: null } }) });
    const { answered } = renderCounted();

    await waitFor(() => expect(api.sent('GET /api/setup/status')).toHaveLength(1));
    // The answer has reached the checklist before it is said to show nothing.
    await answered();
    expect(screen.queryByRole('region', { name: 'Getting started' })).toBeNull();
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('stays out of the way when the server refuses the checklist', async () => {
    const api = fakeApi({ 'GET /api/setup/status': refuse(500, 'The database is locked.') });
    const { answered } = renderCounted();

    await waitFor(() => expect(api.sent('GET /api/setup/status')).toHaveLength(1));
    await answered();
    expect(screen.queryByRole('region', { name: 'Getting started' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
