// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS, type NotificationsView } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { aboutText, deferred, fakeApi, notificationsView, refuse, renderAs, setupUser } from '../testing.js';
import { Notifications } from './Notifications.js';

// The tests here use the controls, so they are an administrator unless a test says who else is looking.
const render = (ui: ReactElement) => renderAs('admin', ui);

const WEBHOOK = 'https://hooks.example.test/test-webhook';

/** Slack has no address yet and Teams is connected. */
const view = (over: Partial<NotificationsView> = {}): NotificationsView =>
  notificationsView({
    channels: [
      { name: 'slack', configured: false, updatedAt: null, slackChannel: null },
      { name: 'teams', configured: true, updatedAt: 1_700_000_000_000, slackChannel: null },
    ],
    ...over,
  });

const bothConnected = view({
  channels: [
    { name: 'slack', configured: true, updatedAt: 1_700_000_000_000, slackChannel: null },
    { name: 'teams', configured: true, updatedAt: 1_700_000_000_000, slackChannel: null },
  ],
});
const noneConnected = view({
  channels: [
    { name: 'slack', configured: false, updatedAt: null, slackChannel: null },
    { name: 'teams', configured: false, updatedAt: null, slackChannel: null },
  ],
});

const button = (name: string) => screen.getByRole('button', { name });

describe('Notifications', () => {
  it('shows nothing until the server has answered', async () => {
    const pending = deferred<NotificationsView>();
    fakeApi({ 'GET /api/notifications': () => pending.promise });
    render(<Notifications />);

    expect(screen.queryByRole('group', { name: 'Where they are sent' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    pending.resolve(view());
    expect(await screen.findByRole('group', { name: 'Where they are sent' })).toBeTruthy();
  });

  it('shows the reason when the server refuses the load', async () => {
    fakeApi({ 'GET /api/notifications': refuse(500, 'The notification settings could not be read.') });
    render(<Notifications />);

    expect((await screen.findByRole('alert')).textContent).toBe('The notification settings could not be read.');
    expect(screen.queryByRole('group', { name: 'Where they are sent' })).toBeNull();
  });

  it('offers to set up a channel that has no webhook address, and nothing else for it', async () => {
    const api = fakeApi({ 'GET /api/notifications': noneConnected });
    render(<Notifications />);

    await screen.findByRole('heading', { name: 'Slack' });
    expect(screen.getByRole('heading', { name: 'Microsoft Teams' })).toBeTruthy();
    expect(screen.getAllByText('Not set up')).toHaveLength(2);
    expect(screen.queryByText('Connected')).toBeNull();
    // Each button says which channel it is for; what is written on it stays short.
    expect(button('Set up Slack').textContent).toBe('Set up');
    expect(button('Set up Microsoft Teams').textContent).toBe('Set up');
    expect(screen.getAllByRole('button').map((entry) => entry.getAttribute('aria-label'))).toEqual(['About: Where they are sent', 'Set up Slack', 'Set up Microsoft Teams']);
    expect(api.unanswered).toEqual([]);
  });

  it('says a channel with a webhook address is connected and since when, and offers to test, replace and remove it', async () => {
    fakeApi({ 'GET /api/notifications': bothConnected });
    render(<Notifications />);

    await screen.findByRole('heading', { name: 'Slack' });
    expect(screen.getAllByText('Connected')).toHaveLength(2);
    expect(screen.getAllByText(/^since \d+ \w+ \d\d:\d\d$/)).toHaveLength(2);
    expect(screen.queryByText('Not set up')).toBeNull();
    expect(screen.getAllByRole('button').map((entry) => [entry.getAttribute('aria-label'), entry.textContent])).toEqual([
      ['About: Where they are sent', 'i'],
      ['Send a test to Slack', 'Send a test'],
      ['Replace Slack', 'Replace'],
      ['Remove Slack', 'Remove'],
      ['Send a test to Microsoft Teams', 'Send a test'],
      ['Replace Microsoft Teams', 'Replace'],
      ['Remove Microsoft Teams', 'Remove'],
    ]);
    // Each channel is a group of its own, so its controls can be found within it.
    expect(within(screen.getByRole('group', { name: 'Slack' })).getAllByRole('button')).toHaveLength(3);
    expect(within(screen.getByRole('group', { name: 'Microsoft Teams' })).getByText('Connected')).toBeTruthy();
  });

  it('stores a webhook address typed into a password field, and never shows it again', async () => {
    const api = fakeApi({ 'GET /api/notifications': view(), 'POST /api/notifications/channels/slack': bothConnected });
    const user = setupUser();
    render(<Notifications />);

    await user.click(await screen.findByRole('button', { name: 'Set up Slack' }));
    const field = screen.getByLabelText('Slack webhook address');
    expect(field).toHaveProperty('type', 'password');
    expect(field).toHaveProperty('required', true);
    expect(screen.getByText('An incoming webhook address from a Slack app, for one channel.')).toBeTruthy();
    await user.type(field, `  ${WEBHOOK}  `);
    await user.click(button('Save the Slack webhook address'));

    expect(await screen.findAllByText('Connected')).toHaveLength(2);
    expect(api.sent('POST /api/notifications/channels/slack')).toEqual([{ method: 'POST', path: '/api/notifications/channels/slack', body: { url: WEBHOOK } }]);
    expect(screen.queryByLabelText('Slack webhook address')).toBeNull();
    expect(document.body.textContent).not.toContain(WEBHOOK);

    // Replacing starts from an empty box, not from what was stored.
    await user.click(button('Replace Slack'));
    expect(screen.getByLabelText('Slack webhook address')).toHaveProperty('value', '');
    expect(api.unanswered).toEqual([]);
  });

  describe('the Slack app', () => {
    const appChannel = view({
      slackBotToken: true,
      channels: [
        { name: 'slack', configured: true, updatedAt: 1_700_000_000_000, slackChannel: 'C0FACTORY01' },
        { name: 'teams', configured: true, updatedAt: 1_700_000_000_000, slackChannel: null },
      ],
    });

    it('sets Slack up to post through the Slack app, by the channel ID, with no secret in the box', async () => {
      const api = fakeApi({ 'GET /api/notifications': view(), 'POST /api/notifications/channels/slack': appChannel });
      const user = setupUser();
      render(<Notifications />);

      await user.click(await screen.findByRole('button', { name: 'Set up Slack' }));
      expect(screen.getByRole('radio', { name: 'An incoming webhook' })).toHaveProperty('checked', true);
      await user.click(screen.getByRole('radio', { name: 'The Slack app, in a thread for each work item' }));
      expect(screen.queryByLabelText('Slack webhook address')).toBeNull();
      const field = screen.getByLabelText('Slack app channel ID');
      expect(field).toHaveProperty('type', 'text');
      expect(field).toHaveProperty('required', true);
      expect(screen.getByText(/^The channel's ID, at the bottom of its details in Slack\./)).toBeTruthy();
      await user.type(field, ' C0FACTORY01 ');
      await user.click(button('Save the Slack app channel'));

      expect(await screen.findByText('C0FACTORY01')).toBeTruthy();
      expect(api.sent('POST /api/notifications/channels/slack')).toEqual([{ method: 'POST', path: '/api/notifications/channels/slack', body: { channelId: 'C0FACTORY01' } }]);
      expect(within(screen.getByRole('group', { name: 'Slack' })).getByText(/through the Slack app, to/)).toBeTruthy();
      expect(screen.queryByLabelText('Slack app channel ID')).toBeNull();
      expect(api.unanswered).toEqual([]);
    });

    it('starts a replacement from the stored channel, and can go back to a webhook', async () => {
      const api = fakeApi({ 'GET /api/notifications': appChannel, 'POST /api/notifications/channels/slack': bothConnected });
      const user = setupUser();
      render(<Notifications />);

      await user.click(await screen.findByRole('button', { name: 'Replace Slack' }));
      expect(screen.getByRole('radio', { name: 'The Slack app, in a thread for each work item' })).toHaveProperty('checked', true);
      expect(screen.getByLabelText('Slack app channel ID')).toHaveProperty('value', 'C0FACTORY01');
      await user.click(screen.getByRole('radio', { name: 'An incoming webhook' }));
      await user.type(screen.getByLabelText('Slack webhook address'), WEBHOOK);
      await user.click(button('Save the Slack webhook address'));

      await waitFor(() => expect(screen.queryByText('C0FACTORY01')).toBeNull());
      expect(api.sent('POST /api/notifications/channels/slack')).toEqual([{ method: 'POST', path: '/api/notifications/channels/slack', body: { url: WEBHOOK } }]);
    });

    it('sends nothing when a Slack app channel is cancelled', async () => {
      const api = fakeApi({ 'GET /api/notifications': view() });
      const user = setupUser();
      render(<Notifications />);

      await user.click(await screen.findByRole('button', { name: 'Set up Slack' }));
      await user.click(screen.getByRole('radio', { name: 'The Slack app, in a thread for each work item' }));
      await user.type(screen.getByLabelText('Slack app channel ID'), 'C0FACTORY01');
      await user.click(button('Cancel the Slack app channel'));

      expect(screen.queryByLabelText('Slack app channel ID')).toBeNull();
      expect(api.calls.filter((call) => call.method === 'POST')).toEqual([]);
    });

    it("shows the server's reason when it refuses a channel, and keeps the form open", async () => {
      fakeApi({ 'GET /api/notifications': view(), 'POST /api/notifications/channels/slack': refuse(400, "Give the channel's ID, such as C0123456789, not its name. Nothing was stored.") });
      const user = setupUser();
      render(<Notifications />);

      await user.click(await screen.findByRole('button', { name: 'Set up Slack' }));
      await user.click(screen.getByRole('radio', { name: 'The Slack app, in a thread for each work item' }));
      await user.type(screen.getByLabelText('Slack app channel ID'), '#factory');
      await user.click(button('Save the Slack app channel'));

      expect((await screen.findByRole('alert')).textContent).toBe("Give the channel's ID, such as C0123456789, not its name. Nothing was stored.");
      expect(screen.getByLabelText('Slack app channel ID')).toHaveProperty('value', '#factory');
    });

    it('says when a Slack app channel is set but no bot token is stored', async () => {
      fakeApi({ 'GET /api/notifications': { ...appChannel, slackBotToken: false } });
      render(<Notifications />);

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe('No Slack bot token is stored, so nothing can be posted to a Slack app channel. Store one on the Credentials screen.');
      expect(within(alert).getByRole('link', { name: 'Credentials' }).getAttribute('href')).toBe('#/credentials');
    });

    it("says so when only a project's channel is a Slack app channel", async () => {
      fakeApi({ 'GET /api/notifications': view({ scopes: [{ project: 'Sandbox', repo: null, channels: ['slack'], slackChannel: 'C0SANDBOX01' }] }) });
      render(<Notifications />);

      expect((await screen.findByRole('alert')).textContent).toContain('No Slack bot token is stored');
    });

    it('says nothing of the bot token while it is stored, or while no Slack app channel is set', async () => {
      fakeApi({ 'GET /api/notifications': appChannel });
      const { unmount } = render(<Notifications />);
      await screen.findByText('C0FACTORY01');
      expect(screen.queryByRole('alert')).toBeNull();
      unmount();

      // No token stored, but nothing would be posted through the Slack app either.
      fakeApi({ 'GET /api/notifications': view({ slackBotToken: false }) });
      render(<Notifications />);
      await screen.findByRole('group', { name: 'Where they are sent' });
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('offers no Slack app for Teams', async () => {
      fakeApi({ 'GET /api/notifications': view() });
      const user = setupUser();
      render(<Notifications />);

      await user.click(await screen.findByRole('button', { name: 'Replace Microsoft Teams' }));
      expect(screen.queryByRole('radio')).toBeNull();
    });
  });

  it('explains what kind of address Teams needs when replacing its webhook', async () => {
    const api = fakeApi({ 'GET /api/notifications': view(), 'POST /api/notifications/channels/teams': view() });
    const user = setupUser();
    render(<Notifications />);

    await user.click(await screen.findByRole('button', { name: 'Replace Microsoft Teams' }));
    expect(screen.getByText('The address of a Workflows webhook ("Post to a channel when a webhook request is received").')).toBeTruthy();
    await user.type(screen.getByLabelText('Microsoft Teams webhook address'), WEBHOOK);
    await user.click(button('Save the Microsoft Teams webhook address'));

    await screen.findByRole('button', { name: 'Replace Microsoft Teams' });
    expect(api.sent('POST /api/notifications/channels/teams')).toEqual([{ method: 'POST', path: '/api/notifications/channels/teams', body: { url: WEBHOOK } }]);
  });

  it('shows the reason when the server refuses a webhook address, and keeps the form open', async () => {
    fakeApi({ 'GET /api/notifications': view(), 'POST /api/notifications/channels/slack': refuse(403, 'That is not a Slack webhook address.') });
    const user = setupUser();
    render(<Notifications />);

    await user.click(await screen.findByRole('button', { name: 'Set up Slack' }));
    await user.type(screen.getByLabelText('Slack webhook address'), WEBHOOK);
    await user.click(button('Save the Slack webhook address'));

    expect((await screen.findByRole('alert')).textContent).toBe('That is not a Slack webhook address.');
    expect(screen.getByLabelText('Slack webhook address')).toHaveProperty('value', WEBHOOK);
    expect(screen.getByText('Not set up')).toBeTruthy();
  });

  it('sends nothing when setting up a channel is cancelled', async () => {
    const api = fakeApi({ 'GET /api/notifications': view() });
    const user = setupUser();
    render(<Notifications />);

    await user.click(await screen.findByRole('button', { name: 'Set up Slack' }));
    await user.type(screen.getByLabelText('Slack webhook address'), WEBHOOK);
    await user.click(button('Cancel the Slack webhook address'));

    expect(screen.queryByLabelText('Slack webhook address')).toBeNull();
    expect(button('Set up Slack')).toBeTruthy();
    expect(api.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it('sends a test message to a connected channel and says it was sent', async () => {
    const api = fakeApi({ 'GET /api/notifications': view(), 'POST /api/notifications/channels/teams/test': { sent: true } });
    const user = setupUser();
    render(<Notifications />);

    await user.click(await screen.findByRole('button', { name: 'Send a test to Microsoft Teams' }));

    expect(await screen.findByText('Test message sent')).toBeTruthy();
    expect(api.sent('POST /api/notifications/channels/teams/test')).toEqual([{ method: 'POST', path: '/api/notifications/channels/teams/test', body: {} }]);
    expect(api.unanswered).toEqual([]);
  });

  it('shows the reason when a test message cannot be sent', async () => {
    fakeApi({ 'GET /api/notifications': view(), 'POST /api/notifications/channels/teams/test': refuse(502, 'Teams answered 404 to the test message.') });
    const user = setupUser();
    render(<Notifications />);

    await user.click(await screen.findByRole('button', { name: 'Send a test to Microsoft Teams' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Teams answered 404 to the test message.');
    expect(screen.queryByText('Test message sent')).toBeNull();
  });

  it('removes a webhook address by sending null for it', async () => {
    const api = fakeApi({ 'GET /api/notifications': view(), 'POST /api/notifications/channels/teams': noneConnected });
    const user = setupUser();
    render(<Notifications />);

    await user.click(await screen.findByRole('button', { name: 'Remove Microsoft Teams' }));

    expect(await screen.findAllByText('Not set up')).toHaveLength(2);
    expect(api.sent('POST /api/notifications/channels/teams')).toEqual([{ method: 'POST', path: '/api/notifications/channels/teams', body: { url: null } }]);
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('shows the reason when the server refuses to remove a webhook address, and leaves the channel connected', async () => {
    fakeApi({ 'GET /api/notifications': view(), 'POST /api/notifications/channels/teams': refuse(403, 'Only an administrator may change notifications.') });
    const user = setupUser();
    render(<Notifications />);

    await user.click(await screen.findByRole('button', { name: 'Remove Microsoft Teams' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Only an administrator may change notifications.');
    expect(screen.getByText('Connected')).toBeTruthy();
  });

  it('says what the channels are for behind its Info button, and offers no choice of the events, which are the rows above it', async () => {
    const api = fakeApi({ 'GET /api/notifications': view() });
    render(<Notifications />);

    await screen.findByRole('group', { name: 'Where they are sent' });
    const about =
      "Short messages to Slack or Teams when something needs a person. A webhook address lets anyone who has it post to the channel, so it is stored encrypted and never shown again. Slack can instead post through the Slack app, which keeps each work item's messages in one thread.";
    expect(screen.queryByText(about)).toBeNull();
    expect(await aboutText('Where they are sent')).toBe(about);
    // Which events are sent is a setting every level can set: they are rows of the Notifications section (Overrides.*.test.tsx).
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('holds every control while a change is on its way, then lets go', async () => {
    const pending = deferred<NotificationsView>();
    fakeApi({ 'GET /api/notifications': view(), 'POST /api/notifications/channels/teams': () => pending.promise });
    const user = setupUser();
    render(<Notifications />);

    await user.click(await screen.findByRole('button', { name: 'Remove Microsoft Teams' }));

    expect(button('Set up Slack')).toHaveProperty('disabled', true);
    expect(button('Send a test to Microsoft Teams')).toHaveProperty('disabled', true);
    expect(button('Remove Microsoft Teams')).toHaveProperty('disabled', true);
    pending.resolve(view());
    await waitFor(() => expect(button('Set up Slack')).toHaveProperty('disabled', false));
    expect(button('Remove Microsoft Teams')).toHaveProperty('disabled', false);
  });

  it('forgets that a test message was sent once the channel is removed', async () => {
    fakeApi({ 'GET /api/notifications': view(), 'POST /api/notifications/channels/teams/test': { sent: true }, 'POST /api/notifications/channels/teams': noneConnected });
    const user = setupUser();
    render(<Notifications />);

    await user.click(await screen.findByRole('button', { name: 'Send a test to Microsoft Teams' }));
    await screen.findByText('Test message sent');
    await user.click(button('Remove Microsoft Teams'));

    expect(await screen.findAllByText('Not set up')).toHaveLength(2);
    expect(screen.queryByText('Test message sent')).toBeNull();
  });

  it('forgets a webhook address that was typed and then cancelled', async () => {
    fakeApi({ 'GET /api/notifications': view() });
    const user = setupUser();
    render(<Notifications />);

    await user.click(await screen.findByRole('button', { name: 'Set up Slack' }));
    await user.type(screen.getByLabelText('Slack webhook address'), WEBHOOK);
    await user.click(button('Cancel the Slack webhook address'));
    await user.click(button('Set up Slack'));

    expect(screen.getByLabelText('Slack webhook address')).toHaveProperty('value', '');
  });

  it('says the credential store is locked and will not take a webhook address', async () => {
    fakeApi({ 'GET /api/notifications': view({ available: false }) });
    render(<Notifications />);

    expect(await screen.findByText('The credential store is locked, so no webhook address can be stored.')).toBeTruthy();
    expect(button('Set up Slack')).toHaveProperty('disabled', true);
    expect(button('Replace Microsoft Teams')).toHaveProperty('disabled', true);
  });

  it('does not mention a locked store while the store is open', async () => {
    fakeApi({ 'GET /api/notifications': view() });
    render(<Notifications />);

    await screen.findByRole('heading', { name: 'Where they are sent' });
    expect(screen.queryByText('The credential store is locked, so no webhook address can be stored.')).toBeNull();
    expect(button('Set up Slack')).toHaveProperty('disabled', false);
    expect(button('Replace Microsoft Teams')).toHaveProperty('disabled', false);
  });

  describe('by role', () => {
    const disabledWith = (name: string, reason: string) => {
      const control = screen.getByRole('button', { name }) as HTMLButtonElement;
      expect([control.disabled, control.title], name).toEqual([true, reason]);
    };

    it.each(['viewer', 'operator'] as const)('shows a %s what is set, with every change disabled and why', async (role) => {
      const api = fakeApi({ 'GET /api/notifications': view() });
      const user = setupUser();
      renderAs(role, <Notifications />);
      await screen.findByRole('heading', { name: 'Slack' });

      expect(within(screen.getByRole('group', { name: 'Microsoft Teams' })).getByText('Connected')).toBeTruthy();
      disabledWith('Set up Slack', ROLE_REFUSALS.admin);
      disabledWith('Replace Microsoft Teams', ROLE_REFUSALS.admin);
      disabledWith('Remove Microsoft Teams', ROLE_REFUSALS.admin);
      await user.click(button('Remove Microsoft Teams'));
      expect(api.calls.filter((call) => call.method === 'POST')).toEqual([]);
    });

    it('does not let a viewer send a test message, and says why', async () => {
      fakeApi({ 'GET /api/notifications': view() });
      renderAs('viewer', <Notifications />);
      await screen.findByRole('heading', { name: 'Slack' });

      disabledWith('Send a test to Microsoft Teams', ROLE_REFUSALS.operator);
    });

    it('lets an operator send a test message, which is all an operator may do here', async () => {
      const api = fakeApi({ 'GET /api/notifications': view(), 'POST /api/notifications/channels/teams/test': { sent: true } });
      const user = setupUser();
      renderAs('operator', <Notifications />);

      const test = await screen.findByRole('button', { name: 'Send a test to Microsoft Teams' });
      expect(test).toHaveProperty('disabled', false);
      await user.click(test);

      expect(await screen.findByText('Test message sent')).toBeTruthy();
      expect(api.sent('POST /api/notifications/channels/teams/test')).toHaveLength(1);
    });
  });
});
