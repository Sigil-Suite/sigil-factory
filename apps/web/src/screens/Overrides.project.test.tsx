// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ScopeOverrides, ScopeOverridesPatch } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { aboutText, refuse } from '../testing.js';
import { SECTIONS } from '../settings-levels.js';
import { button, chosen, goTo, notifications, open, openRow, options, OVERRIDES, posts, REFUSAL, row, sectionOf, sections, sentForProject, setHere, settings, settled, WEBHOOK, withProject } from './Overrides.testing.js';

describe('OverridesEditor', () => {
  describe('for a project', () => {
    it('starts every row as the same as the factory, showing the value it inherits', async () => {
      const { api } = await open('project');

      expect(await chosen('Whose tags start a job')).toBe('Same as the factory: 2 people listed');
      expect(await chosen('Most one job may cost')).toBe('Same as the factory: $5');
      expect(await chosen('Most its jobs may cost per day (UTC)')).toBe('Same as the factory: no limit');
      expect(await chosen('Plan approval override')).toBe('Same as the factory: factory:auto items run straight into implement');
      expect(await chosen('Child tasks from a plan')).toBe('Same as the factory: not creating child tasks');
      expect(await chosen("Work item's owner as pull request reviewer")).toBe('Same as the factory: do not add a reviewer');
      expect(await chosen('Draft or ready pull request')).toBe('Same as the factory: open pull requests as drafts');
      expect(await chosen('Automatic address on a Waiting for author vote')).toBe('Same as the factory: addressing only when someone asks');
      expect(await chosen('Review')).toBe('Same as the factory: claude-opus-5-5');
      for (const stage of ['Refine', 'Plan', 'Implement', 'Fix build', 'Address review', 'Add tests', 'Release notes']) {
        expect(await chosen(stage)).toBe('Same as the factory: the default, claude-sonnet-5-5');
      }
      expect(await chosen('A job failed')).toBe('Same as the factory: sent');
      expect(await chosen('A job finished and is waiting for a person')).toBe('Same as the factory: sent');
      expect(await chosen('A job was cancelled')).toBe('Same as the factory: not sent');
      expect(screen.queryByText('Set here')).toBeNull();
      // How to read the rows is behind the Info button beside the section's heading.
      expect(await aboutText('Notifications')).toBe(
        'Which events are sent to Slack or Teams, and where they go. What Sandbox sets here is used instead of the factory\'s setting, for every repo in the project that does not set its own. Anything left as "Same as the factory" follows the factory, including when it changes later.',
      );
      await goTo('spending');
      expect(await aboutText('Spending')).toContain('A daily cap set here counts only the jobs of Sandbox, and replaces the cap from the factory for them.');
      expect(api.unanswered).toEqual([]);
    });

    it('words the inherited value by what the factory has set', async () => {
      await open('project', settings({ allowAnyone: true, maxCostPerJobUsd: null, dailyCostCapUsd: 80, planApproval: true, planTasks: true, autoReview: true, reviewPostSeverity: 'medium', autoAddress: true, prReviewer: 'required', prOpenAs: 'ready' }));

      expect(await chosen('Draft or ready pull request')).toBe('Same as the factory: open pull requests ready for review');
      expect(await chosen('Automatic review of a new pull request')).toBe('Same as the factory: reviewing pull requests automatically');
      expect(await chosen('Reviews post findings from')).toBe('Same as the factory: medium severity and higher');
      expect(await chosen('Automatic address on a Waiting for author vote')).toBe('Same as the factory: addressing on a Waiting for author vote');
      expect(await chosen('Whose tags start a job')).toBe('Same as the factory: anyone in the organization');
      expect(await chosen('Most one job may cost')).toBe('Same as the factory: no limit');
      expect(await chosen('Most its jobs may cost per day (UTC)')).toBe('Same as the factory: $80');
      expect(await chosen('Plan approval override')).toBe('Same as the factory: factory:auto items wait for approval too');
      expect(await chosen('Child tasks from a plan')).toBe('Same as the factory: creating child tasks');
      expect(await chosen("Work item's owner as pull request reviewer")).toBe('Same as the factory: required reviewer');
    });

    it('counts one person as one person', async () => {
      await open('project', settings({ allowedUsers: ['ana@example.com'] }));

      expect(await chosen('Whose tags start a job')).toBe('Same as the factory: 1 person listed');
    });

    it('offers each row its own choices beside the inherited one', async () => {
      await open('project');

      expect(await options('Whose tags start a job')).toEqual(['Same as the factory: 2 people listed', 'Only the people listed here', 'Anyone in the organization']);
      expect(await options('Most one job may cost')).toEqual(['Same as the factory: $5', 'No limit here', 'An amount in US dollars']);
      expect(await options('Most its jobs may cost per day (UTC)')).toEqual(['Same as the factory: no limit', 'No cap here', 'An amount in US dollars']);
      expect(await options('Plan approval override')).toEqual(['Same as the factory: factory:auto items run straight into implement', 'factory:auto items wait for approval too', 'factory:auto items run straight into implement']);
      expect(await options('Child tasks from a plan')).toEqual(['Same as the factory: not creating child tasks', 'Create child tasks', 'Do not create child tasks']);
      expect(await options("Work item's owner as pull request reviewer")).toEqual(['Same as the factory: do not add a reviewer', 'Do not add a reviewer', 'Optional reviewer', 'Required reviewer']);
      expect(await options('Draft or ready pull request')).toEqual(['Same as the factory: open pull requests as drafts', 'Open pull requests as drafts', 'Open pull requests ready for review']);
      expect(await options('Automatic review of a new pull request')).toEqual(['Same as the factory: reviewing only when someone asks', 'Review pull requests automatically', 'Review only when someone asks']);
      expect(await options('Automatic address on a Waiting for author vote')).toEqual(['Same as the factory: addressing only when someone asks', 'Address on a Waiting for author vote', 'Address only when someone asks']);
      expect(await options('Plan')).toEqual(['Same as the factory: the default, claude-sonnet-5-5', 'The default, claude-sonnet-5-5', 'A model ID']);
      expect(await options('A job was cancelled')).toEqual(['Same as the factory: not sent', 'Send', 'Do not send']);
    });

    const choices: [label: string, option: string, patch: ScopeOverrides][] = [
      ['Plan approval override', 'factory:auto items wait for approval too', { planApproval: true }],
      ['Plan approval override', 'factory:auto items run straight into implement', { planApproval: false }],
      ['Child tasks from a plan', 'Create child tasks', { planTasks: true }],
      ['Child tasks from a plan', 'Do not create child tasks', { planTasks: false }],
      ["Work item's owner as pull request reviewer", 'Do not add a reviewer', { prReviewer: 'off' }],
      ["Work item's owner as pull request reviewer", 'Optional reviewer', { prReviewer: 'optional' }],
      ["Work item's owner as pull request reviewer", 'Required reviewer', { prReviewer: 'required' }],
      ['Draft or ready pull request', 'Open pull requests as drafts', { prOpenAs: 'draft' }],
      ['Draft or ready pull request', 'Open pull requests ready for review', { prOpenAs: 'ready' }],
      ['Automatic review of a new pull request', 'Review pull requests automatically', { autoReview: true }],
      ['Automatic review of a new pull request', 'Review only when someone asks', { autoReview: false }],
      ['Reviews post findings from', 'Medium severity and higher', { reviewPostSeverity: 'medium' }],
      ['Reviews post findings from', 'Low: every finding', { reviewPostSeverity: 'low' }],
      ['Automatic address on a Waiting for author vote', 'Address on a Waiting for author vote', { autoAddress: true }],
      ['Automatic address on a Waiting for author vote', 'Address only when someone asks', { autoAddress: false }],
      ['Fix conflicts automatically', 'Fix a conflicted pull request by itself', { autoFixConflicts: true }],
      ['Fix conflicts automatically', 'Fix a conflict only when someone asks', { autoFixConflicts: false }],
      ['A job failed', 'Do not send', { notifyEvents: { 'job-failed': false } }],
      ['A job finished and is waiting for a person', 'Do not send', { notifyEvents: { 'job-needs-review': false } }],
      ['A job was cancelled', 'Send', { notifyEvents: { 'job-cancelled': true } }],
    ];
    it.each(choices)('saves "%s" as "%s" as soon as it is chosen, and marks the row as set here', async (label, option, patch) => {
      const { api, user } = await open('project', settings(), { [OVERRIDES]: withProject(patch) });

      expect(await setHere(label)).toBe(false);
      await user.selectOptions(await row(label), option);

      // Set here, and the row showing it: the row catches up with what was stored a render later.
      await waitFor(async () => {
        expect(await setHere(label)).toBe(true);
        expect(await chosen(label)).toBe(option);
      });
      expect(api.sent(OVERRIDES)).toEqual(sentForProject(patch));
      expect(screen.getAllByText('Set here')).toHaveLength(1);
      // The list of sections counts it in the row's section.
      expect(sections().getByRole('link', { name: SECTIONS[sectionOf(label)], description: '1 set' })).toBeTruthy();
      expect(api.unanswered).toEqual([]);
    });

    const inherits: [label: string, stored: ScopeOverrides, patch: ScopeOverridesPatch][] = [
      ['Plan approval override', { planApproval: true }, { planApproval: 'inherit' }],
      ['Child tasks from a plan', { planTasks: false }, { planTasks: 'inherit' }],
      ["Work item's owner as pull request reviewer", { prReviewer: 'optional' }, { prReviewer: 'inherit' }],
      ['Draft or ready pull request', { prOpenAs: 'ready' }, { prOpenAs: 'inherit' }],
      ['Automatic review of a new pull request', { autoReview: true }, { autoReview: 'inherit' }],
      ['Reviews post findings from', { reviewPostSeverity: 'low' }, { reviewPostSeverity: 'inherit' }],
      ['Automatic address on a Waiting for author vote', { autoAddress: true }, { autoAddress: 'inherit' }],
      ['Fix conflicts automatically', { autoFixConflicts: false }, { autoFixConflicts: 'inherit' }],
      ['A job failed', { notifyEvents: { 'job-failed': false } }, { notifyEvents: { 'job-failed': 'inherit' } }],
      ['Most one job may cost', { maxCostPerJobUsd: 2 }, { maxCostPerJobUsd: 'inherit' }],
      ['Most its jobs may cost per day (UTC)', { dailyCostCapUsd: null }, { dailyCostCapUsd: 'inherit' }],
      ['Implement', { models: { implement: 'claude-fable-5-2' } }, { models: { implement: 'inherit' } }],
      ['Whose tags start a job', { allowAnyone: true }, { allowAnyone: 'inherit', allowedUsers: 'inherit' }],
      ['Whose tags start a job', { allowAnyone: false, allowedUsers: ['cy@example.com'] }, { allowAnyone: 'inherit', allowedUsers: 'inherit' }],
    ];
    it.each(inherits)('sends "inherit" when "%s", set here as %j, is put back to the same as the factory', async (label, stored, patch) => {
      const { api, user } = await open('project', withProject(stored), { [OVERRIDES]: settings() });

      expect(await setHere(label)).toBe(true);
      expect(await chosen(label)).not.toMatch(/^Same as/);
      await user.selectOptions(await row(label), within(await row(label)).getByRole('option', { name: /^Same as the factory: / }));

      // Set here, and the row showing it: the row catches up with what was stored a render later.
      await waitFor(async () => {
        expect(await setHere(label)).toBe(false);
        expect(await chosen(label)).toMatch(/^Same as the factory: /);
      });
      expect(api.sent(OVERRIDES)).toEqual(sentForProject(patch));
      expect(sections().getByRole('link', { name: SECTIONS[sectionOf(label)], description: '' })).toBeTruthy();
      expect(api.unanswered).toEqual([]);
    });

    const lookedAt: [label: string, typed: string, back: RegExp][] = [
      ['Most one job may cost', 'An amount in US dollars', /^Same as the factory: /],
      ['Most its jobs may cost per day (UTC)', 'An amount in US dollars', /^Same as the factory: /],
      ['Plan', 'A model ID', /^Same as the factory: /],
      ['Whose tags start a job', 'Only the people listed here', /^Same as the factory: /],
    ];
    it.each(lookedAt)('sends nothing when "%s", never set here, is opened for "%s" and put back to the same as the factory', async (label, typedChoice, back) => {
      const { api, user } = await open('project');

      await user.selectOptions(await row(label), typedChoice);
      expect(await chosen(label)).toBe(typedChoice);
      await user.selectOptions(await row(label), within(await row(label)).getByRole('option', { name: back }));

      expect(await chosen(label)).toMatch(back);
      expect(await setHere(label)).toBe(false);
      await settled();
      expect(posts(api)).toEqual([]);
    });

    it('sends nothing when a row set to no limit here is opened for an amount and put back', async () => {
      const { api, user } = await open('project', withProject({ maxCostPerJobUsd: null }));

      await user.selectOptions(await row('Most one job may cost'), 'An amount in US dollars');
      await user.type(screen.getByLabelText('Most one job may cost: An amount in US dollars'), '7');
      await user.selectOptions(await row('Most one job may cost'), 'No limit here');

      expect(await chosen('Most one job may cost')).toBe('No limit here');
      expect(posts(api)).toEqual([]);
      // What was typed and left is forgotten.
      await user.selectOptions(await row('Most one job may cost'), 'An amount in US dollars');
      expect(screen.getByLabelText('Most one job may cost: An amount in US dollars')).toHaveProperty('value', '');
    });

    it('sends nothing when a row set to anyone here is opened for a list and put back', async () => {
      const { api, user } = await open('project', withProject({ allowAnyone: true }));

      await user.selectOptions(await row('Whose tags start a job'), 'Only the people listed here');
      await user.selectOptions(await row('Whose tags start a job'), 'Anyone in the organization');

      expect(await chosen('Whose tags start a job')).toBe('Anyone in the organization');
      expect(posts(api)).toEqual([]);
    });

    it('shows the reason when the server refuses a choice, and leaves the row as it was', async () => {
      const { user } = await open('project', settings(), { [OVERRIDES]: refuse(403, REFUSAL) });

      await user.selectOptions(await row('Child tasks from a plan'), 'Create child tasks');

      expect((await screen.findByRole('alert')).textContent).toBe(REFUSAL);
      expect(await chosen('Child tasks from a plan')).toBe('Same as the factory: not creating child tasks');
      expect(await setHere('Child tasks from a plan')).toBe(false);
    });

    describe('spending limits', () => {
      it('waits for an amount to be typed and saved before sending it', async () => {
        const { api, user } = await open('project', settings(), { [OVERRIDES]: withProject({ maxCostPerJobUsd: 2.5 }) });

        await user.selectOptions(await row('Most one job may cost'), 'An amount in US dollars');
        const amount = screen.getByLabelText('Most one job may cost: An amount in US dollars');
        expect(amount).toHaveProperty('value', '');
        expect(posts(api)).toEqual([]);
        // Nothing typed yet, so there is nothing to save. The button says whose limit it saves.
        expect(button('Save: Most one job may cost, for Sandbox').textContent).toBe('Save');
        expect(button('Save: Most one job may cost, for Sandbox')).toHaveProperty('disabled', true);
        await user.type(amount, ' 2.5 ');
        await user.click(button('Save: Most one job may cost, for Sandbox'));

        // Set here, and the row showing it: the row catches up with what was stored a render later.
        await waitFor(async () => {
          expect(await setHere('Most one job may cost')).toBe(true);
          expect(await chosen('Most one job may cost')).toBe('An amount in US dollars');
          expect(screen.getByLabelText('Most one job may cost: An amount in US dollars')).toHaveProperty('value', '2.5');
        });
        expect(api.sent(OVERRIDES)).toEqual(sentForProject({ maxCostPerJobUsd: 2.5 }));
        expect(api.unanswered).toEqual([]);
      });

      it('saves a daily cap of its own', async () => {
        const { api, user } = await open('project', settings(), { [OVERRIDES]: withProject({ dailyCostCapUsd: 20 }) });

        await user.selectOptions(await row('Most its jobs may cost per day (UTC)'), 'An amount in US dollars');
        await user.type(screen.getByLabelText('Most its jobs may cost per day (UTC): An amount in US dollars'), '20');
        await user.click(button('Save: Most its jobs may cost per day, for Sandbox'));

        await waitFor(async () => expect(await setHere('Most its jobs may cost per day (UTC)')).toBe(true));
        expect(api.sent(OVERRIDES)).toEqual(sentForProject({ dailyCostCapUsd: 20 }));
      });

      it.each(['abc', '0', '-1'])('refuses an amount of "%s" with a message and sends nothing', async (text) => {
        const { api, user } = await open('project');

        await user.selectOptions(await row('Most one job may cost'), 'An amount in US dollars');
        await user.type(screen.getByLabelText('Most one job may cost: An amount in US dollars'), `${text}`);
        await user.click(button('Save: Most one job may cost, for Sandbox'));

        expect(screen.getByRole('alert').textContent).toBe('Give a number of US dollars above zero.');
        expect(posts(api)).toEqual([]);
        expect(await setHere('Most one job may cost')).toBe(false);
      });

      it('takes the message away when another choice is made', async () => {
        const { user } = await open('project', settings(), { [OVERRIDES]: withProject({ maxCostPerJobUsd: null }) });

        await user.selectOptions(await row('Most one job may cost'), 'An amount in US dollars');
        await user.type(screen.getByLabelText('Most one job may cost: An amount in US dollars'), 'abc');
        await user.click(button('Save: Most one job may cost, for Sandbox'));
        expect(screen.getByRole('alert')).toBeTruthy();
        await user.selectOptions(await row('Most one job may cost'), 'No limit here');

        await waitFor(async () => expect(await setHere('Most one job may cost')).toBe(true));
        expect(screen.queryByRole('alert')).toBeNull();
      });

      it('sends null at once for no limit here, whatever the factory says', async () => {
        const { api, user } = await open('project', settings(), { [OVERRIDES]: withProject({ maxCostPerJobUsd: null }) });

        await user.selectOptions(await row('Most one job may cost'), 'No limit here');

        // Set here, and the row showing it: the row catches up with what was stored a render later.
        await waitFor(async () => {
          expect(await setHere('Most one job may cost')).toBe(true);
          expect(await chosen('Most one job may cost')).toBe('No limit here');
          expect(screen.queryByLabelText('Most one job may cost: An amount in US dollars')).toBeNull();
        });
        expect(api.sent(OVERRIDES)).toEqual(sentForProject({ maxCostPerJobUsd: null }));
      });

      it('sends null at once for no daily cap here', async () => {
        const { api, user } = await open('project', settings({ maxCostPerJobUsd: 5, dailyCostCapUsd: 80 }), { [OVERRIDES]: withProject({ dailyCostCapUsd: null }) });

        await user.selectOptions(await row('Most its jobs may cost per day (UTC)'), 'No cap here');

        await waitFor(async () => expect(await setHere('Most its jobs may cost per day (UTC)')).toBe(true));
        expect(api.sent(OVERRIDES)).toEqual(sentForProject({ dailyCostCapUsd: null }));
      });

      it('shows an amount already set here, ready to change', async () => {
        const { api, user } = await open('project', withProject({ maxCostPerJobUsd: 2 }), { [OVERRIDES]: withProject({ maxCostPerJobUsd: 3 }) });

        expect(await chosen('Most one job may cost')).toBe('An amount in US dollars');
        const amount = screen.getByLabelText('Most one job may cost: An amount in US dollars');
        expect(amount).toHaveProperty('value', '2');
        await user.clear(amount);
        await user.type(amount, '3');
        await user.click(button('Save: Most one job may cost, for Sandbox'));

        await waitFor(() => expect(screen.getByLabelText('Most one job may cost: An amount in US dollars')).toHaveProperty('value', '3'));
        expect(api.sent(OVERRIDES)).toEqual(sentForProject({ maxCostPerJobUsd: 3 }));
      });

      it('shows the reason when the server refuses no limit here, and puts the row back', async () => {
        const { user } = await open('project', settings(), { [OVERRIDES]: refuse(403, REFUSAL) });

        await user.selectOptions(await row('Most one job may cost'), 'No limit here');

        expect((await screen.findByRole('alert')).textContent).toBe(REFUSAL);
        await waitFor(async () => expect(await chosen('Most one job may cost')).toBe('Same as the factory: $5'));
        expect(await setHere('Most one job may cost')).toBe(false);
      });

      it('shows the reason when the server refuses an amount, and keeps what was typed', async () => {
        const { user } = await open('project', settings(), { [OVERRIDES]: refuse(403, REFUSAL) });

        await user.selectOptions(await row('Most one job may cost'), 'An amount in US dollars');
        await user.type(screen.getByLabelText('Most one job may cost: An amount in US dollars'), '9');
        await user.click(button('Save: Most one job may cost, for Sandbox'));

        expect((await screen.findByRole('alert')).textContent).toBe(REFUSAL);
        expect(screen.getByLabelText('Most one job may cost: An amount in US dollars')).toHaveProperty('value', '9');
        expect(await setHere('Most one job may cost')).toBe(false);
      });
    });

    describe('models', () => {
      it('waits for a model ID to be typed and saved before sending it', async () => {
        const { api, user } = await open('project', settings(), { [OVERRIDES]: withProject({ models: { plan: 'claude-haiku-5-5' } }) });

        await user.selectOptions(await row('Plan'), 'A model ID');
        expect(posts(api)).toEqual([]);
        await user.type(screen.getByLabelText('Plan: A model ID'), ' claude-haiku-5-5 ');
        await user.click(button('Save: Plan model, for Sandbox'));

        // Set here, and the row showing it: the row catches up with what was stored a render later.
        await waitFor(async () => {
          expect(await setHere('Plan')).toBe(true);
          expect(await chosen('Plan')).toBe('A model ID');
          expect(screen.getByLabelText('Plan: A model ID')).toHaveProperty('value', 'claude-haiku-5-5');
        });
        expect(api.sent(OVERRIDES)).toEqual(sentForProject({ models: { plan: 'claude-haiku-5-5' } }));
        expect(api.unanswered).toEqual([]);
      });

      it('sends null at once for the default model here, whatever the factory says', async () => {
        const { api, user } = await open('project', settings(), { [OVERRIDES]: withProject({ models: { review: null } }) });

        await user.selectOptions(await row('Review'), 'The default, claude-sonnet-5-5');

        // Set here, and the row showing it: the row catches up with what was stored a render later.
        await waitFor(async () => {
          expect(await setHere('Review')).toBe(true);
          expect(await chosen('Review')).toBe('The default, claude-sonnet-5-5');
        });
        expect(api.sent(OVERRIDES)).toEqual(sentForProject({ models: { review: null } }));
      });

      it('refuses an emptied model ID with a message and sends nothing', async () => {
        const { api, user } = await open('project', withProject({ models: { refine: 'claude-haiku-5-5' } }));
        await openRow('Refine');

        const model = screen.getByLabelText('Refine: A model ID');
        expect(model).toHaveProperty('value', 'claude-haiku-5-5');
        await user.clear(model);
        await user.click(button('Save: Refine model, for Sandbox'));

        expect(screen.getByRole('alert').textContent).toBe('Give a model ID such as claude-sonnet-5-5.');
        expect(posts(api)).toEqual([]);
      });

      it('shows the reason when the server refuses a model ID', async () => {
        const { user } = await open('project', settings(), { [OVERRIDES]: refuse(400, 'The model for fix must be a model ID such as claude-sonnet-5-5, null for the default model, or "inherit".') });

        await user.selectOptions(await row('Fix build'), 'A model ID');
        await user.type(screen.getByLabelText('Fix build: A model ID'), 'not a model');
        await user.click(button('Save: Fix build model, for Sandbox'));

        expect((await screen.findByRole('alert')).textContent).toBe('The model for fix must be a model ID such as claude-sonnet-5-5, null for the default model, or "inherit".');
        expect(await setHere('Fix build')).toBe(false);
      });
    });

    describe('who may start jobs', () => {
      const LIST = 'Azure DevOps sign-in addresses, one per line';

      it('saves a list of its own, one address per line, in place of the factory list', async () => {
        const stored = { allowAnyone: false, allowedUsers: ['cy@example.com', 'di@example.com', 'ed@example.com'] };
        const { api, user } = await open('project', settings(), { [OVERRIDES]: withProject(stored) });

        await user.selectOptions(await row('Whose tags start a job'), 'Only the people listed here');
        expect(posts(api)).toEqual([]);
        expect(screen.getByText('This list is used instead of the one from the factory, not as well as it. With nobody listed, no tag starts a job here.')).toBeTruthy();
        await user.type(screen.getByLabelText(LIST), 'cy@example.com{Enter}  di@example.com  {Enter}{Enter}ed@example.com{Enter}');
        expect(screen.getByText('This list is used instead of the one from the factory, not as well as it.')).toBeTruthy();
        await user.click(screen.getByRole('button', { name: 'Save list' }));

        // Set here, and the row showing it: the row catches up with what was stored a render later.
        await waitFor(async () => {
          expect(await setHere('Whose tags start a job')).toBe(true);
          expect(await chosen('Whose tags start a job')).toBe('Only the people listed here');
          expect(screen.getByLabelText(LIST)).toHaveProperty('value', 'cy@example.com\ndi@example.com\ned@example.com');
        });
        expect(api.sent(OVERRIDES)).toEqual(sentForProject(stored));
        // Nothing has changed since it was saved.
        expect(screen.getByRole('button', { name: 'Save list' })).toHaveProperty('disabled', true);
        expect(api.unanswered).toEqual([]);
      });

      it('takes addresses separated by commas too', async () => {
        const { api, user } = await open('project', settings(), { [OVERRIDES]: withProject({ allowAnyone: false, allowedUsers: ['cy@example.com', 'di@example.com'] }) });

        await user.selectOptions(await row('Whose tags start a job'), 'Only the people listed here');
        await user.type(screen.getByLabelText(LIST), 'cy@example.com, di@example.com');
        await user.click(screen.getByRole('button', { name: 'Save list' }));

        await settled();
        expect(api.sent(OVERRIDES)).toEqual(sentForProject({ allowAnyone: false, allowedUsers: ['cy@example.com', 'di@example.com'] }));
      });

      it('saves an empty list, so that no tag starts a job here', async () => {
        const { api, user } = await open('project', settings(), { [OVERRIDES]: withProject({ allowAnyone: false, allowedUsers: [] }) });

        await user.selectOptions(await row('Whose tags start a job'), 'Only the people listed here');
        await user.click(screen.getByRole('button', { name: 'Save list' }));

        await waitFor(async () => expect(await setHere('Whose tags start a job')).toBe(true));
        expect(api.sent(OVERRIDES)).toEqual(sentForProject({ allowAnyone: false, allowedUsers: [] }));
      });

      it('changes a list set here', async () => {
        const { api, user } = await open('project', withProject({ allowAnyone: false, allowedUsers: ['cy@example.com'] }), { [OVERRIDES]: withProject({ allowAnyone: false, allowedUsers: ['cy@example.com', 'di@example.com'] }) });

        expect(await chosen('Whose tags start a job')).toBe('Only the people listed here');
        expect(screen.getByLabelText(LIST)).toHaveProperty('value', 'cy@example.com');
        expect(screen.getByRole('button', { name: 'Save list' })).toHaveProperty('disabled', true);
        await user.type(screen.getByLabelText(LIST), '{Enter}di@example.com');
        await user.click(screen.getByRole('button', { name: 'Save list' }));

        await waitFor(() => expect(screen.getByRole('button', { name: 'Save list' })).toHaveProperty('disabled', true));
        expect(api.sent(OVERRIDES)).toEqual(sentForProject({ allowAnyone: false, allowedUsers: ['cy@example.com', 'di@example.com'] }));
      });

      it('lets anyone in the organization start jobs here, at once', async () => {
        const { api, user } = await open('project', settings(), { [OVERRIDES]: withProject({ allowAnyone: true }) });

        await user.selectOptions(await row('Whose tags start a job'), 'Anyone in the organization');

        // Set here, and the row showing it: the row catches up with what was stored a render later.
        await waitFor(async () => {
          expect(await setHere('Whose tags start a job')).toBe(true);
          expect(await chosen('Whose tags start a job')).toBe('Anyone in the organization');
          expect(screen.queryByLabelText(LIST)).toBeNull();
        });
        expect(api.sent(OVERRIDES)).toEqual(sentForProject({ allowAnyone: true, allowedUsers: 'inherit' }));
      });

      it('shows the reason when the server refuses a list, and keeps what was typed', async () => {
        const { user } = await open('project', settings(), { [OVERRIDES]: refuse(400, 'allowedUsers must be a list of sign-in names, or "inherit".') });

        await user.selectOptions(await row('Whose tags start a job'), 'Only the people listed here');
        await user.type(screen.getByLabelText(LIST), 'cy@example.com');
        await user.click(screen.getByRole('button', { name: 'Save list' }));

        expect((await screen.findByRole('alert')).textContent).toBe('allowedUsers must be a list of sign-in names, or "inherit".');
        expect(screen.getByLabelText(LIST)).toHaveProperty('value', 'cy@example.com');
        expect(await setHere('Whose tags start a job')).toBe(false);
      });

      it('shows the reason when the server refuses anyone, and puts the row back', async () => {
        const { user } = await open('project', settings(), { [OVERRIDES]: refuse(403, REFUSAL) });

        await user.selectOptions(await row('Whose tags start a job'), 'Anyone in the organization');

        expect((await screen.findByRole('alert')).textContent).toBe(REFUSAL);
        await waitFor(async () => expect(await chosen('Whose tags start a job')).toBe('Same as the factory: 2 people listed'));
      });
    });

    describe('its own Slack and Teams channels', () => {
      const ownSlack = notifications({ scopes: [{ project: 'Sandbox', repo: null, channels: ['slack'], slackChannel: null }] });

      it('posts where the factory does until it is given a channel of its own', async () => {
        await open('project', settings(), {}, 'admin', 'notifications');

        expect(screen.getAllByText('same channel as the factory')).toHaveLength(2);
        expect(screen.queryByText('Its own channel')).toBeNull();
        expect(screen.getByRole('button', { name: 'Set the Slack channel here' }).textContent).toBe('Set its own');
        expect(screen.getByRole('button', { name: 'Set the Microsoft Teams channel here' })).toHaveProperty('disabled', false);
        expect(screen.queryByRole('button', { name: /^Send a test to the .* channel of Sandbox$/ })).toBeNull();
      });

      it('stores a webhook address for the project, typed into a password field and never shown again', async () => {
        const { api, user } = await open('project', settings(), { 'POST /api/notifications/channels/slack': ownSlack }, 'admin', 'notifications');

        await user.click(screen.getByRole('button', { name: 'Set the Slack channel here' }));
        const field = screen.getByLabelText('Slack webhook address');
        expect(field).toHaveProperty('type', 'password');
        await user.type(field, `  ${WEBHOOK}  `);
        expect(button('Save the Slack webhook address of Sandbox').textContent).toBe('Save');
        await user.click(button('Save the Slack webhook address of Sandbox'));

        expect(await screen.findByText('Its own channel')).toBeTruthy();
        expect(api.sent('POST /api/notifications/channels/slack')).toEqual([{ method: 'POST', path: '/api/notifications/channels/slack', body: { project: 'Sandbox', repo: null, url: WEBHOOK } }]);
        expect(screen.queryByLabelText('Slack webhook address')).toBeNull();
        expect(document.body.textContent).not.toContain(WEBHOOK);
        expect(screen.getAllByText('same channel as the factory')).toHaveLength(1);
        expect(screen.getByRole('button', { name: 'Replace the Slack channel here' }).textContent).toBe('Replace');
        expect(api.unanswered).toEqual([]);
      });

      it('stores a Teams webhook address for the project', async () => {
        const { api, user } = await open('project', settings(), { 'POST /api/notifications/channels/teams': notifications({ scopes: [{ project: 'Sandbox', repo: null, channels: ['teams'], slackChannel: null }] }) }, 'admin', 'notifications');

        await user.click(screen.getByRole('button', { name: 'Set the Microsoft Teams channel here' }));
        await user.type(screen.getByLabelText('Microsoft Teams webhook address'), `${WEBHOOK}`);
        await user.click(button('Save the Microsoft Teams webhook address of Sandbox'));

        expect(await screen.findByRole('button', { name: 'Replace the Microsoft Teams channel here' })).toBeTruthy();
        expect(api.sent('POST /api/notifications/channels/teams')).toEqual([{ method: 'POST', path: '/api/notifications/channels/teams', body: { project: 'Sandbox', repo: null, url: WEBHOOK } }]);
      });

      it('sends nothing when setting a channel is cancelled, and starts empty the next time', async () => {
        const { api, user } = await open('project', settings(), {}, 'admin', 'notifications');

        await user.click(screen.getByRole('button', { name: 'Set the Slack channel here' }));
        await user.type(screen.getByLabelText('Slack webhook address'), WEBHOOK);
        await user.click(button('Cancel the Slack webhook address of Sandbox'));
        expect(screen.queryByLabelText('Slack webhook address')).toBeNull();

        await user.click(screen.getByRole('button', { name: 'Set the Slack channel here' }));
        expect(screen.getByLabelText('Slack webhook address')).toHaveProperty('value', '');
        expect(posts(api)).toEqual([]);
      });

      it('shows the reason when the server refuses a webhook address, and keeps the form open', async () => {
        const { user } = await open('project', settings(), { 'POST /api/notifications/channels/slack': refuse(400, 'That is not a Slack webhook address.') }, 'admin', 'notifications');

        await user.click(screen.getByRole('button', { name: 'Set the Slack channel here' }));
        await user.type(screen.getByLabelText('Slack webhook address'), `${WEBHOOK}`);
        await user.click(button('Save the Slack webhook address of Sandbox'));

        expect((await screen.findByRole('alert')).textContent).toBe('That is not a Slack webhook address.');
        expect(screen.getByLabelText('Slack webhook address')).toHaveProperty('value', WEBHOOK);
        expect(screen.queryByText('Its own channel')).toBeNull();
      });

      it('stores a Slack app channel for the project by its ID, and says so', async () => {
        const appSlack = notifications({ slackBotToken: true, scopes: [{ project: 'Sandbox', repo: null, channels: ['slack'], slackChannel: 'C0SANDBOX01' }] });
        const { api, user } = await open('project', settings(), { 'POST /api/notifications/channels/slack': appSlack }, 'admin', 'notifications');

        await user.click(screen.getByRole('button', { name: 'Set the Slack channel here' }));
        await user.click(screen.getByRole('radio', { name: 'The Slack app, in a thread for each work item' }));
        const field = screen.getByLabelText('Slack app channel ID');
        expect(field).toHaveProperty('type', 'text');
        await user.type(field, ' C0SANDBOX01 ');
        await user.click(button('Save the Slack app channel of Sandbox'));

        expect(await screen.findByText('Its own channel')).toBeTruthy();
        expect(api.sent('POST /api/notifications/channels/slack')).toEqual([{ method: 'POST', path: '/api/notifications/channels/slack', body: { project: 'Sandbox', repo: null, channelId: 'C0SANDBOX01' } }]);
        expect(screen.getByText('C0SANDBOX01')).toBeTruthy();
        expect(screen.queryByRole('alert')).toBeNull();
        // Replacing starts from the stored ID, which is not a secret.
        await user.click(screen.getByRole('button', { name: 'Replace the Slack channel here' }));
        expect(screen.getByLabelText('Slack app channel ID')).toHaveProperty('value', 'C0SANDBOX01');
        await user.click(button('Cancel the Slack app channel of Sandbox'));
        expect(api.unanswered).toEqual([]);
      });

      it('says when its Slack app channel has no bot token to post with', async () => {
        await open('project', settings(), { 'GET /api/notifications': notifications({ scopes: [{ project: 'Sandbox', repo: null, channels: ['slack'], slackChannel: 'C0SANDBOX01' }] }) }, 'admin', 'notifications');

        expect(screen.getByRole('alert').textContent).toBe('No Slack bot token is stored, so nothing can be posted to a Slack app channel. Store one on the Credentials screen.');
      });

      it("sends a test message to the project's own channel and says it was sent", async () => {
        const { api, user } = await open('project', settings(), { 'GET /api/notifications': ownSlack, 'POST /api/notifications/channels/slack/test': { sent: true } }, 'admin', 'notifications');

        expect(screen.getByText('Its own channel')).toBeTruthy();
        await user.click(button('Send a test to the Slack channel of Sandbox'));

        expect(await screen.findByText('Test message sent')).toBeTruthy();
        expect(api.sent('POST /api/notifications/channels/slack/test')).toEqual([{ method: 'POST', path: '/api/notifications/channels/slack/test', body: { project: 'Sandbox', repo: null } }]);
        expect(api.unanswered).toEqual([]);
      });

      it('shows the reason when the test message cannot be sent', async () => {
        const { user } = await open('project', settings(), { 'GET /api/notifications': ownSlack, 'POST /api/notifications/channels/slack/test': refuse(502, 'Slack answered 404 to the test message.') }, 'admin', 'notifications');

        await user.click(button('Send a test to the Slack channel of Sandbox'));

        expect((await screen.findByRole('alert')).textContent).toBe('Slack answered 404 to the test message.');
        expect(screen.queryByText('Test message sent')).toBeNull();
      });

      it("removes the project's own channel by sending null for it, so it posts where the factory does again", async () => {
        const { api, user } = await open('project', settings(), { 'GET /api/notifications': ownSlack, 'POST /api/notifications/channels/slack': notifications() }, 'admin', 'notifications');

        await user.click(button('Remove the Slack channel of Sandbox'));

        expect(await screen.findByRole('button', { name: 'Set the Slack channel here' })).toBeTruthy();
        expect(api.sent('POST /api/notifications/channels/slack')).toEqual([{ method: 'POST', path: '/api/notifications/channels/slack', body: { project: 'Sandbox', repo: null, url: null } }]);
        expect(screen.getAllByText('same channel as the factory')).toHaveLength(2);
        expect(screen.queryByRole('button', { name: 'Remove the Slack channel of Sandbox' })).toBeNull();
        expect(api.unanswered).toEqual([]);
      });

      it('shows the reason when the server refuses to remove the channel, and keeps it', async () => {
        const { user } = await open('project', settings(), { 'GET /api/notifications': ownSlack, 'POST /api/notifications/channels/slack': refuse(403, REFUSAL) }, 'admin', 'notifications');

        await user.click(button('Remove the Slack channel of Sandbox'));

        expect((await screen.findByRole('alert')).textContent).toBe(REFUSAL);
        expect(screen.getByText('Its own channel')).toBeTruthy();
      });

      it('forgets that a test message was sent once the channel is removed', async () => {
        const { user } = await open('project', settings(), { 'GET /api/notifications': ownSlack, 'POST /api/notifications/channels/slack/test': { sent: true }, 'POST /api/notifications/channels/slack': notifications() }, 'admin', 'notifications');

        await user.click(button('Send a test to the Slack channel of Sandbox'));
        await screen.findByText('Test message sent');
        await user.click(button('Remove the Slack channel of Sandbox'));

        await screen.findByRole('button', { name: 'Set the Slack channel here' });
        expect(screen.queryByText('Test message sent')).toBeNull();
      });

      it('takes no webhook address while the credential store is locked', async () => {
        await open('project', settings(), { 'GET /api/notifications': notifications({ available: false }) }, 'admin', 'notifications');

        expect(screen.getByRole('button', { name: 'Set the Slack channel here' })).toHaveProperty('disabled', true);
        expect(screen.getByRole('button', { name: 'Set the Microsoft Teams channel here' })).toHaveProperty('disabled', true);
      });
    });
  });
});
