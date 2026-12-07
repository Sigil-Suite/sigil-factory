// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';
import { expect, PASSWORD, test } from './support/fixtures.js';

// Path 6. The steps run in order on credentials the harness does not store: the Claude
// subscription token, and the Azure DevOps service principal, which is stored but not
// chosen, so nothing asks Microsoft Entra for a token. The values are made up.
test.describe.configure({ mode: 'serial' });

const card = (page: Page) => page.getByRole('region', { name: 'Claude subscription token' });

test.beforeEach(async ({ page, signIn }) => {
  await signIn();
  await page.goto('/#/credentials');
  await expect(page.getByRole('heading', { name: 'Credentials', level: 1 })).toBeVisible();
});

test('a credential is stored, and only its last four characters are shown', async ({ page }) => {
  await expect(card(page).getByText('Not stored')).toBeVisible();

  await card(page).getByRole('button', { name: 'Store' }).click();
  await card(page).getByLabel('Subscription token').fill('fake-subscription-token-1111');
  await card(page).getByLabel('Your password, to confirm').fill(PASSWORD);
  await card(page).getByRole('button', { name: 'Store' }).click();

  await expect(card(page).getByText('Stored', { exact: true })).toBeVisible();
  await expect(card(page).getByText('…1111')).toBeVisible();
  await expect(page.getByText('fake-subscription-token-1111')).toHaveCount(0);
});

test('a stored credential is replaced', async ({ page }) => {
  await expect(card(page).getByText('…1111')).toBeVisible();

  await card(page).getByRole('button', { name: 'Replace' }).click();
  await card(page).getByLabel('Subscription token').fill('fake-subscription-token-2222');
  await card(page).getByLabel('Your password, to confirm').fill(PASSWORD);
  await card(page).getByRole('button', { name: 'Replace' }).click();

  await expect(card(page).getByText('…2222')).toBeVisible();
  await expect(card(page).getByText('Stored', { exact: true })).toBeVisible();
});

test('a service principal is stored with a client secret, and only its IDs and the end of the secret are shown', async ({ page }) => {
  const principal = page.getByRole('region', { name: 'Azure DevOps service principal' });
  await expect(principal.getByText('Not stored')).toBeVisible();

  await principal.getByRole('button', { name: 'Store a service principal' }).click();
  await principal.getByLabel('Directory (tenant) ID').fill('11111111-2222-4333-8444-555555555555');
  await principal.getByLabel('Application (client) ID').fill('66666666-7777-4888-9999-000000000000');
  await principal.getByLabel('Client secret (its value, not its ID)').fill('fake~client-secret-value-3333');
  await principal.getByLabel('Your password, to confirm').fill(PASSWORD);
  await principal.getByRole('button', { name: 'Store', exact: true }).click();

  await expect(principal.getByText('Stored', { exact: true })).toBeVisible();
  await expect(principal.getByText('66666666-7777-4888-9999-000000000000')).toBeVisible();
  await expect(principal.getByText('A client secret ending in …3333')).toBeVisible();
  await expect(page.getByText('fake~client-secret-value-3333')).toHaveCount(0);
  // Stored, not chosen: the factory still signs in with the harness's token.
  await expect(page.getByRole('region', { name: 'Which credential the factory signs in to Azure DevOps with' }).getByText('The factory now signs in with the personal access token.')).toBeVisible();
});

test('a stored credential is deleted, but not on a wrong password', async ({ page }) => {
  await card(page).getByRole('button', { name: 'Delete' }).click();
  await card(page).getByLabel('Your password, to confirm').fill('not-the-right-password');
  await card(page).getByRole('button', { name: 'Delete' }).click();
  await expect(card(page).getByRole('alert')).toHaveText('Your password is not right, or the account is locked for a few minutes. Nothing was changed.');
  await expect(card(page).getByText('…2222')).toBeVisible();

  await card(page).getByLabel('Your password, to confirm').fill(PASSWORD);
  await card(page).getByRole('button', { name: 'Delete' }).click();

  await expect(card(page).getByText('Not stored')).toBeVisible();
  await expect(card(page).getByText('…2222')).toHaveCount(0);
});
