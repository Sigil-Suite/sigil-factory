// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS } from '@sigil-factory/shared';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { aboutText, refuse } from '../testing.js';
import { button, post, posts, project, region, repo, sections, settings, showRepo } from './Settings.testing.js';

const COMMAND = 'pytest "$SIGIL_HOLDOUT_DIR" --junitxml "$SIGIL_HOLDOUT_REPORT"';
const FOLDER = '/srv/holdout/sandbox-api';
/** The fixture with the repo's holdout set as given. */
const withHoldout = (holdoutCommands: string[], holdoutFolder: string | null) => settings({ projects: [project({ repos: [repo({ holdoutCommands, holdoutFolder })] })] });
const holdout = () => within(region('Commands').getByRole('group', { name: 'Holdout suite' }));

describe('Settings', () => {
  describe("a repo's holdout suite", () => {
    it('shows that a repo has none, and explains what one is behind its info button', async () => {
      await showRepo(settings(), {}, 'admin', 'commands');

      expect(holdout().getAllByText('None')).toHaveLength(2);
      expect(holdout().queryByRole('note')).toBeNull();
      const about = await aboutText('Holdout suite');
      expect(about).toContain('no agent can read, in any stage');
      expect(about).toContain('They run with no network, with the checkout read-only');
    });

    it('sets the holdout commands', async () => {
      const { api, user } = await showRepo(settings(), { 'POST /api/settings/repos': withHoldout([COMMAND], null) }, 'admin', 'commands');

      await user.click(button('Edit: Holdout commands for sandbox-api'));
      expect(holdout().getByText('One command per line. They run after verification passes, before a change is pushed. None switches the holdout off.')).toBeTruthy();
      await user.type(screen.getByLabelText('Holdout commands for sandbox-api, one per line'), COMMAND.replace(/\{/g, '{{').replace(/\[/g, '[['));
      await user.click(button('Save: Holdout commands for sandbox-api'));

      expect(await holdout().findByText(COMMAND)).toBeTruthy();
      expect(api.sent('POST /api/settings/repos')).toEqual(post('/api/settings/repos', { project: 'Sandbox', repo: 'sandbox-api', holdoutCommands: [COMMAND] }));
      expect(holdout().getByRole('note').textContent).toBe('Holdout commands are set but no holdout folder: implement, fix, address and test are refused in this repo until one is set.');
      expect(sections().getByRole('link', { name: 'Commands', description: '2 set' })).toBeTruthy();
    });

    it('sets the holdout folder without the spaces around it, and no more says it is missing', async () => {
      const { api, user } = await showRepo(withHoldout([COMMAND], null), { 'POST /api/settings/repos': withHoldout([COMMAND], FOLDER) }, 'admin', 'commands');

      await user.click(button('Edit: Holdout folder for sandbox-api'));
      expect(holdout().getByText("An absolute path on the factory's machine, outside its data and work folders. Leave it empty for none.")).toBeTruthy();
      await user.type(screen.getByRole('textbox', { name: 'Holdout folder for sandbox-api' }), `  ${FOLDER} `);
      await user.click(button('Save: Holdout folder for sandbox-api'));

      expect(await holdout().findByText(FOLDER)).toBeTruthy();
      expect(api.sent('POST /api/settings/repos')).toEqual(post('/api/settings/repos', { project: 'Sandbox', repo: 'sandbox-api', holdoutFolder: FOLDER }));
      expect(holdout().queryByRole('note')).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'Holdout folder for sandbox-api' })).toBeNull();
    });

    it('clears the folder when the box is emptied, starting from the one stored', async () => {
      const { api, user } = await showRepo(withHoldout([], FOLDER), { 'POST /api/settings/repos': withHoldout([], null) }, 'admin', 'commands');

      await user.click(button('Edit: Holdout folder for sandbox-api'));
      const box = screen.getByRole('textbox', { name: 'Holdout folder for sandbox-api' });
      expect(box).toHaveProperty('value', FOLDER);
      await user.clear(box);
      await user.click(button('Save: Holdout folder for sandbox-api'));

      await screen.findByRole('button', { name: 'Edit: Holdout folder for sandbox-api' });
      expect(api.sent('POST /api/settings/repos')).toEqual(post('/api/settings/repos', { project: 'Sandbox', repo: 'sandbox-api', holdoutFolder: null }));
      expect(holdout().getAllByText('None')).toHaveLength(2);
    });

    it('shows the reason when the server refuses a folder, and keeps the box open with what was typed', async () => {
      const said = "The holdout folder /var/lib/sigil-factory-work/x is inside the factory's work folder (/var/lib/sigil-factory-work).";
      const { user } = await showRepo(settings(), { 'POST /api/settings/repos': refuse(400, said) }, 'admin', 'commands');

      await user.click(button('Edit: Holdout folder for sandbox-api'));
      await user.type(screen.getByRole('textbox', { name: 'Holdout folder for sandbox-api' }), '/var/lib/sigil-factory-work/x');
      await user.click(button('Save: Holdout folder for sandbox-api'));

      expect((await screen.findByRole('alert')).textContent).toBe(said);
      expect(screen.getByRole('textbox', { name: 'Holdout folder for sandbox-api' })).toHaveProperty('value', '/var/lib/sigil-factory-work/x');
    });

    it('sends nothing when editing the folder is cancelled, and forgets what was typed', async () => {
      const { api, user } = await showRepo(withHoldout([COMMAND], FOLDER), {}, 'admin', 'commands');

      await user.click(button('Edit: Holdout folder for sandbox-api'));
      await user.type(screen.getByRole('textbox', { name: 'Holdout folder for sandbox-api' }), '/elsewhere');
      await user.click(button('Cancel: Holdout folder for sandbox-api'));

      expect(holdout().getByText(FOLDER)).toBeTruthy();
      await user.click(button('Edit: Holdout folder for sandbox-api'));
      expect(screen.getByRole('textbox', { name: 'Holdout folder for sandbox-api' })).toHaveProperty('value', FOLDER);
      expect(posts(api)).toEqual([]);
    });

    it.each(['operator', 'viewer'] as const)('shows an %s the holdout, and holds back its edit buttons with the reason', async (role) => {
      await showRepo(withHoldout([COMMAND], FOLDER), {}, role, 'commands');

      expect(holdout().getByText(COMMAND)).toBeTruthy();
      expect(holdout().getByText(FOLDER)).toBeTruthy();
      for (const name of ['Edit: Holdout commands for sandbox-api', 'Edit: Holdout folder for sandbox-api']) {
        expect(button(name)).toHaveProperty('disabled', true);
        expect(button(name).getAttribute('title')).toBe(ROLE_REFUSALS.admin);
      }
    });
  });
});
