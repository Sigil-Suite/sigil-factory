// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ProjectSettingsView, RepoSettingsView, ScopeOverrides, ScopeOverridesPatch, ScopeValues, SettingsView, UserRole } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';
import { addressFromRoute, levelHref, levelName, SECTIONS, type Level, type Section } from '../settings-levels.js';
import { settingRows } from '../settings-sections.js';
import { fakeApi, notificationsView, projectSettingsView, renderAs, repoSettingsView, RETENTION_ROUTES, settingsView, setupUser, type Answer } from '../testing.js';
import { AtAddress } from './Settings.testing.js';

/**
 * What the tests of the rows of the settings every level can set share, in
 * `Overrides.*.test.tsx`, one file for each group of them so that they run side by side.
 *
 * The rows are tested where they live: on the Settings screen, in their sections, so that
 * what a row sends is the real request and not a stand-in for it. A helper that reads or
 * uses a row's editor goes to the row's section, by its link in the list of sections, and
 * presses the row's Change first, as a person would.
 */

export const repo = (overrides: ScopeOverrides = {}): RepoSettingsView => repoSettingsView('sandbox-api', { overrides });
export const project = (overrides: ScopeOverrides = {}, repoOverrides: ScopeOverrides = {}): ProjectSettingsView => projectSettingsView('Sandbox', [repo(repoOverrides)], { overrides });

/** The settings with the factory's own values as given, which the project inherits; `projects` in place of the one project when given. */
export const settings = (factory: Partial<ScopeValues> = {}, projects: ProjectSettingsView[] = [project()]): SettingsView =>
  settingsView({
    organizationUrl: 'https://dev.azure.com/test-org',
    projects,
    factory: {
      allowedUsers: ['ana@example.com', 'bo@example.com'],
      maxCostPerJobUsd: 5,
      models: { triage: null, refine: null, plan: null, implement: null, review: 'claude-opus-5-5', fix: null, address: null, test: null, 'release-notes': null },
      ...factory,
    },
  });
/** The settings with the project's overrides, and its repo's, as given. */
export const withProject = (overrides: ScopeOverrides, repoOverrides: ScopeOverrides = {}) => settings({}, [project(overrides, repoOverrides)]);
export const withRepo = (repoOverrides: ScopeOverrides) => withProject({}, repoOverrides);

export const notifications = notificationsView;

export const OVERRIDES = 'POST /api/settings/overrides';
export const REFUSAL = 'Only an administrator may change settings.';
export const WEBHOOK = 'https://hooks.example.test/test-webhook';

const LEVELS: Record<'factory' | 'project' | 'repo', Level> = {
  factory: { kind: 'factory' },
  project: { kind: 'project', project: 'Sandbox' },
  repo: { kind: 'repo', project: 'Sandbox', repo: 'sandbox-api' },
};

/** Renders Settings at the level of the whole factory, the project or its repo, at the Overview or at a section, and waits for what the section loads. */
export const open = async (scope: 'factory' | 'project' | 'repo', view: SettingsView = settings(), routes: Record<string, Answer> = {}, role: UserRole = 'admin', section: Section = 'overview') => {
  const api = fakeApi({ 'GET /api/settings': view, 'GET /api/notifications': notifications(), ...RETENTION_ROUTES, ...routes });
  const user = setupUser();
  window.location.hash = levelHref(LEVELS[scope], section);
  renderAs(role, <AtAddress />);
  await screen.findByRole('navigation', { name: `Sections of ${levelName(LEVELS[scope])}` });
  if (section === 'notifications') {
    await channelsLoaded();
  }
  return { api, user };
};

/** Waits until the Notifications section has loaded its channels. */
export const channelsLoaded = () => screen.findByRole('button', { name: /^(Set up Slack|Replace Slack|Set the Slack channel here|Replace the Slack channel here)$/ });

export const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The level the screen shows, as its address says. */
const shown = () => addressFromRoute(window.location.hash.slice(1))!.level;

/** The section a row is in at the level shown, by the row's name; a row whose days are in a zone is named with the zone. */
export const sectionOf = (label: string): Section => {
  const found = settingRows(shown().kind).find((row) => row.label === label || label.startsWith(`${row.label} (`));
  if (!found) {
    throw new Error(`There is no row "${label}" at ${levelName(shown())}.`);
  }
  return found.section;
};

/** The list of sections of the level shown. */
export const sections = () => within(screen.getByRole('navigation', { name: /^Sections of / }));

/** Goes to a section of the level shown by its link, unless it is shown, and waits for it. */
export const goTo = async (section: Section) => {
  const link = sections().getByRole('link', { name: SECTIONS[section] });
  if (link.getAttribute('aria-current') !== 'page') {
    await setupUser().click(link);
    await waitFor(() => expect(sections().getByRole('link', { name: SECTIONS[section] }).getAttribute('aria-current')).toBe('page'));
    if (section === 'notifications') {
      await channelsLoaded();
    }
  }
};

/** A row's Change button, which opens its editor, once its section is shown. */
export const change = (label: string) => screen.getByRole<HTMLButtonElement>('button', { name: new RegExp(`^Change: ${escaped(label)}, for `) });

/** A row, as a group named by the setting, once its section is shown. */
export const rowOf = (label: string) => within(screen.getByRole('group', { name: label }));

/** Goes to a row's section and opens its editor, unless it is open. */
export const openRow = async (label: string) => {
  await goTo(sectionOf(label));
  if (change(label).getAttribute('aria-expanded') !== 'true') {
    await setupUser().click(change(label));
  }
};

/** A row's list of choices, in its open editor. */
export const row = async (label: string) => {
  await openRow(label);
  return screen.getByLabelText<HTMLSelectElement>(label, { selector: 'select' });
};
export const chosen = async (label: string) => (await row(label)).selectedOptions[0]?.textContent;
export const options = async (label: string) => within(await row(label)).getAllByRole('option').map((option) => option.textContent);
/** Whether a row is set at the level shown, as its line says where its value comes from. */
export const setHere = async (label: string) => {
  await goTo(sectionOf(label));
  return rowOf(label).queryByText('Set here') !== null;
};
export const posts = (api: { calls: { method: string }[] }) => api.calls.filter((call) => call.method === 'POST');
export const button = (name: string) => screen.getByRole('button', { name });
export const sentForProject = (overrides: ScopeOverridesPatch) => [{ method: 'POST', path: '/api/settings/overrides', body: { project: 'Sandbox', overrides } }];
export const sentForRepo = (overrides: ScopeOverridesPatch) => [{ method: 'POST', path: '/api/settings/overrides', body: { project: 'Sandbox', repo: 'sandbox-api', overrides } }];
/** A section's card, by its heading. */
export const section = (name: string) => within(screen.getByRole('region', { name }));
/** Waits until the change in flight has been answered: the open editor's choices are let go of. */
export const settled = () => waitFor(() => expect(screen.queryAllByRole('combobox').filter((box) => (box as HTMLSelectElement).disabled)).toEqual([]));
