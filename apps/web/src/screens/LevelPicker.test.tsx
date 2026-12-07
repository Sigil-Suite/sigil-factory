// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ProjectSettingsView } from '@sigil-factory/shared';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Level } from '../settings-levels.js';
import { projectSettingsView, renderAs, repoSettingsView } from '../testing.js';
import { LevelPicker } from './LevelPicker.js';

const repo = repoSettingsView;
const project = projectSettingsView;

const projects = [
  project('Contoso Labs', [repo('Contoso Web', { overrides: { prReviewer: 'required' }, guidance: { all: 'Use npm.', plan: 'Keep plans short.' } }), repo('Sigil Docs', { enabled: false })], { guidance: { review: 'Be strict.' } }),
  project('Empty', [], { enabled: false }),
];

// The picker changes nothing, so every role sees the same.
const show = (selected: Level, shown: ProjectSettingsView[] = projects) => renderAs('viewer', <LevelPicker projects={shown} selected={selected} />);
const picker = () => within(screen.getByRole('navigation', { name: 'Levels' }));
const links = () => picker().getAllByRole('link');

describe('LevelPicker', () => {
  it('offers only the whole factory while there are no projects', () => {
    show({ kind: 'factory' }, []);

    expect(links().map((link) => [link.getAttribute('aria-label'), link.getAttribute('href'), link.getAttribute('aria-current')])).toEqual([['Whole factory', '#/settings/factory', 'page']]);
    expect(picker().getAllByRole('list')).toHaveLength(1);
  });

  it('lists each project under the whole factory and each repo under its project, by kind and name', () => {
    show({ kind: 'factory' });

    expect(links().map((link) => [link.getAttribute('aria-label'), link.textContent, link.getAttribute('href')])).toEqual([
      ['Whole factory', 'Whole factory', '#/settings/factory'],
      ['Project Contoso Labs', 'Contoso Labs', '#/settings/project/Contoso%20Labs'],
      ['Repo Contoso Web in Contoso Labs', 'Contoso Web', '#/settings/repo/Contoso%20Labs/Contoso%20Web'],
      ['Repo Sigil Docs in Contoso Labs', 'Sigil Docs', '#/settings/repo/Contoso%20Labs/Sigil%20Docs'],
      ['Project Empty', 'Empty', '#/settings/project/Empty'],
    ]);
    // The repos are a list inside their project's item; a project without repos has none.
    const items = picker().getAllByRole('listitem');
    const sigil = items.find((item) => within(item).queryByRole('link', { name: 'Project Contoso Labs' }))!;
    expect(within(within(sigil).getByRole('list')).getAllByRole('link').map((link) => link.textContent)).toEqual(['Contoso Web', 'Sigil Docs']);
    const empty = items.find((item) => within(item).queryByRole('link', { name: 'Project Empty' }))!;
    expect(within(empty).queryByRole('list')).toBeNull();
  });

  it('describes each project and repo that is off as off, and one that is on by how many things it sets itself', () => {
    show({ kind: 'factory' }, [...projects, project('Plain', [repo('plain-api')])]);

    expect(picker().getByRole('link', { name: 'Project Contoso Labs', description: '1 set' })).toBeTruthy();
    expect(picker().getByRole('link', { name: 'Repo Contoso Web in Contoso Labs', description: '3 set' })).toBeTruthy();
    expect(picker().getByRole('link', { name: 'Repo Sigil Docs in Contoso Labs', description: 'off' })).toBeTruthy();
    expect(picker().getByRole('link', { name: 'Project Empty', description: 'off' })).toBeTruthy();
    // On, and setting nothing itself: nothing is said.
    expect(picker().getByRole('link', { name: 'Project Plain', description: '' }).getAttribute('aria-describedby')).toBeNull();
    expect(picker().getByRole('link', { name: 'Repo plain-api in Plain', description: '' }).getAttribute('aria-describedby')).toBeNull();
    // The same words are on the page beside the name.
    expect(picker().getByText('3 set')).toBeTruthy();
    expect(picker().getAllByText('off')).toHaveLength(2);
    expect(links()[0]!.getAttribute('aria-describedby')).toBeNull();
  });

  it.each<[string, Level]>([
    ['Whole factory', { kind: 'factory' }],
    ['Project Contoso Labs', { kind: 'project', project: 'Contoso Labs' }],
    ['Repo Sigil Docs in Contoso Labs', { kind: 'repo', project: 'Contoso Labs', repo: 'Sigil Docs' }],
  ])('marks %s as the current level, and no other', (name, selected) => {
    show(selected);

    expect(links().filter((link) => link.getAttribute('aria-current') === 'page').map((link) => link.getAttribute('aria-label'))).toEqual([name]);
    expect(picker().getByRole('link', { name, current: 'page' })).toBeTruthy();
  });
});
