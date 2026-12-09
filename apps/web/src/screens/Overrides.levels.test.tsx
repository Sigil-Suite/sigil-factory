// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { button, notifications, open, OVERRIDES, row, section, settings, settled } from './Overrides.testing.js';

describe('OverridesEditor', () => {
  describe('at the level of a project and at the level of its repo', () => {
    it.each(['project', 'repo'] as const)('shows one Models section for a %s, with a list of known models of its own and no id twice on the page', async (scope) => {
      const { user } = await open(scope, settings(), {}, 'admin', 'models');

      expect(screen.getAllByRole('region', { name: 'Models' })).toHaveLength(1);
      await user.selectOptions(await row('Plan'), 'A model ID');
      const ids = [...document.querySelectorAll('[id]')].map((element) => element.id);
      expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
      const list = section('Models').getByLabelText('Plan: A model ID').getAttribute('list');
      // The box offers the models of the section's own list.
      expect(document.querySelectorAll(`datalist[id="${list}"]`)).toHaveLength(1);
      expect([...document.querySelector(`datalist[id="${list}"]`)!.querySelectorAll('option')].map((option) => option.value)).toEqual(['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
      expect(screen.getByRole('region', { name: 'Models' }).querySelector(`datalist[id="${list}"]`)).not.toBeNull();
    });

    it.each([
      ['project', 'Sandbox', { project: 'Sandbox' }],
      ['repo', 'sandbox-api', { project: 'Sandbox', repo: 'sandbox-api' }],
    ] as const)('names the Save of a row for the %s it saves, and sends that level', async (scope, name, where) => {
      const { api, user } = await open(scope, settings(), { [OVERRIDES]: settings() });

      await user.selectOptions(await row('Plan'), 'A model ID');
      await user.type(screen.getByLabelText('Plan: A model ID'), 'claude-haiku-5-5');
      expect(screen.getAllByRole('button', { name: /^Save: Plan model, for / })).toHaveLength(1);
      await user.click(button(`Save: Plan model, for ${name}`));

      await settled();
      expect(api.sent(OVERRIDES)).toEqual([{ method: 'POST', path: '/api/settings/overrides', body: { ...where, overrides: { models: { plan: 'claude-haiku-5-5' } } } }]);
    });

    it('names the test and remove buttons of a channel for the level that owns it', async () => {
      const own = notifications({
        scopes: [
          { project: 'Sandbox', repo: null, channels: ['slack'], slackChannel: null },
          { project: 'Sandbox', repo: 'sandbox-api', channels: ['slack'], slackChannel: null },
        ],
      });
      const { api, user } = await open('repo', settings(), { 'GET /api/notifications': own, 'POST /api/notifications/channels/slack/test': { sent: true } }, 'admin', 'notifications');
      const ofRepo = () => section('Notifications');

      // Only the repo's own buttons are in the repo's Notifications section.
      expect(screen.queryByRole('button', { name: 'Send a test to the Slack channel of Sandbox' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Remove the Slack channel of Sandbox' })).toBeNull();
      expect(ofRepo().getByRole('button', { name: 'Send a test to the Slack channel of sandbox-api' }).textContent).toBe('Send a test');
      expect(ofRepo().getByRole('button', { name: 'Remove the Slack channel of sandbox-api' }).textContent).toBe('Remove');
      await user.click(button('Send a test to the Slack channel of sandbox-api'));

      await ofRepo().findByText('Test message sent');
      expect(api.sent('POST /api/notifications/channels/slack/test')).toEqual([{ method: 'POST', path: '/api/notifications/channels/slack/test', body: { project: 'Sandbox', repo: 'sandbox-api' } }]);
    });
  });
});
