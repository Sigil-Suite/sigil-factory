// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS, type SettingsView, type UserRole } from '@sigil-factory/shared';
import { screen, waitFor, within, type BoundFunctions, type queries } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { deferred, fakeApi, notificationsView, refuse, renderAs, RETENTION_ROUTES, settingsView, setupUser, type Answer, type ApiCall } from '../testing.js';
import { Settings } from './Settings.js';

/** The browser of everyone in these tests is in New York, whatever the machine's own zone is. */
const BROWSER = 'America/New_York';
const SAVE = 'POST /api/settings/time-zone';

/** The settings as the server answers a change: the zone it was sent, spelled as the server stores it. */
const stored = (call: ApiCall) => settingsView({ timeZone: (call.body as { timeZone: string }).timeZone, serverTimeZone: 'Europe/London' });

/** The screen at the level of the whole factory, as `role` with a browser in New York, once the Time zone card is shown. */
const show = async (view: SettingsView = settingsView({ serverTimeZone: 'Europe/London' }), routes: Record<string, Answer> = {}, role: UserRole = 'admin') => {
  const api = fakeApi({ 'GET /api/settings': view, 'GET /api/notifications': notificationsView(), ...RETENTION_ROUTES, [SAVE]: stored, ...routes });
  const user = setupUser();
  renderAs(role, <Settings route="/settings/factory/time-zone" />, { timeZone: BROWSER });
  const card = within(await screen.findByRole('region', { name: 'Time zone' }));
  return { api, user, card };
};
type Card = BoundFunctions<typeof queries>;
const box = (card: Card) => card.getByLabelText<HTMLInputElement>("The factory's time zone");
const save = (card: Card) => card.getByRole<HTMLButtonElement>('button', { name: "Save the factory's time zone" });
const useMine = (card: Card) => card.getByRole<HTMLButtonElement>('button', { name: `Use my time zone (${BROWSER}) for the factory` });

describe('Time zone', () => {
  it('is not shown while the settings are loading', async () => {
    const pending = deferred<SettingsView>();
    fakeApi({ 'GET /api/settings': () => pending.promise });
    renderAs('admin', <Settings route="/settings/factory/time-zone" />, { timeZone: BROWSER });

    expect(await screen.findByText('Loading.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Time zone' })).toBeNull();
  });

  it("says that days are counted in UTC while none is set, and names the server's clock and the viewer's zone", async () => {
    const { card } = await show();

    expect(card.getByText('Not set, so days are counted in UTC.')).toBeTruthy();
    expect(box(card).value).toBe('');
    expect(card.getByText(/The server's own clock is set to/).textContent).toBe("The server's own clock is set to Europe/London.");
    expect(useMine(card).textContent).toBe(`Use my time zone (${BROWSER})`);
    expect(useMine(card).disabled).toBe(false);
    // Nothing typed, nothing to save.
    expect(save(card).disabled).toBe(true);
  });

  it('shows the zone that is set, and offers every zone the browser knows', async () => {
    const { card } = await show(settingsView({ timeZone: 'Asia/Kathmandu' }));

    expect(card.getByText(/^Days are counted in/).textContent).toBe('Days are counted in Asia/Kathmandu.');
    expect(box(card).value).toBe('Asia/Kathmandu');
    const list = document.getElementById(box(card).getAttribute('list')!)!;
    const offered = [...list.querySelectorAll('option')].map((option) => option.value);
    expect(offered[0]).toBe('UTC');
    expect(offered).toContain('Australia/Lord_Howe');
  });

  it('sends the zone typed, spelled as the server spells it, and shows it once stored', async () => {
    const { api, user, card } = await show();

    await user.type(box(card), 'europe/paris');
    await user.click(save(card));

    await waitFor(() => {
      expect(card.getByText(/^Days are counted in/).textContent).toBe('Days are counted in Europe/Paris.');
      expect(box(card).value).toBe('Europe/Paris');
      expect(save(card).disabled).toBe(true);
    });
    expect(api.sent(SAVE).map((call) => call.body)).toEqual([{ timeZone: 'Europe/Paris' }]);
  });

  it("sets the viewer's own zone in one click", async () => {
    const { api, user, card } = await show();

    await user.click(useMine(card));

    // It is the viewer's zone now, so there is nothing more to take.
    await waitFor(() => {
      expect(card.getByText(/^Days are counted in/).textContent).toBe(`Days are counted in ${BROWSER}.`);
      expect(useMine(card).disabled).toBe(true);
    });
    expect(api.sent(SAVE).map((call) => call.body)).toEqual([{ timeZone: BROWSER }]);
  });

  it('refuses a name that is not a zone before sending anything', async () => {
    const { api, user, card } = await show();

    await user.type(box(card), 'Mars/Olympus_Mons');
    await user.click(save(card));

    expect(card.getByRole('alert').textContent).toBe('"Mars/Olympus_Mons" is not a time zone this server knows. Give an IANA time zone name such as America/New_York or Europe/Paris, or UTC. Nothing was changed.');
    expect(api.sent(SAVE)).toEqual([]);
  });

  it('shows what the server says when it refuses the change, and keeps the zone there was', async () => {
    const { user, card } = await show(settingsView({ timeZone: 'Asia/Tokyo' }), { [SAVE]: refuse(400, 'That zone was refused.') });

    await user.clear(box(card));
    await user.type(box(card), 'Europe/Paris');
    await user.click(save(card));

    await waitFor(() => expect(card.getByRole('alert').textContent).toBe('That zone was refused.'));
    expect(card.getByText(/^Days are counted in/).textContent).toBe('Days are counted in Asia/Tokyo.');
    expect(save(card).disabled).toBe(false);
  });

  describe('by role', () => {
    it.each(['viewer', 'operator'] as const)('shows a %s the zone, with every control held back and the reason on it', async (role) => {
      const { api, user, card } = await show(settingsView({ timeZone: 'Asia/Tokyo' }), {}, role);

      expect(card.getByText(/^Days are counted in/).textContent).toBe('Days are counted in Asia/Tokyo.');
      for (const control of [box(card), save(card), useMine(card)]) {
        expect(control.disabled).toBe(true);
        expect(control.title).toBe(ROLE_REFUSALS.admin);
      }
      await user.click(useMine(card));
      expect(api.sent(SAVE)).toEqual([]);
    });

    it('lets an administrator use every control', async () => {
      const { card } = await show(settingsView({ timeZone: 'Asia/Tokyo' }));

      expect(box(card).disabled).toBe(false);
      expect(useMine(card).disabled).toBe(false);
      expect(save(card).title).toBe('');
    });
  });
});
