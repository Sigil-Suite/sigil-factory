// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * The dashboard's colours, written down once: every colour of the light and the dark theme,
 * the built-in accent, and the accent family derived from a deployment's own colour, with
 * its contrast. The stylesheet's colour variables are made from `PALETTE` at build time
 * (`paletteCss`, through the plugin in `vite.config.ts`), so the Branding card's preview and
 * its contrast check measure the colours the page is drawn in. Imports nothing, so the
 * build's configuration can load it.
 */

export type Rgb = [number, number, number];

/** The red, green and blue of a `#RRGGBB` colour, each 0 to 255. */
export function rgbOf(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

export function hexOf(rgb: Rgb): string {
  return `#${rgb.map((channel) => Math.min(255, Math.max(0, Math.round(channel))).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

/** `share` of `colour` laid over `base`: 0 gives the base, 1 the colour. */
export function mix(colour: string, base: string, share: number): string {
  const [from, to] = [rgbOf(base), rgbOf(colour)];
  return hexOf([0, 1, 2].map((index) => from[index]! + (to[index]! - from[index]!) * share) as Rgb);
}

/** Relative luminance as WCAG 2 defines it, 0 for black to 1 for white. */
export function luminance(hex: string): number {
  const [red, green, blue] = rgbOf(hex).map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** The WCAG contrast ratio of two colours, from 1 (the same) to 21 (black on white). */
export function contrastRatio(one: string, other: string): number {
  const [lighter, darker] = [luminance(one), luminance(other)].sort((a, b) => b - a) as [number, number];
  return (lighter + 0.05) / (darker + 0.05);
}

/** The lightness the dark theme's accent is raised to; the built-in one (#DB8FDB) has it. */
export const DARK_ACCENT_LIGHTNESS = 0.71;

/** The same hue and saturation at `lightness` (0 to 1) or lighter: a colour already lighter is left as it is. */
export function lighten(hex: string, lightness: number): string {
  const [red, green, blue] = rgbOf(hex).map((channel) => channel / 255) as Rgb;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const now = (max + min) / 2;
  if (now >= lightness) {
    return hex.toUpperCase();
  }
  const spread = max - min;
  if (spread === 0) {
    return hexOf([lightness * 255, lightness * 255, lightness * 255]);
  }
  const saturation = spread / (1 - Math.abs(2 * now - 1));
  const sixth = max === red ? ((green - blue) / spread + 6) % 6 : max === green ? (blue - red) / spread + 2 : (red - green) / spread + 4;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const second = chroma * (1 - Math.abs((sixth % 2) - 1));
  const floor = lightness - chroma / 2;
  const [r, g, b] = sixth < 1 ? [chroma, second, 0] : sixth < 2 ? [second, chroma, 0] : sixth < 3 ? [0, chroma, second] : sixth < 4 ? [0, second, chroma] : sixth < 5 ? [second, 0, chroma] : [chroma, 0, second];
  return hexOf([(r + floor) * 255, (g + floor) * 255, (b + floor) * 255]);
}

export const THEMES = ['light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

/** Every colour of a theme except the accent family. Each is the CSS variable of its name in kebab case: `okSoft` is `--ok-soft`. */
export interface ThemeColours {
  /** The page behind the cards. */
  bg: string;
  /** A card, the top bar, a box to type in. */
  surface: string;
  /** A table's head, a button under the pointer. */
  tint: string;
  ink: string;
  muted: string;
  line: string;
  bar: string;
  ok: string;
  okSoft: string;
  warn: string;
  warnSoft: string;
  bad: string;
  badSoft: string;
  idle: string;
  idleSoft: string;
  code: string;
  /** A control that is switched off. */
  offBg: string;
  offInk: string;
  offLine: string;
}

/** The colours of each theme. Branding never changes these, only the accent family. */
export const PALETTE: Record<Theme, ThemeColours> = {
  light: {
    bg: '#F4F4F5',
    surface: '#FFFFFF',
    tint: '#F0F0F1',
    ink: '#1C1C1E',
    muted: '#5C5C63',
    line: '#DDDDE0',
    bar: '#55555C',
    ok: '#1B6B45',
    okSoft: '#E3F2EA',
    warn: '#8A4B00',
    warnSoft: '#FAECD8',
    bad: '#B3261E',
    badSoft: '#FBE6E4',
    idle: '#5C5C63',
    idleSoft: '#EBEBED',
    code: '#F2F2F3',
    offBg: '#EDEDEF',
    offInk: '#8C8C93',
    offLine: '#E4E4E7',
  },
  dark: {
    bg: '#161617',
    surface: '#1F1F21',
    tint: '#262628',
    ink: '#EDEDEF',
    muted: '#A6A6AD',
    line: '#36363A',
    bar: '#B4B4BC',
    ok: '#7FD4A6',
    okSoft: '#173024',
    warn: '#F2B36B',
    warnSoft: '#3A2A12',
    bad: '#FF9C94',
    badSoft: '#3D1B1A',
    idle: '#A6A6AD',
    idleSoft: '#2B2B2E',
    code: '#1A1A1C',
    offBg: '#1B1B1D',
    offInk: '#6F6F76',
    offLine: '#2C2C30',
  },
};

/** The accent family: the only colours branding changes. */
export interface AccentSet {
  /** `--accent`: links under the pointer, the primary button, the selected tab. */
  accent: string;
  /** `--accent-soft`: the background of something selected. */
  accentSoft: string;
  /** `--ramp-lo`: the pale end of a scale that ends at the accent. */
  rampLo: string;
  /** `--on-accent`: text and marks on the accent. */
  onAccent: string;
}

/** The built-in accent family of each theme. */
export const DEFAULT_ACCENTS: Record<Theme, AccentSet> = {
  light: { accent: '#800080', accentSoft: '#F5E6F5', rampLo: '#EBD3EB', onAccent: '#FFFFFF' },
  dark: { accent: '#DB8FDB', accentSoft: '#3A1F3A', rampLo: '#4A2B4A', onAccent: '#2A0A2A' },
};

const WHITE = '#FFFFFF';
const NEAR_BLACK = '#161617';
/** How much of the accent is laid over the surface for `--accent-soft` and `--ramp-lo`. */
const SHARES: Record<Theme, { soft: number; ramp: number }> = { light: { soft: 0.1, ramp: 0.18 }, dark: { soft: 0.15, ramp: 0.23 } };

/** White or near-black, whichever is easier to read on `colour`. */
export const readableOn = (colour: string): string => (contrastRatio(WHITE, colour) >= contrastRatio(NEAR_BLACK, colour) ? WHITE : NEAR_BLACK);

/**
 * Everything derived from the one chosen colour. The light theme uses the colour as it
 * is; the dark theme uses the same hue, lightened so that it shows on a dark surface.
 * The soft colours are the accent laid thinly over the theme's surface.
 */
export function deriveAccents(chosen: string): Record<Theme, AccentSet> {
  const of = (theme: Theme, accent: string): AccentSet => ({
    accent,
    accentSoft: mix(accent, PALETTE[theme].surface, SHARES[theme].soft),
    rampLo: mix(accent, PALETTE[theme].surface, SHARES[theme].ramp),
    onAccent: readableOn(accent),
  });
  return { light: of('light', chosen.toUpperCase()), dark: of('dark', lighten(chosen, DARK_ACCENT_LIGHTNESS)) };
}

/** The accent family in force: derived from the chosen colour, or the built-in one. */
export const accentsFor = (chosen: string | null): Record<Theme, AccentSet> => (chosen === null ? DEFAULT_ACCENTS : deriveAccents(chosen));

/** The least contrast against the surface at which text in the accent is easy to read (WCAG AA). */
export const MIN_ACCENT_CONTRAST = 4.5;

/** The themes in which the accent derived from `chosen` is hard to read on the surface, with the ratio in each. */
export function accentContrastProblems(chosen: string): { theme: Theme; ratio: number }[] {
  const derived = deriveAccents(chosen);
  return THEMES.map((theme) => ({ theme, ratio: contrastRatio(derived[theme].accent, PALETTE[theme].surface) })).filter((found) => found.ratio < MIN_ACCENT_CONTRAST);
}

/** A contrast problem in a sentence. It is a warning: the colour can still be saved. */
export const accentContrastText = (problem: { theme: Theme; ratio: number }): string =>
  `In the ${problem.theme} theme this colour has a contrast of ${problem.ratio.toFixed(1)}:1 against the background, under the ${MIN_ACCENT_CONTRAST}:1 that makes text easy to read.`;

/** `okSoft` as the name of its CSS variable, `--ok-soft`. */
const variable = (key: string) => `--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;

/** One accent family as the CSS variables the dashboard's stylesheet reads. */
export const accentVariables = (set: AccentSet): Record<string, string> => Object.fromEntries(Object.entries(set).map(([key, value]) => [variable(key), value]));

/** What the variables branding sets for a theme begin with: `--brand-accent`, `--brand-dark-accent`. */
const BRAND_PREFIX: Record<Theme, string> = { light: '--brand-', dark: '--brand-dark-' };

/**
 * The variables set on the page for a chosen colour, or each as null to take them off
 * again. The stylesheet reads `--brand-*` in the light theme and `--brand-dark-*` in the
 * dark one, each falling back to the built-in colour, so whichever theme a person has
 * chosen, or their system has, picks the right set.
 */
export function brandVariables(chosen: string | null): Record<string, string | null> {
  const derived = chosen === null ? null : deriveAccents(chosen);
  return Object.fromEntries(THEMES.flatMap((theme) => Object.keys(DEFAULT_ACCENTS[theme]).map((key) => [`${BRAND_PREFIX[theme]}${variable(key).slice(2)}`, derived?.[theme][key as keyof AccentSet] ?? null])));
}

/** A theme's colour variables, as the declarations of a CSS rule. The accent family reads the branding's variable first, with the built-in colour as the fallback. */
function declarations(theme: Theme): string {
  const colours = Object.entries(PALETTE[theme]).map(([key, value]) => `${variable(key)}:${value}`);
  const accents = Object.entries(DEFAULT_ACCENTS[theme]).map(([key, value]) => `${variable(key)}:var(${BRAND_PREFIX[theme]}${variable(key).slice(2)},${value})`);
  return [...colours, ...accents].join(';');
}

/**
 * The stylesheet's colour variables: the light theme on `.sf`, and the dark theme both where
 * it is chosen (`.sf.dark`) and where the system asks for it and light is not chosen.
 */
export function paletteCss(): string {
  return [`.sf{${declarations('light')}}`, `.sf.dark{${declarations('dark')}}`, `@media (prefers-color-scheme: dark){.sf:not(.light){${declarations('dark')}}}`, ''].join('\n');
}
