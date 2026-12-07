// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * Branding: a deployment's own name, logo and accent colour. Everything here is a pure
 * function, shared so that the server's validation and the dashboard's form cannot
 * disagree: the name's rules, the hex colour, and what counts as a logo. The colours
 * derived from the accent are the dashboard's alone, in `apps/web/src/colours.ts`.
 */

/** What the factory is called until a deployment gives it a name of its own. */
export const DEFAULT_BRAND_NAME = 'Sigil Factory';
export const MAX_BRAND_NAME_CHARS = 60;
/** The longest line a deployment may have added under the comments the factory posts. */
export const MAX_SIGNATURE_CHARS = 200;
/** How the signature line begins wherever it is shown: a dash and a space. The factory knows its own signature lines by it. */
export const SIGNATURE_LEAD = '\u2014 ';
/** The largest logo, measured on the image's own bytes. */
export const MAX_LOGO_BYTES = 256 * 1024;

/**
 * What anyone may read, signed in or not, because the sign-in page shows it. Each is null
 * while the deployment has not set it, which means the Sigil Factory default.
 */
export interface BrandingView {
  name: string | null;
  /** `#RRGGBB`, in capitals. */
  accent: string | null;
  /** The address of the logo, with a version that changes when the logo does. It is the logo for the light theme, and for the dark one too while there is no logo for dark mode. */
  logo: string | null;
  /** The address of the logo for dark mode, with a version of its own. Null while there is none, and then `logo` is shown in the dark theme as well. */
  darkLogo: string | null;
}

/**
 * The branding as the settings give it to someone who is signed in: what anyone may read,
 * and the signature line under the factory's comments in Azure DevOps, which the sign-in
 * page has no use for. Null while the deployment has set none.
 */
export interface BrandingSettingsView extends BrandingView {
  signature: string | null;
}

/** The name to show: the deployment's own, or Sigil Factory. */
export const brandName = (name: string | null | undefined): string => name ?? DEFAULT_BRAND_NAME;

export type BrandParsed<T> = { ok: true; value: T } | { ok: false; error: string };

// Control characters, the line and paragraph separators, and the marks that reorder text.
const NOT_IN_A_NAME = /[\p{Cc}\p{Zl}\p{Zp}\u{202A}-\u{202E}\u{2066}-\u{2069}]/u;

/** One line of plain text as typed: trimmed, null when nothing is left, refused when it is too long or is not one plain line. */
function parseLine(typed: string, what: string, most: number): BrandParsed<string | null> {
  const line = typed.trim();
  if (line === '') {
    return { ok: true, value: null };
  }
  if (NOT_IN_A_NAME.test(line)) {
    return { ok: false, error: `The ${what} must be one line of plain text, with no line breaks or control characters.` };
  }
  if ([...line].length > most) {
    return { ok: false, error: `The ${what} can be at most ${most} characters.` };
  }
  return { ok: true, value: line };
}

/**
 * A name as typed, made ready to store: trimmed, and null when nothing is left, which
 * means the default. Refused when it is too long or holds a line break or another
 * control character.
 */
export const parseBrandName = (typed: string): BrandParsed<string | null> => parseLine(typed, 'name', MAX_BRAND_NAME_CHARS);

/**
 * A signature as typed, made ready to store, by the same rules as the name with a longer
 * limit: trimmed, and null when nothing is left, which means no signature.
 */
export const parseSignature = (typed: string): BrandParsed<string | null> => parseLine(typed, 'signature', MAX_SIGNATURE_CHARS);

/** A colour as typed, as `#RRGGBB` in capitals; null when nothing was typed, which means the default. */
export function parseAccent(typed: string): BrandParsed<string | null> {
  const text = typed.trim();
  if (text === '') {
    return { ok: true, value: null };
  }
  const match = /^#?([0-9a-f]{6})$/i.exec(text);
  if (!match) {
    return { ok: false, error: 'Give the colour as six hex digits, such as #1A73E8.' };
  }
  return { ok: true, value: `#${match[1]!.toUpperCase()}` };
}

// Logo

/**
 * A deployment may have two logos: the logo, which is the light theme's, and a logo for dark
 * mode. Each is stored, served, checked and changed the same way, at addresses of its own.
 */
export const LOGO_THEMES = ['light', 'dark'] as const;
export type LogoTheme = (typeof LOGO_THEMES)[number];

/** What each logo is called wherever it is named: in a refusal, on the Branding card. */
export const LOGO_NAMES: Record<LogoTheme, string> = { light: 'logo', dark: 'logo for dark mode' };

/**
 * Where each logo is read, stored and removed. `read` is public, as the sign-in page shows it
 * (`isPublicRead` in `roles.ts`); `store` and `remove` are settings changes, for administrators.
 */
export const LOGO_ROUTES: Record<LogoTheme, { read: string; store: string; remove: string }> = {
  light: { read: '/api/branding/logo', store: '/api/settings/branding/logo', remove: '/api/settings/branding/logo/remove' },
  dark: { read: '/api/branding/dark-logo', store: '/api/settings/branding/dark-logo', remove: '/api/settings/branding/dark-logo/remove' },
};

/** The logo to show in a theme: in the dark theme the logo for dark mode where there is one, and otherwise the logo. Null for the built-in mark. */
export const logoFor = (branding: Pick<BrandingView, 'logo' | 'darkLogo'>, theme: LogoTheme): string | null => (theme === 'dark' ? (branding.darkLogo ?? branding.logo) : branding.logo);

export const LOGO_TYPES = ['png', 'jpeg', 'webp'] as const;
export type LogoType = (typeof LOGO_TYPES)[number];
/** The content type each kind of logo is served with. It follows from the bytes, never from what the upload called itself. */
export const LOGO_CONTENT_TYPES: Record<LogoType, string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

const startsWith = (bytes: Uint8Array, signature: number[], at = 0) => signature.every((byte, index) => bytes[at + index] === byte);

/** What kind of image the bytes are, by the signature every file of that kind starts with; null for anything else. */
export function sniffImageType(bytes: Uint8Array): LogoType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'png';
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return 'jpeg';
  }
  // RIFF, four bytes of length, then WEBP.
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return 'webp';
  }
  return null;
}

const kilobytes = (bytes: number) => Math.ceil(bytes / 1024);

/** Why a number of bytes is too many for a logo, or null when it is not. The refusal names the logo of `theme`. */
export const logoSizeProblem = (bytes: number, theme: LogoTheme = 'light'): string | null =>
  bytes > MAX_LOGO_BYTES ? `The ${LOGO_NAMES[theme]} is ${kilobytes(bytes).toLocaleString('en-US')} KB. The most a logo can be is ${MAX_LOGO_BYTES / 1024} KB.` : null;

/** Checks a file offered as the logo of `theme`: its size, and its kind as its first bytes show it. Both logos are held to the same rules. */
export function checkLogo(bytes: Uint8Array, theme: LogoTheme = 'light'): BrandParsed<LogoType> {
  const what = LOGO_NAMES[theme];
  if (bytes.length === 0) {
    return { ok: false, error: `The file for the ${what} is empty.` };
  }
  const tooBig = logoSizeProblem(bytes.length, theme);
  if (tooBig) {
    return { ok: false, error: tooBig };
  }
  const type = sniffImageType(bytes);
  if (!type) {
    return { ok: false, error: `The ${what} must be a PNG, JPEG or WebP image. This file does not start as one of those does, whatever its name says. SVG is not accepted.` };
  }
  return { ok: true, value: type };
}
