// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { RepoSettingsView, SettingsView } from '@sigil-factory/shared';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { deferred, fakeApi, refuse, RETENTION_ROUTES } from '../testing.js';
import { Settings } from './Settings.js';
import { ALLOW, button, level, notifications, openSection, picker, project, PROJECT, region, render, repo, rows, sections, settings, show, showProject, showRepo, tableOf, toggle, WATCH } from './Settings.testing.js';

describe('Settings', () => {
  describe('loading', () => {
    it('says it is loading until the server has answered', async () => {
      const pending = deferred<SettingsView>();
      fakeApi({ 'GET /api/settings': () => pending.promise, 'GET /api/notifications': notifications, ...RETENTION_ROUTES });
      render(<Settings />);

      expect(screen.getByRole('heading', { name: 'General settings' })).toBeTruthy();
      expect(screen.getByText('Loading.')).toBeTruthy();
      expect(screen.queryByRole('navigation', { name: 'Levels' })).toBeNull();
      expect(screen.queryByRole('navigation', { name: /^Sections of / })).toBeNull();
      expect(screen.queryByRole('searchbox', { name: 'Find a setting' })).toBeNull();
      pending.resolve(settings());
      expect(await screen.findByRole('heading', { name: 'Organization' })).toBeTruthy();
      expect(screen.queryByText('Loading.')).toBeNull();
    });

    it('shows the reason when the server refuses the load', async () => {
      fakeApi({ 'GET /api/settings': refuse(500, 'The settings could not be read.') });
      render(<Settings />);

      expect((await screen.findByRole('alert')).textContent).toBe('The settings could not be read.');
      expect(screen.queryByText('Loading.')).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Organization' })).toBeNull();
      expect(screen.queryByRole('navigation', { name: 'Levels' })).toBeNull();
      expect(screen.queryByRole('navigation', { name: /^Sections of / })).toBeNull();
    });

    it('says there are no projects yet and how to list them', async () => {
      const { api } = await show(settings({ projects: [] }));

      expect(region('Projects').getByText('No projects yet. Refresh from Azure DevOps to list them.')).toBeTruthy();
      expect(screen.queryByRole('table')).toBeNull();
      expect(picker().getAllByRole('link').map((link) => link.getAttribute('aria-label'))).toEqual(['Whole factory']);
      expect(api.unanswered).toEqual([]);
    });

    it('shows the organization and every project at a glance in the Overview of the whole factory', async () => {
      const { api } = await show(settings({ dashboardUrl: 'https://factory.example.test' }));

      expect(screen.getByRole('navigation', { name: 'Sections of the whole factory' })).toBeTruthy();
      expect(screen.getByText('https://dev.azure.com/test-org')).toBeTruthy();
      expect(screen.getByText('Projects and repos last read from Azure DevOps never.')).toBeTruthy();
      expect(screen.getByText(/^Work item comments link to jobs at/).textContent).toBe('Work item comments link to jobs at https://factory.example.test.');
      expect(screen.queryByLabelText('Azure DevOps organization URL')).toBeNull();
      expect(screen.queryByText('No projects yet. Refresh from Azure DevOps to list them.')).toBeNull();
      expect(rows(tableOf('Projects'))).toEqual([['Sandbox', 'On', '1 of 1', 'None', 'All the same as the factory']]);
      // A project's and a repo's own controls are in their own Overviews.
      expect(screen.queryByRole('switch', { name: WATCH })).toBeNull();
      expect(screen.queryByRole('switch', { name: ALLOW })).toBeNull();
      expect(api.unanswered).toEqual([]);
    });

    it('shows a project in its Overview, and its repos and their commands at a glance in its Repos section', async () => {
      const { api, user } = await showProject(settings({ projects: [project()] }));

      expect(screen.getByRole('navigation', { name: 'Sections of Sandbox' })).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Sandbox' })).toBeTruthy();
      expect(screen.getByText('The factory watches this project for tagged work items.')).toBeTruthy();
      expect(toggle(WATCH)).toHaveProperty('checked', true);
      expect(region('What Sandbox sets for itself').getByText('Everything is the same as the factory.')).toBeTruthy();
      expect(screen.queryByRole('heading', { name: 'Organization' })).toBeNull();
      expect(screen.queryByRole('switch', { name: ALLOW })).toBeNull();

      await openSection(user, 'repos');
      // On, no setup commands, one verification command, no guidance, and no settings of its own.
      expect(rows(tableOf('Repos'))).toEqual([['sandbox-api', 'On', 'None', 'npm test', 'None', 'None', 'All the same as the project']]);
      expect(api.unanswered).toEqual([]);
    });

    it('shows a repo with the project it is in, and its commands in its Commands section', async () => {
      const { api, user } = await showRepo();

      const header = region('Repo sandbox-api in Sandbox');
      expect(header.getByRole('heading', { name: 'sandbox-api' })).toBeTruthy();
      expect(header.getByText('Repo in', { exact: false }).textContent).toBe('Repo in Sandbox');
      expect(header.getByRole('link', { name: 'Sandbox' }).getAttribute('href')).toBe(PROJECT);
      expect(header.getByText('The factory may work in this repo.')).toBeTruthy();
      expect(toggle(ALLOW)).toHaveProperty('checked', true);
      // Its verification commands are the one thing it sets for itself.
      expect(region('What sandbox-api sets for itself').getByText('Everything else is the same as Sandbox, and follows it when it changes.')).toBeTruthy();
      expect(screen.queryByRole('switch', { name: WATCH })).toBeNull();

      await openSection(user, 'commands');
      expect(region('Commands').getByText('npm test')).toBeTruthy();
      expect(within(region('Commands').getByRole('group', { name: 'Setup commands' })).getByText('None')).toBeTruthy();
      expect(within(region('Commands').getByRole('group', { name: 'Holdout suite' })).getAllByText('None')).toHaveLength(2);
      expect(api.unanswered).toEqual([]);
    });

    it('says a project that is off is ignored, and that a project has no repos', async () => {
      const { user } = await showProject(settings({ projects: [project({ enabled: false, repos: [] })] }));

      expect(screen.getByText('The factory ignores this project.')).toBeTruthy();
      expect(toggle(WATCH)).toHaveProperty('checked', false);
      await openSection(user, 'repos');
      expect(rows(tableOf('Repos'))).toEqual([['No repos found in this project.']]);
    });

    it('says a repo that is off is not worked in', async () => {
      await showRepo(settings({ projects: [project({ repos: [repo({ enabled: false })] })] }));

      expect(screen.getByText('The factory does not work in this repo.')).toBeTruthy();
      expect(toggle(ALLOW)).toHaveProperty('checked', false);
    });

    describe('a repo with no verification commands', () => {
      const WARNING = 'No verification commands: the factory publishes without checking the result itself.';
      const unchecked = (over: Partial<RepoSettingsView> = {}) => settings({ projects: [project({ repos: [repo({ verifyCommands: [], ...over })] })] });
      const verification = () => within(region('Commands').getByRole('group', { name: 'Verification commands' }));

      it('is marked in its Commands section, under Verification commands, when the factory may work in it', async () => {
        await showRepo(unchecked({ setupCommands: ['npm ci'] }), {}, 'admin', 'commands');

        expect(verification().getByRole('note').textContent).toBe(WARNING);
        expect(screen.getAllByRole('note')).toHaveLength(1);
      });

      it('is marked among the warnings of its Overview, and of its project\'s', async () => {
        const { user } = await showRepo(unchecked());

        expect(region('Warnings for sandbox-api').getByRole('note').textContent).toBe(WARNING);
        await user.click(level('Project Sandbox'));
        await screen.findByRole('switch', { name: WATCH });
        expect(region('Warnings for Sandbox').getByRole('note').textContent).toBe(`sandbox-api: ${WARNING}`);
      });

      it('is marked in the table of its project, in place of None', async () => {
        await showProject(unchecked(), {}, 'admin', 'repos');

        expect(rows(tableOf('Repos'))).toEqual([['sandbox-api', 'On', 'None', WARNING, 'None', 'None', 'All the same as the project']]);
        expect(region('Repos').getByRole('note').textContent).toBe(WARNING);
      });

      it('is not marked while it is switched off, in its sections, its Overview or the table', async () => {
        const { user } = await showRepo(unchecked({ enabled: false }), {}, 'admin', 'commands');

        expect(screen.queryByRole('note')).toBeNull();
        expect(screen.queryByText(WARNING)).toBeNull();
        await openSection(user, 'overview');
        expect(region('Warnings for sandbox-api').queryByRole('note')).toBeNull();

        await user.click(level('Project Sandbox'));
        await screen.findByRole('switch', { name: WATCH });
        await openSection(user, 'repos');
        expect(rows(tableOf('Repos'))).toEqual([['sandbox-api', 'Off', 'None', 'None', 'None', 'None', 'All the same as the project']]);
        expect(screen.queryByRole('note')).toBeNull();
      });

      it('is not marked once it has a command, and is marked again when the last one is removed', async () => {
        const { user } = await showRepo(settings(), { 'POST /api/settings/repos': unchecked() }, 'admin', 'commands');
        expect(screen.queryByRole('note')).toBeNull();

        await user.click(button('Edit: Verification commands for sandbox-api'));
        await user.clear(screen.getByLabelText('Verification commands for sandbox-api, one per line'));
        await user.click(button('Save: Verification commands for sandbox-api'));

        expect((await verification().findByRole('note')).textContent).toBe(WARNING);
      });

      it.each(['viewer', 'operator'] as const)('is shown to a %s too, in the Commands section and in the table', async (role) => {
        const { user } = await showRepo(unchecked(), {}, role, 'commands');
        expect(verification().getByRole('note').textContent).toBe(WARNING);

        await user.click(level('Project Sandbox'));
        await screen.findByRole('switch', { name: WATCH });
        await openSection(user, 'repos');
        expect(region('Repos').getByRole('note').textContent).toBe(WARNING);
      });
    });

    it('says work item comments carry no link while the dashboard URL is not set', async () => {
      await show();

      expect(screen.getByText('Work item comments carry no link to the job. Set the dashboard URL on the server with the admin command.')).toBeTruthy();
    });

    it('counts what a project and a repo set for themselves, at every level and in each section', async () => {
      const view = settings({ projects: [project({ overrides: { planApproval: true, models: { review: 'claude-opus-5-5' } }, repos: [repo({ overrides: { prReviewer: 'required' } })] })] });
      const { user } = await show(view);

      expect(rows(tableOf('Projects'))).toEqual([['Sandbox', 'On', '1 of 1', 'None', '2 set here']]);
      expect(picker().getByRole('link', { name: 'Project Sandbox', description: '2 set' })).toBeTruthy();
      // The setting and the verification commands of the repo.
      expect(picker().getByRole('link', { name: 'Repo sandbox-api in Sandbox', description: '2 set' })).toBeTruthy();
      // The whole factory's sections say no count: there is nothing above it.
      expect(sections().queryAllByRole('link', { description: /set$/ })).toEqual([]);

      await user.click(level('Project Sandbox'));
      await screen.findByRole('switch', { name: WATCH });
      expect(sections().getByRole('link', { name: 'Plans and pull requests', description: '1 set' })).toBeTruthy();
      expect(sections().getByRole('link', { name: 'Models', description: '1 set' })).toBeTruthy();
      expect(sections().getByRole('link', { name: 'Spending', description: '' })).toBeTruthy();
      await openSection(user, 'repos');
      expect(rows(tableOf('Repos'))).toEqual([['sandbox-api', 'On', 'None', 'npm test', 'None', 'None', '1 set here']]);

      await user.click(level('Repo sandbox-api in Sandbox'));
      await screen.findByRole('switch', { name: ALLOW });
      expect(sections().getByRole('link', { name: 'Plans and pull requests', description: '1 set' })).toBeTruthy();
      expect(sections().getByRole('link', { name: 'Commands', description: '1 set' })).toBeTruthy();
      expect(sections().getByRole('link', { name: 'Models', description: '' })).toBeTruthy();
    });
  });
});
