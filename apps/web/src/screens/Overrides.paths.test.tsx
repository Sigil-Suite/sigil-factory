// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_WATCHED_PATHS, ROLE_REFUSALS, type ScopeOverridesPatch, type SettingsView, type UserRole } from '@sigil-factory/shared';
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { refuse, type Answer } from '../testing.js';
import { button, change, chosen, goTo, open, openRow, OVERRIDES, posts, row, rowOf, section, sentForRepo, setHere, settings, withRepo } from './Overrides.testing.js';

/**
 * The editor's group for what a change may touch: the protected paths and the watched paths,
 * lists every level can set, and the switch that requires verification commands; and the
 * switch for `factory:auto`, among the plans and pull requests. What every simple setting's
 * row does is in `Overrides.registry.test.tsx`; these are what their boxes and their words add.
 */

const PROTECTED = 'Paths the agent may not change';
const WATCHED = 'Paths a change is flagged for';
const BOX = 'Path patterns from the root of the repo, one per line';
const VERIFICATION = 'A repo with no verification commands';
const AUTO = 'Work items tagged factory:auto';
const sentForFactory = (overrides: ScopeOverridesPatch) => [{ method: 'POST', path: '/api/settings/overrides', body: { overrides } }];

const openFactory = (view: SettingsView = settings(), routes: Record<string, Answer> = {}, role: UserRole = 'admin') => open('factory', view, routes, role, 'safety');

describe('what a change may touch', () => {
  describe('for the whole factory', () => {
    it('shows no protected path, the default watched paths in their box, verification not required and factory:auto allowed, under their headings', async () => {
      const { user } = await openFactory();

      expect(section('Safety').getByRole('heading', { name: 'What a change may touch' })).toBeTruthy();
      expect(await chosen(PROTECTED)).toBe('No protected paths');
      expect(screen.queryByLabelText(`${PROTECTED}: ${BOX}`)).toBeNull();
      expect(await chosen(WATCHED)).toBe('Only the paths listed');
      expect(screen.getByLabelText(`${WATCHED}: ${BOX}`)).toHaveProperty('value', DEFAULT_WATCHED_PATHS.map((entry) => entry.pattern).join('\n'));
      expect(await chosen(VERIFICATION)).toBe('Change its code, and say nothing was verified');
      expect(await chosen(AUTO)).toBe('Chain stages on factory:auto');
      // factory:auto is among the plans and pull requests.
      expect(section('Plans and pull requests').getByRole('button', { name: `Change: ${AUTO}, for the whole factory` })).toBeTruthy();
      // What the watched paths are is in their help, behind their "?".
      await openRow(WATCHED);
      expect(screen.queryByText(/files, which are flagged only when their/)).toBeNull();
      await user.click(button(`About: ${WATCHED}`));
      expect(screen.getByText(/files, which are flagged only when their/)).toBeTruthy();
    });

    it('sends the protected paths typed, one per line or separated by commas, tidied by the server', async () => {
      const { api, user } = await openFactory(settings(), { [OVERRIDES]: settings({ protectedPaths: ['docs/legal', '**/*.pem'] }) });

      await user.selectOptions(await row(PROTECTED), 'Only the paths listed');
      await user.type(screen.getByLabelText(`${PROTECTED}: ${BOX}`), 'docs/legal, **/*.pem');
      await user.click(button(`Save: ${PROTECTED}, for the whole factory`));

      await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ protectedPaths: ['docs/legal', '**/*.pem'] })));
      await waitFor(() => expect(screen.getByLabelText(`${PROTECTED}: ${BOX}`)).toHaveProperty('value', 'docs/legal\n**/*.pem'));
    });

    it('says what is wrong with a pattern before sending anything', async () => {
      const { api, user } = await openFactory();

      await user.selectOptions(await row(PROTECTED), 'Only the paths listed');
      await user.type(screen.getByLabelText(`${PROTECTED}: ${BOX}`), '/etc/passwd');
      await user.click(button(`Save: ${PROTECTED}, for the whole factory`));

      expect((await screen.findByRole('alert')).textContent).toBe('"/etc/passwd" is an absolute path: give a path from the root of the repo, such as `docs/legal/**` or `**/*.pem`.');
      expect(posts(api)).toEqual([]);
    });

    it('sends no watched path as an empty list', async () => {
      const { api, user } = await openFactory(settings(), { [OVERRIDES]: settings({ watchedPaths: [] }) });

      await user.selectOptions(await row(WATCHED), 'Flag no path');

      await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ watchedPaths: [] })));
      await waitFor(async () => expect(await chosen(WATCHED)).toBe('Flag no path'));
    });

    it('shows the reason when the server refuses the watched paths, and keeps what was typed', async () => {
      const { user } = await openFactory(settings({ watchedPaths: ['**/*.test.*'] }), { [OVERRIDES]: refuse(403, 'Give your password again to make this change.') });

      await openRow(WATCHED);
      await user.type(screen.getByLabelText(`${WATCHED}: ${BOX}`), ', infra/**');
      await user.click(button(`Save: ${WATCHED}, for the whole factory`));

      expect((await screen.findByRole('alert')).textContent).toBe('Give your password again to make this change.');
      expect(screen.getByLabelText(`${WATCHED}: ${BOX}`)).toHaveProperty('value', '**/*.test.*, infra/**');
    });

    it('requires verification commands, and switches factory:auto off, showing a refusal', async () => {
      const { api, user } = await openFactory(settings(), { [OVERRIDES]: settings({ requireVerification: true }) });

      await user.selectOptions(await row(VERIFICATION), 'Refuse to change its code');
      await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ requireVerification: true })));
      await waitFor(async () => expect(await chosen(VERIFICATION)).toBe('Refuse to change its code'));

      api.answer(OVERRIDES, refuse(403, 'Give your password again to make this change.'));
      await user.selectOptions(await row(AUTO), 'Refuse a trigger on an item tagged factory:auto');

      expect((await screen.findByRole('alert')).textContent).toBe('Give your password again to make this change.');
      expect(api.sent(OVERRIDES).at(-1)).toEqual(sentForFactory({ allowFactoryAuto: false })[0]);
      expect(await chosen(AUTO)).toBe('Chain stages on factory:auto');
    });

    it.each(['viewer', 'operator'] as const)('shows a %s the paths and the switches, with every change disabled and why', async (role) => {
      const { api, user } = await openFactory(settings(), {}, role);

      // Each row shows its value and where it comes from; Change, which leads only to a change, is held back with the reason.
      expect(rowOf(PROTECTED).getByText('No protected paths')).toBeTruthy();
      expect(rowOf(VERIFICATION).getByText('Change its code, and say nothing was verified')).toBeTruthy();
      for (const label of [PROTECTED, WATCHED, VERIFICATION]) {
        expect(rowOf(label).getByText('Default')).toBeTruthy();
        expect([change(label).disabled, change(label).title], label).toEqual([true, ROLE_REFUSALS.admin]);
        await user.click(change(label));
      }
      expect(screen.queryByLabelText(`${WATCHED}: ${BOX}`)).toBeNull();
      // factory:auto is among the plans and pull requests, and held back the same way.
      await goTo('plans');
      expect([change(AUTO).disabled, change(AUTO).title]).toEqual([true, ROLE_REFUSALS.admin]);
      expect(screen.queryByRole('combobox')).toBeNull();
      expect(posts(api)).toEqual([]);
    });
  });

  describe('for a repo', () => {
    it("starts as what the factory has, and shows paths of its own marked as set here", async () => {
      await open('repo', settings({ protectedPaths: ['docs/legal'] }));

      expect(await chosen(PROTECTED)).toBe('Same as Sandbox: docs/legal');
      expect(await setHere(PROTECTED)).toBe(false);
      expect(await chosen(VERIFICATION)).toBe('Same as Sandbox: changing its code and saying nothing was verified');
      expect(await chosen(AUTO)).toBe('Same as Sandbox: chaining stages on factory:auto');
    });

    it('sends protected paths of its own', async () => {
      const { api, user } = await open('repo', withRepo({ protectedPaths: ['secrets'] }), { [OVERRIDES]: withRepo({ protectedPaths: ['secrets', 'infra/prod/**'] }) });

      expect(await setHere(PROTECTED)).toBe(true);
      await openRow(PROTECTED);
      await user.type(screen.getByLabelText(`${PROTECTED}: ${BOX}`), '\ninfra/prod/**');
      await user.click(button(`Save: ${PROTECTED}, for sandbox-api`));

      await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sentForRepo({ protectedPaths: ['secrets', 'infra/prod/**'] })));
    });
  });
});
