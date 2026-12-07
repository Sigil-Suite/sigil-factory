// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { NotificationsView, ProjectSettingsView, RepoSettingsView, SettingsView, UserRole } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { expect } from 'vitest';
import { levelHref, SECTIONS, type Level, type Section } from '../settings-levels.js';
import { fakeApi, notificationsView, projectSettingsView, renderAs, repoSettingsView, RETENTION_ROUTES, settingsView, setupUser, type Answer } from '../testing.js';
import { useHashRoute } from '../ui.js';
import { Settings } from './Settings.js';

/**
 * What the tests of the Settings screen share, in `Settings.*.test.tsx`, one file for each
 * group of them so that they run side by side.
 */

// The tests here use the controls, so they are an administrator unless a test says who else is looking.
export const render = (ui: ReactElement) => renderAs('admin', ui);

export const repo = (over: Partial<RepoSettingsView> = {}): RepoSettingsView => repoSettingsView('sandbox-api', { verifyCommands: ['npm test'], ...over });
export const project = (over: Partial<ProjectSettingsView> = {}): ProjectSettingsView => projectSettingsView('Sandbox', [repo()], over);

/** One project that is on, with one repo that is on; two people may start jobs; one spending limit. */
export const settings = (over: Partial<Omit<SettingsView, 'factory'>> = {}): SettingsView =>
  settingsView({ organizationUrl: 'https://dev.azure.com/test-org', projects: [project()], factory: { allowedUsers: ['ana@example.com', 'bo@example.com'], maxCostPerJobUsd: 5 }, ...over });

/** What the Notifications section loads: the factory's channels, and a project's or a repo's own. */
export const notifications: NotificationsView = notificationsView();

/** The screen at the address the browser is at, as the app renders it, so that the links of the picker and of the sections change what is shown. */
export function AtAddress() {
  return <Settings route={useHashRoute()} />;
}

/** The three levels of the fixture. */
export const FACTORY_LEVEL: Level = { kind: 'factory' };
export const PROJECT_LEVEL: Level = { kind: 'project', project: 'Sandbox' };
export const REPO_LEVEL: Level = { kind: 'repo', project: 'Sandbox', repo: 'sandbox-api' };

/** The addresses of the Overviews of the three levels of the fixture. */
export const FACTORY = levelHref(FACTORY_LEVEL);
export const PROJECT = levelHref(PROJECT_LEVEL);
export const REPO = levelHref(REPO_LEVEL);

/** The address of a section of one of the levels of the fixture. */
export const at = (level: Level, section: Section) => levelHref(level, section);

/** The list of the sections of the level shown, and one of its links. */
export const sections = () => within(screen.getByRole('navigation', { name: /^Sections of / }));
export const sectionLink = (section: Section) => sections().getByRole('link', { name: SECTIONS[section] });

/** Waits until the section an address shows has loaded what it loads by itself: the channels of Notifications, Retention and Branding. */
const sectionLoaded = async (address: string) => {
  if (address.endsWith('/notifications')) {
    await screen.findByRole('button', { name: /^(Set up Slack|Replace Slack|Set the Slack channel here|Replace the Slack channel here)$/ });
  } else if (address.endsWith('/retention')) {
    await screen.findByRole('region', { name: 'Retention' });
  } else if (address.endsWith('/branding')) {
    await screen.findByRole('region', { name: 'Branding' });
  }
};

/** Renders the screen at an address with its settings loaded, and everything its section loads too. */
export const show = async (view: SettingsView = settings(), routes: Record<string, Answer> = {}, role: UserRole = 'admin', address: string = FACTORY) => {
  const api = fakeApi({ 'GET /api/settings': view, 'GET /api/notifications': notifications, ...RETENTION_ROUTES, ...routes });
  const user = setupUser();
  window.location.hash = address;
  renderAs(role, <AtAddress />);
  await screen.findByRole('navigation', { name: 'Levels' });
  await sectionLoaded(address);
  return { api, user };
};
export const showProject = (view?: SettingsView, routes?: Record<string, Answer>, role?: UserRole, section: Section = 'overview') => show(view, routes, role, at(PROJECT_LEVEL, section));
export const showRepo = (view?: SettingsView, routes?: Record<string, Answer>, role?: UserRole, section: Section = 'overview') => show(view, routes, role, at(REPO_LEVEL, section));

/** Chooses a section of the level shown from the list of sections, and waits until it is shown and has loaded. */
export const openSection = async (user: ReturnType<typeof setupUser>, section: Section) => {
  await user.click(sectionLink(section));
  await waitFor(() => expect(sectionLink(section).getAttribute('aria-current')).toBe('page'));
  await sectionLoaded(window.location.hash);
};

export const post = (path: string, body: unknown) => [{ method: 'POST', path, body }];
export const posts = (api: { calls: { method: string }[] }) => api.calls.filter((call) => call.method === 'POST');
export const button = (name: string) => screen.getByRole('button', { name });
export const toggle = (name: string) => screen.getByRole('switch', { name });
export const region = (name: string) => within(screen.getByRole('region', { name }));
/** The picker of levels, and one of its links. */
export const picker = () => within(screen.getByRole('navigation', { name: 'Levels' }));
export const level = (name: string) => picker().getByRole('link', { name });
/** What each row of a table says, cell by cell, without its heading row. */
export const rows = (table: HTMLElement) =>
  within(table)
    .getAllByRole('row')
    .map((row) => within(row).queryAllByRole('cell').map((cell) => cell.textContent))
    .filter((cells) => cells.length > 0);
export const tableOf = (name: string) => region(name).getByRole('table');
export const REFUSAL = 'Only an administrator may change settings.';
export const WATCH = 'Watch project Sandbox';
export const ALLOW = 'Allow the factory to work in sandbox-api';
/** Waits until the change in flight has been answered and the screen has let go of its controls. */
export const settled = (control: () => HTMLElement = () => button('Refresh from Azure DevOps')) => waitFor(() => expect(control()).toHaveProperty('disabled', false));
