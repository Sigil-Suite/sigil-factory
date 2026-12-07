// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { SettingsView } from '@sigil-factory/shared';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { deferred, refuse } from '../testing.js';
import { ALLOW, button, picker, post, project, repo, rows, settings, settled, show, showProject, showRepo, tableOf, toggle, WATCH } from './Settings.testing.js';

describe('Settings', () => {
  describe('organization', () => {
    it('asks for the organization URL when none is set, and saves it', async () => {
      const { api, user } = await show(settings({ organizationUrl: null }), { 'POST /api/settings/organization': settings() });

      const field = screen.getByLabelText('Azure DevOps organization URL');
      expect(field).toHaveProperty('required', true);
      expect(button('Save the organization URL').textContent).toBe('Save');
      expect(button('Save the organization URL')).toHaveProperty('disabled', true);
      await user.type(field, 'https://dev.azure.com/test-org');
      await user.click(button('Save the organization URL'));

      expect(await screen.findByText('https://dev.azure.com/test-org')).toBeTruthy();
      expect(api.sent('POST /api/settings/organization')).toEqual(post('/api/settings/organization', { url: 'https://dev.azure.com/test-org' }));
      expect(screen.queryByLabelText('Azure DevOps organization URL')).toBeNull();
      expect(api.unanswered).toEqual([]);
    });

    it('shows the reason when the server refuses the organization URL, and keeps the form', async () => {
      const { user } = await show(settings({ organizationUrl: null }), { 'POST /api/settings/organization': refuse(400, 'That is not an Azure DevOps organization URL.') });

      await user.type(screen.getByLabelText('Azure DevOps organization URL'), 'https://example.test/not-azure');
      await user.click(button('Save the organization URL'));

      expect((await screen.findByRole('alert')).textContent).toBe('That is not an Azure DevOps organization URL.');
      expect(screen.getByLabelText('Azure DevOps organization URL')).toHaveProperty('value', 'https://example.test/not-azure');
    });

    it('reads projects and repos again from Azure DevOps', async () => {
      const found = settings({ projects: [project(), project({ name: 'Second', enabled: false, repos: [] })], lastRefreshAt: Date.now() });
      const { api, user } = await show(settings(), { 'POST /api/settings/refresh': found });

      await user.click(button('Refresh from Azure DevOps'));

      expect(await picker().findByRole('link', { name: 'Project Second', description: 'off' })).toBeTruthy();
      expect(api.sent('POST /api/settings/refresh')).toEqual(post('/api/settings/refresh', {}));
      expect(rows(tableOf('Projects'))).toEqual([
        ['Sandbox', 'On', '1 of 1', 'None', 'All the same as the factory'],
        ['Second', 'Off', '0 of 0', 'None', 'All the same as the factory'],
      ]);
      expect(screen.getByText(/^Projects and repos last read from Azure DevOps \d+ s ago\.$/)).toBeTruthy();
      expect(api.unanswered).toEqual([]);
    });

    it('says which renames in Azure DevOps the refresh could not follow', async () => {
      const notes = ['The repo "api" in "Sandbox" is called "sandbox-api" in Azure DevOps now. It is renamed at the first refresh after its running job finishes.'];
      const { user } = await show(settings(), { 'POST /api/settings/refresh': settings({ refreshNotes: notes, lastRefreshAt: Date.now() }) });
      expect(within(screen.getByRole('region', { name: 'Organization' })).queryByRole('status')).toBeNull();

      await user.click(button('Refresh from Azure DevOps'));

      expect((await within(screen.getByRole('region', { name: 'Organization' })).findByRole('status')).textContent).toBe(notes[0]);
    });

    it('shows the reason when Azure DevOps cannot be read', async () => {
      const { user } = await show(settings(), { 'POST /api/settings/refresh': refuse(502, 'Azure DevOps answered 401: the token is not valid.') });

      await user.click(button('Refresh from Azure DevOps'));

      expect((await screen.findByRole('alert')).textContent).toBe('Azure DevOps answered 401: the token is not valid.');
      expect(button('Refresh from Azure DevOps')).toHaveProperty('disabled', false);
    });

    it('shows a refusal in the card whose control was refused, not at the top of the page', async () => {
      const { user } = await show(settings(), { 'POST /api/settings/refresh': refuse(502, 'Azure DevOps answered 401: the token is not valid.') });

      await user.click(button('Refresh from Azure DevOps'));

      const organization = within(screen.getByRole('region', { name: 'Organization' }));
      expect((await organization.findByRole('alert')).textContent).toBe('Azure DevOps answered 401: the token is not valid.');
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(within(screen.getByRole('region', { name: 'Projects' })).queryByRole('alert')).toBeNull();
    });

    it('holds its controls while a change is on its way, then lets go', async () => {
      const pending = deferred<SettingsView>();
      const { user } = await show(settings(), { 'POST /api/settings/refresh': () => pending.promise });

      await user.click(button('Refresh from Azure DevOps'));

      expect(button('Refresh from Azure DevOps')).toHaveProperty('disabled', true);
      pending.resolve(settings());
      await settled();
    });

    it("holds the controls of a project's Overview while a change to it is on its way, then lets go", async () => {
      const pending = deferred<SettingsView>();
      const { user } = await showProject(settings({ projects: [project({ overrides: { planApproval: true } })] }), { 'POST /api/settings/projects': () => pending.promise });

      await user.click(toggle(WATCH));

      expect(toggle(WATCH)).toHaveProperty('disabled', true);
      // What the project sets for itself is put back from the same Overview, one change at a time.
      expect(button('Reset: Plan approval override, for Sandbox')).toHaveProperty('disabled', true);
      pending.resolve(settings({ projects: [project({ enabled: false, overrides: { planApproval: true } })] }));
      await settled(() => toggle(WATCH));
      expect(button('Reset: Plan approval override, for Sandbox')).toHaveProperty('disabled', false);
    });

    it("holds the controls of a repo's commands while a change to them is on its way, then lets go", async () => {
      const pending = deferred<SettingsView>();
      const { user } = await showRepo(settings(), { 'POST /api/settings/repos': () => pending.promise }, 'admin', 'commands');

      await user.click(button('Edit: Setup commands for sandbox-api'));
      await user.click(button('Edit: Verification commands for sandbox-api'));
      await user.click(button('Save: Verification commands for sandbox-api'));

      expect(button('Save: Verification commands for sandbox-api')).toHaveProperty('disabled', true);
      expect(button('Save: Setup commands for sandbox-api')).toHaveProperty('disabled', true);
      pending.resolve(settings());
      await settled(() => button('Save: Setup commands for sandbox-api'));
    });

    it('holds the switch of a repo while a change to it is on its way, then lets go', async () => {
      const pending = deferred<SettingsView>();
      const { user } = await showRepo(settings(), { 'POST /api/settings/repos': () => pending.promise });

      await user.click(toggle(ALLOW));

      expect(toggle(ALLOW)).toHaveProperty('disabled', true);
      pending.resolve(settings({ projects: [project({ repos: [repo({ enabled: false })] })] }));
      await settled(() => toggle(ALLOW));
      expect(toggle(ALLOW)).toHaveProperty('checked', false);
    });
  });
});
