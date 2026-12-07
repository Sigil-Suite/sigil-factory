// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { control, expect, PASSWORD, signInOnScreen, test } from './support/fixtures.js';

// Path 1. These two run in order on a server that has no account yet.
test.describe.configure({ mode: 'serial' });

const USERNAME = 'first-admin';

test('first-run setup refuses a wrong setup code', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Set up Sigil Factory' })).toBeVisible();

  await page.getByLabel('Setup code').fill('AAAAA-AAAAA-AAAAA-AAAAA');
  await page.getByLabel('Username').fill(USERNAME);
  await page.getByLabel('Password (at least 12 characters)').fill(PASSWORD);
  await page.getByLabel('The same password again').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create the account' }).click();

  await expect(page.getByRole('alert')).toHaveText('That setup code is not right. Read it from the server log.');
  await expect(page.getByRole('heading', { name: 'Set up Sigil Factory' })).toBeVisible();
});

test('first-run setup creates the first account with the setup code, shows its QR code, and the account signs in', { tag: '@smoke' }, async ({ page }) => {
  const code = await control.setupCode();
  expect(code, 'the setup code the server announced').toBeTruthy();

  await page.goto('/');
  await page.getByLabel('Setup code').fill(code!);
  await page.getByLabel('Username').fill(USERNAME);
  await page.getByLabel('Password (at least 12 characters)').fill(PASSWORD);
  await page.getByLabel('The same password again').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create the account' }).click();

  await expect(page.getByRole('heading', { name: 'Add your authenticator app' })).toBeVisible();
  await expect(page.getByRole('img', { name: 'QR code to scan with an authenticator app' })).toBeVisible();
  await page.getByText('Cannot scan it? Enter the key by hand').click();
  const secret = (await page.getByLabel('Authenticator secret').innerText()).trim();
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);

  await page.getByRole('button', { name: 'I have added it. Continue to sign in' }).click();
  await signInOnScreen(page, USERNAME, PASSWORD, secret);

  await expect(page.getByRole('heading', { name: 'Jobs', level: 1 })).toBeVisible();
  await expect(page.getByRole('banner')).toContainText(USERNAME);
  await expect(page.getByRole('banner')).toContainText('Administrator');

  // Setup is over: signing out leads to the sign-in screen, not back to setup.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});
