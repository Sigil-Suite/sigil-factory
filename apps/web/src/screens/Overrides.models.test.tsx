// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { modelWarning, ROLE_REFUSALS, type ScopeOverridesPatch, type SettingsView, type UserRole } from '@sigil-factory/shared';
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { refuse, type Answer } from '../testing.js';
import { button, change, chosen, open, OVERRIDES, posts, project, row, rowOf, section, settings, withProject } from './Overrides.testing.js';

/**
 * The editor's Models group: the warning beside a stage whose model is not an exact version,
 * and the switch that requires exact versions. What every simple setting's row does, this
 * switch's included, is in `Overrides.registry.test.tsx`; these are what the models add.
 */

const EXACT = 'Require exact model versions';
const sentForFactory = (overrides: ScopeOverridesPatch) => [{ method: 'POST', path: '/api/settings/overrides', body: { overrides } }];
/** The warning beside a stage's model, or null when there is none. */
const warning = (stage: string) => screen.queryByRole('note', { name: `${stage} model is not an exact version` });

/** Renders Settings at the whole factory's Models section, where every stage's warning is shown under its row. */
const openFactory = (view: SettingsView = settings(), routes: Record<string, Answer> = {}, role: UserRole = 'admin') => open('factory', view, routes, role, 'models');
/** Whether one row of the Models section comes before another. */
const before = (one: string, other: string) => Boolean(screen.getByRole('group', { name: one }).compareDocumentPosition(screen.getByRole('group', { name: other })) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('the models', () => {
  describe('for the whole factory', () => {
    it.each([false, true])('warns beside a stage whose model is an alias, and not beside an exact one, with exact versions required: %s', async (required) => {
      await openFactory(settings({ requireExactModels: required, models: { ...settings().factory.models, review: 'sonnet', plan: 'claude-haiku-4-5-20251001' } }));

      expect(warning('Review')?.textContent).toBe(modelWarning('sonnet'));
      expect(warning('Review')?.textContent).toContain('sonnet is not an exact version: it is a Claude Code shorthand');
      expect(warning('Plan')).toBeNull();
      // On the default, claude-sonnet-5-5, which is exact.
      expect(warning('Implement')).toBeNull();
      expect(screen.getAllByRole('note', { name: /model is not an exact version$/ })).toHaveLength(1);
    });

    it('warns beside every stage on the default model when the default is not an exact version', async () => {
      await openFactory({ ...settings(), defaultModel: 'claude-sonnet-4-5' });

      expect(warning('Implement')?.textContent).toContain('claude-sonnet-4-5 is not an exact version: before version 4.6');
      expect(warning('Triage')).not.toBeNull();
      // Review has a model of its own, claude-opus-5-5.
      expect(warning('Review')).toBeNull();
    });

    it('shows the switch with the models, off by default, and its help', async () => {
      const { user } = await openFactory();

      expect(await chosen(EXACT)).toBe('Run on any model ID, with a warning');
      await user.click(button(`About: ${EXACT}`));
      expect(screen.getByText(/On, a job is refused before anything is checked out when the model its stage runs on is not an exact version/)).toBeTruthy();
      // The switch follows the stages' models, in the Models section.
      expect(section('Models').getByRole('group', { name: 'Release notes' })).toBeTruthy();
      expect(section('Models').getByRole('group', { name: EXACT })).toBeTruthy();
      expect(before('Release notes', EXACT)).toBe(true);
    });

    it('requires exact versions, and shows the refusal when switching them off asks for the password', async () => {
      const { api, user } = await openFactory(settings(), { [OVERRIDES]: settings({ requireExactModels: true }) });

      await user.selectOptions(await row(EXACT), 'Refuse a job on a model that is not an exact version');
      await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ requireExactModels: true })));
      await waitFor(async () => expect(await chosen(EXACT)).toBe('Refuse a job on a model that is not an exact version'));

      api.answer(OVERRIDES, refuse(403, 'Give your password again to make this change.'));
      await user.selectOptions(await row(EXACT), 'Run on any model ID, with a warning');

      expect((await screen.findByRole('alert')).textContent).toBe('Give your password again to make this change.');
      expect(api.sent(OVERRIDES).at(-1)).toEqual(sentForFactory({ requireExactModels: false })[0]);
      expect(await chosen(EXACT)).toBe('Refuse a job on a model that is not an exact version');
    });

    it('shows the warning once a model it saves is an alias, and takes it away once one is exact', async () => {
      const { api, user } = await openFactory(settings(), { [OVERRIDES]: settings({ models: { ...settings().factory.models, plan: 'claude-opus-4-1' } }) });
      expect(warning('Plan')).toBeNull();

      await user.selectOptions(await row('Plan'), 'A model ID');
      await user.type(screen.getByLabelText('Plan: A model ID'), 'claude-opus-4-1');
      // Nothing is warned of until it is saved: the warning is of the model the stage runs on.
      expect(warning('Plan')).toBeNull();
      await user.click(button('Save: Plan model, for the whole factory'));

      await waitFor(() => expect(warning('Plan')?.textContent).toContain('claude-opus-4-1 is not an exact version'));
      expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ models: { plan: 'claude-opus-4-1' } }));

      api.answer(OVERRIDES, settings());
      await user.selectOptions(await row('Plan'), 'The default, claude-sonnet-5-5');
      await waitFor(() => expect(warning('Plan')).toBeNull());
    });

    it('suggests in the model box the models Claude listed, each with its name, as the server sends them', async () => {
      const suggested = [
        { id: 'claude-opus-5-5', name: 'Opus 5.5' },
        { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5' },
        { id: 'claude-haiku-4-5-20251001', name: null },
      ];
      const { user } = await openFactory({ ...settings(), modelSuggestions: suggested });

      await user.selectOptions(await row('Plan'), 'A model ID');
      const box = screen.getByLabelText('Plan: A model ID') as HTMLInputElement;

      // The box's own list, as a browser offers it under the box.
      expect([...(box.list as HTMLDataListElement).options].map((option) => [option.value, option.getAttribute('label')])).toEqual([
        ['claude-opus-5-5', 'Opus 5.5'],
        ['claude-sonnet-5-5', 'Sonnet 5.5'],
        ['claude-haiku-4-5-20251001', null],
      ]);
    });

    it('suggests the built-in models while Claude has not been asked', async () => {
      const { user } = await openFactory();

      await user.selectOptions(await row('Plan'), 'A model ID');
      const box = screen.getByLabelText('Plan: A model ID') as HTMLInputElement;

      expect([...(box.list as HTMLDataListElement).options].map((option) => option.value)).toEqual(['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
    });

    it.each(['viewer', 'operator'] as const)('shows a %s the warning, with the switch disabled and why', async (role) => {
      const { api } = await openFactory(settings({ models: { ...settings().factory.models, review: 'opus' } }), {}, role);

      expect(warning('Review')?.textContent).toBe(modelWarning('opus'));
      // The switch's line shows its value; Change, which would open it, is held back.
      expect(rowOf(EXACT).getByText('Run on any model ID, with a warning')).toBeTruthy();
      expect([(change(EXACT) as HTMLButtonElement).disabled, change(EXACT).title]).toEqual([true, ROLE_REFUSALS.admin]);
      expect(posts(api)).toEqual([]);
    });
  });

  describe('with independent checking', () => {
    const INDEPENDENT = 'Independent checking';
    /** The warning beside a checking stage that runs on implement's model, or null when there is none. */
    const same = (stage: string) => screen.queryByRole('note', { name: `${stage} model is the same as Implement's` });
    const sameNotes = () => screen.queryAllByRole('note', { name: /model is the same as Implement's$/ });

    it('warns beside the test stage, which runs on the default as implement does, and not beside a review on a model of its own', async () => {
      // Implement and Add tests run on the default, claude-sonnet-5-5; Review on claude-opus-5-5.
      await openFactory(settings({ independentChecking: true }));

      expect(same('Add tests')?.textContent).toBe(
        'Add tests runs on claude-sonnet-5-5 here, the same model as Implement. Independent checking is on, so a job of this stage is refused when that model wrote the change. Choose another model for it, such as claude-fable-5-2.',
      );
      expect(same('Review')).toBeNull();
      expect(sameNotes()).toHaveLength(1);
    });

    it('warns beside a review on the same model as implement, a bracketed suffix left out, and suggests another', async () => {
      await openFactory(settings({ independentChecking: true, models: { ...settings().factory.models, implement: 'claude-opus-5-5[1m]', test: 'claude-fable-5-2' } }));

      expect(same('Review')?.textContent).toContain('Review runs on claude-opus-5-5 here, the same model as Implement.');
      expect(same('Review')?.textContent).toContain('such as claude-sonnet-5-5.');
      expect(same('Add tests')).toBeNull();
      // Only the checking stages are warned of: Fix runs on the default, which is not implement's model here, and Plan is not a check.
      expect(sameNotes()).toHaveLength(1);
    });

    it('does not warn while the switch is off, however the models are set', async () => {
      await openFactory(settings({ models: { ...settings().factory.models, review: null } }));

      expect(await chosen(INDEPENDENT)).toBe('Check a change on any model');
      expect(sameNotes()).toEqual([]);
    });

    it('shows the switch with the models, after exact versions, and warns once it is switched on', async () => {
      const { api, user } = await openFactory(settings(), { [OVERRIDES]: settings({ independentChecking: true }) });
      expect(before(EXACT, INDEPENDENT)).toBe(true);
      await user.click(button(`About: ${INDEPENDENT}`));
      expect(screen.getByText(/On, a review is refused before anything is checked out when it would run on a model that wrote code on the pull request/)).toBeTruthy();
      expect(sameNotes()).toEqual([]);

      await user.selectOptions(await row(INDEPENDENT), 'Check a change on a different model from the one that wrote it');

      await waitFor(() => expect(same('Add tests')).not.toBeNull());
      expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ independentChecking: true }));
    });

    it('shows the refusal when switching it off asks for the password, and keeps the warning', async () => {
      const { api, user } = await openFactory(settings({ independentChecking: true }), { [OVERRIDES]: refuse(403, 'Give your password again to make this change.') });

      await user.selectOptions(await row(INDEPENDENT), 'Check a change on any model');

      expect((await screen.findByRole('alert')).textContent).toBe('Give your password again to make this change.');
      expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ independentChecking: false }));
      expect(await chosen(INDEPENDENT)).toBe('Check a change on a different model from the one that wrote it');
      expect(same('Add tests')).not.toBeNull();
    });

    it.each(['viewer', 'operator'] as const)('shows a %s the warning, with the switch disabled and why', async (role) => {
      const { api } = await openFactory(settings({ independentChecking: true }), {}, role);

      expect(same('Add tests')).not.toBeNull();
      expect(rowOf(INDEPENDENT).getByText('Check a change on a different model from the one that wrote it')).toBeTruthy();
      expect([(change(INDEPENDENT) as HTMLButtonElement).disabled, change(INDEPENDENT).title]).toEqual([true, ROLE_REFUSALS.admin]);
      expect(posts(api)).toEqual([]);
    });

    it('warns in a project that switches it on itself, where the factory has it off', async () => {
      await open('project', withProject({ independentChecking: true, models: { review: 'claude-sonnet-5-5' } }), {}, 'admin', 'models');

      expect(same('Review')?.textContent).toContain('Review runs on claude-sonnet-5-5 here, the same model as Implement.');
      expect(same('Add tests')).not.toBeNull();
    });

    it('warns in a repo that inherits it on from the factory, and not where the repo gives the test stage a model of its own', async () => {
      await open('repo', settings({ independentChecking: true }, [project({}, { models: { test: 'claude-fable-5-2' } })]), {}, 'admin', 'models');

      expect(same('Add tests')).toBeNull();
      expect(same('Review')).toBeNull();
    });

    it('does not warn in a project that switches it off, where the factory has it on', async () => {
      await open('project', settings({ independentChecking: true }, [project({ independentChecking: false })]), {}, 'admin', 'models');

      expect(sameNotes()).toEqual([]);
    });
  });

  describe('for a project or a repo', () => {
    it('warns beside a stage that inherits an alias from the factory', async () => {
      await open('project', settings({ models: { ...settings().factory.models, review: 'claude-3-5-sonnet-latest' } }), {}, 'admin', 'models');

      expect(await chosen('Review')).toBe('Same as the factory: claude-3-5-sonnet-latest');
      expect(warning('Review')?.textContent).toBe(modelWarning('claude-3-5-sonnet-latest'));
      expect(warning('Plan')).toBeNull();
    });

    it("warns beside a repo's own alias, and not where its own exact model replaces the factory's alias", async () => {
      await open('repo', settings({ models: { ...settings().factory.models, review: 'sonnet' } }, [project({}, { models: { plan: 'haiku', review: 'claude-haiku-4-5-20251001' } })]), {}, 'admin', 'models');

      expect(warning('Plan')?.textContent).toBe(modelWarning('haiku'));
      expect(warning('Review')).toBeNull();
    });

    it("warns beside a stage set to the default here when the default is not an exact version, whatever the level above has", async () => {
      await open('project', { ...withProject({ models: { review: null } }), defaultModel: 'opusplan' }, {}, 'admin', 'models');

      expect(await chosen('Review')).toBe('The default, opusplan');
      expect(warning('Review')?.textContent).toBe(modelWarning('opusplan'));
    });
  });
});
