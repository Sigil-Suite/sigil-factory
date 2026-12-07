// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS } from '@sigil-factory/shared';
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Section } from '../settings-levels.js';
import { ALLOW, button, FACTORY, level, openSection, posts, project, PROJECT, region, REPO, repo, settings, show, showRepo, WATCH } from './Settings.testing.js';

describe('Settings', () => {
  describe('by role', () => {
    type Control = [section: Section, role: 'button' | 'switch', name: string];
    /**
     * Every control of the whole factory that sends a change or leads to one, section by section, except the one an
     * operator may use. The factory's own settings are rows, one of each kind; the rows' own tests cover every row.
     */
    const CHANGES: Control[] = [
      ['access', 'button', 'Change: Whose tags start a job, for the whole factory'],
      ['guidance', 'button', 'Save guidance for every repository'],
      ['models', 'button', 'Change: Review, for the whole factory'],
      ['plans', 'button', 'Change: Plan approval override, for the whole factory'],
      ['plans', 'button', 'Change: Automatic address on a Waiting for author vote, for the whole factory'],
      ['spending', 'button', 'Change: Most one job may cost, for the whole factory'],
      ['notifications', 'button', 'Change: A credential expires within two weeks, or has expired, for the whole factory'],
    ];
    /** The same for a project and for a repo, each setting one thing for itself, which its Overview can reset. */
    const PROJECT_CHANGES: Control[] = [
      ['overview', 'switch', WATCH],
      ['overview', 'button', 'Reset: Plan approval override, for Sandbox'],
      ['guidance', 'button', 'Save guidance for the project Sandbox'],
      ['plans', 'button', 'Change: Plan approval override, for Sandbox'],
    ];
    const REPO_CHANGES: Control[] = [
      ['overview', 'switch', ALLOW],
      ['overview', 'button', 'Reset: Draft or ready pull request, for sandbox-api'],
      ['guidance', 'button', 'Save guidance for sandbox-api'],
      ['commands', 'button', 'Edit: Verification commands for sandbox-api'],
      ['plans', 'button', 'Change: Plan approval override, for sandbox-api'],
    ];
    const own = () => settings({ guidance: { all: 'A story needs acceptance criteria.' }, projects: [project({ overrides: { planApproval: true }, repos: [repo({ overrides: { prOpenAs: 'ready' } })] })] });
    const control = (role: Control[1], name: string) => screen.getByRole(role, { name }) as HTMLButtonElement | HTMLInputElement;

    it.each(['viewer', 'operator'] as const)('shows a %s every setting of the whole factory, with every change disabled and the reason on it', async (role) => {
      const { api, user } = await show(settings(), {}, role);

      expect(screen.getByRole('note').textContent).toContain('so you can see what is set here but not change it');
      for (const [section, kind, name] of CHANGES) {
        await openSection(user, section);
        if (section === 'guidance') {
          // Guidance is typed, so that only the role holds its Save back.
          await user.type(screen.getByLabelText('Every stage'), 'A story needs acceptance criteria.');
        }
        expect([control(kind, name).disabled, control(kind, name).title], name).toEqual([true, ROLE_REFUSALS.admin]);
        await user.click(control(kind, name));
        // A row's Change opens nothing for them: its value is on its line.
        expect(screen.queryByRole('group', { name: /^Change: / }), name).toBeNull();
      }
      await openSection(user, 'spending');
      expect(region('Spending').getByRole('group', { name: 'Most one job may cost' }).textContent).toContain('$5.00');
      expect(posts(api)).toEqual([]);
    });

    it.each(['viewer', 'operator'] as const)('does not open a row for a %s at an address that opens it', async (role) => {
      await show(settings(), {}, role, '#/settings/factory/spending/maxCostPerJobUsd');

      expect(button('Change: Most one job may cost, for the whole factory').getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByRole('group', { name: 'Change: Most one job may cost, for the whole factory' })).toBeNull();
    });

    it('opens a row for an administrator at an address that opens it', async () => {
      await show(settings(), {}, 'admin', '#/settings/factory/spending/maxCostPerJobUsd');

      expect(button('Change: Most one job may cost, for the whole factory').getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByRole('group', { name: 'Change: Most one job may cost, for the whole factory' })).toBeTruthy();
    });

    it.each([
      ['viewer', 'a project', PROJECT, PROJECT_CHANGES],
      ['operator', 'a project', PROJECT, PROJECT_CHANGES],
      ['viewer', 'a repo', REPO, REPO_CHANGES],
      ['operator', 'a repo', REPO, REPO_CHANGES],
    ] as const)('shows a %s every setting of %s, with every change disabled and the reason on it', async (role, _name, address, changes) => {
      const { api, user } = await show(own(), {}, role, address);

      expect(screen.getByRole('note').textContent).toContain('so you can see what is set here but not change it');
      for (const [section, kind, name] of changes) {
        await openSection(user, section);
        if (section === 'guidance') {
          // What the levels above say is for everyone to read, and so are the links between levels.
          expect(region('Guidance from the levels above').getByText('A story needs acceptance criteria.')).toBeTruthy();
          await user.type(screen.getByLabelText('Every stage'), 'Use npm, not yarn.');
        }
        expect([control(kind, name).disabled, control(kind, name).title], name).toEqual([true, ROLE_REFUSALS.admin]);
        await user.click(control(kind, name));
      }
      expect(level('Whole factory').getAttribute('href')).toBe(FACTORY);
      expect(screen.queryByRole('group', { name: /^Change: / })).toBeNull();
      expect(posts(api)).toEqual([]);
    });

    it.each(['viewer', 'operator'] as const)('shows a %s the commands, but not the editor that would change them, and says why', async (role) => {
      const { api, user } = await showRepo(settings(), {}, role, 'commands');

      // The commands are in the section as text; Edit, which leads only to a change, is held back.
      expect(screen.getByText('npm test')).toBeTruthy();
      expect([control('button', 'Edit: Verification commands for sandbox-api').disabled, control('button', 'Edit: Verification commands for sandbox-api').title]).toEqual([true, ROLE_REFUSALS.admin]);
      await user.click(button('Edit: Verification commands for sandbox-api'));
      expect(screen.queryByLabelText('Verification commands for sandbox-api, one per line')).toBeNull();
      expect(posts(api)).toEqual([]);
    });

    it('does not let a viewer read projects and repos again from Azure DevOps, and says why', async () => {
      await show(settings(), {}, 'viewer');

      expect([control('button', 'Refresh from Azure DevOps').disabled, control('button', 'Refresh from Azure DevOps').title]).toEqual([true, ROLE_REFUSALS.operator]);
    });

    it('lets an operator read projects and repos again from Azure DevOps', async () => {
      const { api, user } = await show(settings(), { 'POST /api/settings/refresh': settings({ lastRefreshAt: Date.now() }) }, 'operator');

      expect(control('button', 'Refresh from Azure DevOps').title).toBe('');
      await user.click(button('Refresh from Azure DevOps'));

      await waitFor(() => expect(api.sent('POST /api/settings/refresh')).toHaveLength(1));
    });

    it.each([
      ['the whole factory', FACTORY, CHANGES],
      ['a project', PROJECT, PROJECT_CHANGES],
      ['a repo', REPO, REPO_CHANGES],
    ] as const)('holds nothing of %s back from an administrator, and shows no reason on anything', async (_name, address, changes) => {
      const { user } = await show(own(), {}, 'admin', address);

      expect(screen.queryByRole('note')).toBeNull();
      for (const [section, kind, name] of changes) {
        await openSection(user, section);
        expect([control(kind, name).disabled, control(kind, name).title], name).toEqual([false, '']);
      }
    });
  });
});
