// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS, type ClaudeModelsView, type UserRole } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aboutText, claudeModelsView, deferred, fakeApi, refuse, renderAs, setupUser, type Answer } from '../testing.js';
import { ClaudeModels } from './ClaudeModels.js';

/** Noon in the viewer's own time zone. Only the clock is faked, so timers still run. */
const NOW = new Date(2026, 10, 27, 12, 0, 0).getTime();
const HOUR = 60 * 60 * 1000;
const REFRESH = 'POST /api/claude-models/refresh';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

/** A list fetched an hour ago with the subscription token, as the server shows one. */
const fetched = (over: Partial<ClaudeModelsView> = {}) =>
  claudeModelsView({
    fetchedAt: NOW - HOUR,
    credentialKind: 'subscription-token',
    models: [
      { id: 'claude-opus-5-5', name: 'Opus 5.5' },
      { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5' },
      { id: 'claude-haiku-4-5-20251001', name: null },
    ],
    lastRefresh: { at: NOW - HOUR, outcome: 'fetched', message: 'Claude listed 3 models for the Claude subscription token.', credentialKind: 'subscription-token' },
    ...over,
  });

const card = () => within(screen.getByRole('region', { name: 'Claude models' }));
const listed = (name: string) => within(card().getByRole('list', { name })).getAllByRole('listitem').map((item) => item.textContent);
const refreshButton = () => card().getByRole('button', { name: 'Refresh the list of Claude models' });

const show = async (view: ClaudeModelsView, role: UserRole = 'viewer', routes: Record<string, Answer> = {}) => {
  const api = fakeApi({ 'GET /api/claude-models': view, ...routes });
  renderAs(role, <ClaudeModels />);
  await waitFor(() => expect(card().queryByText('Loading.')).toBeNull());
  return { api, user: setupUser() };
};

describe('the Claude models card', () => {
  it('says it is loading until the list arrives', async () => {
    const pending = deferred<ClaudeModelsView>();
    const api = fakeApi({ 'GET /api/claude-models': () => pending.promise });
    renderAs('operator', <ClaudeModels />);

    expect(card().getByRole('heading', { name: 'Claude models' })).toBeTruthy();
    expect(card().getByText('Loading.')).toBeTruthy();
    expect(card().queryByRole('button', { name: 'Refresh the list of Claude models' })).toBeNull();

    pending.resolve(claudeModelsView());
    expect(await card().findByText('Not fetched yet')).toBeTruthy();
    expect(api.unanswered).toEqual([]);
  });

  it('shows why the list could not be read', async () => {
    fakeApi({ 'GET /api/claude-models': refuse(500, 'The list could not be read.') });
    renderAs('viewer', <ClaudeModels />);

    expect((await card().findByRole('alert')).textContent).toBe('The list could not be read.');
    expect(card().queryByText('Loading.')).toBeNull();
  });

  it('says the list was never fetched and the built-in one is used, with nothing to warn of', async () => {
    const { api } = await show(claudeModelsView());

    expect(card().getByText('Not fetched yet')).toBeTruthy();
    expect(card().getByText('Not fetched yet; the list built into the factory is used.')).toBeTruthy();
    expect(card().getByText('The built-in list')).toBeTruthy();
    expect(within(card().getByRole('list', { name: 'The models' })).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
    expect(card().queryByRole('note')).toBeNull();
    expect(card().queryByRole('list', { name: 'Models Claude does not offer' })).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('shows when the list was fetched, with which credential, and how many models, each with its name', async () => {
    await show(fetched());

    expect(card().getByText('3 models')).toBeTruthy();
    expect(card().getByText(/^Fetched/).textContent).toBe('Fetched Today 11:00 with the Claude subscription token.');
    expect(listed('The models')).toEqual(['claude-opus-5-5 Opus 5.5', 'claude-sonnet-5-5 Sonnet 5.5', 'claude-haiku-4-5-20251001']);
    // A refresh that fetched the list says nothing more than the list does.
    expect(card().queryByRole('note')).toBeNull();
    expect(card().queryByRole('list', { name: 'Newer models on offer' })).toBeNull();
  });

  it('keeps what the card is for behind its Info button', async () => {
    await show(fetched());

    expect(card().queryByText(/tests the credential with one short request first/)).toBeNull();
    expect(await aboutText('Claude models')).toContain('a list fetched with a credential that did not pass is never kept');
  });

  it('warns of each stage on a model Claude does not offer, and notes each with a newer one of its family', async () => {
    await show(
      fetched({
        notOffered: ['Fix build runs on claude-sonnet-4-5 in Contoso Labs, which is not among the models Claude offers. Choose claude-sonnet-5-5 instead.'],
        newer: ['Review runs on claude-opus-4-8 for the whole factory; claude-opus-5-5 is a newer Opus model on offer.'],
      }),
    );

    expect(listed('Models Claude does not offer')).toEqual(['Fix build runs on claude-sonnet-4-5 in Contoso Labs, which is not among the models Claude offers. Choose claude-sonnet-5-5 instead.']);
    expect(listed('Newer models on offer')).toEqual(['Review runs on claude-opus-4-8 for the whole factory; claude-opus-5-5 is a newer Opus model on offer.']);
  });

  it('warns when the last refresh was refused, keeping the list it shows', async () => {
    await show(fetched({ lastRefresh: { at: NOW - 2 * 60_000, outcome: 'refused', message: 'The Claude subscription token did not pass its test, so the list of models was kept as it was.', credentialKind: 'subscription-token' } }));

    expect(card().getByRole('note', { name: 'The last refresh failed' }).textContent).toBe('Last refresh Today 11:58: The Claude subscription token did not pass its test, so the list of models was kept as it was.');
    expect(card().queryByRole('note', { name: 'Last refresh' })).toBeNull();
    expect(card().getByText(/^Fetched/).textContent).toBe('Fetched Today 11:00 with the Claude subscription token.');
  });

  it('only notes a refresh that had no credential to ask with', async () => {
    await show(claudeModelsView({ lastRefresh: { at: NOW - 60_000, outcome: 'no-credential', message: 'No Claude credential has been stored yet, so the list of models was not fetched.', credentialKind: null } }));

    expect(card().getByRole('note', { name: 'Last refresh' }).textContent).toBe('Last refresh Today 11:59: No Claude credential has been stored yet, so the list of models was not fetched.');
    expect(card().queryByRole('note', { name: 'The last refresh failed' })).toBeNull();
  });

  it('refreshes the list for an operator, and shows what came back', async () => {
    const { api, user } = await show(claudeModelsView(), 'operator', { [REFRESH]: fetched({ fetchedAt: NOW }) });

    expect(refreshButton()).toHaveProperty('disabled', false);
    await user.click(refreshButton());

    expect(await card().findByText('3 models')).toBeTruthy();
    expect(api.sent(REFRESH)).toEqual([{ method: 'POST', path: '/api/claude-models/refresh', body: {} }]);
    expect(card().getByText(/^Fetched/).textContent).toBe('Fetched Today 12:00 with the Claude subscription token.');
    expect(api.unanswered).toEqual([]);
  });

  it('holds Refresh while it is on its way, then lets go', async () => {
    const pending = deferred<ClaudeModelsView>();
    const { user } = await show(claudeModelsView(), 'admin', { [REFRESH]: () => pending.promise });

    await user.click(refreshButton());

    expect(refreshButton()).toHaveProperty('disabled', true);
    expect(refreshButton().textContent).toBe('Refreshing');
    pending.resolve(fetched());
    await waitFor(() => expect(refreshButton()).toHaveProperty('disabled', false));
    expect(refreshButton().textContent).toBe('Refresh');
  });

  it('shows in the card why the server refused a refresh', async () => {
    const tooSoon = 'The list of Claude models was refreshed less than 10 minutes ago, and is refreshed at most that often, except when a Claude credential changes. Try again in 6 minutes.';
    const { user } = await show(fetched(), 'operator', { [REFRESH]: refuse(409, tooSoon) });

    await user.click(refreshButton());

    expect((await card().findByRole('alert')).textContent).toBe(tooSoon);
    expect(card().getByText('3 models')).toBeTruthy();
  });

  it('shows a viewer the list, with Refresh disabled and the reason on it', async () => {
    const { api, user } = await show(fetched(), 'viewer');

    expect(card().getByText('3 models')).toBeTruthy();
    expect(refreshButton()).toHaveProperty('disabled', true);
    expect(refreshButton().getAttribute('title')).toBe(ROLE_REFUSALS.operator);
    await user.click(refreshButton());
    expect(api.sent(REFRESH)).toEqual([]);
  });
});
