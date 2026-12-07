// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { projectSettingsView, renderAs, repoSettingsView } from '../testing.js';
import { ProjectsOverview, ReposOverview } from './SettingsOverview.js';

const repo = repoSettingsView;
const project = projectSettingsView;

const sigil = project(
  'Contoso Labs',
  [
    repo('Contoso Web', { setupCommands: ['npm ci'], verifyCommands: ['npm run lint', 'npm test'], warmUp: { commands: ['npx playwright install chromium'], keyFiles: ['package-lock.json'], probe: null, paths: [{ path: 'ms-playwright', mode: 'read' }] }, guidance: { all: 'Use npm.', plan: 'Keep plans short.' }, overrides: { prReviewer: 'required' } }),
    repo('Sigil Docs', { enabled: false }),
  ],
  { guidance: { review: 'Be strict.' }, overrides: { planApproval: true, planTasks: true } },
);

const table = (name: string) => within(screen.getByRole('region', { name })).getByRole('table');
const headings = (name: string) =>
  within(table(name))
    .getAllByRole('columnheader')
    .map((heading) => heading.textContent);
/** What each row says, cell by cell, without the heading row. */
const rows = (name: string) =>
  within(table(name))
    .getAllByRole('row')
    .map((row) => within(row).queryAllByRole('cell').map((cell) => cell.textContent))
    .filter((cells) => cells.length > 0);

describe('ProjectsOverview', () => {
  it('says there are no projects yet and how to list them, without a table', () => {
    renderAs('viewer', <ProjectsOverview projects={[]} />);

    const card = within(screen.getByRole('region', { name: 'Projects' }));
    expect(card.getByRole('heading', { name: 'Projects' })).toBeTruthy();
    expect(card.getByText('No projects yet. Refresh from Azure DevOps to list them.')).toBeTruthy();
    expect(card.queryByRole('table')).toBeNull();
  });

  it('shows each project with whether it is watched, its repos switched on, its guidance and its own settings', () => {
    renderAs('viewer', <ProjectsOverview projects={[sigil, project('Empty', [], { enabled: false })]} />);

    expect(headings('Projects')).toEqual(['Project', 'Watched', 'Repos switched on', 'Guidance', 'Own settings']);
    expect(rows('Projects')).toEqual([
      ['Contoso Labs', 'On', '1 of 2', '1 note', '2 set here'],
      ['Empty', 'Off', '0 of 0', 'None', 'All the same as the factory'],
    ]);
  });

  it('links each project to its own level, and changes nothing itself', () => {
    renderAs('admin', <ProjectsOverview projects={[sigil]} />);

    const card = within(screen.getByRole('region', { name: 'Projects' }));
    expect(card.getByRole('link', { name: 'Contoso Labs' }).getAttribute('href')).toBe('#/settings/project/Contoso%20Labs');
    expect(card.getAllByRole('link')).toHaveLength(1);
    expect(card.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['About: Projects']);
    for (const role of ['switch', 'textbox', 'combobox']) {
      expect(card.queryByRole(role), role).toBeNull();
    }
  });
});

describe('ReposOverview', () => {
  it('says a project has no repos', () => {
    renderAs('viewer', <ReposOverview project={project('Empty', [])} />);

    expect(within(screen.getByRole('region', { name: 'Repos' })).getByRole('heading', { name: 'Repos' })).toBeTruthy();
    expect(rows('Repos')).toEqual([['No repos found in this project.']]);
  });

  it('shows each repo with whether the factory may work there, its commands line by line, its guidance and its own settings', () => {
    renderAs('viewer', <ReposOverview project={sigil} />);

    expect(headings('Repos')).toEqual(['Repo', 'Factory may work here', 'Setup commands', 'Verification commands', 'Warm-up', 'Guidance', 'Own settings']);
    expect(rows('Repos')).toEqual([
      ['Contoso Web', 'On', 'npm ci', 'npm run lint\nnpm test', 'npx playwright install chromium', '2 notes', '1 set here'],
      ['Sigil Docs', 'Off', 'None', 'None', 'None', 'None', 'All the same as the project'],
    ]);
  });

  it('marks a repo that is switched on and has no verification commands, and not one that is off', () => {
    const WARNING = 'No verification commands: the factory publishes without checking the result itself.';
    renderAs('viewer', <ReposOverview project={project('Contoso Labs', [repo('Contoso Web', { setupCommands: ['npm ci'] }), repo('Sigil Docs', { enabled: false }), repo('Sigil Web', { verifyCommands: ['npm test'] })])} />);

    expect(rows('Repos')).toEqual([
      ['Contoso Web', 'On', 'npm ci', WARNING, 'None', 'None', 'All the same as the project'],
      ['Sigil Docs', 'Off', 'None', 'None', 'None', 'None', 'All the same as the project'],
      ['Sigil Web', 'On', 'None', 'npm test', 'None', 'None', 'All the same as the project'],
    ]);
    const notes = within(screen.getByRole('region', { name: 'Repos' })).getAllByRole('note');
    expect(notes.map((note) => note.textContent)).toEqual([WARNING]);
    expect(within(screen.getByRole('row', { name: /^Contoso Web/ })).getByRole('note')).toBe(notes[0]);
  });

  it('links each repo to its own level, and has no editor in the table', () => {
    renderAs('admin', <ReposOverview project={sigil} />);

    const card = within(screen.getByRole('region', { name: 'Repos' }));
    expect(card.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Contoso Web', '#/settings/repo/Contoso%20Labs/Contoso%20Web'],
      ['Sigil Docs', '#/settings/repo/Contoso%20Labs/Sigil%20Docs'],
    ]);
    // The only button is the one that explains the card.
    expect(card.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['About: Repos']);
    for (const role of ['switch', 'textbox', 'combobox']) {
      expect(card.queryByRole(role), role).toBeNull();
    }
  });
});
