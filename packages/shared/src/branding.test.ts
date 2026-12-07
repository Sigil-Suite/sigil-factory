// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { MAX_SIGNATURE_CHARS, SIGNATURE_LEAD, brandName, checkLogo, LOGO_ROUTES, logoFor, logoSizeProblem, MAX_LOGO_BYTES, parseAccent, parseBrandName, parseSignature, sniffImageType } from './branding.js';

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const WEBP = [0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50];
const bytes = (start: number[], length = 64) => Uint8Array.from({ length }, (_, index) => start[index] ?? 0);
const text = (value: string) => Uint8Array.from(value, (char) => char.charCodeAt(0));

describe('the name', () => {
  it('is Sigil Factory until a deployment gives its own', () => {
    expect(brandName(null)).toBe('Sigil Factory');
    expect(brandName(undefined)).toBe('Sigil Factory');
    expect(brandName('Acme Forge')).toBe('Acme Forge');
  });

  it('is trimmed, and nothing at all means the default', () => {
    expect(parseBrandName('  Acme Forge  ')).toEqual({ ok: true, value: 'Acme Forge' });
    expect(parseBrandName('')).toEqual({ ok: true, value: null });
    expect(parseBrandName('   ')).toEqual({ ok: true, value: null });
  });

  it('may be 60 characters and no more, counting a character outside the basic plane once', () => {
    expect(parseBrandName('x'.repeat(60))).toEqual({ ok: true, value: 'x'.repeat(60) });
    expect(parseBrandName(String.fromCodePoint(0x1f3ed).repeat(60)).ok).toBe(true);
    expect(parseBrandName('x'.repeat(61))).toEqual({ ok: false, error: 'The name can be at most 60 characters.' });
  });

  it('is refused with a line break, a control character or a mark that reorders text', () => {
    for (const name of ['Acme\nForge', 'Acme\tForge', 'Acme\0', ...[0x7f, 0x85, 0x2028, 0x2029, 0x202e, 0x2066].map((code) => `Acme${String.fromCodePoint(code)}Forge`)]) {
      expect(parseBrandName(name), JSON.stringify(name)).toEqual({ ok: false, error: 'The name must be one line of plain text, with no line breaks or control characters.' });
    }
    // Letters of any language, digits and punctuation are all a name.
    expect(parseBrandName('Acme & Co. (R&D) 2 ' + String.fromCodePoint(0xe9, 0x4e2d))).toEqual({ ok: true, value: 'Acme & Co. (R&D) 2 ' + String.fromCodePoint(0xe9, 0x4e2d) });
  });
});

describe('the signature', () => {
  it('is trimmed, and nothing at all means none', () => {
    expect(parseSignature('  Questions to the platform team  ')).toEqual({ ok: true, value: 'Questions to the platform team' });
    expect(parseSignature('')).toEqual({ ok: true, value: null });
    expect(parseSignature(' \t ')).toEqual({ ok: true, value: null });
  });

  it('may be 200 characters and no more, counting a character outside the basic plane once', () => {
    expect(MAX_SIGNATURE_CHARS).toBe(200);
    expect(parseSignature('x'.repeat(200))).toEqual({ ok: true, value: 'x'.repeat(200) });
    expect(parseSignature(String.fromCodePoint(0x1f3ed).repeat(200)).ok).toBe(true);
    expect(parseSignature('x'.repeat(201))).toEqual({ ok: false, error: 'The signature can be at most 200 characters.' });
  });

  it('is refused with a line break, a control character or a mark that reorders text, as a name is', () => {
    for (const signature of ['one\ntwo', 'one\r\ntwo', 'one\ttwo', 'one\0', ...[0x7f, 0x85, 0x2028, 0x2029, 0x202e, 0x2066].map((code) => `one${String.fromCodePoint(code)}two`)]) {
      expect(parseSignature(signature), JSON.stringify(signature)).toEqual({ ok: false, error: 'The signature must be one line of plain text, with no line breaks or control characters.' });
    }
    // Punctuation is text here: it is made harmless where the signature is written into a comment.
    expect(parseSignature('[x](y) <b>_z_</b> & # - `c`')).toEqual({ ok: true, value: '[x](y) <b>_z_</b> & # - `c`' });
  });

  it('begins, wherever it is shown, with a dash and a space', () => {
    expect(SIGNATURE_LEAD).toBe(`${String.fromCodePoint(0x2014)} `);
  });
});

describe('the accent colour', () => {
  it('is six hex digits, read in either case, with or without the hash', () => {
    expect(parseAccent('#1a73e8')).toEqual({ ok: true, value: '#1A73E8' });
    expect(parseAccent(' 1A73E8 ')).toEqual({ ok: true, value: '#1A73E8' });
    expect(parseAccent('')).toEqual({ ok: true, value: null });
    expect(parseAccent('  ')).toEqual({ ok: true, value: null });
  });

  it('is refused in any other form', () => {
    for (const typed of ['#FFF', '#1A73E8FF', 'purple', '#GGGGGG', 'rgb(1,2,3)', '##1A73E8', '#1A73E']) {
      expect(parseAccent(typed), typed).toEqual({ ok: false, error: 'Give the colour as six hex digits, such as #1A73E8.' });
    }
  });
});

describe('the logo', () => {
  it('is told by its first bytes', () => {
    expect(sniffImageType(bytes(PNG))).toBe('png');
    expect(sniffImageType(bytes(JPEG))).toBe('jpeg');
    expect(sniffImageType(bytes(WEBP))).toBe('webp');
  });

  it('is nothing else, whatever it resembles', () => {
    expect(sniffImageType(text('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(sniffImageType(text('<?xml version="1.0"?><svg/>'))).toBeNull();
    expect(sniffImageType(text('GIF89a'))).toBeNull();
    expect(sniffImageType(text('<!doctype html><script>alert(1)</script>'))).toBeNull();
    // A RIFF file that is not WebP, a signature cut short, and no bytes at all.
    expect(sniffImageType(bytes([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]))).toBeNull();
    expect(sniffImageType(Uint8Array.from(PNG.slice(0, 7)))).toBeNull();
    expect(sniffImageType(Uint8Array.from([0xff, 0xd8]))).toBeNull();
    expect(sniffImageType(new Uint8Array())).toBeNull();
    // The signature somewhere other than the start does not count.
    expect(sniffImageType(Uint8Array.from([0, ...PNG]))).toBeNull();
  });

  it('may be 256 KB and no more', () => {
    expect(MAX_LOGO_BYTES).toBe(262_144);
    expect(logoSizeProblem(MAX_LOGO_BYTES)).toBeNull();
    expect(logoSizeProblem(MAX_LOGO_BYTES + 1)).toBe('The logo is 257 KB. The most a logo can be is 256 KB.');
    expect(logoSizeProblem(2_000_000)).toBe('The logo is 1,954 KB. The most a logo can be is 256 KB.');
  });

  it('is accepted as what its bytes are, or refused with the reason', () => {
    expect(checkLogo(bytes(PNG))).toEqual({ ok: true, value: 'png' });
    expect(checkLogo(bytes(JPEG, MAX_LOGO_BYTES))).toEqual({ ok: true, value: 'jpeg' });
    expect(checkLogo(bytes(WEBP))).toEqual({ ok: true, value: 'webp' });
    expect(checkLogo(new Uint8Array())).toEqual({ ok: false, error: 'The file for the logo is empty.' });
    expect(checkLogo(bytes(PNG, MAX_LOGO_BYTES + 1))).toEqual({ ok: false, error: 'The logo is 257 KB. The most a logo can be is 256 KB.' });
    expect(checkLogo(text('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toEqual({
      ok: false,
      error: 'The logo must be a PNG, JPEG or WebP image. This file does not start as one of those does, whatever its name says. SVG is not accepted.',
    });
  });
});

describe('the logo for dark mode', () => {
  it('is held to the same rules as the logo, and a refusal names it', () => {
    expect(checkLogo(bytes(PNG), 'dark')).toEqual({ ok: true, value: 'png' });
    expect(checkLogo(bytes(WEBP, MAX_LOGO_BYTES), 'dark')).toEqual({ ok: true, value: 'webp' });
    expect(checkLogo(new Uint8Array(), 'dark')).toEqual({ ok: false, error: 'The file for the logo for dark mode is empty.' });
    expect(logoSizeProblem(MAX_LOGO_BYTES, 'dark')).toBeNull();
    expect(checkLogo(bytes(JPEG, MAX_LOGO_BYTES + 1), 'dark')).toEqual({ ok: false, error: 'The logo for dark mode is 257 KB. The most a logo can be is 256 KB.' });
    expect(checkLogo(text('GIF89a'), 'dark')).toEqual({
      ok: false,
      error: 'The logo for dark mode must be a PNG, JPEG or WebP image. This file does not start as one of those does, whatever its name says. SVG is not accepted.',
    });
  });

  it('is shown in the dark theme where there is one, and the logo is shown there where there is not', () => {
    const both = { logo: '/light.png', darkLogo: '/dark.png' };
    expect(logoFor(both, 'light')).toBe('/light.png');
    expect(logoFor(both, 'dark')).toBe('/dark.png');
    expect(logoFor({ logo: '/light.png', darkLogo: null }, 'dark')).toBe('/light.png');
    // Without a logo the light theme has the built-in mark, even where dark mode has a logo of its own.
    expect(logoFor({ logo: null, darkLogo: '/dark.png' }, 'light')).toBeNull();
    expect(logoFor({ logo: null, darkLogo: '/dark.png' }, 'dark')).toBe('/dark.png');
    expect(logoFor({ logo: null, darkLogo: null }, 'dark')).toBeNull();
  });

  it('has addresses of its own beside the logo\'s, which keep theirs', () => {
    expect(LOGO_ROUTES).toEqual({
      light: { read: '/api/branding/logo', store: '/api/settings/branding/logo', remove: '/api/settings/branding/logo/remove' },
      dark: { read: '/api/branding/dark-logo', store: '/api/settings/branding/dark-logo', remove: '/api/settings/branding/dark-logo/remove' },
    });
  });
});
