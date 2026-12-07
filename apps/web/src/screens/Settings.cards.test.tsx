// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Section } from '../settings-levels.js';
import { openRow } from './Overrides.testing.js';
import { at, button, openSection, project, PROJECT_LEVEL, region, repo, rows, sections, settings, show, showRepo, tableOf } from './Settings.testing.js';

describe('Settings', () => {
  describe('cards', () => {
    const names = () => screen.getAllByRole('region').map((card) => card.getAttribute('aria-label'));
    const docs = () => settings({ projects: [project(), project({ name: 'Docs', repos: [repo({ name: 'docs-site' })] })] });

    it('names each card of the whole factory, section by section, so that what is in one can be told from what is in another', async () => {
      const { user } = await show(docs());

      // The Overview: the organization, and every project at a glance.
      expect(names()).toEqual(['Organization', 'Projects']);
      expect(rows(tableOf('Projects')).map((cells) => cells[0])).toEqual(['Sandbox', 'Docs']);
      // Each other section is one card named by its heading; the whole factory's own sections are listed below the others.
      const shown: [Section, string[]][] = [
        ['access', ['Access']],
        ['guidance', ['Guidance for every repository']],
        ['models', ['Models']],
        ['plans', ['Plans and pull requests']],
        ['safety', ['Safety']],
        ['capacity', ['Capacity']],
        ['spending', ['Spending']],
        ['notifications', ['Notifications']],
        ['organization', ['Organization']],
        ['time-zone', ['Time zone']],
        ['retention', ['Retention']],
        ['branding', ['Branding', 'Preview']],
      ];
      expect(sections().getAllByRole('link').map((link) => link.getAttribute('aria-label'))).toEqual(['Overview', 'Access', 'Guidance', 'Models', 'Plans and pull requests', 'Safety', 'Capacity', 'Spending', 'Notifications', 'Organization', 'Time zone', 'Retention', 'Branding']);
      for (const [section, cards] of shown) {
        await openSection(user, section);
        expect(names(), section).toEqual(cards);
      }

      // Who may start jobs is the Access section's one row, with the factory's list in its editor.
      await openSection(user, 'access');
      await openRow('Whose tags start a job');
      expect(region('Access').getByLabelText('Azure DevOps sign-in addresses, one per line')).toHaveProperty('value', 'ana@example.com\nbo@example.com');
    });

    it('names each card of a project, section by section, and lists only its own repos', async () => {
      const { user } = await show(docs(), {}, 'admin', at({ kind: 'project', project: 'Docs' }, 'overview'));

      expect(names()).toEqual(['Project Docs', 'What Docs sets for itself', 'In force here', 'Warnings for Docs']);
      expect(sections().getAllByRole('link').map((link) => link.getAttribute('aria-label'))).toEqual(['Overview', 'Access', 'Guidance', 'Repos', 'Models', 'Plans and pull requests', 'Safety', 'Spending', 'Notifications']);
      await openSection(user, 'guidance');
      expect(names()).toEqual(['Guidance for this project', 'Guidance from the levels above']);
      await openSection(user, 'repos');
      expect(names()).toEqual(['Repos']);
      expect(rows(tableOf('Repos')).map((cells) => cells[0])).toEqual(['docs-site']);
      expect(region('Repos').getByRole('link', { name: 'docs-site' }).getAttribute('href')).toBe('#/settings/repo/Docs/docs-site');
    });

    it('names each card of a repo, section by section', async () => {
      const { user } = await showRepo();

      expect(names()).toEqual(['Repo sandbox-api in Sandbox', 'What sandbox-api sets for itself', 'In force here', 'Warnings for sandbox-api']);
      expect(sections().getAllByRole('link').map((link) => link.getAttribute('aria-label'))).toEqual(['Overview', 'Access', 'Guidance', 'Commands', 'Models', 'Plans and pull requests', 'Safety', 'Spending', 'Notifications']);
      // Its one list of commands is something it sets for itself.
      expect(sections().getByRole('link', { name: 'Commands', description: '1 set' })).toBeTruthy();
      await openSection(user, 'guidance');
      expect(names()).toEqual(['Guidance for this repo', 'Guidance from the levels above']);
      await openSection(user, 'commands');
      expect(names()).toEqual(['Commands']);
    });

    it('reads the settings once for every section, and a change one section makes is what the others show', async () => {
      // As they stand after someone else named the factory.
      const named = settings({ branding: { name: 'Acme Forge', accent: null, logo: null, darkLogo: null, signature: null } });
      const { api, user } = await show(settings(), { 'POST /api/settings/refresh': named });
      expect(api.sent('GET /api/settings')).toHaveLength(1);

      // The Organization card's refresh answers with the settings as they now stand, and the Branding section shows them too.
      await user.click(button('Refresh from Azure DevOps'));
      await waitFor(() => expect(api.sent('POST /api/settings/refresh')).toHaveLength(1));
      await waitFor(() => expect(button('Refresh from Azure DevOps')).toHaveProperty('disabled', false));
      await openSection(user, 'branding');

      expect(region('Branding').getByLabelText('Factory name')).toHaveProperty('value', 'Acme Forge');
      expect(api.sent('GET /api/settings')).toHaveLength(1);
    });

    it('opens the Overview of a level at the address it had before it had sections', async () => {
      await show(settings(), {}, 'admin', '#/settings/Sandbox');

      expect(names()).toEqual(['Project Sandbox', 'What Sandbox sets for itself', 'In force here', 'Warnings for Sandbox']);
      expect(sections().getByRole('link', { name: 'Overview', current: 'page' }).getAttribute('href')).toBe(at(PROJECT_LEVEL, 'overview'));
    });
  });
});
