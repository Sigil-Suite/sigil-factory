// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { test } from '@playwright/test';
import { REPO_ROOT } from '../harness/addresses.js';

/**
 * Draws the wiki's Sigil branding into docs/wiki from the dashboard's own icon
 * (apps/web/public/favicon.svg): the banner its home page opens with, and the icon at the top
 * of its sidebar. Both are on the factory's purple, so one picture serves the light and the
 * dark theme. GitHub gives a wiki no styles of its own, so pictures are what it can carry.
 */

const OUT = path.join(REPO_ROOT, 'docs', 'wiki');
const PURPLE = '#800080';

/** The icon's glyph, without its rounded purple tile, to draw on a background of our own. */
function glyph(): string {
  const svg = fs.readFileSync(path.join(REPO_ROOT, 'apps', 'web', 'public', 'favicon.svg'), 'utf8');
  return svg.replace(/^[\s\S]*?<rect[^>]*\/>/, '').replace(/<\/svg>\s*$/, '');
}

const page = (body: string) => `<!doctype html><html><head>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;600&display=swap">
<style>body{margin:0;font-family:"IBM Plex Sans",system-ui,sans-serif}</style></head><body>${body}</body></html>`;

test('the wiki banner and sidebar icon', async ({ page: browser }) => {
  fs.mkdirSync(OUT, { recursive: true });
  const attributes = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none" stroke-linecap="round" stroke-linejoin="round"';

  await browser.setViewportSize({ width: 1280, height: 240 });
  await browser.setContent(
    page(`<div id="banner" style="width:1280px;height:240px;background:${PURPLE};color:#fff;display:flex;align-items:center;gap:40px;padding:0 64px;box-sizing:border-box">
  <svg ${attributes} width="150" height="150">${glyph()}</svg>
  <div><div style="font-size:64px;font-weight:600;letter-spacing:-1px;line-height:1.05">Sigil Factory</div>
  <div style="font-size:28px;margin-top:12px;opacity:.92">Tag a work item. Get a pull request.</div></div>
</div>`),
  );
  await browser.evaluate(async () => {
    await document.fonts.ready;
  });
  await browser.locator('#banner').screenshot({ path: path.join(OUT, 'banner.png') });

  await browser.setViewportSize({ width: 256, height: 256 });
  await browser.setContent(page(`<svg id="icon" ${attributes} width="256" height="256"><rect width="64" height="64" rx="14" fill="${PURPLE}"/>${glyph()}</svg>`));
  await browser.locator('#icon').screenshot({ path: path.join(OUT, 'icon.png'), omitBackground: true });
});
