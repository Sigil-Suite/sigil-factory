// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { type BrandingView } from '@sigil-factory/shared';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { applyBranding, BrandingProvider, ICON_MEDIA, useBranding } from './branding.js';
import { deriveAccents } from './colours.js';
import { Setup } from './screens/Setup.js';
import { SignIn } from './screens/SignIn.js';
import { deferred, fakeApi, refuse, type Answer } from './testing.js';
import { BrandLink, ShownThemeContext } from './ui.js';

/**
 * Where the deployment's name, logo and colour show outside the Branding card: the page
 * itself (the tab's title and icon, the accent colours), the header, the sign-in page and
 * the first-run page. Each is rendered inside the provider the app wraps everything in,
 * which reads the branding from the server. The card's own tests are in
 * `screens/Branding.test.tsx`.
 */

const LOGO_URL = '/api/branding/logo?v=0123456789abcdef';
const DARK_URL = '/api/branding/dark-logo?v=fedcba9876543210';
const NOTHING: BrandingView = { name: null, accent: null, logo: null, darkLogo: null };
const ACME: BrandingView = { name: 'Acme Forge', accent: '#1A73E8', logo: LOGO_URL, darkLogo: null };
/** Acme Forge with a logo for dark mode as well. */
const ACME_DARK: BrandingView = { ...ACME, darkLogo: DARK_URL };

/** Whether the provider has heard from the server yet, said on the page as the app's own busy state is. */
function Ready() {
  return <p role="status">{useBranding().ready ? 'Branding ready' : 'Waiting for branding'}</p>;
}

/** Renders a page inside the provider, as the app does, and waits until the branding has been read. */
const open = async (branding: Answer, page: ReactElement) => {
  const api = fakeApi({ 'GET /api/branding': branding });
  render(
    <BrandingProvider>
      {page}
      <Ready />
    </BrandingProvider>,
  );
  await screen.findByText('Branding ready');
  return api;
};

const signIn = <SignIn themeClass="sf" mode="system" onMode={() => undefined} available onSignedIn={() => undefined} />;
const setup = <Setup themeClass="sf" mode="system" onMode={() => undefined} onDone={() => undefined} />;
const header = (
  <header>
    <BrandLink />
  </header>
);

const style = (name: string) => document.documentElement.style.getPropertyValue(name);
const icon = () => document.querySelector('link[rel="icon"]')!;
/** Every tab icon of the page, in order, as its address and the light or dark it is for. */
const icons = () => [...document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')].map((link) => [link.getAttribute('href'), link.getAttribute('media')]);
/** A page shown in one theme, as the app shows every page in the theme it has worked out. */
const inTheme = (theme: 'light' | 'dark', page: ReactElement) => <ShownThemeContext.Provider value={theme}>{page}</ShownThemeContext.Provider>;

describe('the page', () => {
  it('takes the title, the icon and the accent colours of both themes from the branding', () => {
    applyBranding(document, ACME);

    const derived = deriveAccents('#1A73E8');
    expect(document.title).toBe('Acme Forge');
    expect(icon().getAttribute('href')).toBe(LOGO_URL);
    // The server says what kind of image the logo is.
    expect(icon().hasAttribute('type')).toBe(false);
    expect(style('--brand-accent')).toBe('#1A73E8');
    expect(style('--brand-accent-soft')).toBe(derived.light.accentSoft);
    expect(style('--brand-ramp-lo')).toBe(derived.light.rampLo);
    expect(style('--brand-on-accent')).toBe(derived.light.onAccent);
    expect(style('--brand-dark-accent')).toBe(derived.dark.accent);
    expect(style('--brand-dark-accent-soft')).toBe(derived.dark.accentSoft);
    expect(style('--brand-dark-ramp-lo')).toBe(derived.dark.rampLo);
    expect(style('--brand-dark-on-accent')).toBe(derived.dark.onAccent);
    // Nothing but the accent family: the stylesheet's own variables are not written here.
    expect(Array.from(document.documentElement.style).every((name) => name.startsWith('--brand-'))).toBe(true);
    expect(document.documentElement.style).toHaveLength(8);
    expect(document.querySelectorAll('link[rel="icon"]')).toHaveLength(1);
  });

  it('goes back to Sigil Factory when the branding is reset', () => {
    applyBranding(document, ACME);
    applyBranding(document, NOTHING);

    expect(document.title).toBe('Sigil Factory');
    expect(icon().getAttribute('href')).toBe('/favicon.svg');
    expect(icon().getAttribute('type')).toBe('image/svg+xml');
    expect(document.documentElement.style).toHaveLength(0);
    expect(document.querySelectorAll('link[rel="icon"]')).toHaveLength(1);
  });

  it('changes one of the three and leaves the others at their defaults', () => {
    applyBranding(document, { ...NOTHING, accent: '#0B8043' });

    expect(document.title).toBe('Sigil Factory');
    expect(icon().getAttribute('href')).toBe('/favicon.svg');
    expect(style('--brand-accent')).toBe('#0B8043');
    applyBranding(document, NOTHING);
  });

  it('gives a browser that is dark the logo for dark mode as the tab icon, and a light one the logo', () => {
    applyBranding(document, ACME_DARK);

    // The dark one first, so that a browser that reads no `media` takes the logo, the last.
    expect(icons()).toEqual([
      [DARK_URL, '(prefers-color-scheme: dark)'],
      [LOGO_URL, '(prefers-color-scheme: light)'],
    ]);
    expect(ICON_MEDIA).toEqual({ light: '(prefers-color-scheme: light)', dark: '(prefers-color-scheme: dark)' });
    expect([...document.querySelectorAll('link[rel="icon"]')].every((link) => !link.hasAttribute('type'))).toBe(true);

    // With the logo for dark mode removed, one icon again, for every browser.
    applyBranding(document, ACME);
    expect(icons()).toEqual([[LOGO_URL, null]]);
    applyBranding(document, NOTHING);
    expect(icons()).toEqual([['/favicon.svg', null]]);
  });

  it('gives a light browser the built-in mark where only dark mode has a logo of its own', () => {
    applyBranding(document, { ...NOTHING, darkLogo: DARK_URL });

    expect(icons()).toEqual([
      [DARK_URL, '(prefers-color-scheme: dark)'],
      ['/favicon.svg', '(prefers-color-scheme: light)'],
    ]);
    expect(document.querySelectorAll('link[rel="icon"]')[1]!.getAttribute('type')).toBe('image/svg+xml');
    applyBranding(document, NOTHING);
  });
});

describe('reading the branding', () => {
  it('asks once, with no session needed, and says when the answer is in', async () => {
    const pending = deferred<BrandingView>();
    const api = fakeApi({ 'GET /api/branding': () => pending.promise });
    render(
      <BrandingProvider>
        {header}
        <Ready />
      </BrandingProvider>,
    );

    // Until then the app shows nothing, so that no page shows one name and then another.
    expect(screen.getByRole('status').textContent).toBe('Waiting for branding');
    await act(async () => pending.resolve(ACME));

    expect(await screen.findByText('Branding ready')).toBeTruthy();
    expect(within(screen.getByRole('banner')).getByText('Acme Forge')).toBeTruthy();
    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual(['GET /api/branding']);
  });

  it('carries on as Sigil Factory when the branding cannot be read, and raises no alarm', async () => {
    await open(refuse(500, 'The database is busy.'), signIn);

    const form = within(screen.getByRole('heading', { name: 'Sign in' }).closest('form')!);
    expect(form.getByText('Sigil')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.title).toBe('Sigil Factory');
  });
});

describe('the sign-in page', () => {
  it('shows the deployment\'s name and logo to someone who is not signed in', async () => {
    const api = await open(ACME, signIn);

    const form = within(screen.getByRole('heading', { name: 'Sign in' }).closest('form')!);
    expect(form.getByText('Acme Forge')).toBeTruthy();
    expect(form.getByRole('img', { name: 'Acme Forge logo' }).getAttribute('src')).toBe(LOGO_URL);
    expect(screen.queryByText('Sigil')).toBeNull();
    expect(document.title).toBe('Acme Forge');
    expect(icon().getAttribute('href')).toBe(LOGO_URL);
    expect(style('--brand-accent')).toBe('#1A73E8');
    expect(api.unanswered).toEqual([]);
  });

  it('shows the logo for dark mode where the dark theme is showing, and the logo where the light one is', async () => {
    await open(ACME_DARK, inTheme('dark', signIn));

    const form = within(screen.getByRole('heading', { name: 'Sign in' }).closest('form')!);
    expect(form.getByRole('img', { name: 'Acme Forge logo' }).getAttribute('src')).toBe(DARK_URL);
  });

  it('is Sigil Factory, exactly as before, while nothing is set', async () => {
    await open(NOTHING, signIn);

    const form = within(screen.getByRole('heading', { name: 'Sign in' }).closest('form')!);
    expect(form.getByText('Sigil')).toBeTruthy();
    expect(form.getByText('Factory')).toBeTruthy();
    expect(form.queryByRole('img')).toBeNull();
    expect(document.title).toBe('Sigil Factory');
    expect(icon().getAttribute('href')).toBe('/favicon.svg');
    expect(document.documentElement.style).toHaveLength(0);
  });
});

describe('the first-run page', () => {
  it('is headed by the deployment\'s name and shows its logo', async () => {
    await open(ACME, setup);

    expect(screen.getByRole('heading', { name: 'Set up Acme Forge' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Acme Forge logo' }).getAttribute('src')).toBe(LOGO_URL);
    expect(document.title).toBe('Acme Forge');
  });

  it('shows the logo for dark mode where the dark theme is showing', async () => {
    await open(ACME_DARK, inTheme('dark', setup));

    expect(screen.getByRole('img', { name: 'Acme Forge logo' }).getAttribute('src')).toBe(DARK_URL);
  });

  it('is headed Set up Sigil Factory while nothing is set', async () => {
    await open(NOTHING, setup);

    expect(screen.getByRole('heading', { name: 'Set up Sigil Factory' })).toBeTruthy();
    expect(screen.queryByRole('img', { name: /logo$/ })).toBeNull();
  });
});

describe('the header', () => {
  it('shows the deployment\'s name and logo, in a link home named by the name alone', async () => {
    await open(ACME, header);

    const home = within(screen.getByRole('banner')).getByRole('link', { name: 'Acme Forge' });
    expect(home.getAttribute('href')).toBe('#/');
    expect(within(home).getByText('Acme Forge')).toBeTruthy();
    expect(within(home).getByRole('img', { name: 'Acme Forge logo' }).getAttribute('src')).toBe(LOGO_URL);
    expect(within(home).queryByText('Sigil')).toBeNull();
    expect(document.title).toBe('Acme Forge');
  });

  it('shows the logo of the theme that is showing: the logo for dark mode in the dark theme, where there is one', async () => {
    for (const [branding, theme, shown] of [
      [ACME_DARK, 'light', LOGO_URL],
      [ACME_DARK, 'dark', DARK_URL],
      // Without a logo for dark mode the logo is shown in both.
      [ACME, 'dark', LOGO_URL],
    ] as const) {
      await open(branding, inTheme(theme, header));

      const home = within(screen.getByRole('banner')).getByRole('link', { name: 'Acme Forge' });
      expect(within(home).getByRole('img', { name: 'Acme Forge logo' }).getAttribute('src'), `${theme} ${shown}`).toBe(shown);
      cleanup();
    }
  });

  it('shows the built-in mark in the light theme where only dark mode has a logo of its own', async () => {
    await open({ ...NOTHING, darkLogo: DARK_URL }, inTheme('light', header));

    expect(within(screen.getByRole('banner')).queryByRole('img')).toBeNull();
  });

  it('shows Sigil Factory, with the built-in mark, while nothing is set', async () => {
    await open(NOTHING, header);

    const home = within(screen.getByRole('banner')).getByRole('link', { name: 'Sigil Factory' });
    expect(home.getAttribute('href')).toBe('#/');
    expect(home.textContent).toBe('Sigil Factory');
    expect(within(home).queryByRole('img')).toBeNull();
  });

  it('changes at once when the Branding card hands over what was saved or reset, with no reload', async () => {
    /** Stands where the Branding card stands: inside the app, handing new branding to the rest of it. */
    function Handover({ label, branding }: { label: string; branding: BrandingView }) {
      const { setBranding } = useBranding();
      return (
        <button type="button" onClick={() => setBranding(branding)}>
          {label}
        </button>
      );
    }
    const api = await open(
      NOTHING,
      <>
        {header}
        <Handover label="Hand over what was saved" branding={ACME} />
        <Handover label="Hand over the reset" branding={NOTHING} />
      </>,
    );
    const shown = within(screen.getByRole('banner'));
    expect(shown.getByText('Sigil')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Hand over what was saved' }));

    expect(shown.getByText('Acme Forge')).toBeTruthy();
    expect(shown.getByRole('img', { name: 'Acme Forge logo' })).toBeTruthy();
    expect(document.title).toBe('Acme Forge');
    expect(style('--brand-accent')).toBe('#1A73E8');

    fireEvent.click(screen.getByRole('button', { name: 'Hand over the reset' }));

    expect(shown.getByText('Sigil')).toBeTruthy();
    expect(shown.queryByRole('img')).toBeNull();
    expect(document.title).toBe('Sigil Factory');
    expect(document.documentElement.style).toHaveLength(0);
    // The server was asked once, at the start, and not again.
    await waitFor(() => expect(api.sent('GET /api/branding')).toHaveLength(1));
  });
});
