// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS } from '@sigil-factory/shared';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { aboutText, refuse } from '../testing.js';
import { button, post, posts, project, region, repo, sections, settings, showRepo } from './Settings.testing.js';

const LINES = ['CARGO_HOME=/opt/rust/cargo', 'RUSTUP_HOME=/opt/rust/rustup'];
/** The fixture with the repo's environment set as given. */
const withEnvironment = (jobEnvironment: string[]) => settings({ projects: [project({ repos: [repo({ jobEnvironment })] })] });
const environment = () => within(region('Commands').getByRole('group', { name: 'Environment' }));

describe('Settings', () => {
  describe("the environment of a repo's jobs", () => {
    it('shows that a repo sets none, and explains what it is behind its info button', async () => {
      await showRepo(settings(), {}, 'admin', 'commands');

      expect(environment().getByText('None')).toBeTruthy();
      const about = await aboutText('Environment');
      expect(about).toContain('the setup, verification and holdout commands');
      expect(about).toContain('PATH may only be added to, as PATH=$PATH:<folders> (on Windows PATH=$PATH;<folders>).');
    });

    it('sets the variables, one per line, and counts them as one more thing the repo sets', async () => {
      const { api, user } = await showRepo(settings(), { 'POST /api/settings/repos': withEnvironment(LINES) }, 'admin', 'commands');

      await user.click(button('Edit: Environment for sandbox-api'));
      expect(environment().getByText('One variable per line, as NAME=value. Every job in this repo is given them. Shown here and in the audit log, so never a credential.')).toBeTruthy();
      await user.type(screen.getByLabelText('Environment for sandbox-api, one per line'), `${LINES[0]}\n\n${LINES[1]}`);
      await user.click(button('Save: Environment for sandbox-api'));

      expect(await environment().findByText(LINES.join(' '))).toBeTruthy();
      expect(api.sent('POST /api/settings/repos')).toEqual(post('/api/settings/repos', { project: 'Sandbox', repo: 'sandbox-api', jobEnvironment: LINES }));
      expect(sections().getByRole('link', { name: 'Commands', description: '2 set' })).toBeTruthy();
    });

    it('clears them when the box is emptied, starting from the ones stored', async () => {
      const { api, user } = await showRepo(withEnvironment(LINES), { 'POST /api/settings/repos': withEnvironment([]) }, 'admin', 'commands');

      await user.click(button('Edit: Environment for sandbox-api'));
      const box = screen.getByLabelText('Environment for sandbox-api, one per line');
      expect(box).toHaveProperty('value', LINES.join('\n'));
      await user.clear(box);
      await user.click(button('Save: Environment for sandbox-api'));

      await screen.findByRole('button', { name: 'Edit: Environment for sandbox-api' });
      expect(api.sent('POST /api/settings/repos')).toEqual(post('/api/settings/repos', { project: 'Sandbox', repo: 'sandbox-api', jobEnvironment: [] }));
      expect(environment().getByText('None')).toBeTruthy();
    });

    it('shows the reason when the server refuses a variable, and keeps the box open with what was typed', async () => {
      const said = "PATH cannot be set for a job: the factory passes the service's own; put a toolchain's programs in /usr/local/bin, or set PATH in factory.env.";
      const { user } = await showRepo(settings(), { 'POST /api/settings/repos': refuse(400, said) }, 'admin', 'commands');

      await user.click(button('Edit: Environment for sandbox-api'));
      await user.type(screen.getByLabelText('Environment for sandbox-api, one per line'), 'PATH=/opt/rust/bin');
      await user.click(button('Save: Environment for sandbox-api'));

      expect((await screen.findByRole('alert')).textContent).toBe(said);
      expect(screen.getByLabelText('Environment for sandbox-api, one per line')).toHaveProperty('value', 'PATH=/opt/rust/bin');
    });

    it('sends nothing when editing is cancelled', async () => {
      const { api, user } = await showRepo(withEnvironment(LINES), {}, 'admin', 'commands');

      await user.click(button('Edit: Environment for sandbox-api'));
      await user.type(screen.getByLabelText('Environment for sandbox-api, one per line'), '\nA=1');
      await user.click(button('Cancel: Environment for sandbox-api'));

      expect(environment().getByText(LINES.join(' '))).toBeTruthy();
      expect(posts(api)).toEqual([]);
    });

    it.each(['operator', 'viewer'] as const)('shows an %s the variables, and holds back the edit button with the reason', async (role) => {
      await showRepo(withEnvironment(LINES), {}, role, 'commands');

      expect(environment().getByText(LINES.join(' '))).toBeTruthy();
      expect(button('Edit: Environment for sandbox-api')).toHaveProperty('disabled', true);
      expect(button('Edit: Environment for sandbox-api').getAttribute('title')).toBe(ROLE_REFUSALS.admin);
    });
  });
});
