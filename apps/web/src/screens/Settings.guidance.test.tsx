// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { MAX_GUIDANCE_CHARS } from '@sigil-factory/shared';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { aboutText, refuse } from '../testing.js';
import { ALLOW, at, button, FACTORY_LEVEL, level, openSection, picker, post, posts, project, PROJECT_LEVEL, REFUSAL, region, repo, REPO_LEVEL, rows, settings, show, showProject, showRepo, tableOf, WATCH } from './Settings.testing.js';

describe('Settings', () => {
  describe('guidance', () => {
    const STAGE_BOXES = ['Refine only', 'Plan only', 'Implement only', 'Review only', 'Fix build only', 'Address review only', 'Add tests only', 'Release notes only'];
    const FACTORY_GUIDANCE = at(FACTORY_LEVEL, 'guidance');
    const PROJECT_GUIDANCE = at(PROJECT_LEVEL, 'guidance');
    const REPO_GUIDANCE = at(REPO_LEVEL, 'guidance');
    const above = () => region('Guidance from the levels above');
    /** What the block of guidance from the levels above shows: each source, with its pieces as label and text. */
    const inherited = () =>
      above()
        .queryAllByRole('group')
        .map((group) => [group.getAttribute('aria-label'), within(group).getByRole('link').getAttribute('href'), within(group).getAllByRole('term').map((term) => term.textContent), within(group).getAllByRole('definition').map((text) => text.textContent)]);

    it('saves guidance for a repo, for every stage and for one stage, and keeps the editor open', async () => {
      const before = settings({ projects: [project({ repos: [repo({ guidance: { all: 'Use npm, not yarn.' } })] })] });
      const after = settings({ projects: [project({ repos: [repo({ guidance: { all: 'Use npm, not yarn.', plan: 'Keep plans short.' } })] })] });
      const { api, user } = await showRepo(before, { 'POST /api/settings/repos': after }, 'admin', 'guidance');

      // The editor is open from the start: there is nothing to press first.
      expect(screen.queryByRole('button', { name: 'Guidance for sandbox-api' })).toBeNull();
      // Its piece of guidance and its verification commands.
      expect(picker().getByRole('link', { name: 'Repo sandbox-api in Sandbox', description: '2 set' })).toBeTruthy();
      expect(screen.getByLabelText('Every stage')).toHaveProperty('value', 'Use npm, not yarn.');
      for (const label of STAGE_BOXES) {
        expect(screen.getByLabelText(label)).toHaveProperty('value', '');
      }
      await user.type(screen.getByLabelText('Plan only'), 'Keep plans short.');
      await user.click(button('Save guidance for sandbox-api'));

      expect(await region('Guidance for this repo').findByText('Saved.')).toBeTruthy();
      expect(api.sent('POST /api/settings/repos')).toEqual(post('/api/settings/repos', { project: 'Sandbox', repo: 'sandbox-api', guidance: { all: 'Use npm, not yarn.', plan: 'Keep plans short.' } }));
      expect(picker().getByRole('link', { name: 'Repo sandbox-api in Sandbox', description: '3 set' })).toBeTruthy();
      expect(screen.getByRole('form', { name: 'Guidance for sandbox-api' })).toBeTruthy();
      expect(screen.getByLabelText('Plan only')).toHaveProperty('value', 'Keep plans short.');
      // Saved no longer holds once the text is changed again.
      await user.type(screen.getByLabelText('Plan only'), ' Three steps.');
      expect(region('Guidance for this repo').queryByText('Saved.')).toBeNull();
      expect(api.unanswered).toEqual([]);
    });

    it('shows the reason when the server refuses guidance for a repo, and keeps what was typed', async () => {
      const { user } = await showRepo(settings(), { 'POST /api/settings/repos': refuse(403, REFUSAL) }, 'admin', 'guidance');

      await user.type(screen.getByLabelText('Every stage'), 'Use npm, not yarn.');
      await user.click(button('Save guidance for sandbox-api'));

      expect((await screen.findByRole('alert')).textContent).toBe(REFUSAL);
      expect(screen.getByLabelText('Every stage')).toHaveProperty('value', 'Use npm, not yarn.');
      expect(screen.queryByText('Saved.')).toBeNull();
    });

    it('shows the guidance written for every repository, for the project and for the repo, each in the Guidance section of its level', async () => {
      const { api, user } = await show(
        settings({
          guidance: { all: 'A story needs acceptance criteria.', plan: 'A plan names its risks.' },
          projects: [project({ guidance: { review: 'Be strict about tests.' }, repos: [repo({ guidance: { all: 'Use npm, not yarn.' } })] })],
        }),
      );

      expect(rows(tableOf('Projects'))).toEqual([['Sandbox', 'On', '1 of 1', '1 note', 'All the same as the factory']]);
      await openSection(user, 'guidance');
      const everywhere = region('Guidance for every repository');
      expect(everywhere.queryByText("Text the team writes for the agent, such as a definition of ready. A project's and a repo's guidance add to it; they do not replace it.")).toBeNull();
      expect(await aboutText('Guidance for every repository')).toBe("Text the team writes for the agent, such as a definition of ready. A project's and a repo's guidance add to it; they do not replace it.");
      expect(screen.getAllByRole('form', { name: /^Guidance for / })).toHaveLength(1);
      const factoryForm = within(screen.getByRole('form', { name: 'Guidance for every repository' }));
      expect(factoryForm.getByLabelText('Every stage')).toHaveProperty('value', 'A story needs acceptance criteria.');
      expect(factoryForm.getByLabelText('Plan only')).toHaveProperty('value', 'A plan names its risks.');
      expect(factoryForm.queryByText(/^Guidance for every repository is added/)).toBeNull();
      expect(await aboutText('How guidance for every repository is used')).toContain("in every job, before the project's guidance and the repo's own");
      // The whole factory has no level above it.
      expect(screen.queryByRole('region', { name: 'Guidance from the levels above' })).toBeNull();

      await user.click(level('Project Sandbox'));
      await screen.findByRole('switch', { name: WATCH });
      await openSection(user, 'guidance');
      expect(screen.getAllByRole('form', { name: /^Guidance for / })).toHaveLength(1);
      const projectForm = within(screen.getByRole('form', { name: 'Guidance for the project Sandbox' }));
      expect(projectForm.getByLabelText('Every stage')).toHaveProperty('value', '');
      expect(projectForm.getByLabelText('Review only')).toHaveProperty('value', 'Be strict about tests.');
      expect(await aboutText('How guidance for the project Sandbox is used')).toContain("in every repo of Sandbox, after the guidance for every repository and before the repo's own");
      await openSection(user, 'repos');
      expect(rows(tableOf('Repos'))).toEqual([['sandbox-api', 'On', 'None', 'npm test', 'None', '1 note', 'All the same as the project']]);

      await user.click(level('Repo sandbox-api in Sandbox'));
      await screen.findByRole('switch', { name: ALLOW });
      await openSection(user, 'guidance');
      const repoForm = within(screen.getByRole('form', { name: 'Guidance for sandbox-api' }));
      expect(repoForm.getByLabelText('Every stage')).toHaveProperty('value', 'Use npm, not yarn.');
      expect(await aboutText('How guidance for sandbox-api is used')).toContain('It comes after the guidance for every repository and for this project, which apply here too.');
      expect(api.unanswered).toEqual([]);
    });

    it('shows a project what the factory already says, with a link to where it is edited', async () => {
      await showProject(settings({ guidance: { plan: 'A plan names its risks.', all: 'A story needs acceptance criteria.\n\nAsk when one is missing.' }, projects: [project({ guidance: { review: 'Be strict about tests.' } })] }), {}, 'admin', 'guidance');

      expect(await aboutText('From the levels above')).toBe('An agent is given this first, then what is written here. To change it, follow the link to its level.');
      expect(inherited()).toEqual([['For every repository', FACTORY_GUIDANCE, ['Every stage', 'Plan only'], ['A story needs acceptance criteria.\n\nAsk when one is missing.', 'A plan names its risks.']]]);
      // The project's own guidance is in its editor, not in the block of what it is given.
      expect(above().queryByText('Be strict about tests.')).toBeNull();
    });

    it('shows a repo what the factory and its project already say, in the order an agent is given them', async () => {
      const { user } = await showRepo(
        settings({
          guidance: { all: 'A story needs acceptance criteria.' },
          projects: [project({ guidance: { review: 'Be strict about tests.', all: 'Branch names start with the team.' }, repos: [repo({ guidance: { all: 'Use npm, not yarn.' } })] })],
        }),
        {},
        'admin',
        'guidance',
      );

      expect(inherited()).toEqual([
        ['For every repository', FACTORY_GUIDANCE, ['Every stage'], ['A story needs acceptance criteria.']],
        ['For the project Sandbox', PROJECT_GUIDANCE, ['Every stage', 'Review only'], ['Branch names start with the team.', 'Be strict about tests.']],
      ]);
      expect(above().queryByText('Use npm, not yarn.')).toBeNull();

      // A source leads to the Guidance section of the level it is edited at.
      await user.click(above().getByRole('link', { name: 'For the project Sandbox' }));
      expect(await screen.findByRole('form', { name: 'Guidance for the project Sandbox' })).toBeTruthy();
      expect(inherited()).toEqual([['For every repository', FACTORY_GUIDANCE, ['Every stage'], ['A story needs acceptance criteria.']]]);
    });

    it('leaves a level that says nothing out of what a repo is given', async () => {
      await showRepo(settings({ projects: [project({ guidance: { fix: 'Run the build first.' } })] }), {}, 'admin', 'guidance');

      expect(inherited()).toEqual([['For the project Sandbox', PROJECT_GUIDANCE, ['Fix build only'], ['Run the build first.']]]);
    });

    it.each([
      ['a project', PROJECT_GUIDANCE],
      ['a repo', REPO_GUIDANCE],
    ])('says so when the levels above %s say nothing', async (_name, address) => {
      await show(settings(), {}, 'admin', address);

      expect(above().getByText('The levels above say nothing, so an agent is given only what is written here.')).toBeTruthy();
      expect(inherited()).toEqual([]);
      expect(above().queryByRole('link')).toBeNull();
    });

    it('says in the tables that no guidance is written for a project or a repo', async () => {
      const { user } = await show();

      expect(rows(tableOf('Projects'))[0]![3]).toBe('None');
      await user.click(level('Project Sandbox'));
      await screen.findByRole('switch', { name: WATCH });
      await openSection(user, 'repos');
      expect(rows(tableOf('Repos'))[0]![5]).toBe('None');
    });

    it('saves guidance for every repository, and keeps the editor open', async () => {
      const after = settings({ guidance: { all: 'A story needs acceptance criteria.', refine: 'Ask one question at a time.' } });
      const { api, user } = await show(settings({ guidance: { all: 'A story needs acceptance criteria.' } }), { 'POST /api/settings/guidance': after }, 'admin', FACTORY_GUIDANCE);

      expect(screen.queryByRole('button', { name: 'Guidance for every repository' })).toBeNull();
      await user.type(screen.getByLabelText('Refine only'), 'Ask one question at a time.');
      await user.click(button('Save guidance for every repository'));

      expect(await region('Guidance for every repository').findByText('Saved.')).toBeTruthy();
      expect(api.sent('POST /api/settings/guidance')).toEqual(post('/api/settings/guidance', { guidance: { all: 'A story needs acceptance criteria.', refine: 'Ask one question at a time.' } }));
      expect(screen.getByLabelText('Refine only')).toHaveProperty('value', 'Ask one question at a time.');
      expect(api.unanswered).toEqual([]);
    });

    it('saves guidance for a project, naming the project, and shows it to its repos as given from above', async () => {
      const after = settings({ projects: [project({ guidance: { implement: 'Branch names start with the team.' } })] });
      const { api, user } = await showProject(settings(), { 'POST /api/settings/guidance': after }, 'admin', 'guidance');

      expect(screen.queryByRole('button', { name: 'Guidance for the project Sandbox' })).toBeNull();
      await user.type(screen.getByLabelText('Implement only'), 'Branch names start with the team.');
      await user.click(button('Save guidance for the project Sandbox'));

      expect(await region('Guidance for this project').findByText('Saved.')).toBeTruthy();
      expect(api.sent('POST /api/settings/guidance')).toEqual(post('/api/settings/guidance', { project: 'Sandbox', guidance: { implement: 'Branch names start with the team.' } }));
      expect(picker().getByRole('link', { name: 'Project Sandbox', description: '1 set' })).toBeTruthy();

      await user.click(level('Repo sandbox-api in Sandbox'));
      await screen.findByRole('switch', { name: ALLOW });
      await openSection(user, 'guidance');
      expect(inherited()).toEqual([['For the project Sandbox', PROJECT_GUIDANCE, ['Implement only'], ['Branch names start with the team.']]]);
      expect(api.unanswered).toEqual([]);
    });

    it.each([
      ['every repository', FACTORY_GUIDANCE],
      ['the project Sandbox', PROJECT_GUIDANCE],
    ])('shows the reason when the server refuses guidance for %s, and keeps what was typed', async (target, address) => {
      const { user } = await show(settings(), { 'POST /api/settings/guidance': refuse(403, REFUSAL) }, 'admin', address);

      await user.type(screen.getByLabelText('Every stage'), 'A story needs acceptance criteria.');
      await user.click(button(`Save guidance for ${target}`));

      expect((await screen.findByRole('alert')).textContent).toBe(REFUSAL);
      expect(screen.getByLabelText('Every stage')).toHaveProperty('value', 'A story needs acceptance criteria.');
      expect(screen.queryByText('Saved.')).toBeNull();
    });

    it.each([
      ['every repository', FACTORY_GUIDANCE, 'Plan only'],
      ['the project Sandbox', PROJECT_GUIDANCE, 'Every stage'],
      ['sandbox-api', REPO_GUIDANCE, 'Review only'],
    ])('does not save a piece of guidance for %s that is too long, until it is shortened', async (target, address, box) => {
      const long = 'x'.repeat(MAX_GUIDANCE_CHARS + 1);
      const { api, user } = await show(settings({ guidance: { plan: long }, projects: [project({ guidance: { all: long }, repos: [repo({ guidance: { review: long } })] })] }), {}, 'admin', address);

      expect(button(`Save guidance for ${target}`)).toHaveProperty('disabled', true);
      await user.click(button(`Save guidance for ${target}`));
      expect(posts(api)).toEqual([]);
      // Shortened to the most a piece may hold, it can be saved again.
      await user.click(within(screen.getByRole('form', { name: `Guidance for ${target}` })).getByLabelText(box));
      await user.keyboard('{Backspace}');
      expect(button(`Save guidance for ${target}`)).toHaveProperty('disabled', false);
    });

    it('forgets what was typed and not saved when another level is chosen', async () => {
      const view = settings({ guidance: { all: 'A story needs acceptance criteria.' }, projects: [project({ guidance: { all: 'Branch names start with the team.' }, repos: [repo(), repo({ name: 'sandbox-web', guidance: { all: 'Use pnpm.' } })] })] });
      const { api, user } = await showProject(view, {}, 'admin', 'guidance');

      await user.type(screen.getByLabelText('Every stage'), ' And with the work item.');
      expect(screen.getByLabelText('Every stage')).toHaveProperty('value', 'Branch names start with the team. And with the work item.');

      // Each level shows its own stored text, never the draft of the level before.
      await user.click(level('Repo sandbox-api in Sandbox'));
      await screen.findByRole('switch', { name: ALLOW });
      await openSection(user, 'guidance');
      expect(screen.getByLabelText('Every stage')).toHaveProperty('value', '');
      await user.type(screen.getByLabelText('Every stage'), 'Use npm, not yarn.');
      await user.click(level('Repo sandbox-web in Sandbox'));
      await screen.findByRole('switch', { name: 'Allow the factory to work in sandbox-web' });
      await openSection(user, 'guidance');
      expect(screen.getByLabelText('Every stage')).toHaveProperty('value', 'Use pnpm.');
      await user.click(level('Whole factory'));
      await screen.findByRole('heading', { name: 'Organization' });
      await openSection(user, 'guidance');
      expect(screen.getByLabelText('Every stage')).toHaveProperty('value', 'A story needs acceptance criteria.');

      // And back at the project, the draft is gone.
      await user.click(level('Project Sandbox'));
      await screen.findByRole('switch', { name: WATCH });
      await openSection(user, 'guidance');
      expect(screen.getByLabelText('Every stage')).toHaveProperty('value', 'Branch names start with the team.');
      expect(posts(api)).toEqual([]);
    });

    it('forgets what was typed and not saved when another section is chosen', async () => {
      const { api, user } = await showProject(settings({ projects: [project({ guidance: { all: 'Branch names start with the team.' } })] }), {}, 'admin', 'guidance');

      await user.type(screen.getByLabelText('Every stage'), ' And with the work item.');
      await openSection(user, 'models');
      await openSection(user, 'guidance');

      expect(screen.getByLabelText('Every stage')).toHaveProperty('value', 'Branch names start with the team.');
      expect(posts(api)).toEqual([]);
    });

    it('forgets an open command editor when another repo is chosen', async () => {
      const { user } = await showRepo(settings({ projects: [project({ repos: [repo(), repo({ name: 'sandbox-web', verifyCommands: ['pnpm test'] })] })] }), {}, 'admin', 'commands');

      await user.click(button('Edit: Verification commands for sandbox-api'));
      await user.click(level('Repo sandbox-web in Sandbox'));
      await screen.findByRole('switch', { name: 'Allow the factory to work in sandbox-web' });
      await openSection(user, 'commands');

      expect(screen.getByRole('button', { name: 'Edit: Verification commands for sandbox-web' })).toBeTruthy();
      expect(screen.queryByRole('textbox', { name: /^Verification commands for / })).toBeNull();
      expect(region('Commands').getByText('pnpm test')).toBeTruthy();
    });
  });
});
