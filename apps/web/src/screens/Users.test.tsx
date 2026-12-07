// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { NewAccountView, UserRole, UsersView } from '@sigil-factory/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { deferred, fakeApi, refuse, renderAs, setupUser } from '../testing.js';
import { RoleContext } from '../ui.js';
import { Users } from './Users.js';

/** A fixed moment long ago in the viewer's own time zone, so it always reads `5 Mar 09:30`. */
const MARCH_5 = new Date(2024, 2, 5, 9, 30).getTime();

const users: UsersView = {
  you: 'ana',
  users: [
    { username: 'ana', role: 'admin', createdAt: MARCH_5, locked: false },
    { username: 'ben', role: 'operator', createdAt: MARCH_5, locked: true },
    { username: 'cy', role: 'viewer', createdAt: MARCH_5, locked: false },
  ],
};

const without = (username: string): UsersView => ({ ...users, users: users.users.filter((user) => user.username !== username) });
const withRole = (username: string, role: UserRole): UsersView => ({ ...users, users: users.users.map((user) => (user.username === username ? { ...user, role } : user)) });

const account: NewAccountView = { username: 'dee', totpSecret: 'JBSWY3DPEHPK3PXP', otpauthUrl: 'otpauth://totp/Sigil%20Factory:dee?secret=JBSWY3DPEHPK3PXP&issuer=Sigil%20Factory' };

const show = (role: UserRole = 'admin') =>
  render(
    <RoleContext.Provider value={role}>
      <Users />
    </RoleContext.Provider>,
  );

/** Renders the screen with the list loaded. */
const loaded = async (routes: Record<string, unknown> = {}) => {
  const api = fakeApi({ 'GET /api/users': users, ...routes });
  const user = setupUser();
  show();
  await screen.findByRole('row', { name: /ben/ });
  return { api, user };
};

const row = (username: string) => within(screen.getByRole('row', { name: new RegExp(username) }));
const names = () =>
  within(screen.getByRole('table'))
    .getAllByRole('row')
    .slice(1)
    .map((entry) => within(entry).getAllByRole('cell')[0]!.textContent.trim());

describe('Users', () => {
  it('shows no accounts while the list has not arrived, then lists them', async () => {
    const pending = deferred<UsersView>();
    const api = fakeApi({ 'GET /api/users': () => pending.promise });
    show();

    expect(screen.getByRole('heading', { name: 'Users' })).toBeTruthy();
    expect(screen.getByText('Loading.')).toBeTruthy();
    // Nothing that needs the list is offered before it is known.
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Add a user' })).toBeNull();

    pending.resolve(users);
    await screen.findByRole('row', { name: /ben/ });
    expect(screen.queryByText('Loading.')).toBeNull();
    expect(names()).toEqual(['ana You', 'ben  Locked for a few minutes', 'cy']);
    expect(screen.getByRole('region', { name: 'Add a user' })).toBeTruthy();
    expect(api.unanswered).toEqual([]);
  });

  it('shows the reason and no accounts when the server refuses the list', async () => {
    fakeApi({ 'GET /api/users': refuse(500, 'The accounts could not be read.') });
    show();

    expect((await screen.findByRole('alert')).textContent).toBe('The accounts could not be read.');
    // An empty table and a form to add a user would say there are no accounts, which is not known.
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Add a user' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add user' })).toBeNull();
    expect(screen.queryByText('Loading.')).toBeNull();
  });

  it('shows the Users tab as the current one to an administrator', async () => {
    await loaded();

    const tabs = within(screen.getByRole('navigation', { name: 'Setup' }));
    expect(tabs.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href'), link.getAttribute('aria-current')])).toEqual([
      ['General', '#/settings', null],
      ['Credentials', '#/credentials', null],
      ['Users', '#/users', 'page'],
    ]);
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('tells someone who is not an administrator that they cannot change what is here, and leaves the Users tab out', async () => {
    fakeApi({ 'GET /api/users': refuse(403, 'Only an administrator can see the accounts.') });
    show('operator');

    expect((await screen.findByRole('alert')).textContent).toBe('Only an administrator can see the accounts.');
    expect(screen.getByRole('note').textContent).toBe('You are signed in as an operator, so you can see what is set here but not change it. Changes need an administrator.');
    expect(within(screen.getByRole('navigation', { name: 'Setup' })).getAllByRole('link').map((link) => link.textContent)).toEqual(['General', 'Credentials']);
  });

  it('lists each account with its role, when it was added, and marks your own and a locked one', async () => {
    await loaded();

    expect(within(screen.getByRole('table')).getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Username', 'Role', 'Added', 'Actions']);
    expect(row('ana').getByText('You')).toBeTruthy();
    expect(row('ben').queryByText('You')).toBeNull();
    expect(row('ben').getByText('Locked for a few minutes')).toBeTruthy();
    expect(row('ana').queryByText('Locked for a few minutes')).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Role of ana' })).toHaveProperty('value', 'admin');
    expect(screen.getByRole('combobox', { name: 'Role of ben' })).toHaveProperty('value', 'operator');
    expect(screen.getByRole('combobox', { name: 'Role of cy' })).toHaveProperty('value', 'viewer');
    expect(within(screen.getByRole('combobox', { name: 'Role of ben' })).getAllByRole('option').map((option) => option.textContent)).toEqual(['Viewer', 'Operator', 'Administrator']);
    expect(row('cy').getAllByRole('cell')[2]!.textContent).toBe('5 Mar 09:30');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('explains what each role may do', async () => {
    await loaded();

    const terms = screen.getAllByRole('term').map((term) => term.textContent);
    const meanings = screen.getAllByRole('definition').map((meaning) => meaning.textContent);
    expect(terms.map((term, index) => [term, meanings[index]])).toEqual([
      ['Viewer', 'Sees every screen except this one. Changes nothing.'],
      ['Operator', 'Also starts, cancels and retries jobs, and pauses the queue.'],
      ['Administrator', 'Also changes settings, credentials, notifications and accounts.'],
    ]);
  });

  it.each(['viewer', 'operator'] as const)('shows a %s every change control disabled, with the reason the server would give', async (role) => {
    // The dashboard does not route anyone else here; were the list ever shown to them, nothing on it could be sent.
    const api = fakeApi({ 'GET /api/users': users });
    renderAs(role, <Users />);
    await screen.findByRole('row', { name: /ben/ });
    const refusal = 'Only an administrator can do this.';

    const controls = [
      ...['ana', 'ben', 'cy'].flatMap((name) => [row(name).getByRole('combobox', { name: `Role of ${name}` }), row(name).getByRole('button', { name: `Reset the password of ${name}` })]),
      row('ben').getByRole('button', { name: 'Remove ben' }),
      row('cy').getByRole('button', { name: 'Remove cy' }),
      screen.getByRole('button', { name: 'Add user' }),
    ];
    for (const control of controls) {
      expect(control, control.getAttribute('aria-label') ?? control.textContent ?? '').toHaveProperty('disabled', true);
      expect(control.getAttribute('title')).toBe(refusal);
    }
    expect(api.calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });

  it('leaves every change control enabled for an administrator, with no reason on it', async () => {
    await loaded();

    for (const control of [row('ben').getByRole('combobox', { name: 'Role of ben' }), row('ben').getByRole('button', { name: 'Remove ben' }), screen.getByRole('button', { name: 'Add user' })]) {
      expect(control).toHaveProperty('disabled', false);
      expect(control.getAttribute('title')).toBeNull();
    }
  });

  it('gives an administrator the new password form and the confirmation to remove, both enabled', async () => {
    const { user } = await loaded();

    await user.click(row('ben').getByRole('button', { name: 'Reset the password of ben' }));
    expect(screen.getByRole('button', { name: 'Save the new password for ben' })).toHaveProperty('disabled', false);
    await user.click(screen.getByRole('button', { name: 'Cancel the new password for ben' }));
    await user.click(row('cy').getByRole('button', { name: 'Remove cy' }));
    expect(screen.getByRole('button', { name: 'Remove cy for good' })).toHaveProperty('disabled', false);
  });

  it('offers to reset every password, but to remove only other people', async () => {
    await loaded();

    expect(row('ana').getByRole('button', { name: 'Reset the password of ana' }).textContent).toBe('Reset password');
    expect(screen.queryByRole('button', { name: 'Remove ana' })).toBeNull();
    expect(row('ben').getByRole('button', { name: 'Reset the password of ben' })).toBeTruthy();
    expect(row('ben').getByRole('button', { name: 'Remove ben' }).textContent).toBe('Remove');
    expect(row('cy').getByRole('button', { name: 'Remove cy' })).toBeTruthy();
  });

  it('adds a user with the name, password and role typed, and lists them', async () => {
    const { api, user } = await loaded({
      'POST /api/users': () => {
        api.answer('GET /api/users', { ...users, users: [...users.users, { username: 'dee', role: 'viewer', createdAt: MARCH_5, locked: false }] } satisfies UsersView);
        return account;
      },
    });

    await user.type(screen.getByLabelText('Username'), 'dee');
    await user.type(screen.getByLabelText('First password (at least 12 characters)'), 'correct horse battery');
    await user.selectOptions(screen.getByLabelText('Role'), 'Viewer');
    await user.click(screen.getByRole('button', { name: 'Add user' }));

    await screen.findByRole('row', { name: /dee/ });
    expect(api.sent('POST /api/users')).toEqual([{ method: 'POST', path: '/api/users', body: { username: 'dee', password: 'correct horse battery', role: 'viewer' } }]);
    expect(names()).toEqual(['ana You', 'ben  Locked for a few minutes', 'cy', 'dee']);
    expect(api.sent('GET /api/users')).toHaveLength(2);
    await waitFor(() => expect(screen.getByLabelText('Username')).toHaveProperty('value', ''));
    expect(screen.getByLabelText('First password (at least 12 characters)')).toHaveProperty('value', '');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('adds an operator unless another role is chosen, and says what the chosen role may do', async () => {
    const { api, user } = await loaded({ 'POST /api/users': account });

    expect(screen.getByLabelText('Role')).toHaveProperty('value', 'operator');
    expect(screen.getAllByText('Also starts, cancels and retries jobs, and pauses the queue.')).toHaveLength(2);
    await user.selectOptions(screen.getByLabelText('Role'), 'Administrator');
    expect(screen.getAllByText('Also changes settings, credentials, notifications and accounts.')).toHaveLength(2);
    await user.selectOptions(screen.getByLabelText('Role'), 'Operator');

    await user.type(screen.getByLabelText('Username'), 'dee');
    await user.type(screen.getByLabelText('First password (at least 12 characters)'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: 'Add user' }));

    await screen.findByRole('status');
    expect(api.sent('POST /api/users')[0]!.body).toEqual({ username: 'dee', password: 'correct horse battery', role: 'operator' });
  });

  it('shows the new account its authenticator key and QR code once, until told they have it', async () => {
    const { user } = await loaded({ 'POST /api/users': account });
    expect(screen.queryByRole('status')).toBeNull();

    await user.type(screen.getByLabelText('Username'), 'dee');
    await user.type(screen.getByLabelText('First password (at least 12 characters)'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: 'Add user' }));

    const once = within(await screen.findByRole('status'));
    expect(once.getByRole('heading', { name: 'Give this to dee now' })).toBeTruthy();
    expect(once.getByText(/They need it to sign in, and it is not shown again\./)).toBeTruthy();
    expect(await once.findByRole('img', { name: "QR code for dee's authenticator app" })).toBeTruthy();
    expect(once.getByText('Key to type by hand')).toBeTruthy();
    // Named as on the setup screen, so a screen reader, and a test, can find the key itself.
    expect(once.getByLabelText('Authenticator secret').textContent!.trim()).toBe('JBSWY3DPEHPK3PXP');

    await user.click(once.getByRole('button', { name: 'They have it' }));

    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText('JBSWY3DPEHPK3PXP')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('shows the reason when the server refuses a new user, and keeps what was typed', async () => {
    const { api, user } = await loaded({ 'POST /api/users': refuse(409, 'There is already a user called ben.') });

    await user.type(screen.getByLabelText('Username'), 'ben');
    await user.type(screen.getByLabelText('First password (at least 12 characters)'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: 'Add user' }));

    expect((await screen.findByRole('alert')).textContent).toBe('There is already a user called ben.');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByLabelText('Username')).toHaveProperty('value', 'ben');
    expect(screen.getByLabelText('First password (at least 12 characters)')).toHaveProperty('value', 'correct horse battery');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add user' })).toHaveProperty('disabled', false));
    expect(api.sent('GET /api/users')).toHaveLength(1);
  });

  it('does not send a new user without a username and a password', async () => {
    const { api, user } = await loaded();

    await user.click(screen.getByRole('button', { name: 'Add user' }));
    await user.type(screen.getByLabelText('Username'), 'dee');
    await user.click(screen.getByRole('button', { name: 'Add user' }));

    expect(api.sent('POST /api/users')).toEqual([]);
    expect(screen.getByLabelText('First password (at least 12 characters)')).toHaveProperty('type', 'password');
    expect(screen.getByLabelText('First password (at least 12 characters)')).toHaveProperty('minLength', 12);
  });

  it('changes a role as soon as one is chosen, and shows the list the server answers with', async () => {
    const { api, user } = await loaded({ 'POST /api/users/ben/role': withRole('ben', 'admin') });

    await user.selectOptions(screen.getByRole('combobox', { name: 'Role of ben' }), 'Administrator');

    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Role of ben' })).toHaveProperty('value', 'admin'));
    expect(api.sent('POST /api/users/ben/role')).toEqual([{ method: 'POST', path: '/api/users/ben/role', body: { role: 'admin' } }]);
    expect(screen.getByRole('combobox', { name: 'Role of cy' })).toHaveProperty('value', 'viewer');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('shows the reason when the server refuses a role, and leaves the role as it was', async () => {
    const { user } = await loaded({ 'POST /api/users/ana/role': refuse(409, 'There must be at least one administrator.') });

    await user.selectOptions(screen.getByRole('combobox', { name: 'Role of ana' }), 'Viewer');

    expect((await screen.findByRole('alert')).textContent).toBe('There must be at least one administrator.');
    expect(screen.getByRole('combobox', { name: 'Role of ana' })).toHaveProperty('value', 'admin');
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Role of ana' })).toHaveProperty('disabled', false));
  });

  it('holds every control while the server has not answered a change', async () => {
    const pending = deferred<UsersView>();
    const { user } = await loaded({ 'POST /api/users/ben/role': () => pending.promise });

    await user.selectOptions(screen.getByRole('combobox', { name: 'Role of ben' }), 'Viewer');

    expect(screen.getByRole('combobox', { name: 'Role of cy' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Remove cy' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Reset the password of cy' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Add user' })).toHaveProperty('disabled', true);

    pending.resolve(withRole('ben', 'viewer'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add user' })).toHaveProperty('disabled', false));
    expect(screen.getByRole('combobox', { name: 'Role of ben' })).toHaveProperty('value', 'viewer');
  });

  it('resets a password: asks for the new one in that row, sends it, and closes the form', async () => {
    const { api, user } = await loaded({ 'POST /api/users/ben/password': users });

    await user.click(screen.getByRole('button', { name: 'Reset the password of ben' }));
    expect(screen.queryByRole('button', { name: 'Remove ben' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reset the password of cy' })).toBeTruthy();
    expect(screen.getByLabelText('New password for ben')).toHaveProperty('type', 'password');

    await user.type(screen.getByLabelText('New password for ben'), 'a brand new password');
    await user.click(screen.getByRole('button', { name: 'Save the new password for ben' }));

    await waitFor(() => expect(screen.queryByLabelText('New password for ben')).toBeNull());
    expect(api.sent('POST /api/users/ben/password')).toEqual([{ method: 'POST', path: '/api/users/ben/password', body: { password: 'a brand new password' } }]);
    expect(screen.getByRole('button', { name: 'Reset the password of ben' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('sends nothing when a password reset is cancelled', async () => {
    const { api, user } = await loaded();

    await user.click(screen.getByRole('button', { name: 'Reset the password of cy' }));
    await user.type(screen.getByLabelText('New password for cy'), 'a brand new password');
    await user.click(screen.getByRole('button', { name: 'Cancel the new password for cy' }));

    expect(screen.queryByLabelText('New password for cy')).toBeNull();
    expect(screen.getByRole('button', { name: 'Reset the password of cy' })).toBeTruthy();
    expect(api.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it('shows the reason when the server refuses a new password, and keeps the form open', async () => {
    const { user } = await loaded({ 'POST /api/users/ben/password': refuse(400, 'The password must be at least 12 characters.') });

    await user.click(screen.getByRole('button', { name: 'Reset the password of ben' }));
    await user.type(screen.getByLabelText('New password for ben'), 'a brand new password');
    await user.click(screen.getByRole('button', { name: 'Save the new password for ben' }));

    expect((await screen.findByRole('alert')).textContent).toBe('The password must be at least 12 characters.');
    expect(screen.getByLabelText('New password for ben')).toHaveProperty('value', 'a brand new password');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save the new password for ben' })).toHaveProperty('disabled', false));
  });

  it('asks before removing a user, saying it cannot be undone, and sends nothing until that is confirmed', async () => {
    const { api, user } = await loaded();

    await user.click(screen.getByRole('button', { name: 'Remove ben' }));

    const confirm = within(screen.getByRole('group', { name: 'Remove ben' }));
    expect(confirm.getByText(/They are signed out at once and can no longer sign in\. This cannot be undone\./)).toBeTruthy();
    expect(confirm.getByRole('button', { name: 'Remove ben for good' }).textContent).toBe('Remove');
    expect(confirm.getByRole('button', { name: 'Cancel removing ben' }).textContent).toBe('Cancel');
    // The other rows are as they were, and nothing has been sent.
    expect(screen.getByRole('button', { name: 'Remove cy' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reset the password of ben' })).toBeNull();
    expect(api.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it('sends nothing when removing a user is cancelled, and offers it again', async () => {
    const { api, user } = await loaded();

    await user.click(screen.getByRole('button', { name: 'Remove ben' }));
    await user.click(screen.getByRole('button', { name: 'Cancel removing ben' }));

    expect(screen.queryByRole('group', { name: 'Remove ben' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove ben' })).toBeTruthy();
    expect(names()).toEqual(['ana You', 'ben  Locked for a few minutes', 'cy']);
    expect(api.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it('removes a user and shows the list the server answers with', async () => {
    const { api, user } = await loaded({ 'POST /api/users/ben/remove': without('ben') });

    await user.click(screen.getByRole('button', { name: 'Remove ben' }));
    await user.click(screen.getByRole('button', { name: 'Remove ben for good' }));

    await waitFor(() => expect(screen.queryByRole('row', { name: /ben/ })).toBeNull());
    expect(api.sent('POST /api/users/ben/remove')).toEqual([{ method: 'POST', path: '/api/users/ben/remove', body: {} }]);
    expect(names()).toEqual(['ana You', 'cy']);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('shows the reason when the server refuses to remove a user, and keeps them in the list', async () => {
    const { user } = await loaded({ 'POST /api/users/cy/remove': refuse(403, 'You cannot remove this account.') });

    await user.click(screen.getByRole('button', { name: 'Remove cy' }));
    await user.click(screen.getByRole('button', { name: 'Remove cy for good' }));

    expect((await screen.findByRole('alert')).textContent).toBe('You cannot remove this account.');
    expect(names()).toEqual(['ana You', 'ben  Locked for a few minutes', 'cy']);
    // The question stays open, to try again or to cancel.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove cy for good' })).toHaveProperty('disabled', false));
  });

  it('makes a username safe for the address it is sent to', async () => {
    const odd: UsersView = { you: 'ana', users: [users.users[0]!, { username: 'jo/ann smith', role: 'viewer', createdAt: MARCH_5, locked: false }] };
    const api = fakeApi({ 'GET /api/users': odd, 'POST /api/users/jo%2Fann%20smith/remove': { you: 'ana', users: [users.users[0]!] } satisfies UsersView });
    const user = setupUser();
    show();

    await user.click(await screen.findByRole('button', { name: 'Remove jo/ann smith' }));
    await user.click(screen.getByRole('button', { name: 'Remove jo/ann smith for good' }));

    await waitFor(() => expect(screen.queryByRole('row', { name: /jo\/ann smith/ })).toBeNull());
    expect(api.sent('POST /api/users/jo%2Fann%20smith/remove')).toHaveLength(1);
    expect(api.unanswered).toEqual([]);
  });
});
