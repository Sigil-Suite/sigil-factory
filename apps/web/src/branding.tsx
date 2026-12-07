// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { brandName, type BrandingView, type LogoTheme } from '@sigil-factory/shared';
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from './api.js';
import { brandVariables } from './colours.js';

/** The branding of a deployment that has set none of its own: the Sigil Factory name, mark and colour. */
export const DEFAULT_BRANDING: BrandingView = { name: null, accent: null, logo: null, darkLogo: null };

/**
 * The deployment's own name, logos and accent colour, kept in one place for the whole
 * dashboard. It is read once when the page opens, before anyone has signed in, because
 * the sign-in and first-run pages show it too; the Branding card puts the new values
 * here after a save or a reset, so the header changes without a reload.
 */
export interface Branding {
  branding: BrandingView;
  /** False until the server has answered, or failed to, so that a page does not show one name and then another. */
  ready: boolean;
  setBranding: (branding: BrandingView) => void;
}

// With no provider, as in a test of one screen, the dashboard is Sigil Factory.
export const BrandingContext = createContext<Branding>({ branding: DEFAULT_BRANDING, ready: true, setBranding: () => undefined });
export const useBranding = () => useContext(BrandingContext);

/** The tab icon the page is built with, in `index.html`. */
const BUILT_IN_ICON = { href: '/favicon.svg', type: 'image/svg+xml' };

/** The browser's own light or dark, which the tab strip the icon sits on is drawn in. */
export const ICON_MEDIA: Record<LogoTheme, string> = { light: '(prefers-color-scheme: light)', dark: '(prefers-color-scheme: dark)' };

/**
 * The tab's icons: the logo, or the built-in mark; and with a logo for dark mode, that one
 * for a browser that is dark, each link then saying which it is for. The dark one comes
 * first: a browser that does not read `media` mostly takes the last icon, which is then the logo.
 */
function tabIcons(page: Document, branding: BrandingView): HTMLLinkElement[] {
  const link = (href: string, media: string | null) => {
    const icon = page.createElement('link');
    icon.rel = 'icon';
    // The server says what kind of image a logo is; the page does not know. The built-in mark is an SVG.
    if (href === BUILT_IN_ICON.href) {
      icon.type = BUILT_IN_ICON.type;
    }
    icon.setAttribute('href', href);
    if (media) {
      icon.media = media;
    }
    return icon;
  };
  const light = branding.logo ?? BUILT_IN_ICON.href;
  return branding.darkLogo ? [link(branding.darkLogo, ICON_MEDIA.dark), link(light, ICON_MEDIA.light)] : [link(light, null)];
}

/**
 * Puts the branding on the page itself: the tab's title, the tab's icon, and the accent
 * colours. The colours go on the root element as `--brand-*` variables, which the
 * stylesheet reads in each theme with the built-in colour as the fallback, so only the
 * accent family changes and each person's light or dark choice still decides the rest.
 *
 * The tab's icon follows the browser's own light or dark, not the theme chosen on the
 * page: it is drawn on the browser's tab strip, not on the page.
 */
export function applyBranding(page: Document, branding: BrandingView): void {
  page.title = brandName(branding.name);
  for (const [variable, value] of Object.entries(brandVariables(branding.accent))) {
    if (value === null) {
      page.documentElement.style.removeProperty(variable);
    } else {
      page.documentElement.style.setProperty(variable, value);
    }
  }
  // Put in afresh, which is also what makes a browser notice that the icon changed.
  for (const old of page.querySelectorAll('link[rel="icon"]')) {
    old.remove();
  }
  page.head.append(...tabIcons(page, branding));
}

export function BrandingProvider({ children }: { children: ReactNode }) {
  const [branding, setBranding] = useState<BrandingView>(DEFAULT_BRANDING);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .get<BrandingView>('/api/branding')
      .then((loaded) => {
        if (!cancelled) {
          setBranding(loaded);
        }
      })
      // Branding is decoration: a server that cannot give it must not keep anyone from signing in.
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) {
          setReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // A layout effect, so the tab's title and icon and the accent colours change in the same
  // paint as the name on the page. A plain effect runs after the paint: the page showed the
  // new name in the old colours for a moment, and a test that read the title straight after
  // the name appeared failed now and then when the machine was busy.
  useLayoutEffect(() => applyBranding(document, branding), [branding]);

  const value = useMemo(() => ({ branding, ready, setBranding }), [branding, ready]);
  return <BrandingContext.Provider value={value}>{children}</BrandingContext.Provider>;
}
