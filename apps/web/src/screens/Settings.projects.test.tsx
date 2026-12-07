// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { refuse } from '../testing.js';
import { ALLOW, button, level, openSection, picker, post, posts, project, REFUSAL, region, repo, rows, settings, showProject, showRepo, tableOf, toggle, WATCH } from './Settings.testing.js';

describe('Settings', () => {
  describe('projects and repos', () => {
    it('switches a project off', async () => {
      const { api, user } = await showProject(settings(), { 'POST /api/settings/projects': settings({ projects: [project({ enabled: false })] }) });

      await user.click(toggle(WATCH));

      expect(await screen.findByText('The factory ignores this project.')).toBeTruthy();
      expect(api.sent('POST /api/settings/projects')).toEqual(post('/api/settings/projects', { project: 'Sandbox', enabled: false }));
      expect(toggle(WATCH)).toHaveProperty('checked', false);
      expect(picker().getByRole('link', { name: 'Project Sandbox', description: 'off' })).toBeTruthy();
      expect(api.unanswered).toEqual([]);
    });

    it('switches a project on', async () => {
      const { api, user } = await showProject(settings({ projects: [project({ enabled: false })] }), { 'POST /api/settings/projects': settings() });

      await user.click(toggle(WATCH));

      expect(await screen.findByText('The factory watches this project for tagged work items.')).toBeTruthy();
      expect(api.sent('POST /api/settings/projects')).toEqual(post('/api/settings/projects', { project: 'Sandbox', enabled: true }));
      expect(toggle(WATCH)).toHaveProperty('checked', true);
    });

    it('says what a project renamed in Azure DevOps was called before', async () => {
      await showProject(settings({ projects: [project({ formerNames: ['Sandpit'] })] }));

      expect(within(screen.getByRole('region', { name: 'Project Sandbox' })).getByText('Formerly Sandpit')).toBeTruthy();
    });

    it('says what a repo renamed in Azure DevOps was called before', async () => {
      await showRepo(settings({ projects: [project({ repos: [repo({ formerNames: ['api', 'sandbox-server'] })] })] }));

      expect(within(screen.getByRole('region', { name: 'Repo sandbox-api in Sandbox' })).getByText('Formerly api, sandbox-server')).toBeTruthy();
    });

    describe('a repo Azure DevOps no longer lists', () => {
      const MISSING = 'sandbox-api is not in Azure DevOps';
      const gone = (over = {}) => settings({ projects: [project({ repos: [repo({ missingSince: Date.now() - 60_000, ...over })] })] });
      const removed = settings({ projects: [project({ repos: [] })] });

      it('is said to be missing in the list of levels, in its project’s repos and on its own Overview', async () => {
        await showRepo(gone());

        expect(region(MISSING).getByRole('note').textContent).toMatch(/^Azure DevOps no longer lists sandbox-api: .* First found missing 1 min ago\.$/);
        expect(picker().getByRole('link', { name: 'Repo sandbox-api in Sandbox', description: 'not in Azure DevOps' })).toBeTruthy();

        cleanup();
        await showProject(gone(), {}, 'admin', 'repos');
        expect(rows(tableOf('Repos')).map((cells) => cells[0])).toEqual(['sandbox-apiNot in Azure DevOps']);
      });

      it('is removed after asking, and the project is shown', async () => {
        const { api, user } = await showRepo(gone(), { 'POST /api/settings/repos/remove': removed });

        await user.click(button('Remove sandbox-api'));
        expect(region(MISSING).getByRole('group', { name: 'Remove sandbox-api' }).textContent).toMatch(/Its job history stays\. This cannot be undone\./);
        expect(posts(api)).toEqual([]);
        await user.click(button('Remove sandbox-api for good'));

        expect(await screen.findByRole('region', { name: 'Project Sandbox' })).toBeTruthy();
        expect(api.sent('POST /api/settings/repos/remove')).toEqual(post('/api/settings/repos/remove', { project: 'Sandbox', repo: 'sandbox-api' }));
        expect(picker().queryByRole('link', { name: 'Repo sandbox-api in Sandbox' })).toBeNull();
        expect(api.unanswered).toEqual([]);
      });

      it('is kept when the removal is cancelled', async () => {
        const { api, user } = await showRepo(gone());

        await user.click(button('Remove sandbox-api'));
        await user.click(button('Cancel removing sandbox-api'));

        expect(region(MISSING).queryByRole('group', { name: 'Remove sandbox-api' })).toBeNull();
        expect(button('Remove sandbox-api')).toBeTruthy();
        expect(posts(api)).toEqual([]);
      });

      it('shows the reason when the server refuses to remove it, and keeps it', async () => {
        const reason = 'The repo "sandbox-api" in "Sandbox" has a queued or running job. Wait for it to finish, or cancel it, then remove the repo.';
        const { user } = await showRepo(gone(), { 'POST /api/settings/repos/remove': refuse(409, reason) });

        await user.click(button('Remove sandbox-api'));
        await user.click(button('Remove sandbox-api for good'));

        expect((await region(MISSING).findByRole('alert')).textContent).toBe(reason);
        expect(screen.getByRole('region', { name: 'Repo sandbox-api in Sandbox' })).toBeTruthy();
      });

      it('is not offered for removal to an operator, who is told why', async () => {
        await showRepo(gone(), {}, 'operator');

        expect(button('Remove sandbox-api')).toHaveProperty('disabled', true);
        expect(button('Remove sandbox-api').getAttribute('title')).toMatch(/administrator/);
      });

      it('is not said of a repo Azure DevOps lists, which cannot be removed', async () => {
        await showRepo(settings());

        expect(screen.queryByRole('region', { name: MISSING })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Remove sandbox-api' })).toBeNull();
        expect(picker().queryByRole('link', { name: 'Repo sandbox-api in Sandbox', description: 'not in Azure DevOps' })).toBeNull();
      });
    });

    it('says nothing of former names for a project that has had none', async () => {
      await showProject(settings());

      expect(within(screen.getByRole('region', { name: 'Project Sandbox' })).queryByText(/^Formerly/)).toBeNull();
    });

    it('shows the reason when the server refuses to switch a project, and leaves it on', async () => {
      const { user } = await showProject(settings(), { 'POST /api/settings/projects': refuse(403, REFUSAL) });

      await user.click(toggle(WATCH));

      expect((await screen.findByRole('alert')).textContent).toBe(REFUSAL);
      expect(toggle(WATCH)).toHaveProperty('checked', true);
      expect(screen.getByText('The factory watches this project for tagged work items.')).toBeTruthy();
    });

    it('takes a refusal away when another level is chosen', async () => {
      const { user } = await showProject(settings(), { 'POST /api/settings/projects': refuse(403, REFUSAL) });

      await user.click(toggle(WATCH));
      expect((await screen.findByRole('alert')).textContent).toBe(REFUSAL);
      await user.click(level('Repo sandbox-api in Sandbox'));

      expect(await screen.findByRole('switch', { name: ALLOW })).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    });

    it('switches a repo off', async () => {
      const { api, user } = await showRepo(settings(), { 'POST /api/settings/repos': settings({ projects: [project({ repos: [repo({ enabled: false })] })] }) });

      await user.click(toggle(ALLOW));

      await screen.findByRole('switch', { name: ALLOW, checked: false });
      expect(api.sent('POST /api/settings/repos')).toEqual(post('/api/settings/repos', { project: 'Sandbox', repo: 'sandbox-api', enabled: false }));
      expect(picker().getByRole('link', { name: 'Repo sandbox-api in Sandbox', description: 'off' })).toBeTruthy();
      expect(api.unanswered).toEqual([]);
    });

    it('switches a repo on', async () => {
      const { api, user } = await showRepo(settings({ projects: [project({ repos: [repo({ enabled: false })] })] }), { 'POST /api/settings/repos': settings() });

      await user.click(toggle(ALLOW));

      await screen.findByRole('switch', { name: ALLOW, checked: true });
      expect(api.sent('POST /api/settings/repos')).toEqual(post('/api/settings/repos', { project: 'Sandbox', repo: 'sandbox-api', enabled: true }));
    });

    it('shows the reason when the server refuses to switch a repo, and leaves it on', async () => {
      const { user } = await showRepo(settings(), { 'POST /api/settings/repos': refuse(403, REFUSAL) });

      await user.click(toggle(ALLOW));

      expect((await screen.findByRole('alert')).textContent).toBe(REFUSAL);
      expect(toggle(ALLOW)).toHaveProperty('checked', true);
    });

    it('saves setup commands one per line, trimmed, without the empty lines, and shows them in the project\'s table', async () => {
      const saved = settings({ projects: [project({ repos: [repo({ setupCommands: ['npm ci', 'npm run build'] })] })] });
      const { api, user } = await showRepo(settings(), { 'POST /api/settings/repos': saved }, 'admin', 'commands');

      await user.click(button('Edit: Setup commands for sandbox-api'));
      const box = screen.getByLabelText('Setup commands for sandbox-api, one per line');
      expect(box).toHaveProperty('value', '');
      expect(region('Commands').getByText('One command per line. They run in order before the agent changes code.')).toBeTruthy();
      await user.type(box, '  npm ci  {Enter}{Enter}   {Enter} npm run build{Enter}');
      expect(button('Save: Setup commands for sandbox-api').textContent).toBe('Save');
      await user.click(button('Save: Setup commands for sandbox-api'));

      expect(await region('Commands').findByText('npm ci npm run build')).toBeTruthy();
      expect(api.sent('POST /api/settings/repos')).toEqual(post('/api/settings/repos', { project: 'Sandbox', repo: 'sandbox-api', setupCommands: ['npm ci', 'npm run build'] }));
      expect(screen.queryByLabelText('Setup commands for sandbox-api, one per line')).toBeNull();

      await user.click(level('Project Sandbox'));
      await screen.findByRole('switch', { name: WATCH });
      await openSection(user, 'repos');
      expect(rows(tableOf('Repos'))).toEqual([['sandbox-api', 'On', 'npm ci\nnpm run build', 'npm test', 'None', 'None', 'All the same as the project']]);
      expect(api.unanswered).toEqual([]);
    });

    it('edits verification commands starting from the ones in force', async () => {
      const saved = settings({ projects: [project({ repos: [repo({ verifyCommands: ['npm run lint', 'npm test'] })] })] });
      const { api, user } = await showRepo(settings(), { 'POST /api/settings/repos': saved }, 'admin', 'commands');

      await user.click(button('Edit: Verification commands for sandbox-api'));
      const box = screen.getByLabelText('Verification commands for sandbox-api, one per line');
      expect(box).toHaveProperty('value', 'npm test');
      expect(region('Commands').getByText('One command per line. All must pass before a change is pushed.')).toBeTruthy();
      await user.clear(box);
      await user.type(box, 'npm run lint{Enter}npm test');
      await user.click(button('Save: Verification commands for sandbox-api'));

      expect(await region('Commands').findByText('npm run lint npm test')).toBeTruthy();
      expect(api.sent('POST /api/settings/repos')).toEqual(post('/api/settings/repos', { project: 'Sandbox', repo: 'sandbox-api', verifyCommands: ['npm run lint', 'npm test'] }));
    });

    it('removes every verification command when the box is emptied', async () => {
      const { api, user } = await showRepo(settings(), { 'POST /api/settings/repos': settings({ projects: [project({ repos: [repo({ verifyCommands: [] })] })] }) }, 'admin', 'commands');

      await user.click(button('Edit: Verification commands for sandbox-api'));
      await user.clear(screen.getByLabelText('Verification commands for sandbox-api, one per line'));
      await user.click(button('Save: Verification commands for sandbox-api'));

      await screen.findByRole('button', { name: 'Edit: Verification commands for sandbox-api' });
      expect(api.sent('POST /api/settings/repos')).toEqual(post('/api/settings/repos', { project: 'Sandbox', repo: 'sandbox-api', verifyCommands: [] }));
      expect(region('Commands').queryByText('npm test')).toBeNull();
      // The setup and verification commands, the holdout suite's commands and folder, the environment and the warm-up.
      expect(region('Commands').getAllByText('None')).toHaveLength(6);
    });

    it('shows the reason when the server refuses commands, and keeps the box open with what was typed', async () => {
      const { user } = await showRepo(settings(), { 'POST /api/settings/repos': refuse(400, 'A command may not be longer than 500 characters.') }, 'admin', 'commands');

      await user.click(button('Edit: Setup commands for sandbox-api'));
      await user.type(screen.getByLabelText('Setup commands for sandbox-api, one per line'), 'npm ci');
      await user.click(button('Save: Setup commands for sandbox-api'));

      expect((await screen.findByRole('alert')).textContent).toBe('A command may not be longer than 500 characters.');
      expect(screen.getByLabelText('Setup commands for sandbox-api, one per line')).toHaveProperty('value', 'npm ci');
    });

    it('sends nothing when editing commands is cancelled, and forgets what was typed', async () => {
      const { api, user } = await showRepo(settings(), {}, 'admin', 'commands');

      await user.click(button('Edit: Verification commands for sandbox-api'));
      await user.type(screen.getByLabelText('Verification commands for sandbox-api, one per line'), '{Enter}npm run e2e');
      expect(button('Cancel: Verification commands for sandbox-api').textContent).toBe('Cancel');
      await user.click(button('Cancel: Verification commands for sandbox-api'));

      expect(screen.queryByLabelText('Verification commands for sandbox-api, one per line')).toBeNull();
      expect(region('Commands').getByText('npm test')).toBeTruthy();
      await user.click(button('Edit: Verification commands for sandbox-api'));
      expect(screen.getByLabelText('Verification commands for sandbox-api, one per line')).toHaveProperty('value', 'npm test');
      expect(posts(api)).toEqual([]);
    });

    it('tells the two command editors of a repo apart when both are open', async () => {
      const { api, user } = await showRepo(settings(), { 'POST /api/settings/repos': settings() }, 'admin', 'commands');

      await user.click(button('Edit: Setup commands for sandbox-api'));
      await user.click(button('Edit: Verification commands for sandbox-api'));

      // Four buttons that read Save, Cancel, Save, Cancel, each with a name that says which editor it belongs to.
      expect(
        region('Commands')
          .getAllByRole('button')
          .filter((entry) => ['Save', 'Cancel'].includes(entry.textContent ?? ''))
          .map((entry) => entry.getAttribute('aria-label')),
      ).toEqual(['Save: Setup commands for sandbox-api', 'Cancel: Setup commands for sandbox-api', 'Save: Verification commands for sandbox-api', 'Cancel: Verification commands for sandbox-api']);
      expect(within(region('Commands').getByRole('group', { name: 'Setup commands' })).getByLabelText('Setup commands for sandbox-api, one per line')).toBeTruthy();
      await user.click(button('Cancel: Setup commands for sandbox-api'));
      expect(screen.queryByLabelText('Setup commands for sandbox-api, one per line')).toBeNull();
      expect(within(region('Commands').getByRole('group', { name: 'Verification commands' })).getByLabelText('Verification commands for sandbox-api, one per line')).toBeTruthy();
      await user.click(button('Save: Verification commands for sandbox-api'));
      // Saved, the editor closes.
      await screen.findByRole('button', { name: 'Edit: Verification commands for sandbox-api' });
      expect(api.sent('POST /api/settings/repos')).toEqual(post('/api/settings/repos', { project: 'Sandbox', repo: 'sandbox-api', verifyCommands: ['npm test'] }));
    });
  });
});
