// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fakeApi, RETENTION_ROUTES } from '../testing.js';
import { AtAddress, level, notifications, openSection, picker, project, PROJECT, region, render, repo, sectionLink, sections, settings, show, showRepo, WATCH } from './Settings.testing.js';

describe('Settings', () => {
  describe('the picker of levels', () => {
    const two = () =>
      settings({
        projects: [
          project({ overrides: { planApproval: true }, guidance: { all: 'Use npm.' }, repos: [repo(), repo({ name: 'sandbox-web', enabled: false, guidance: { plan: 'Keep plans short.' } })] }),
          project({ name: 'Docs & Guides', enabled: false, repos: [] }),
        ],
      });
    const current = () => picker().getAllByRole('link', { current: 'page' }).map((link) => link.getAttribute('aria-label'));

    it('changes the level when a link is chosen, and goes back with the browser', async () => {
      const { api, user } = await show(two());

      await user.click(level('Project Sandbox'));
      expect(await screen.findByRole('switch', { name: WATCH })).toBeTruthy();
      expect(window.location.hash).toBe('#/settings/project/Sandbox');
      expect(screen.queryByRole('heading', { name: 'Organization' })).toBeNull();

      // A repo is reached from the picker, and from its row of the project's table of repos.
      await openSection(user, 'repos');
      await user.click(region('Repos').getByRole('link', { name: 'sandbox-web' }));
      expect(await screen.findByRole('switch', { name: 'Allow the factory to work in sandbox-web' })).toBeTruthy();
      expect(level('Repo sandbox-web in Sandbox').getAttribute('aria-current')).toBe('page');

      // And the project again from the repo's heading.
      await user.click(region('Repo sandbox-web in Sandbox').getByRole('link', { name: 'Sandbox' }));
      expect(await screen.findByRole('switch', { name: WATCH })).toBeTruthy();

      window.history.back();
      expect(await screen.findByRole('switch', { name: 'Allow the factory to work in sandbox-web' })).toBeTruthy();

      await user.click(level('Whole factory'));
      expect(await screen.findByRole('heading', { name: 'Organization' })).toBeTruthy();
      await user.click(region('Projects').getByRole('link', { name: 'Docs & Guides' }));
      expect(await screen.findByRole('switch', { name: 'Watch project Docs & Guides' })).toBeTruthy();
      expect(api.unanswered).toEqual([]);
    });

    it('changes the section when one is chosen, each at an address of its own, and goes back with the browser', async () => {
      const { user } = await show(two(), {}, 'admin', PROJECT);

      expect(sections().getAllByRole('link', { current: 'page' }).map((link) => link.getAttribute('aria-label'))).toEqual(['Overview']);
      expect(sectionLink('models').getAttribute('href')).toBe('#/settings/project/Sandbox/models');
      await openSection(user, 'models');
      expect(window.location.hash).toBe('#/settings/project/Sandbox/models');
      expect(screen.getByRole('region', { name: 'Models' })).toBeTruthy();
      expect(screen.queryByRole('switch', { name: WATCH })).toBeNull();
      // The level stays chosen in the picker.
      expect(current()).toEqual(['Project Sandbox']);

      window.history.back();
      expect(await screen.findByRole('switch', { name: WATCH })).toBeTruthy();
      expect(sections().getAllByRole('link', { current: 'page' }).map((link) => link.getAttribute('aria-label'))).toEqual(['Overview']);
    });

    it.each([
      ['#/settings/Gone', 'The project Gone was not found, so the whole factory is shown.'],
    ])('falls back to the whole factory for the address %s, and says what was not found', async (address, note) => {
      fakeApi({ 'GET /api/settings': settings(), 'GET /api/notifications': notifications, ...RETENTION_ROUTES });
      window.location.hash = address;
      render(<AtAddress />);

      expect((await screen.findByText(note)).getAttribute('role')).toBe('status');
      expect(screen.getByRole('heading', { name: 'Organization' })).toBeTruthy();
      expect(current()).toEqual(['Whole factory']);
    });

    it.each([
      ['#/settings/project/Sandbox/commands', 'There is no section commands for Sandbox, so its Overview is shown.', 'Project Sandbox'],
    ])('shows the Overview of the level for the address %s, whose section it does not have, and says so', async (address, note, name) => {
      await show(settings(), {}, 'admin', address);

      expect(screen.getByText(note).getAttribute('role')).toBe('status');
      expect(current()).toEqual([name]);
      expect(sections().getAllByRole('link', { current: 'page' }).map((link) => link.getAttribute('aria-label'))).toEqual(['Overview']);
    });

    it('says nothing was not found at an address that names a level', async () => {
      await showRepo();

      expect(screen.queryByText(/was not found/)).toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
    });
  });
});
