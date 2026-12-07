// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS, type SettingsView } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { aboutText, refuse } from '../testing.js';
import { at, button, PROJECT_LEVEL, post, posts, project, REFUSAL, region, repo, REPO, REPO_LEVEL, sectionLink, sections, settings, show, showProject, showRepo } from './Settings.testing.js';

/**
 * The parts of the Settings screen the sections brought: a project's and a repo's Overview,
 * one line per setting with one editor open at a time, and the search of a level's settings.
 */

/** A repo that sets things for itself: a list of paths, the pull requests opened ready, guidance and its commands. */
const busyRepo = () =>
  repo({
    overrides: { protectedPaths: ['infra/**'], prOpenAs: 'ready' },
    guidance: { all: 'Use npm.\nNot yarn.' },
    setupCommands: ['npm ci'],
    verifyCommands: ['npm run lint', 'npm test'],
  });
const withBusyRepo = (over: Partial<Omit<SettingsView, 'factory'>> = {}) => settings({ projects: [project({ overrides: { dailyCostCapUsd: 40 }, repos: [busyRepo()] })], ...over });
const own = (name: string) => region(`What ${name} sets for itself`);
/** What each line of a card of lines says, cell by cell, as each line is a group named by its setting. */
const lines = (card: ReturnType<typeof region>) => card.getAllByRole('group').map((line) => [line.getAttribute('aria-label'), ...Array.from(line.children, (cell) => cell.textContent)]);

describe('Settings', () => {
  describe('the Overview of a repo', () => {
    it('lists what the repo sets for itself, each with what its project would give, its section and a way back', async () => {
      const { api } = await showRepo(withBusyRepo());

      expect(screen.getByRole('heading', { name: 'What this repo sets for itself' })).toBeTruthy();
      expect(own('sandbox-api').getByText('Everything else is the same as Sandbox, and follows it when it changes.')).toBeTruthy();
      expect(lines(own('sandbox-api'))).toEqual([
        ['Guidance: Every stage', 'Guidance: Every stage', '2 lines', 'Guidance', 'Change'],
        ['Setup commands', 'Setup commands', 'npm ci', 'Commands', 'Change'],
        ['Verification commands', 'Verification commands', 'npm run lint · npm test', 'Commands', 'Change'],
        ['Draft or ready pull request', 'Draft or ready pull request', 'Open pull requests ready for review (Sandbox: Open pull requests as drafts)', 'Plans and pull requests', 'Reset'],
        ['Paths the agent may not change', 'Paths the agent may not change', 'infra/** (Sandbox: No protected paths)', 'Safety', 'Reset'],
      ]);
      // Each leads to its section; guidance and commands, which add to the level above's, are changed there.
      expect(own('sandbox-api').getByRole('link', { name: 'Safety' }).getAttribute('href')).toBe(at(REPO_LEVEL, 'safety'));
      expect(own('sandbox-api').getByRole('link', { name: 'Change: Setup commands, for sandbox-api' }).getAttribute('href')).toBe(at(REPO_LEVEL, 'commands'));
      expect(api.unanswered).toEqual([]);
    });

    it('puts a setting back to the same as its project with Reset, sending what "Same as …" sends', async () => {
      const after = settings({ projects: [project({ overrides: { dailyCostCapUsd: 40 }, repos: [repo({ ...busyRepo(), overrides: { protectedPaths: ['infra/**'] } })] })] });
      const { api, user } = await showRepo(withBusyRepo(), { 'POST /api/settings/overrides': after });

      await user.click(button('Reset: Draft or ready pull request, for sandbox-api'));

      await waitFor(() => expect(own('sandbox-api').queryByRole('group', { name: 'Draft or ready pull request' })).toBeNull());
      expect(api.sent('POST /api/settings/overrides')).toEqual(post('/api/settings/overrides', { project: 'Sandbox', repo: 'sandbox-api', overrides: { prOpenAs: 'inherit' } }));
      expect(sections().getByRole('link', { name: 'Plans and pull requests', description: '' })).toBeTruthy();
    });

    it('shows the reason when the server refuses a Reset, and keeps the setting', async () => {
      const { user } = await showRepo(withBusyRepo(), { 'POST /api/settings/overrides': refuse(403, REFUSAL) });

      await user.click(button('Reset: Paths the agent may not change, for sandbox-api'));

      expect((await own('sandbox-api').findByRole('alert')).textContent).toBe(REFUSAL);
      expect(own('sandbox-api').getByRole('group', { name: 'Paths the agent may not change' })).toBeTruthy();
    });

    it.each(['viewer', 'operator'] as const)('shows a %s what the repo sets, with Reset disabled and the reason on it', async (role) => {
      const { api, user } = await showRepo(withBusyRepo(), {}, role);

      const reset = button('Reset: Draft or ready pull request, for sandbox-api');
      expect([reset.hasAttribute('disabled'), reset.title]).toEqual([true, ROLE_REFUSALS.admin]);
      await user.click(reset);
      expect(posts(api)).toEqual([]);
    });

    it('says what is in force there in short, and warns of a model that is not an exact version', async () => {
      await showRepo({ ...withBusyRepo(), factory: { ...settings().factory, models: { ...settings().factory.models, review: 'sonnet' } } });

      const inForce = region('In force here');
      expect(inForce.getAllByRole('term').map((term) => term.textContent)).toEqual(['Who may start jobs', 'Models', 'Daily cap', 'Notifications']);
      expect(inForce.getAllByRole('definition').map((value) => value.textContent)).toEqual(['2 people listed', 'claude-sonnet-5-5, sonnet', '$40.00 (Sandbox)', '2 of 3 events sent']);
      expect(region('Warnings for sandbox-api').getByRole('note').textContent).toMatch(/^Review: sonnet is not an exact version/);
    });

    it('says when a repo sets nothing for itself, and warns that it has no verification commands', async () => {
      await showRepo(settings({ projects: [project({ repos: [repo({ verifyCommands: [] })] })] }));

      expect(own('sandbox-api').getByText('Everything is the same as Sandbox.')).toBeTruthy();
      expect(own('sandbox-api').queryByRole('group')).toBeNull();
      expect(region('Warnings for sandbox-api').getByRole('note').textContent).toBe('No verification commands: the factory publishes without checking the result itself.');
    });

    it('says when there is nothing to warn of, and what would be warned of behind its Info button', async () => {
      await showProject();

      expect(own('Sandbox').getByText('Everything is the same as the factory.')).toBeTruthy();
      expect(region('Warnings for Sandbox').getByText('None.')).toBeTruthy();
      expect(region('Warnings for Sandbox').queryByRole('note')).toBeNull();
      expect(await aboutText('Warnings')).toBe('A repo without verification commands, or a stage on a model that is not an exact version, is named here.');
    });
  });

  describe('the Overview of a project', () => {
    it('lists what the project sets for itself, with what the factory would give', async () => {
      await showProject(withBusyRepo());

      expect(screen.getByRole('heading', { name: 'What this project sets for itself' })).toBeTruthy();
      expect(lines(own('Sandbox'))).toEqual([['Most its jobs may cost per day (UTC)', 'Most its jobs may cost per day (UTC)', '$40.00 (the factory: No cap)', 'Spending', 'Reset']]);
      expect(region('In force here').getAllByRole('definition')[2]!.textContent).toBe('$40.00');
    });
  });

  describe('a section of settings', () => {
    it('shows one line per setting, with its value, where it comes from and Change', async () => {
      await show(settings({ projects: [project({ repos: [repo({ overrides: { prOpenAs: 'ready' } })] })] }), {}, 'admin', at(REPO_LEVEL, 'plans'));

      const line = within(screen.getByRole('group', { name: 'Draft or ready pull request' }));
      expect(line.getByText('Open pull requests ready for review')).toBeTruthy();
      expect(line.getByText('Set here')).toBeTruthy();
      expect(within(screen.getByRole('group', { name: 'Safety-critical' })).getByText('Default')).toBeTruthy();
      expect(button('Change: Draft or ready pull request, for sandbox-api').textContent).toBe('Change');
      expect(screen.queryByRole('combobox')).toBeNull();
    });

    it('opens one editor at a time, reading Changing while it is open, and closes it again', async () => {
      const { user } = await showRepo(settings(), {}, 'admin', 'plans');
      const draft = () => button('Change: Draft or ready pull request, for sandbox-api');
      const tasks = () => button('Change: Child tasks from a plan, for sandbox-api');

      await user.click(draft());
      expect([draft().textContent, draft().getAttribute('aria-expanded')]).toEqual(['Changing', 'true']);
      expect(screen.getByRole('group', { name: 'Change: Draft or ready pull request, for sandbox-api' })).toBeTruthy();
      await user.click(tasks());
      expect([draft().textContent, draft().getAttribute('aria-expanded')]).toEqual(['Change', 'false']);
      expect(screen.getAllByRole('combobox')).toHaveLength(1);
      expect(screen.getByLabelText('Child tasks from a plan', { selector: 'select' })).toBeTruthy();
      await user.click(button('Close: Child tasks from a plan, for sandbox-api'));
      expect(screen.queryByRole('combobox')).toBeNull();
      await user.click(tasks());
      await user.click(tasks());
      expect(screen.queryByRole('combobox')).toBeNull();
    });

    it('keeps each setting\'s help, and what the section is, behind Info buttons', async () => {
      await showRepo(settings(), {}, 'admin', 'plans');

      expect(screen.queryByText(/This applies when the factory creates the pull request/)).toBeNull();
      expect(await aboutText('Draft or ready pull request')).toBe('This applies when the factory creates the pull request: one that already exists is left as it is.');
      expect(await aboutText('Plans and pull requests')).toMatch(/^How a plan is written and approved, and how the factory opens and follows up its pull requests\. What sandbox-api sets here is used instead of Sandbox's setting\./);
    });

    it('counts in the list of sections what the level sets in each', async () => {
      await show(withBusyRepo(), {}, 'admin', REPO);

      expect(sections().getByRole('link', { name: 'Commands', description: '2 set' })).toBeTruthy();
      expect(sections().getByRole('link', { name: 'Safety', description: '1 set' })).toBeTruthy();
      expect(sections().getByRole('link', { name: 'Spending', description: '' })).toBeTruthy();
      expect(sectionLink('overview').getAttribute('aria-current')).toBe('page');
    });
  });

  describe('finding a setting', () => {
    const find = () => screen.getByRole('searchbox', { name: 'Find a setting' });
    const found = () => region('Settings found');

    it('shows the settings of the level whose name or help holds what is typed, in place of the section, until it is cleared', async () => {
      const { user } = await showProject(settings({ projects: [project({ overrides: { dailyCostCapUsd: 40 } })] }));

      await user.type(find(), 'cost');

      expect(screen.queryByRole('region', { name: 'What Sandbox sets for itself' })).toBeNull();
      expect(found().getByRole('status').textContent).toBe('2 settings at Sandbox match "cost".');
      expect(found().getAllByRole('link').map((link) => [link.getAttribute('aria-label'), link.textContent, link.getAttribute('href')])).toEqual([
        ['Most one job may cost, in Spending', 'Spending', at(PROJECT_LEVEL, 'spending').replace(/$/, '/maxCostPerJobUsd')],
        ['Most its jobs may cost per day (UTC), in Spending', 'Spending', at(PROJECT_LEVEL, 'spending').replace(/$/, '/dailyCostCapUsd')],
      ]);
      expect(found().getAllByText('cost').map((mark) => mark.tagName)).toEqual(['MARK', 'MARK']);
      expect(found().getByText('$40.00')).toBeTruthy();
      expect(found().getByText('Set here')).toBeTruthy();
      expect(found().getByText('Factory')).toBeTruthy();

      await user.click(button('Clear the search'));
      expect(find()).toHaveProperty('value', '');
      expect(screen.getByRole('region', { name: 'What Sandbox sets for itself' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Clear the search' })).toBeNull();
    });

    it('says when a setting is found only in its help, and finds a section by its name', async () => {
      const { user } = await show(settings());

      await user.type(find(), 'spending limits');
      expect(found().getByRole('status').textContent).toBe('2 settings at the whole factory match "spending limits".');
      expect(found().getAllByText('help mentions "', { exact: false })).toHaveLength(2);

      await user.clear(find());
      await user.type(find(), 'zone');
      expect(found().getByRole('status').textContent).toBe('No setting at the whole factory matches "zone".');
      expect(found().getByRole('link', { name: 'Time zone' }).getAttribute('href')).toBe('#/settings/factory/time-zone');
    });

    it('gives the section back when another section or level is chosen', async () => {
      const { user } = await showRepo();

      await user.type(find(), 'cost');
      await user.click(sectionLink('safety'));
      expect(await screen.findByRole('region', { name: 'Safety' })).toBeTruthy();
      expect(find()).toHaveProperty('value', '');
      expect(screen.queryByRole('region', { name: 'Settings found' })).toBeNull();
    });

    it('opens the setting\'s row in its section when a result is chosen, and gives the section back', async () => {
      const { user } = await showRepo();

      await user.type(find(), 'draft or');
      expect(found().getByRole('status').textContent).toBe('1 setting at sandbox-api matches "draft or".');
      await user.click(found().getByRole('link', { name: 'Draft or ready pull request, in Plans and pull requests' }));

      expect(await screen.findByRole('region', { name: 'Plans and pull requests' })).toBeTruthy();
      expect(find()).toHaveProperty('value', '');
      expect(button('Change: Draft or ready pull request, for sandbox-api').getAttribute('aria-expanded')).toBe('true');
      expect((screen.getByLabelText('Draft or ready pull request', { selector: 'select' }) as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('Same as Sandbox: open pull requests as drafts');
    });
  });
});
