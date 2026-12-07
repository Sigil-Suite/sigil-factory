// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  accentContrastProblems,
  accentContrastText,
  accentsFor,
  accentVariables,
  brandVariables,
  contrastRatio,
  DEFAULT_ACCENTS,
  deriveAccents,
  hexOf,
  lighten,
  luminance,
  mix,
  PALETTE,
  paletteCss,
  readableOn,
  rgbOf,
  THEMES,
} from './colours.js';

describe('colour arithmetic', () => {
  it('reads and writes hex', () => {
    expect(rgbOf('#1A73E8')).toEqual([26, 115, 232]);
    expect(hexOf([26, 115, 232])).toBe('#1A73E8');
    // Out of range is clamped, and a fraction is rounded.
    expect(hexOf([-4, 300, 127.6])).toBe('#00FF80');
  });

  it('lays a share of one colour over another', () => {
    expect(mix('#FF0000', '#000000', 0.2)).toBe('#330000');
    expect(mix('#FF0000', '#000000', 0)).toBe('#000000');
    expect(mix('#FF0000', '#000000', 1)).toBe('#FF0000');
    expect(mix('#000000', '#FFFFFF', 0.2)).toBe('#CCCCCC');
  });

  it('measures luminance and contrast as WCAG does', () => {
    expect(luminance('#000000')).toBe(0);
    expect(luminance('#FFFFFF')).toBeCloseTo(1, 10);
    expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 10);
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 10);
    expect(contrastRatio('#777777', '#777777')).toBe(1);
    // The built-in purple on white, and the grey that just passes AA on white.
    expect(contrastRatio('#800080', '#FFFFFF')).toBeCloseTo(9.42, 2);
    expect(contrastRatio('#767676', '#FFFFFF')).toBeCloseTo(4.54, 2);
  });

  it('lightens a colour to a lightness, keeping its hue and saturation', () => {
    expect(lighten('#800080', 0.71)).toBe('#FF6BFF');
    expect(lighten('#FF0000', 0.75)).toBe('#FF8080');
    expect(lighten('#008000', 0.75)).toBe('#80FF80');
    expect(lighten('#0000FF', 0.75)).toBe('#8080FF');
    expect(lighten('#808000', 0.75)).toBe('#FFFF80');
    expect(lighten('#008080', 0.75)).toBe('#80FFFF');
    expect(lighten('#804000', 0.75)).toBe('#FFBF80');
    // A grey has no hue to keep.
    expect(lighten('#404040', 0.71)).toBe('#B5B5B5');
    // Already lighter: left alone.
    expect(lighten('#ffeeff', 0.71)).toBe('#FFEEFF');
  });

  it('chooses white or near-black to write on a colour, whichever reads better', () => {
    expect(readableOn('#800080')).toBe('#FFFFFF');
    expect(readableOn('#000000')).toBe('#FFFFFF');
    expect(readableOn('#FFFF00')).toBe('#161617');
    expect(readableOn('#FF6BFF')).toBe('#161617');
  });
});

describe('the accent family', () => {
  it('derives both themes from the one colour', () => {
    const derived = deriveAccents('#1a73e8');

    // Light: the colour itself, laid thinly over white for the soft colours.
    expect(derived.light).toEqual({ accent: '#1A73E8', accentSoft: mix('#1A73E8', '#FFFFFF', 0.1), rampLo: mix('#1A73E8', '#FFFFFF', 0.18), onAccent: '#FFFFFF' });
    // Dark: the same hue, lightened, laid over the dark surface.
    const lightened = lighten('#1A73E8', 0.71);
    expect(derived.dark).toEqual({ accent: lightened, accentSoft: mix(lightened, '#1F1F21', 0.15), rampLo: mix(lightened, '#1F1F21', 0.23), onAccent: '#161617' });
    expect(luminance(derived.dark.accent)).toBeGreaterThan(luminance(derived.light.accent));
    // The soft colours stay near the surface they sit on.
    expect(contrastRatio(derived.light.accentSoft, PALETTE.light.surface)).toBeLessThan(1.3);
    expect(contrastRatio(derived.dark.accentSoft, PALETTE.dark.surface)).toBeLessThan(1.5);
  });

  it('is the built-in one while no colour is chosen', () => {
    expect(accentsFor(null)).toBe(DEFAULT_ACCENTS);
    expect(accentsFor('#1A73E8')).toEqual(deriveAccents('#1A73E8'));
    expect(DEFAULT_ACCENTS.light.accent).toBe('#800080');
    expect(DEFAULT_ACCENTS.dark.accent).toBe('#DB8FDB');
  });

  it('is written as the four variables of the accent and no other', () => {
    expect(accentVariables(DEFAULT_ACCENTS.light)).toEqual({ '--accent': '#800080', '--accent-soft': '#F5E6F5', '--ramp-lo': '#EBD3EB', '--on-accent': '#FFFFFF' });
  });

  it('is put on the page under names of its own for each theme, and taken off again', () => {
    const set = brandVariables('#800080');
    expect(Object.keys(set)).toEqual(['--brand-accent', '--brand-accent-soft', '--brand-ramp-lo', '--brand-on-accent', '--brand-dark-accent', '--brand-dark-accent-soft', '--brand-dark-ramp-lo', '--brand-dark-on-accent']);
    expect(set['--brand-accent']).toBe('#800080');
    expect(set['--brand-on-accent']).toBe('#FFFFFF');
    expect(set['--brand-dark-accent']).toBe('#FF6BFF');
    expect(set['--brand-dark-on-accent']).toBe('#161617');

    const cleared = brandVariables(null);
    expect(Object.keys(cleared)).toEqual(Object.keys(set));
    expect(Object.values(cleared).every((value) => value === null)).toBe(true);
  });

  it('warns about a theme in which the accent is hard to read, and only that theme', () => {
    expect(accentContrastProblems('#800080')).toEqual([]);

    // Yellow disappears on white; lightened, it is plain on the dark surface.
    const yellow = accentContrastProblems('#FFFF00');
    expect(yellow.map((problem) => problem.theme)).toEqual(['light']);
    expect(yellow[0]!.ratio).toBeCloseTo(1.07, 2);

    // Blue is plain on white; even lightened it is dim on the dark surface.
    const blue = accentContrastProblems('#0000FF');
    expect(blue.map((problem) => problem.theme)).toEqual(['dark']);
    expect(blue[0]!.ratio).toBeGreaterThan(3);
    expect(blue[0]!.ratio).toBeLessThan(4.5);

    expect(accentContrastText({ theme: 'light', ratio: 1.074 })).toBe('In the light theme this colour has a contrast of 1.1:1 against the background, under the 4.5:1 that makes text easy to read.');
    expect(accentContrastText({ theme: 'dark', ratio: 4.06 })).toContain('In the dark theme this colour has a contrast of 4.1:1');
  });
});

describe('the palette', () => {
  const rules = paletteCss().split('\n');
  /** The declarations of the rule whose selector starts with `selector`, as variable and value. */
  const declared = (selector: string) => {
    const rule = rules.find((line) => line.startsWith(selector))!;
    return Object.fromEntries(
      /\{([^{}]*)\}+$/
        .exec(rule)![1]!
        .split(';')
        .map((declaration) => declaration.split(':') as [string, string]),
    );
  };

  it('gives the light theme to the dashboard, and the dark one where it is chosen or the system asks for it and light is not chosen', () => {
    expect(rules.map((line) => line.split('{')[0])).toEqual(['.sf', '.sf.dark', '@media (prefers-color-scheme: dark)', '']);
    expect(rules[2]).toMatch(/^@media \(prefers-color-scheme: dark\)\{\.sf:not\(\.light\)\{/);
    expect(declared('@media')).toEqual(declared('.sf.dark'));
  });

  it('sets every colour of each theme under its variable, written once in the palette', () => {
    for (const [theme, selector] of [
      ['light', '.sf{'],
      ['dark', '.sf.dark'],
    ] as const) {
      const set = declared(selector);
      expect(set['--bg']).toBe(PALETTE[theme].bg);
      expect(set['--ok-soft']).toBe(PALETTE[theme].okSoft);
      expect(set['--off-line']).toBe(PALETTE[theme].offLine);
      expect(Object.keys(set)).toHaveLength(Object.keys(PALETTE[theme]).length + 4);
    }
  });

  it("reads the accent family from the branding's variables, with the built-in colours behind them", () => {
    expect(declared('.sf{')['--accent']).toBe('var(--brand-accent,#800080)');
    expect(declared('.sf{')['--on-accent']).toBe('var(--brand-on-accent,#FFFFFF)');
    expect(declared('.sf.dark')['--accent-soft']).toBe('var(--brand-dark-accent-soft,#3A1F3A)');
    expect(declared('.sf.dark')['--ramp-lo']).toBe('var(--brand-dark-ramp-lo,#4A2B4A)');
    // The names branding sets are the names the stylesheet reads.
    for (const theme of THEMES) {
      const read = Object.values(declared(theme === 'light' ? '.sf{' : '.sf.dark')).filter((value) => value.startsWith('var('));
      expect(read.map((value) => /^var\(([^,]+),/.exec(value)![1])).toEqual(Object.keys(brandVariables('#123456')).filter((name) => name.startsWith(theme === 'light' ? '--brand-' : '--brand-dark-') && (theme === 'dark' || !name.startsWith('--brand-dark-'))));
    }
  });
});
