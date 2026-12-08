// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS, type ScopeOverrides, type ScopeOverridesPatch, type ScopeValues, type SettingsView, type UserRole } from '@sigil-factory/shared';
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { aboutText, deferred, fakeApi, refuse, renderAs, RETENTION_ROUTES, type Answer } from '../testing.js';
import { Settings } from './Settings.js';
import { button, change, chosen, goTo, notifications, open, openRow, options, OVERRIDES, posts, row, rowOf, sectionOf, settings, settled } from './Overrides.testing.js';

describe('OverridesEditor', () => {
  describe('for the whole factory', () => {
    const sentForFactory = (overrides: ScopeOverridesPatch) => [{ method: 'POST', path: '/api/settings/overrides', body: { overrides } }];
    /** Renders Settings for the whole factory, where the rows are of its top level. */
    const openFactory = (view: SettingsView = settings(), routes: Record<string, Answer> = {}, role: UserRole = 'admin') => open('factory', view, routes, role);

    it('shows nothing until the settings have loaded', async () => {
      const pending = deferred<SettingsView>();
      fakeApi({ 'GET /api/settings': () => pending.promise, 'GET /api/notifications': notifications(), ...RETENTION_ROUTES });
      renderAs('admin', <Settings route="/settings/factory/plans" />);

      expect(screen.getByText('Loading.')).toBeTruthy();
      expect(screen.queryByRole('region', { name: 'Plans and pull requests' })).toBeNull();
      pending.resolve(settings());
      expect(await screen.findByRole('region', { name: 'Plans and pull requests' })).toBeTruthy();
      expect(change('Plan approval override')).toBeTruthy();
    });

    it('shows what the factory has in force in every row, with nothing to inherit', async () => {
      const { api, user } = await openFactory();

      expect(await chosen('Whose tags start a job')).toBe('Only the people listed');
      expect(screen.getByLabelText('Azure DevOps sign-in addresses, one per line')).toHaveProperty('value', 'ana@example.com\nbo@example.com');
      expect(await chosen('Most one job may cost')).toBe('An amount in US dollars');
      expect(screen.getByLabelText('Most one job may cost: An amount in US dollars')).toHaveProperty('value', '5');
      expect(await chosen('Most all jobs may cost per day (UTC)')).toBe('No cap');
      expect(await chosen('Plan approval override')).toBe('factory:auto items run straight into implement');
      expect(await chosen('Child tasks from a plan')).toBe('Do not create child tasks');
      expect(await chosen("Work item's owner as pull request reviewer")).toBe('Do not add a reviewer');
      expect(await chosen('Draft or ready pull request')).toBe('Open pull requests as drafts');
      expect(await chosen('Automatic review of a new pull request')).toBe('Review only when someone asks');
      expect(await chosen('Reviews post findings from')).toBe('High severity only');
      expect(await chosen('Automatic address on a Waiting for author vote')).toBe('Address only when someone asks');
      expect(await chosen('Review')).toBe('A model ID');
      expect(screen.getByLabelText('Review: A model ID')).toHaveProperty('value', 'claude-opus-5-5');
      expect(await chosen('Plan')).toBe('The default, claude-sonnet-5-5');
      expect(await chosen('A job failed')).toBe('Send');
      expect(await chosen('A job was cancelled')).toBe('Do not send');
      // A credential's expiry is the factory's alone, so it is a row here and not at a project or a repo.
      expect(await chosen('A credential expires within two weeks, or has expired')).toBe('Send');
      expect(screen.queryByText(/^Same as/)).toBeNull();
      expect(screen.queryByText(/^What .* sets here is used instead of/)).toBeNull();
      // The factory's own channels, not a project's: none is set "here".
      expect(screen.queryByRole('button', { name: /channel here$/ })).toBeNull();
      // Nothing is inherited: a row is the built-in default, or set here where the factory chose another value.
      await goTo('plans');
      expect(rowOf('Plan approval override').getByText('Set here')).toBeTruthy();
      expect(rowOf('Child tasks from a plan').getByText('Default')).toBeTruthy();
      expect(screen.queryByText('Factory')).toBeNull();
      // Each row's help is under its "?".
      expect(screen.queryByText(/A plan always waits for a person to add/)).toBeNull();
      await user.click(button('About: Plan approval override'));
      expect(screen.getByText(/A plan always waits for a person to add/)).toBeTruthy();
      expect(api.unanswered).toEqual([]);
    });

    it('offers only values, the same as a project or a repo offers beside "Same as"', async () => {
      await openFactory(settings({ allowAnyone: true }));

      expect(await options('Whose tags start a job')).toEqual(['Only the people listed', 'Anyone in the organization']);
      expect(await chosen('Whose tags start a job')).toBe('Anyone in the organization');
      expect(screen.getByText(/The list below is kept, and applies again/)).toBeTruthy();
      expect(await options('Most one job may cost')).toEqual(['No limit', 'An amount in US dollars']);
      expect(await options('Most all jobs may cost per day (UTC)')).toEqual(['No cap', 'An amount in US dollars']);
      expect(await options('Plan approval override')).toEqual(['factory:auto items wait for approval too', 'factory:auto items run straight into implement']);
      expect(await options('Child tasks from a plan')).toEqual(['Create child tasks', 'Do not create child tasks']);
      expect(await options("Work item's owner as pull request reviewer")).toEqual(['Do not add a reviewer', 'Optional reviewer', 'Required reviewer']);
      expect(await options('Draft or ready pull request')).toEqual(['Open pull requests as drafts', 'Open pull requests ready for review']);
      expect(await options('Automatic review of a new pull request')).toEqual(['Review pull requests automatically', 'Review only when someone asks']);
      expect(await options('Reviews post findings from')).toEqual(['High severity only', 'Medium severity and higher', 'Low: every finding']);
      expect(await options('Automatic address on a Waiting for author vote')).toEqual(['Address on a Waiting for author vote', 'Address only when someone asks']);
      expect(await options('Plan')).toEqual(['The default, claude-sonnet-5-5', 'A model ID']);
      expect(await options('A credential expires within two weeks, or has expired')).toEqual(['Send', 'Do not send']);
    });

    it('says when nobody may start jobs', async () => {
      await openFactory(settings({ allowedUsers: [] }));
      await openRow('Whose tags start a job');

      expect(screen.getByText('Nobody yet, so no tag starts a job.')).toBeTruthy();
    });

    const factoryChoices: [label: string, option: string, patch: ScopeOverrides, after: Partial<ScopeValues>][] = [
      ['Plan approval override', 'factory:auto items wait for approval too', { planApproval: true }, { planApproval: true }],
      ['Child tasks from a plan', 'Create child tasks', { planTasks: true }, { planTasks: true }],
      ["Work item's owner as pull request reviewer", 'Required reviewer', { prReviewer: 'required' }, { prReviewer: 'required' }],
      ['Draft or ready pull request', 'Open pull requests ready for review', { prOpenAs: 'ready' }, { prOpenAs: 'ready' }],
      ['Automatic review of a new pull request', 'Review pull requests automatically', { autoReview: true }, { autoReview: true }],
      ['Reviews post findings from', 'Medium severity and higher', { reviewPostSeverity: 'medium' }, { reviewPostSeverity: 'medium' }],
      ['Reviews post findings from', 'Low: every finding', { reviewPostSeverity: 'low' }, { reviewPostSeverity: 'low' }],
      ['Automatic address on a Waiting for author vote', 'Address on a Waiting for author vote', { autoAddress: true }, { autoAddress: true }],
      ['Fix conflicts automatically', 'Fix a conflict only when someone asks', { autoFixConflicts: false }, { autoFixConflicts: false }],
      ['A job was cancelled', 'Send', { notifyEvents: { 'job-cancelled': true } }, { notifyEvents: { 'job-failed': true, 'job-needs-review': true, 'job-cancelled': true, 'credential-expiring': true } }],
      ['A credential expires within two weeks, or has expired', 'Do not send', { notifyEvents: { 'credential-expiring': false } }, { notifyEvents: { 'job-failed': true, 'job-needs-review': true, 'job-cancelled': false, 'credential-expiring': false } }],
      ['Whose tags start a job', 'Anyone in the organization', { allowAnyone: true }, { allowAnyone: true }],
    ];
    it.each(factoryChoices)('saves "%s" as "%s" for the whole factory as soon as it is chosen, with no project', async (label, option, patch, after) => {
      const { api, user } = await openFactory(settings(), { [OVERRIDES]: settings(after) });

      await user.selectOptions(await row(label), option);

      await waitFor(async () => expect(await chosen(label)).toBe(option));
      await settled();
      expect(api.sent(OVERRIDES)).toEqual(sentForFactory(patch));
      expect(screen.queryByText(/^Same as/)).toBeNull();
      expect(api.unanswered).toEqual([]);
    });

    it('goes back to only the people listed, keeping the list', async () => {
      const { api, user } = await openFactory(settings({ allowAnyone: true }), { [OVERRIDES]: settings() });

      await user.selectOptions(await row('Whose tags start a job'), 'Only the people listed');

      await waitFor(async () => expect(await chosen('Whose tags start a job')).toBe('Only the people listed'));
      expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ allowAnyone: false }));
      expect(screen.getByLabelText('Azure DevOps sign-in addresses, one per line')).toHaveProperty('value', 'ana@example.com\nbo@example.com');
    });

    it('saves the list of people, one address per line or separated by commas, once it has changed', async () => {
      const { api, user } = await openFactory(settings(), { [OVERRIDES]: settings({ allowedUsers: ['ana@example.com', 'cy@example.com', 'di@example.com'] }) });
      await openRow('Whose tags start a job');
      const list = screen.getByLabelText('Azure DevOps sign-in addresses, one per line');

      expect(button('Save the list of people who may start jobs')).toHaveProperty('disabled', true);
      expect(button('Save the list of people who may start jobs').textContent).toBe('Save list');
      await user.clear(list);
      await user.type(list, 'ana@example.com{Enter}cy@example.com, di@example.com');
      await user.click(button('Save the list of people who may start jobs'));

      await waitFor(() => expect(screen.getByLabelText('Azure DevOps sign-in addresses, one per line')).toHaveProperty('value', 'ana@example.com\ncy@example.com\ndi@example.com'));
      expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ allowedUsers: ['ana@example.com', 'cy@example.com', 'di@example.com'] }));
      expect(button('Save the list of people who may start jobs')).toHaveProperty('disabled', true);
    });

    it('saves an amount with Save, and no limit at once', async () => {
      const { api, user } = await openFactory(settings(), { [OVERRIDES]: settings({ maxCostPerJobUsd: 7.5 }) });
      await openRow('Most one job may cost');

      expect(button('Save: Most one job may cost, for the whole factory')).toHaveProperty('disabled', true);
      await user.clear(screen.getByLabelText('Most one job may cost: An amount in US dollars'));
      await user.type(screen.getByLabelText('Most one job may cost: An amount in US dollars'), '7.5');
      await user.click(button('Save: Most one job may cost, for the whole factory'));
      await settled();
      expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ maxCostPerJobUsd: 7.5 }));

      await user.selectOptions(await row('Most one job may cost'), 'No limit');
      await settled();
      expect(api.sent(OVERRIDES).at(-1)).toEqual(sentForFactory({ maxCostPerJobUsd: null })[0]);
    });

    it('saves a daily cap for every job', async () => {
      const { api, user } = await openFactory(settings(), { [OVERRIDES]: settings({ maxCostPerJobUsd: 5, dailyCostCapUsd: 40 }) });

      await user.selectOptions(await row('Most all jobs may cost per day (UTC)'), 'An amount in US dollars');
      await user.type(screen.getByLabelText('Most all jobs may cost per day (UTC): An amount in US dollars'), '40');
      await user.click(button('Save: Most all jobs may cost per day, for the whole factory'));

      await settled();
      expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ dailyCostCapUsd: 40 }));
      expect(await aboutText('Spending')).toContain('Estimated at API rates. The daily cap counts every job, except in a project or a repo that sets a cap of its own.');
    });

    it.each(['abc', '0', '-3'])('refuses an amount of "%s" with a message and sends nothing', async (text) => {
      const { api, user } = await openFactory();
      await openRow('Most one job may cost');

      await user.clear(screen.getByLabelText('Most one job may cost: An amount in US dollars'));
      await user.type(screen.getByLabelText('Most one job may cost: An amount in US dollars'), text);
      await user.click(button('Save: Most one job may cost, for the whole factory'));

      expect(screen.getByRole('alert').textContent).toBe('Give a number of US dollars above zero.');
      expect(posts(api)).toEqual([]);
    });

    it('chooses a model for a stage, and puts one back on the default', async () => {
      const { api, user } = await openFactory(settings(), { [OVERRIDES]: settings() });

      await user.selectOptions(await row('Plan'), 'A model ID');
      await user.type(screen.getByLabelText('Plan: A model ID'), ' claude-haiku-5-5 ');
      await user.click(button('Save: Plan model, for the whole factory'));
      await settled();
      expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ models: { plan: 'claude-haiku-5-5' } }));

      await user.selectOptions(await row('Review'), 'The default, claude-sonnet-5-5');
      await settled();
      expect(api.sent(OVERRIDES).at(-1)).toEqual(sentForFactory({ models: { review: null } })[0]);
    });

    it('shows the reason when the server refuses a change, and leaves the row as it was', async () => {
      const { user } = await openFactory(settings(), { [OVERRIDES]: refuse(403, 'Give your password again to make this change.') });

      await user.selectOptions(await row('Automatic address on a Waiting for author vote'), 'Address on a Waiting for author vote');

      expect((await screen.findByRole('alert')).textContent).toBe('Give your password again to make this change.');
      expect(await chosen('Automatic address on a Waiting for author vote')).toBe('Address only when someone asks');
    });

    it('puts the lowest severity a review posts next to Automatic review, and keeps it as it was when the server refuses it', async () => {
      const { user } = await openFactory(settings(), { [OVERRIDES]: refuse(400, 'reviewPostSeverity must be one of high, medium or low.') });

      expect(sectionOf('Reviews post findings from')).toBe(sectionOf('Automatic review of a new pull request'));
      await goTo(sectionOf('Reviews post findings from'));
      const groups = screen.getAllByRole('group');
      expect(groups.indexOf(screen.getByRole('group', { name: 'Reviews post findings from' }))).toBe(groups.indexOf(screen.getByRole('group', { name: 'Automatic review of a new pull request' })) + 1);

      await user.selectOptions(await row('Reviews post findings from'), 'Low: every finding');

      expect((await screen.findByRole('alert')).textContent).toBe('reviewPostSeverity must be one of high, medium or low.');
      expect(await chosen('Reviews post findings from')).toBe('High severity only');
    });

    it('shows the reason when the server refuses a list, and keeps what was typed', async () => {
      const { user } = await openFactory(settings(), { [OVERRIDES]: refuse(400, 'allowedUsers must be a list of sign-in names.') });
      await openRow('Whose tags start a job');

      await user.type(screen.getByLabelText('Azure DevOps sign-in addresses, one per line'), '{Enter}cy@example.com');
      await user.click(button('Save the list of people who may start jobs'));

      expect((await screen.findByRole('alert')).textContent).toBe('allowedUsers must be a list of sign-in names.');
      expect(screen.getByLabelText('Azure DevOps sign-in addresses, one per line')).toHaveProperty('value', 'ana@example.com\nbo@example.com\ncy@example.com');
    });

    it.each(['viewer', 'operator'] as const)('shows a %s what the factory has in force, with every change disabled and why', async (role) => {
      const { api, user } = await openFactory(settings(), {}, role);
      const held = (element: HTMLElement) => [(element as HTMLButtonElement).disabled, element.title];

      // Each row shows its value and where it comes from; Change, which leads only to a change, is held back.
      await goTo('plans');
      expect(rowOf('Draft or ready pull request').getByText('Open pull requests as drafts')).toBeTruthy();
      expect(rowOf('Draft or ready pull request').getByText('Default')).toBeTruthy();
      await goTo('spending');
      expect(rowOf('Most one job may cost').getByText('$5.00')).toBeTruthy();
      for (const label of ['Whose tags start a job', 'Most one job may cost', 'Most all jobs may cost per day (UTC)', 'Plan approval override', 'Child tasks from a plan', "Work item's owner as pull request reviewer", 'Draft or ready pull request', 'Automatic review of a new pull request', 'Reviews post findings from', 'Automatic address on a Waiting for author vote', 'Plan', 'Review', 'A job failed', 'A credential expires within two weeks, or has expired']) {
        await goTo(sectionOf(label));
        expect(held(change(label)), label).toEqual([true, ROLE_REFUSALS.admin]);
        await user.click(change(label));
        expect(change(label).getAttribute('aria-expanded'), label).toBe('false');
      }
      expect(screen.queryByRole('combobox')).toBeNull();
      expect(posts(api)).toEqual([]);
    });

    it('holds back nothing from an administrator', async () => {
      await openFactory();
      const held = (element: HTMLElement) => [(element as HTMLSelectElement).disabled, element.title];

      for (const label of ['Whose tags start a job', 'Most one job may cost', 'Plan approval override', 'Plan', 'A credential expires within two weeks, or has expired']) {
        expect(held(await row(label)), label).toEqual([false, '']);
      }
    });
  });
});
