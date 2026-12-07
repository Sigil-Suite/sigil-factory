// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS } from '@sigil-factory/shared';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { button, change, goTo, notifications, open, posts, rowOf, sectionOf, settings, withProject } from './Overrides.testing.js';

describe('OverridesEditor', () => {
  describe('by role', () => {
    const ownSlack = notifications({ scopes: [{ project: 'Sandbox', repo: null, channels: ['slack'], slackChannel: null }] });
    const held = (element: HTMLElement) => [(element as HTMLSelectElement | HTMLButtonElement).disabled, element.title];

    it.each(['viewer', 'operator'] as const)('shows a %s what a project sets, with every change disabled and why', async (role) => {
      const { api, user } = await open('project', withProject({ maxCostPerJobUsd: 2, allowAnyone: false, allowedUsers: ['cy@example.com'] }), { 'GET /api/notifications': ownSlack }, role);

      // What the project sets is in its rows, as values; Change, which leads only to a change, is held back.
      await goTo('spending');
      expect(rowOf('Most one job may cost').getByText('$2.00')).toBeTruthy();
      expect(rowOf('Most one job may cost').getByText('Set here')).toBeTruthy();
      await goTo('access');
      expect(rowOf('Whose tags start a job').getByText('1 person listed')).toBeTruthy();
      for (const label of ['Whose tags start a job', 'Most one job may cost', 'Most its jobs may cost per day (UTC)', 'Plan approval override', 'Child tasks from a plan', 'Draft or ready pull request', 'Automatic address on a Waiting for author vote', 'Plan', 'A job failed']) {
        await goTo(sectionOf(label));
        expect(held(change(label)), label).toEqual([true, ROLE_REFUSALS.admin]);
        await user.click(change(label));
        expect(change(label).getAttribute('aria-expanded'), label).toBe('false');
      }
      await goTo('notifications');
      for (const name of ['Replace the Slack channel here', 'Set the Microsoft Teams channel here', 'Remove the Slack channel of Sandbox']) {
        expect(held(button(name)), name).toEqual([true, ROLE_REFUSALS.admin]);
      }
      expect(screen.queryByRole('combobox')).toBeNull();
      expect(posts(api)).toEqual([]);
    });

    it('does not let a viewer send a test message to a channel of a project, and says why', async () => {
      await open('project', settings(), { 'GET /api/notifications': ownSlack }, 'viewer', 'notifications');

      expect(held(button('Send a test to the Slack channel of Sandbox'))).toEqual([true, ROLE_REFUSALS.operator]);
    });

    it('lets an operator send a test message to a channel of a project', async () => {
      const { api, user } = await open('project', settings(), { 'GET /api/notifications': ownSlack, 'POST /api/notifications/channels/slack/test': { sent: true } }, 'operator', 'notifications');

      expect(held(button('Send a test to the Slack channel of Sandbox'))).toEqual([false, '']);
      await user.click(button('Send a test to the Slack channel of Sandbox'));

      expect(await screen.findByText('Test message sent')).toBeTruthy();
      expect(api.sent('POST /api/notifications/channels/slack/test')).toHaveLength(1);
    });
  });
});
