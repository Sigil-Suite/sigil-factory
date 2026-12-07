// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { crc32, deflateSync } from 'node:zlib';
import { commentsOf, control, expect, PASSWORD, signInOnScreen, test } from './support/fixtures.js';

// Path 9. A deployment makes the factory its own: a name, a logo, a logo for dark mode and an
// accent colour, seen everywhere including the sign-in page, and a signature under what it
// posts in Azure DevOps, and then put back.

/** A whole PNG image of one pixel of the colour given, made here so that no image file is kept in the repo. */
function onePixelPng(pixel: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const check = Buffer.alloc(4);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, check]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0); // Width.
  header.writeUInt32BE(1, 4); // Height.
  header.writeUInt8(8, 8); // Bits per channel.
  header.writeUInt8(2, 9); // Red, green and blue.
  // One row: no filter, then the pixel.
  const pixels = deflateSync(Buffer.from([0, ...pixel]));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))]);
}
const LOGO = onePixelPng([0x0b, 0x80, 0x43]);
/** The logo for dark mode: one light pixel, to sit on a dark header. */
const DARK_LOGO = onePixelPng([0xf0, 0xf0, 0xf0]);
const NAME = 'Acme Forge';
const SIGNATURE = 'Questions to the platform team';
/** The colour as typed, and as a browser reports it. */
const ACCENT = '#0B8043';
const ACCENT_RGB = 'rgb(11, 128, 67)';
const BUILT_IN_RGB = 'rgb(128, 0, 128)';

test('an administrator brands the factory, sees it everywhere, and resets it', async ({ page, signIn }) => {
  await signIn();
  await page.goto('/#/settings/factory/branding');
  const header = page.getByRole('banner');
  const card = page.getByRole('region', { name: 'Branding', exact: true });
  const preview = card.getByRole('region', { name: 'Preview', exact: true });
  await expect(card).toBeVisible();
  await expect(header.getByRole('link', { name: 'Sigil Factory', exact: true })).toBeVisible();
  await expect(page).toHaveTitle('Sigil Factory');

  // The draft shows in the preview only.
  await card.getByLabel('Factory name', { exact: true }).fill(NAME);
  await card.getByLabel('Accent colour as hex', { exact: true }).fill(ACCENT);
  await card.getByLabel('Logo file', { exact: true }).setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: LOGO });
  await card.getByLabel('Comment signature', { exact: true }).fill(SIGNATURE);
  // A comment as the factory would post it: the name in its footer, the signature as its last line.
  const sampleComment = preview.getByRole('group', { name: 'Sample comment', exact: true });
  await expect(sampleComment.getByText(`${NAME}, plan stage. Prompt 1a2b3c4d5e6f, repo at 0a1b2c3d.`, { exact: true })).toBeVisible();
  await expect(sampleComment.getByText(`\u2014 ${SIGNATURE}`, { exact: true })).toBeVisible();
  for (const theme of ['Light theme', 'Dark theme']) {
    const sample = preview.getByRole('group', { name: theme, exact: true });
    await expect(sample.getByText(NAME, { exact: true })).toBeVisible();
    await expect(sample.getByRole('img', { name: `${NAME} logo`, exact: true })).toHaveJSProperty('naturalWidth', 1);
  }
  await expect(preview.getByRole('group', { name: 'Light theme', exact: true }).getByText('Primary button', { exact: true })).toHaveCSS('background-color', ACCENT_RGB);
  await expect(header.getByRole('link', { name: 'Sigil Factory', exact: true })).toBeVisible();
  await expect(page).toHaveTitle('Sigil Factory');
  const save = card.getByRole('button', { name: 'Save branding', exact: true });
  await expect(save).toHaveCSS('background-color', BUILT_IN_RGB);
  const settingsTab = header.getByRole('link', { name: 'Settings', exact: true });

  // Saved, it is the header, the tab's title and the accent colour at once.
  const branded = async () => {
    await expect(header.getByRole('link', { name: NAME, exact: true })).toBeVisible();
    // The image really loads: it is served as an image the page is allowed to show.
    await expect(header.getByRole('img', { name: `${NAME} logo`, exact: true })).toHaveJSProperty('naturalWidth', 1);
    await expect(page).toHaveTitle(NAME);
    // The accent marks the current tab. (Save, with nothing left to save, is disabled and drawn without it.)
    await expect(settingsTab).toHaveCSS('box-shadow', `${ACCENT_RGB} 0px -3px 0px 0px inset`);
  };
  await save.click();
  await branded();
  await expect(card.getByRole('alert')).toHaveCount(0);

  // It is stored, not only shown.
  await page.reload();
  await branded();
  await expect(card.getByLabel('Factory name', { exact: true })).toHaveValue(NAME);
  await expect(card.getByLabel('Accent colour as hex', { exact: true })).toHaveValue(ACCENT);
  await expect(card.getByLabel('Comment signature', { exact: true })).toHaveValue(SIGNATURE);

  // A logo for dark mode: in the preview's dark sample before it is saved, then in the header
  // wherever the dark theme is showing, chosen or by the system's own, and the logo elsewhere.
  await card.getByLabel('Logo file for dark mode', { exact: true }).setInputFiles({ name: 'dark.png', mimeType: 'image/png', buffer: DARK_LOGO });
  await expect(preview.getByRole('group', { name: 'Dark theme', exact: true }).getByRole('img', { name: `${NAME} logo`, exact: true })).toHaveAttribute('src', /^data:image\/png;base64,/);
  await expect(preview.getByRole('group', { name: 'Light theme', exact: true }).getByRole('img', { name: `${NAME} logo`, exact: true })).toHaveAttribute('src', /^\/api\/branding\/logo\?v=/);
  await save.click();
  const headerLogo = header.getByRole('img', { name: `${NAME} logo`, exact: true });
  const theme = header.getByRole('group', { name: 'Theme', exact: true });
  await theme.getByRole('button', { name: 'Dark', exact: true }).click();
  await expect(headerLogo).toHaveAttribute('src', /^\/api\/branding\/dark-logo\?v=/);
  // It loads: the address of its own is public and serves an image.
  await expect(headerLogo).toHaveJSProperty('naturalWidth', 1);
  await theme.getByRole('button', { name: 'Light', exact: true }).click();
  await expect(headerLogo).toHaveAttribute('src', /^\/api\/branding\/logo\?v=/);
  await theme.getByRole('button', { name: 'System', exact: true }).click();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(headerLogo).toHaveAttribute('src', /^\/api\/branding\/dark-logo\?v=/);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(headerLogo).toHaveAttribute('src', /^\/api\/branding\/logo\?v=/);

  // What the factory now posts in Azure DevOps is under the name, and ends with the signature above its hidden marker.
  const item = await control.addWorkItem('Export orders as PDF');
  await control.tagWorkItem(item.id, ['factory:plan']);
  await expect.poll(commentsOf(item.id)).toContain(`\n---\n_${NAME}, plan stage. Prompt `);
  await expect.poll(commentsOf(item.id)).toContain(`\n\n_\u2014 ${SIGNATURE}_\n\n[//]: # (sigil-factory)`);

  // Signed out, the sign-in page is the deployment's too.
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page.getByText(NAME, { exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: `${NAME} logo`, exact: true })).toHaveJSProperty('naturalWidth', 1);
  await expect(page).toHaveTitle(NAME);
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toHaveCSS('background-color', ACCENT_RGB);

  // Another administrator signs in, since an authenticator code is good only once, and resets it.
  const other = await control.createAccount('admin', PASSWORD);
  await signInOnScreen(page, other.username, PASSWORD, other.totpSecret);
  await expect(header.getByRole('link', { name: NAME, exact: true })).toBeVisible();
  await page.goto('/#/settings/factory/branding');
  await card.getByRole('button', { name: 'Reset branding to Sigil Factory', exact: true }).click();
  await card.getByRole('button', { name: 'Reset branding for good', exact: true }).click();

  await expect(header.getByRole('link', { name: 'Sigil Factory', exact: true })).toBeVisible();
  await expect(header.getByRole('img')).toHaveCount(0);
  await expect(page).toHaveTitle('Sigil Factory');
  await expect(card.getByLabel('Factory name', { exact: true })).toHaveValue('');
  await expect(card.getByLabel('Comment signature', { exact: true })).toHaveValue('');
  await expect(settingsTab).toHaveCSS('box-shadow', `${BUILT_IN_RGB} 0px -3px 0px 0px inset`);
  await page.reload();
  await expect(header.getByRole('link', { name: 'Sigil Factory', exact: true })).toBeVisible();
  await expect(page).toHaveTitle('Sigil Factory');
  // Both logos went: the dark theme has the built-in mark too.
  await theme.getByRole('button', { name: 'Dark', exact: true }).click();
  await expect(header.getByRole('button', { name: 'Dark', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(header.getByRole('img')).toHaveCount(0);
});
