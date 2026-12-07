// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_DEPENDENCY_FILES, ROLE_REFUSALS, type ScopeOverridesPatch, type SettingsView, type UserRole } from '@sigil-factory/shared';
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { refuse, type Answer } from '../testing.js';
import { button, change, chosen, open, openRow, options, OVERRIDES, posts, row, rowOf, section, sentForRepo, setHere, settings, withRepo } from './Overrides.testing.js';

/**
 * The dependency files and the switch that refuses new dependencies, in the editor's group for
 * what a change may touch. What every simple setting's row does is in
 * `Overrides.registry.test.tsx`; these are what their box and their words add.
 */

const FILES = 'Dependency files';
const BOX = 'Path patterns from the root of the repo, one per line';
const REFUSE = 'A change that adds or upgrades a dependency';
const REFUSING = 'Refuse it, unless the work item is tagged factory:allow-dependencies';
const PUSHING = 'Push it, listed on the pull request';
const sentForFactory = (overrides: ScopeOverridesPatch) => [{ method: 'POST', path: '/api/settings/overrides', body: { overrides } }];

const openFactory = (view: SettingsView = settings(), routes: Record<string, Answer> = {}, role: UserRole = 'admin') => open('factory', view, routes, role, 'safety');

describe('the dependencies a change touches', () => {
  describe('for the whole factory', () => {
    it('shows the default dependency files in their box and new dependencies pushed, under what a change may touch', async () => {
      const { user } = await openFactory();

      expect(section('Safety').getByRole('heading', { name: 'What a change may touch' })).toBeTruthy();
      expect(await chosen(FILES)).toBe('Those and the files listed');
      expect(await options(FILES)).toEqual(['Only package.json and package-lock.json', 'Those and the files listed']);
      expect(screen.getByLabelText(`${FILES}: ${BOX}`)).toHaveProperty('value', DEFAULT_DEPENDENCY_FILES.join('\n'));
      expect(await chosen(REFUSE)).toBe(PUSHING);
      // What the switch does is in its help, behind its "?".
      expect(screen.queryByText(/A work item tagged/)).toBeNull();
      await user.click(button(`About: ${REFUSE}`));
      expect(screen.getByText(/A work item tagged/)).toBeTruthy();
    });

    it('sends the dependency files typed, tidied by the server', async () => {
      const { api, user } = await openFactory(settings({ dependencyFiles: [] }), { [OVERRIDES]: settings({ dependencyFiles: ['**/go.mod', 'Gemfile'] }) });

      await user.selectOptions(await row(FILES), 'Those and the files listed');
      await user.type(screen.getByLabelText(`${FILES}: ${BOX}`), '**/go.mod, ./Gemfile');
      await user.click(button(`Save: ${FILES}, for the whole factory`));

      await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ dependencyFiles: ['**/go.mod', './Gemfile'] })));
      await waitFor(() => expect(screen.getByLabelText(`${FILES}: ${BOX}`)).toHaveProperty('value', '**/go.mod\nGemfile'));
    });

    it('says what is wrong with a pattern before sending anything', async () => {
      const { api, user } = await openFactory();

      await openRow(FILES);
      await user.type(screen.getByLabelText(`${FILES}: ${BOX}`), '\nC:/deps.txt');
      await user.click(button(`Save: ${FILES}, for the whole factory`));

      expect((await screen.findByRole('alert')).textContent).toBe('"C:/deps.txt" is an absolute path: give a path from the root of the repo, such as `docs/legal/**` or `**/*.pem`.');
      expect(posts(api)).toEqual([]);
    });

    it('sends reading only package.json and package-lock.json as an empty list', async () => {
      const { api, user } = await openFactory(settings(), { [OVERRIDES]: settings({ dependencyFiles: [] }) });

      await user.selectOptions(await row(FILES), 'Only package.json and package-lock.json');

      await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ dependencyFiles: [] })));
      await waitFor(async () => expect(await chosen(FILES)).toBe('Only package.json and package-lock.json'));
    });

    it('refuses new dependencies, and shows the server refusing to switch it back off without the password', async () => {
      const { api, user } = await openFactory(settings(), { [OVERRIDES]: settings({ refuseNewDependencies: true }) });

      await user.selectOptions(await row(REFUSE), REFUSING);
      await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ refuseNewDependencies: true })));
      await waitFor(async () => expect(await chosen(REFUSE)).toBe(REFUSING));

      api.answer(OVERRIDES, refuse(403, 'Give your password again to make this change.'));
      await user.selectOptions(await row(REFUSE), PUSHING);

      expect((await screen.findByRole('alert')).textContent).toBe('Give your password again to make this change.');
      expect(api.sent(OVERRIDES).at(-1)).toEqual(sentForFactory({ refuseNewDependencies: false })[0]);
      expect(await chosen(REFUSE)).toBe(REFUSING);
    });

    it.each(['viewer', 'operator'] as const)('shows a %s the files and the switch, with every change disabled and why', async (role) => {
      const { api, user } = await openFactory(settings(), {}, role);

      // Each row shows its value and where it comes from; Change, which leads only to a change, is held back with the reason.
      expect(rowOf(REFUSE).getByText(PUSHING)).toBeTruthy();
      for (const label of [FILES, REFUSE]) {
        expect(rowOf(label).getByText('Default')).toBeTruthy();
        expect([change(label).disabled, change(label).title], label).toEqual([true, ROLE_REFUSALS.admin]);
        await user.click(change(label));
      }
      expect(screen.queryByLabelText(`${FILES}: ${BOX}`)).toBeNull();
      expect(screen.queryByRole('combobox')).toBeNull();
      expect(posts(api)).toEqual([]);
    });
  });

  describe('for a repo', () => {
    it('starts as what the factory has, and shows a switch of its own marked as set here', async () => {
      await open('repo', withRepo({ refuseNewDependencies: true }));

      expect(await chosen(REFUSE)).toBe(REFUSING);
      expect(await setHere(REFUSE)).toBe(true);
      expect(await chosen(FILES)).toBe(`Same as Sandbox: ${DEFAULT_DEPENDENCY_FILES.join(', ')}`);
      expect(await setHere(FILES)).toBe(false);
    });

    it('sends dependency files of its own', async () => {
      const { api, user } = await open('repo', withRepo({ dependencyFiles: ['**/go.mod'] }), { [OVERRIDES]: withRepo({ dependencyFiles: ['**/go.mod', '**/go.sum'] }) });

      await openRow(FILES);
      await user.type(screen.getByLabelText(`${FILES}: ${BOX}`), '\n**/go.sum');
      await user.click(button(`Save: ${FILES}, for sandbox-api`));

      await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sentForRepo({ dependencyFiles: ['**/go.mod', '**/go.sum'] })));
    });

    it('sends refusing new dependencies for the repo alone', async () => {
      const { api, user } = await open('repo', settings(), { [OVERRIDES]: withRepo({ refuseNewDependencies: true }) });

      await user.selectOptions(await row(REFUSE), REFUSING);

      await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sentForRepo({ refuseNewDependencies: true })));
    });
  });
});
