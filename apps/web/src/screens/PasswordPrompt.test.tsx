// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { api as client } from '../api.js';
import { deferred, fakeApi, refuse, setupUser } from '../testing.js';
import { PasswordPrompt } from './PasswordPrompt.js';

// jsdom's <dialog> has no showModal or close. A browser marks an open dialog with the
// `open` attribute, which is also what makes it visible to a screen reader, so these do the same.
HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
  this.removeAttribute('open');
};

const NEEDS_PASSWORD = refuse(403, 'Give your password again to change this.', 'confirm-password');

/** Answers with each of the given answers in turn, then keeps giving the last one. */
const inTurn = (...answers: unknown[]) => {
  let next = 0;
  return () => answers[Math.min(next++, answers.length - 1)];
};

/** A control that makes a sensitive change, as a screen would, and says how it went. */
function PauseControl() {
  const [outcome, setOutcome] = useState('');
  const pause = () => {
    client
      .post<{ paused: boolean }>('/api/queue/pause', { reason: 'deploy' })
      .then((result) => setOutcome(result.paused ? 'The queue is paused.' : 'The queue is not paused.'))
      .catch((cause: unknown) => setOutcome(cause instanceof Error ? cause.message : 'The request failed.'));
  };
  return (
    <>
      <button type="button" onClick={pause}>
        Pause the queue
      </button>
      <p role="status">{outcome}</p>
    </>
  );
}

const showPrompt = () =>
  render(
    <>
      <PauseControl />
      <PasswordPrompt />
    </>,
  );

const PAUSE = 'POST /api/queue/pause';
const CONFIRM = 'POST /api/auth/confirm';
const outcome = () => screen.getByRole('status').textContent;

describe('PasswordPrompt', () => {
  it('stays out of sight while no change needs the password', async () => {
    const api = fakeApi({ [PAUSE]: { paused: true } });
    const user = setupUser();
    showPrompt();

    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Pause the queue' }));

    await waitFor(() => expect(outcome()).toBe('The queue is paused.'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.sent(PAUSE)).toHaveLength(1);
    expect(api.sent(CONFIRM)).toEqual([]);
  });

  it('does not open for a refusal that is not about the password', async () => {
    const api = fakeApi({ [PAUSE]: refuse(403, 'Pausing the queue needs an operator.') });
    const user = setupUser();
    showPrompt();

    await user.click(screen.getByRole('button', { name: 'Pause the queue' }));

    await waitFor(() => expect(outcome()).toBe('Pausing the queue needs an operator.'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.sent(PAUSE)).toHaveLength(1);
  });

  it('opens when the server asks for the password again, and holds the change until it is given', async () => {
    const api = fakeApi({ [PAUSE]: NEEDS_PASSWORD });
    const user = setupUser();
    showPrompt();

    await user.click(screen.getByRole('button', { name: 'Pause the queue' }));

    const dialog = await screen.findByRole('dialog', { name: 'Confirm it is you' });
    expect(within(dialog).getByRole('heading', { name: 'Confirm it is you' })).toBeTruthy();
    expect(within(dialog).getByLabelText('Your password')).toHaveProperty('type', 'password');
    expect(within(dialog).getByLabelText('Your password')).toHaveProperty('value', '');
    expect(within(dialog).getByRole('button', { name: 'Confirm' })).toHaveProperty('disabled', false);
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(outcome()).toBe('');
    expect(api.sent(PAUSE)).toHaveLength(1);
    expect(api.sent(CONFIRM)).toEqual([]);
  });

  it('sends the password, then makes the change once more and closes', async () => {
    const api = fakeApi({ [PAUSE]: inTurn(NEEDS_PASSWORD, { paused: true }), [CONFIRM]: { confirmed: true } });
    const user = setupUser();
    showPrompt();

    await user.click(screen.getByRole('button', { name: 'Pause the queue' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it is you' });
    await user.type(within(dialog).getByLabelText('Your password'), 'correct horse battery');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(outcome()).toBe('The queue is paused.'));
    expect(api.sent(CONFIRM)).toEqual([{ method: 'POST', path: '/api/auth/confirm', body: { password: 'correct horse battery' } }]);
    expect(api.sent(PAUSE)).toEqual([
      { method: 'POST', path: '/api/queue/pause', body: { reason: 'deploy' } },
      { method: 'POST', path: '/api/queue/pause', body: { reason: 'deploy' } },
    ]);
    expect(api.calls.map((call) => call.path)).toEqual(['/api/queue/pause', '/api/auth/confirm', '/api/queue/pause']);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('gives up when Cancel is pressed: the change is not made again and its refusal is shown', async () => {
    const api = fakeApi({ [PAUSE]: NEEDS_PASSWORD });
    const user = setupUser();
    showPrompt();

    await user.click(screen.getByRole('button', { name: 'Pause the queue' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it is you' });
    await user.type(within(dialog).getByLabelText('Your password'), 'half typed');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(outcome()).toBe('Give your password again to change this.'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.sent(PAUSE)).toHaveLength(1);
    expect(api.sent(CONFIRM)).toEqual([]);
    expect(api.unanswered).toEqual([]);
  });

  it('gives up the same way when the dialog is dismissed with Escape', async () => {
    const api = fakeApi({ [PAUSE]: NEEDS_PASSWORD });
    const user = setupUser();
    showPrompt();

    await user.click(screen.getByRole('button', { name: 'Pause the queue' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it is you' });
    // jsdom does not turn Escape into the dialog's cancel event, so the event a browser fires is sent directly.
    fireEvent(dialog, new Event('cancel'));

    await waitFor(() => expect(outcome()).toBe('Give your password again to change this.'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.sent(PAUSE)).toHaveLength(1);
    expect(api.sent(CONFIRM)).toEqual([]);
  });

  it('says so when the password is wrong, empties the box and waits for another try', async () => {
    const api = fakeApi({ [PAUSE]: inTurn(NEEDS_PASSWORD, { paused: true }), [CONFIRM]: refuse(401, 'That password is not right.') });
    const user = setupUser();
    showPrompt();

    await user.click(screen.getByRole('button', { name: 'Pause the queue' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it is you' });
    await user.type(within(dialog).getByLabelText('Your password'), 'wrong password');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));

    expect((await within(dialog).findByRole('alert')).textContent).toBe('That password is not right.');
    expect(within(dialog).getByLabelText('Your password')).toHaveProperty('value', '');
    expect(within(dialog).getByRole('button', { name: 'Confirm' })).toHaveProperty('disabled', false);
    expect(api.sent(PAUSE)).toHaveLength(1);
    expect(outcome()).toBe('');

    api.answer(CONFIRM, { confirmed: true });
    await user.type(within(dialog).getByLabelText('Your password'), 'correct horse battery');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(outcome()).toBe('The queue is paused.'));
    expect(api.sent(CONFIRM).map((call) => call.body)).toEqual([{ password: 'wrong password' }, { password: 'correct horse battery' }]);
    expect(api.sent(PAUSE)).toHaveLength(2);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('cannot be confirmed twice while the server is checking the password', async () => {
    const checking = deferred<{ confirmed: boolean }>();
    const api = fakeApi({ [PAUSE]: inTurn(NEEDS_PASSWORD, { paused: true }), [CONFIRM]: () => checking.promise });
    const user = setupUser();
    showPrompt();

    await user.click(screen.getByRole('button', { name: 'Pause the queue' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it is you' });
    await user.type(within(dialog).getByLabelText('Your password'), 'correct horse battery');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));

    expect(within(dialog).getByRole('button', { name: 'Confirm' })).toHaveProperty('disabled', true);
    checking.resolve({ confirmed: true });
    await waitFor(() => expect(outcome()).toBe('The queue is paused.'));
    expect(api.sent(CONFIRM)).toHaveLength(1);
  });

  it('cannot be cancelled, by its button or with Escape, while the server is checking the password', async () => {
    const checking = deferred<{ confirmed: boolean }>();
    const api = fakeApi({ [PAUSE]: inTurn(NEEDS_PASSWORD, { paused: true }), [CONFIRM]: () => checking.promise });
    const user = setupUser();
    showPrompt();

    await user.click(screen.getByRole('button', { name: 'Pause the queue' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it is you' });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveProperty('disabled', false);
    await user.type(within(dialog).getByLabelText('Your password'), 'correct horse battery');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));

    // Giving up now would leave the change refused although the password is about to be accepted.
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveProperty('disabled', true);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    const escape = new Event('cancel', { cancelable: true });
    fireEvent(dialog, escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(screen.getByRole('dialog', { name: 'Confirm it is you' })).toBeTruthy();
    expect(outcome()).toBe('');

    checking.resolve({ confirmed: true });
    await waitFor(() => expect(outcome()).toBe('The queue is paused.'));
    expect(api.sent(PAUSE)).toHaveLength(2);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('lets go of Cancel again once a wrong password has been refused', async () => {
    fakeApi({ [PAUSE]: NEEDS_PASSWORD, [CONFIRM]: refuse(401, 'That password is not right.') });
    const user = setupUser();
    showPrompt();

    await user.click(screen.getByRole('button', { name: 'Pause the queue' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it is you' });
    await user.type(within(dialog).getByLabelText('Your password'), 'wrong password');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));

    await within(dialog).findByRole('alert');
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveProperty('disabled', false);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('makes the change only once more: a second refusal is shown, not asked about again', async () => {
    const api = fakeApi({ [PAUSE]: NEEDS_PASSWORD, [CONFIRM]: { confirmed: true } });
    const user = setupUser();
    showPrompt();

    await user.click(screen.getByRole('button', { name: 'Pause the queue' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it is you' });
    await user.type(within(dialog).getByLabelText('Your password'), 'correct horse battery');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(outcome()).toBe('Give your password again to change this.'));
    expect(api.sent(PAUSE)).toHaveLength(2);
    expect(api.sent(CONFIRM)).toHaveLength(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks once when two changes need the password at the same time, and then makes both', async () => {
    const api = fakeApi({ [PAUSE]: inTurn(NEEDS_PASSWORD, NEEDS_PASSWORD, { paused: true }), [CONFIRM]: { confirmed: true } });
    const user = setupUser();
    showPrompt();

    await user.click(screen.getByRole('button', { name: 'Pause the queue' }));
    await user.click(screen.getByRole('button', { name: 'Pause the queue' }));
    await waitFor(() => expect(api.sent(PAUSE)).toHaveLength(2));
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it is you' });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await user.type(within(dialog).getByLabelText('Your password'), 'correct horse battery');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(api.sent(PAUSE)).toHaveLength(4));
    expect(api.sent(CONFIRM)).toHaveLength(1);
    await waitFor(() => expect(outcome()).toBe('The queue is paused.'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens again, empty, the next time a change needs the password', async () => {
    const api = fakeApi({ [PAUSE]: NEEDS_PASSWORD });
    const user = setupUser();
    showPrompt();

    await user.click(screen.getByRole('button', { name: 'Pause the queue' }));
    const first = await screen.findByRole('dialog', { name: 'Confirm it is you' });
    await user.type(within(first).getByLabelText('Your password'), 'half typed');
    await user.click(within(first).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Pause the queue' }));
    const second = await screen.findByRole('dialog', { name: 'Confirm it is you' });
    expect(within(second).getByLabelText('Your password')).toHaveProperty('value', '');
    expect(api.sent(PAUSE)).toHaveLength(2);
  });
});
