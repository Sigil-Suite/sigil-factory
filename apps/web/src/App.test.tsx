// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { BrandingView, FactoryVersionView, Overview, SessionView, UserRole } from '@sigil-factory/shared';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import { fakeApi, refuse, settingsView, setupUser, systemScheme, type Answer } from './testing.js';

const overview: Overview = { running: 0, waiting: 0, queued: 0, succeededToday: 0, failedToday: 0, spendTodayUsd: 0, referenceSuiteSpendTodayUsd: 0, concurrency: 2, paused: false, drain: null, factory: { running: true, reason: null }, lastPollAt: null, timeZone: 'UTC', timeZoneSet: true };
const session = (role: UserRole): SessionView => ({ username: 'ana', role, available: true, setupNeeded: false });

/** The app signed in as `role`, at an address, with what the Jobs screen and the top bar read. */
const open = async (role: UserRole, at = '#/', routes: Record<string, Answer> = {}) => {
  window.location.hash = at;
  const api = fakeApi({
    'GET /api/branding': { name: null, accent: null, logo: null, darkLogo: null },
    'GET /api/auth/session': session(role),
    'GET /api/overview': overview,
    'GET /api/version': { version: '1.2.0', commit: 'bb8b4256c0ffee' } satisfies FactoryVersionView,
    'GET /api/jobs': { jobs: [], total: 0 },
    'GET /api/settings': settingsView(),
    'GET /api/setup/status': { organization: true, azureDevOpsToken: true, claudeCredential: true, allowedUser: true, repoEnabled: true, complete: true, factory: { running: true, reason: null } },
    ...routes,
  });
  render(<App />);
  await screen.findByRole('navigation', { name: 'Main' });
  return api;
};
const bar = () => within(screen.getByRole('navigation', { name: 'Main' }));
const current = () => bar().getAllByRole('link').filter((link) => link.getAttribute('aria-current') === 'page').map((link) => link.textContent);
/**
 * Moves to an address as the browser would, inside `act`, and lets the requests the new screen
 * starts answer inside it too: an answer landing later, while a `findBy` waits, would update the
 * page outside `act` (seen as "not configured to support act(...)" under the coverage run's load).
 */
const go = (hash: string) =>
  act(async () => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

describe('App', () => {
  it('shows the top bar with every place, the one the address belongs to marked, and who is signed in', async () => {
    await open('operator');

    expect(bar().getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Jobs', '#/'],
      ['Work items', '#/work-items'],
      ['Analytics', '#/analytics'],
      ['Health', '#/queue'],
      ['Settings', '#/settings'],
      ['Audit', '#/audit'],
    ]);
    expect(current()).toEqual(['Jobs']);
    expect(screen.getByRole('heading', { name: 'Jobs', level: 1 })).toBeTruthy();
    expect(screen.getByTitle('Signed in as ana, operator').textContent).toBe('anaOperator');
    expect(await screen.findByText('Poller running')).toBeTruthy();
  });

  it("shows the factory's version and short commit on every screen, to a viewer too", async () => {
    await open('viewer', '#/', { 'GET /api/credentials': refuse(500, 'The credentials could not be read.') });
    expect(await screen.findByText('Sigil Factory 1.2.0 · bb8b425')).toBeTruthy();
    expect(await screen.findByText('Poller running')).toBeTruthy();

    await go('#/credentials');
    expect(await screen.findByRole('heading', { name: 'Credentials', level: 1 })).toBeTruthy();
    expect(screen.getByText('Sigil Factory 1.2.0 · bb8b425')).toBeTruthy();
  });

  it('shows the version alone when the factory has no commit, and nothing when it does not know its version', async () => {
    await open('operator', '#/', { 'GET /api/version': { version: '1.2.0', commit: null } satisfies FactoryVersionView });
    expect(await screen.findByText('Sigil Factory 1.2.0')).toBeTruthy();
    expect(await screen.findByText('Poller running')).toBeTruthy();
  });

  it('shows no version when the factory does not say one', async () => {
    const api = await open('operator', '#/', { 'GET /api/version': { version: null, commit: null } satisfies FactoryVersionView });
    expect(await screen.findByText('Poller running')).toBeTruthy();
    expect(api.sent('GET /api/version')).toHaveLength(1);
    expect(screen.queryByText(/Sigil Factory \d/)).toBeNull();
  });

  it('shows the screen of each address, and marks its place in the bar', async () => {
    await open('admin', '#/', { 'GET /api/credentials': refuse(500, 'The credentials could not be read.') });
    // The first screen's own reads answered, so none of them lands during what follows.
    expect(await screen.findByText('Poller running')).toBeTruthy();

    await go('#/credentials');
    expect(await screen.findByRole('heading', { name: 'Credentials', level: 1 })).toBeTruthy();
    expect(current()).toEqual(['Settings']);
    await go('#/nowhere');
    expect(await screen.findByRole('heading', { name: 'Jobs', level: 1 })).toBeTruthy();
    expect(current()).toEqual([]);
  });

  it('shows a drain under the top bar on every screen, and says Draining in it', async () => {
    // A deadline far ahead, since the clock here is the real one.
    const drain = { startedAt: Date.UTC(2099, 0, 1, 9, 42), deadline: Date.UTC(2099, 0, 1, 10, 12), by: 'ana', reason: 'Upgrade' };
    await open('viewer', '#/', { 'GET /api/overview': { ...overview, running: 2, drain }, 'GET /api/credentials': refuse(500, 'The credentials could not be read.') });

    const banner = await screen.findByRole('status', { name: 'Drain' });
    expect(banner.textContent).toContain('Draining: 2 jobs finishing before a stop (deadline 10:12)');
    expect(screen.getByText('Draining').closest('a')?.getAttribute('href')).toBe('#/queue');
    expect(screen.queryByText('Poller running')).toBeNull();

    await go('#/credentials');
    expect(await screen.findByRole('heading', { name: 'Credentials', level: 1 })).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Drain' }).textContent).toContain('Draining: 2 jobs finishing before a stop');
  });

  it('shows a viewer the Jobs screen at the address of the Users screen, under Settings in the bar', async () => {
    await open('viewer', '#/users');

    expect(screen.getByRole('heading', { name: 'Jobs', level: 1 })).toBeTruthy();
    expect(current()).toEqual(['Settings']);
  });

  it('signs out, and shows the sign-in page', async () => {
    const api = await open('viewer', '#/', { 'POST /api/auth/sign-out': { signedOut: true } });
    const user = setupUser();

    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
    expect(api.sent('POST /api/auth/sign-out')).toHaveLength(1);
  });

  it('says so when the server cannot be reached', async () => {
    fakeApi({ 'GET /api/branding': { name: null, accent: null, logo: null, darkLogo: null }, 'GET /api/auth/session': refuse(502, 'Bad gateway.') });
    render(<App />);

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('The factory server cannot be reached: Bad gateway.'));
  });

  describe('the logo in the header', () => {
    const LOGO_URL = '/api/branding/logo?v=0123456789abcdef';
    const DARK_URL = '/api/branding/dark-logo?v=fedcba9876543210';
    const both: BrandingView = { name: 'Acme Forge', accent: null, logo: LOGO_URL, darkLogo: DARK_URL };
    const shownLogo = () => within(screen.getByRole('banner')).getByRole('img', { name: 'Acme Forge logo' }).getAttribute('src');

    it('follows the theme chosen in the header, and with System the system as it changes', async () => {
      const changeSystem = systemScheme('light');
      await open('viewer', '#/', { 'GET /api/branding': both });
      const user = setupUser();

      expect(shownLogo()).toBe(LOGO_URL);
      await user.click(screen.getByRole('button', { name: 'Dark' }));
      expect(shownLogo()).toBe(DARK_URL);
      await user.click(screen.getByRole('button', { name: 'Light' }));
      expect(shownLogo()).toBe(LOGO_URL);

      await user.click(screen.getByRole('button', { name: 'System' }));
      expect(shownLogo()).toBe(LOGO_URL);
      changeSystem('dark');
      expect(shownLogo()).toBe(DARK_URL);
      // Light chosen wins over a system that is dark, as the colours do.
      await user.click(screen.getByRole('button', { name: 'Light' }));
      expect(shownLogo()).toBe(LOGO_URL);
      localStorage.removeItem('sf-theme');
    });

    it('opens in the dark theme with the logo for dark mode when the system is dark', async () => {
      systemScheme('dark');
      await open('viewer', '#/', { 'GET /api/branding': both });

      expect(shownLogo()).toBe(DARK_URL);
    });

    it('is the logo of the theme on the sign-in page as well', async () => {
      systemScheme('dark');
      const api = fakeApi({ 'GET /api/branding': both, 'GET /api/auth/session': { username: null, role: null, available: true, setupNeeded: false } satisfies SessionView });
      render(<App />);

      const form = within((await screen.findByRole('heading', { name: 'Sign in' })).closest('form')!);
      expect(form.getByRole('img', { name: 'Acme Forge logo' }).getAttribute('src')).toBe(DARK_URL);
      // Nothing about the factory is asked for, or shown, before sign-in.
      expect(api.sent('GET /api/version')).toEqual([]);
    });
  });

  it('remembers the theme chosen in this browser', async () => {
    await open('viewer');
    const user = setupUser();

    await user.click(screen.getByRole('button', { name: 'Dark' }));

    expect(screen.getByRole('button', { name: 'Dark' }).getAttribute('aria-pressed')).toBe('true');
    expect(localStorage.getItem('sf-theme')).toBe('dark');
    localStorage.removeItem('sf-theme');
  });
});
