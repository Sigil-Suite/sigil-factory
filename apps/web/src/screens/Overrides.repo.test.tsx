// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { aboutText, refuse } from '../testing.js';
import { button, chosen, goTo, notifications, open, openRow, OVERRIDES, posts, REFUSAL, row, section, sections, sentForRepo, setHere, settings, WEBHOOK, withProject, withRepo } from './Overrides.testing.js';

describe('OverridesEditor', () => {
  describe('for a repo', () => {
    it('starts every row as the same as its project, showing what the project has in force', async () => {
      const { api } = await open('repo', withProject({ maxCostPerJobUsd: 3, planApproval: true, models: { plan: 'claude-haiku-5-5', review: null }, notifyEvents: { 'job-failed': false }, allowAnyone: false, allowedUsers: ['cy@example.com'] }));

      // Set by the project.
      expect(await chosen('Whose tags start a job')).toBe('Same as Sandbox: 1 person listed');
      expect(await chosen('Most one job may cost')).toBe('Same as Sandbox: $3');
      expect(await chosen('Plan approval override')).toBe('Same as Sandbox: factory:auto items wait for approval too');
      expect(await chosen('Plan')).toBe('Same as Sandbox: claude-haiku-5-5');
      expect(await chosen('Review')).toBe('Same as Sandbox: the default, claude-sonnet-5-5');
      expect(await chosen('A job failed')).toBe('Same as Sandbox: not sent');
      // Passed on from the factory.
      expect(await chosen('Most its jobs may cost per day (UTC)')).toBe('Same as Sandbox: no limit');
      expect(await chosen('Child tasks from a plan')).toBe('Same as Sandbox: not creating child tasks');
      expect(await chosen("Work item's owner as pull request reviewer")).toBe('Same as Sandbox: do not add a reviewer');
      expect(await chosen('Draft or ready pull request')).toBe('Same as Sandbox: open pull requests as drafts');
      expect(await chosen('A job was cancelled')).toBe('Same as Sandbox: not sent');
      // The repo sets nothing itself: no section counts anything.
      expect(sections().queryAllByRole('link', { description: /set$/ })).toEqual([]);
      expect(section('Notifications').queryByText('Set here')).toBeNull();
      expect(await aboutText('Notifications')).toContain('What sandbox-api sets here is used instead of Sandbox\'s setting. Anything left as "Same as Sandbox" follows Sandbox, including when it changes later.');
      await goTo('spending');
      expect(await aboutText('Spending')).toContain('A daily cap set here counts only the jobs of sandbox-api, and replaces the cap from Sandbox for them.');
      expect(api.unanswered).toEqual([]);
    });

    it('saves a choice for the repo, naming the project and the repo', async () => {
      const { api, user } = await open('repo', settings(), { [OVERRIDES]: withRepo({ prReviewer: 'required' }) });

      await user.selectOptions(await row("Work item's owner as pull request reviewer"), 'Required reviewer');

      await waitFor(async () => expect(await setHere("Work item's owner as pull request reviewer")).toBe(true));
      expect(api.sent(OVERRIDES)).toEqual(sentForRepo({ prReviewer: 'required' }));
      expect(sections().getByRole('link', { name: 'Plans and pull requests', description: '1 set' })).toBeTruthy();
      // The repo's own setting is counted for the repo, not for its project.
      const levels = within(screen.getByRole('navigation', { name: 'Levels' }));
      expect(levels.getByRole('link', { name: 'Repo sandbox-api in Sandbox', description: '1 set' })).toBeTruthy();
      expect(levels.getByRole('link', { name: 'Project Sandbox', description: '' })).toBeTruthy();
      expect(api.unanswered).toEqual([]);
    });

    it('inherits ready pull requests from the project, and saves drafts for the repo alone', async () => {
      const { api, user } = await open('repo', withProject({ prOpenAs: 'ready' }), { [OVERRIDES]: withProject({ prOpenAs: 'ready' }, { prOpenAs: 'draft' }) });

      expect(await chosen('Draft or ready pull request')).toBe('Same as Sandbox: open pull requests ready for review');
      await user.selectOptions(await row('Draft or ready pull request'), 'Open pull requests as drafts');

      // Set here, and the row showing it: the row catches up with what was stored a render later.
      await waitFor(async () => {
        expect(await setHere('Draft or ready pull request')).toBe(true);
        expect(await chosen('Draft or ready pull request')).toBe('Open pull requests as drafts');
      });
      expect(api.sent(OVERRIDES)).toEqual(sentForRepo({ prOpenAs: 'draft' }));
      expect(api.unanswered).toEqual([]);
    });

    it('shows the reason when the server refuses a draft or ready choice, and leaves the row as it was', async () => {
      const { user } = await open('repo', settings(), { [OVERRIDES]: refuse(403, REFUSAL) });

      await user.selectOptions(await row('Draft or ready pull request'), 'Open pull requests ready for review');

      expect((await screen.findByRole('alert')).textContent).toBe(REFUSAL);
      expect(await chosen('Draft or ready pull request')).toBe('Same as Sandbox: open pull requests as drafts');
      expect(await setHere('Draft or ready pull request')).toBe(false);
    });

    it('saves whether an event is sent for the repo', async () => {
      const { api, user } = await open('repo', settings(), { [OVERRIDES]: withRepo({ notifyEvents: { 'job-cancelled': true } }) });

      await user.selectOptions(await row('A job was cancelled'), 'Send');

      await waitFor(async () => expect(await setHere('A job was cancelled')).toBe(true));
      expect(api.sent(OVERRIDES)).toEqual(sentForRepo({ notifyEvents: { 'job-cancelled': true } }));
    });

    it('saves an amount with the Save button, which is offered only for an amount that has changed', async () => {
      const { api, user } = await open('repo', settings(), { [OVERRIDES]: withRepo({ dailyCostCapUsd: 12 }) });

      await user.selectOptions(await row('Most its jobs may cost per day (UTC)'), 'An amount in US dollars');
      const save = () => section('Spending').getByRole('button', { name: 'Save: Most its jobs may cost per day, for sandbox-api' });
      expect(save()).toHaveProperty('disabled', true);
      await user.type(screen.getByLabelText('Most its jobs may cost per day (UTC): An amount in US dollars'), '12');
      expect(save()).toHaveProperty('disabled', false);
      await user.click(save());

      await waitFor(async () => expect(await setHere('Most its jobs may cost per day (UTC)')).toBe(true));
      expect(api.sent(OVERRIDES)).toEqual(sentForRepo({ dailyCostCapUsd: 12 }));
      expect(save()).toHaveProperty('disabled', true);
      expect(api.unanswered).toEqual([]);
    });

    it('refuses a bad amount with a message and sends nothing', async () => {
      const { api, user } = await open('repo');

      await user.selectOptions(await row('Most one job may cost'), 'An amount in US dollars');
      await user.type(screen.getByLabelText('Most one job may cost: An amount in US dollars'), 'five');
      await user.click(button('Save: Most one job may cost, for sandbox-api'));

      expect(section('Spending').getByRole('alert').textContent).toBe('Give a number of US dollars above zero.');
      expect(posts(api)).toEqual([]);
    });

    it('sends null for no limit in the repo', async () => {
      const { api, user } = await open('repo', settings(), { [OVERRIDES]: withRepo({ maxCostPerJobUsd: null }) });

      await user.selectOptions(await row('Most one job may cost'), 'No limit here');

      await waitFor(async () => expect(await setHere('Most one job may cost')).toBe(true));
      expect(api.sent(OVERRIDES)).toEqual(sentForRepo({ maxCostPerJobUsd: null }));
    });

    it('saves a model for one stage in the repo', async () => {
      const { api, user } = await open('repo', settings(), { [OVERRIDES]: withRepo({ models: { implement: 'claude-fable-5-2' } }) });

      await user.selectOptions(await row('Implement'), 'A model ID');
      await user.type(screen.getByLabelText('Implement: A model ID'), 'claude-fable-5-2');
      await user.click(button('Save: Implement model, for sandbox-api'));

      await waitFor(async () => expect(await setHere('Implement')).toBe(true));
      expect(api.sent(OVERRIDES)).toEqual(sentForRepo({ models: { implement: 'claude-fable-5-2' } }));
    });

    it('refuses an emptied model ID with a message and sends nothing', async () => {
      const { api, user } = await open('repo', withRepo({ models: { address: 'claude-haiku-5-5' } }));

      await openRow('Address review');
      await user.clear(screen.getByLabelText('Address review: A model ID'));
      await user.click(button('Save: Address review model, for sandbox-api'));

      expect(section('Models').getByRole('alert').textContent).toBe('Give a model ID such as claude-sonnet-5-5.');
      expect(posts(api)).toEqual([]);
    });

    it('saves a list of its own of who may start jobs', async () => {
      const { api, user } = await open('repo', settings(), { [OVERRIDES]: withRepo({ allowAnyone: false, allowedUsers: ['cy@example.com'] }) });

      await user.selectOptions(await row('Whose tags start a job'), 'Only the people listed here');
      expect(section('Access').getByText('This list is used instead of the one from Sandbox, not as well as it. With nobody listed, no tag starts a job here.')).toBeTruthy();
      await user.type(screen.getByLabelText('Azure DevOps sign-in addresses, one per line'), 'cy@example.com');
      await user.click(section('Access').getByRole('button', { name: 'Save list' }));

      await waitFor(async () => expect(await setHere('Whose tags start a job')).toBe(true));
      expect(api.sent(OVERRIDES)).toEqual(sentForRepo({ allowAnyone: false, allowedUsers: ['cy@example.com'] }));
    });

    it('sends "inherit" when a row set in the repo is put back to the same as its project', async () => {
      const { api, user } = await open('repo', withRepo({ planTasks: true }), { [OVERRIDES]: settings() });

      expect(await setHere('Child tasks from a plan')).toBe(true);
      expect(await chosen('Child tasks from a plan')).toBe('Create child tasks');
      await user.selectOptions(await row('Child tasks from a plan'), 'Same as Sandbox: not creating child tasks');

      await waitFor(async () => expect(await setHere('Child tasks from a plan')).toBe(false));
      expect(api.sent(OVERRIDES)).toEqual(sentForRepo({ planTasks: 'inherit' }));
      expect(sections().getByRole('link', { name: 'Plans and pull requests', description: '' })).toBeTruthy();
    });

    it('shows the reason when the server refuses a change to the repo', async () => {
      const { user } = await open('repo', settings(), { [OVERRIDES]: refuse(403, REFUSAL) });

      await user.selectOptions(await row('Plan approval override'), 'factory:auto items wait for approval too');

      expect((await screen.findByRole('alert')).textContent).toBe(REFUSAL);
      expect(await chosen('Plan approval override')).toBe('Same as Sandbox: factory:auto items run straight into implement');
    });

    describe('its own Slack and Teams channels', () => {
      const ownTeams = notifications({ scopes: [{ project: 'Sandbox', repo: 'sandbox-api', channels: ['teams'], slackChannel: null }] });

      it('posts where its project does, even when the project has a channel of its own', async () => {
        await open('repo', settings(), { 'GET /api/notifications': notifications({ scopes: [{ project: 'Sandbox', repo: null, channels: ['slack'], slackChannel: null }] }) }, 'admin', 'notifications');

        expect(section('Notifications').getAllByText('same channel as Sandbox')).toHaveLength(2);
        expect(section('Notifications').queryByText('Its own channel')).toBeNull();
        expect(section('Notifications').queryByRole('button', { name: /^Send a test to the / })).toBeNull();
        expect(section('Notifications').queryByRole('button', { name: /^Remove the / })).toBeNull();
      });

      it('stores a webhook address for the repo, naming the project and the repo', async () => {
        const { api, user } = await open('repo', settings(), { 'POST /api/notifications/channels/teams': ownTeams }, 'admin', 'notifications');

        await user.click(section('Notifications').getByRole('button', { name: 'Set the Microsoft Teams channel here' }));
        const field = section('Notifications').getByLabelText('Microsoft Teams webhook address');
        expect(field).toHaveProperty('type', 'password');
        await user.type(field, WEBHOOK);
        await user.click(button('Save the Microsoft Teams webhook address of sandbox-api'));

        expect(await section('Notifications').findByText('Its own channel')).toBeTruthy();
        expect(api.sent('POST /api/notifications/channels/teams')).toEqual([{ method: 'POST', path: '/api/notifications/channels/teams', body: { project: 'Sandbox', repo: 'sandbox-api', url: WEBHOOK } }]);
        expect(document.body.textContent).not.toContain(WEBHOOK);
        expect(section('Notifications').getByRole('button', { name: 'Replace the Microsoft Teams channel here' })).toBeTruthy();
        expect(api.unanswered).toEqual([]);
      });

      it("sends a test message to the repo's own channel", async () => {
        const { api, user } = await open('repo', settings(), { 'GET /api/notifications': ownTeams, 'POST /api/notifications/channels/teams/test': { sent: true } }, 'admin', 'notifications');

        await user.click(button('Send a test to the Microsoft Teams channel of sandbox-api'));

        expect(await section('Notifications').findByText('Test message sent')).toBeTruthy();
        expect(api.sent('POST /api/notifications/channels/teams/test')).toEqual([{ method: 'POST', path: '/api/notifications/channels/teams/test', body: { project: 'Sandbox', repo: 'sandbox-api' } }]);
      });

      it("removes the repo's own channel", async () => {
        const { api, user } = await open('repo', settings(), { 'GET /api/notifications': ownTeams, 'POST /api/notifications/channels/teams': notifications() }, 'admin', 'notifications');

        await user.click(button('Remove the Microsoft Teams channel of sandbox-api'));

        expect(await section('Notifications').findByRole('button', { name: 'Set the Microsoft Teams channel here' })).toBeTruthy();
        expect(api.sent('POST /api/notifications/channels/teams')).toEqual([{ method: 'POST', path: '/api/notifications/channels/teams', body: { project: 'Sandbox', repo: 'sandbox-api', url: null } }]);
        expect(section('Notifications').getAllByText('same channel as Sandbox')).toHaveLength(2);
      });

      it('shows the reason when the server refuses the webhook address', async () => {
        const { user } = await open('repo', settings(), { 'POST /api/notifications/channels/slack': refuse(403, REFUSAL) }, 'admin', 'notifications');

        await user.click(section('Notifications').getByRole('button', { name: 'Set the Slack channel here' }));
        await user.type(section('Notifications').getByLabelText('Slack webhook address'), WEBHOOK);
        await user.click(button('Save the Slack webhook address of sandbox-api'));

        expect((await section('Notifications').findByRole('alert')).textContent).toBe(REFUSAL);
        expect(section('Notifications').getByLabelText('Slack webhook address')).toHaveProperty('value', WEBHOOK);
      });
    });
  });
});
