// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_ALLOWED_HOSTS, ROLE_REFUSALS, type ScopeOverridesPatch, type SettingsView, type UserRole } from '@sigil-factory/shared';
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { refuse, type Answer } from '../testing.js';
import { button, change, chosen, open, openRow, OVERRIDES, posts, row, rowOf, section, sentForProject, setHere, settings, withProject } from './Overrides.testing.js';

/**
 * The editor's group for the agent's sandbox: the hosts the agent's sandboxed commands may
 * reach, a list every level can set, and the switch for a machine with no sandbox, which only
 * the whole factory has. What every simple setting's row does is in `Overrides.registry.test.tsx`;
 * these are what a list's box and the factory's own switch add to it.
 */

const HOSTS = "Hosts the agent's commands may reach";
const BOX = `${HOSTS}: Host names, one per line`;
const UNSANDBOXED = 'Agents on a machine with no sandbox';
const sentForFactory = (overrides: ScopeOverridesPatch) => [{ method: 'POST', path: '/api/settings/overrides', body: { overrides } }];

const openFactory = (view: SettingsView = settings(), routes: Record<string, Answer> = {}, role: UserRole = 'admin') => open('factory', view, routes, role, 'safety');

describe('the agent sandbox settings', () => {
  describe('for the whole factory', () => {
    it('shows the hosts in force in a box, one per line, and the switch for a machine with no sandbox, off', async () => {
      const { user } = await openFactory();

      expect(await chosen(HOSTS)).toBe('Only the hosts listed');
      expect(screen.getByLabelText(BOX)).toHaveProperty('value', DEFAULT_ALLOWED_HOSTS.join('\n'));
      expect(button(`Save: ${HOSTS}, for the whole factory`)).toHaveProperty('disabled', true);
      expect(await chosen(UNSANDBOXED)).toBe('Refuse implement, fix, address and test');
      // Both are in the Safety section, under the heading of the agent's sandbox.
      expect(section('Safety').getByRole('heading', { name: 'Agent sandbox' })).toBeTruthy();
      // What the switch does is in its help, behind its "?".
      expect(screen.queryByText(/they run them unconfined, as the service's account/)).toBeNull();
      await user.click(button(`About: ${UNSANDBOXED}`));
      expect(screen.getByText(/they run them unconfined, as the service's account/)).toBeTruthy();
    });

    it('shows an empty list as no host, and sends no host as an empty list', async () => {
      const { api, user } = await openFactory(settings({ allowedHosts: ['pypi.org'] }), { [OVERRIDES]: settings({ allowedHosts: [] }) });

      await user.selectOptions(await row(HOSTS), 'No host: no network at all');

      await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ allowedHosts: [] })));
      await waitFor(async () => expect(await chosen(HOSTS)).toBe('No host: no network at all'));
      expect(screen.queryByLabelText(BOX)).toBeNull();
    });

    it('sends the hosts typed, one per line or separated by commas', async () => {
      const { api, user } = await openFactory(settings({ allowedHosts: ['pypi.org'] }), { [OVERRIDES]: settings({ allowedHosts: ['pypi.org', 'crates.io', '*.example.com'] }) });

      await openRow(HOSTS);
      await user.type(screen.getByLabelText(BOX), ', crates.io, *.example.com');
      await user.click(button(`Save: ${HOSTS}, for the whole factory`));

      await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ allowedHosts: ['pypi.org', 'crates.io', '*.example.com'] })));
    });

    it('says what is wrong with a host before sending anything', async () => {
      const { api, user } = await openFactory(settings({ allowedHosts: ['pypi.org'] }));

      await openRow(HOSTS);
      await user.type(screen.getByLabelText(BOX), ', https://crates.io');
      await user.click(button(`Save: ${HOSTS}, for the whole factory`));

      expect((await screen.findByRole('alert')).textContent).toBe('"https://crates.io" has a scheme: give the host name alone, such as registry.npmjs.org.');
      expect(posts(api)).toEqual([]);
    });

    it('shows the reason when the server refuses the hosts, and keeps what was typed', async () => {
      const { user } = await openFactory(settings({ allowedHosts: ['pypi.org'] }), { [OVERRIDES]: refuse(403, 'Give your password again to make this change.') });

      await openRow(HOSTS);
      await user.type(screen.getByLabelText(BOX), ', crates.io');
      await user.click(button(`Save: ${HOSTS}, for the whole factory`));

      expect((await screen.findByRole('alert')).textContent).toBe('Give your password again to make this change.');
      expect(screen.getByLabelText(BOX)).toHaveProperty('value', 'pypi.org, crates.io');
    });

    it('goes back to the hosts in force, sending nothing, when the box is left for what is stored', async () => {
      const { api, user } = await openFactory(settings({ allowedHosts: [] }));

      await user.selectOptions(await row(HOSTS), 'Only the hosts listed');
      await user.type(screen.getByLabelText(BOX), 'pypi.org');
      await user.selectOptions(await row(HOSTS), 'No host: no network at all');

      expect(screen.queryByLabelText(BOX)).toBeNull();
      expect(posts(api)).toEqual([]);
    });

    it('switches agents on a machine with no sandbox on, and shows a refusal', async () => {
      const { api, user } = await openFactory(settings(), { [OVERRIDES]: refuse(403, 'Give your password again to make this change.') });

      await user.selectOptions(await row(UNSANDBOXED), 'Run implement, fix, address and test unconfined');

      expect((await screen.findByRole('alert')).textContent).toBe('Give your password again to make this change.');
      expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ allowUnsandboxedAgents: true }));
      expect(await chosen(UNSANDBOXED)).toBe('Refuse implement, fix, address and test');
    });

    it.each(['viewer', 'operator'] as const)('shows a %s the hosts and the switch, with every change disabled and why', async (role) => {
      const { api, user } = await openFactory(settings(), {}, role);

      // Each row shows its value and where it comes from; Change, which leads only to a change, is held back with the reason.
      expect(rowOf(HOSTS).getByText(`${DEFAULT_ALLOWED_HOSTS.slice(0, 3).join(', ')} and ${DEFAULT_ALLOWED_HOSTS.length - 3} more`)).toBeTruthy();
      expect(rowOf(UNSANDBOXED).getByText('Refuse implement, fix, address and test')).toBeTruthy();
      for (const label of [HOSTS, UNSANDBOXED]) {
        expect(rowOf(label).getByText('Default')).toBeTruthy();
        expect([change(label).disabled, change(label).title], label).toEqual([true, ROLE_REFUSALS.admin]);
        await user.click(change(label));
      }
      expect(screen.queryByLabelText(BOX)).toBeNull();
      expect(screen.queryByRole('combobox')).toBeNull();
      expect(posts(api)).toEqual([]);
    });
  });

  describe('for a project', () => {
    it("starts as the factory's hosts, and has no switch for a machine with no sandbox", async () => {
      await open('project', settings({ allowedHosts: ['pypi.org', 'crates.io'] }));

      expect(await chosen(HOSTS)).toBe('Same as the factory: pypi.org, crates.io');
      expect(await setHere(HOSTS)).toBe(false);
      expect(screen.queryByLabelText(BOX)).toBeNull();
      expect(section('Safety').queryByText(UNSANDBOXED)).toBeNull();
      expect(screen.queryByRole('button', { name: `Change: ${UNSANDBOXED}, for Sandbox` })).toBeNull();
    });

    it('shows hosts of its own, marked as set here, and sends hosts of its own', async () => {
      const { api, user } = await open('project', withProject({ allowedHosts: ['pypi.org'] }), { [OVERRIDES]: withProject({ allowedHosts: ['pypi.org', 'nexus.example.com'] }) });

      expect(await chosen(HOSTS)).toBe('Only the hosts listed');
      expect(await setHere(HOSTS)).toBe(true);
      await user.type(screen.getByLabelText(BOX), ', nexus.example.com');
      await user.click(button(`Save: ${HOSTS}, for Sandbox`));

      await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sentForProject({ allowedHosts: ['pypi.org', 'nexus.example.com'] })));
    });
  });
});
