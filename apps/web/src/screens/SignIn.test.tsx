// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { deferred, fakeApi, refuse, setupUser, type User } from '../testing.js';
import { SignIn } from './SignIn.js';

const show = (props: Partial<Parameters<typeof SignIn>[0]> = {}) => {
  const onSignedIn = vi.fn();
  render(<SignIn themeClass="sf" mode="system" onMode={() => undefined} available onSignedIn={onSignedIn} {...props} />);
  return { onSignedIn };
};

const fill = async (user: User) => {
  await user.type(screen.getByLabelText('Username'), 'ana');
  await user.type(screen.getByLabelText('Password'), 'correct horse battery');
  await user.type(screen.getByLabelText('Six-digit code from your authenticator app'), '123456');
};

describe('SignIn', () => {
  it('asks for a username, a password and a code', () => {
    fakeApi();
    show();

    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy();
    expect(screen.getByLabelText('Username')).toBeTruthy();
    expect(screen.getByLabelText('Password')).toHaveProperty('type', 'password');
    expect(screen.getByLabelText('Six-digit code from your authenticator app')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign in' })).toHaveProperty('disabled', false);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('sends what was typed and tells the app who signed in, by the name the server gives', async () => {
    // The server names the account as it is stored, which need not be as it was typed.
    const api = fakeApi({ 'POST /api/auth/sign-in': { username: 'Ana' } });
    const user = setupUser();
    const { onSignedIn } = show();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(api.sent('POST /api/auth/sign-in')).toEqual([{ method: 'POST', path: '/api/auth/sign-in', body: { username: 'ana', password: 'correct horse battery', code: '123456' } }]);
    expect(onSignedIn).toHaveBeenCalledWith('Ana');
  });

  it('says it is signing in while the server has not answered', async () => {
    const pending = deferred<{ username: string }>();
    fakeApi({ 'POST /api/auth/sign-in': () => pending.promise });
    const user = setupUser();
    const { onSignedIn } = show();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(screen.getByRole('button', { name: 'Signing in' })).toHaveProperty('disabled', true);
    pending.resolve({ username: 'ana' });
    await screen.findByRole('button', { name: 'Sign in' });
    expect(onSignedIn).toHaveBeenCalledTimes(1);
  });

  it('shows the reason when the server refuses, and clears the code so a new one can be typed', async () => {
    fakeApi({ 'POST /api/auth/sign-in': refuse(401, 'The username, password or code is not right.') });
    const user = setupUser();
    const { onSignedIn } = show();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect((await screen.findByRole('alert')).textContent).toBe('The username, password or code is not right.');
    expect(screen.getByLabelText('Six-digit code from your authenticator app')).toHaveProperty('value', '');
    expect(screen.getByLabelText('Password')).toHaveProperty('value', 'correct horse battery');
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it('cannot be used while the server has no master key, and says why', () => {
    fakeApi();
    show({ available: false });

    expect(screen.getByRole('alert').textContent).toContain('the server has no master key configured');
    expect(screen.getByRole('button', { name: 'Sign in' })).toHaveProperty('disabled', true);
  });
});
