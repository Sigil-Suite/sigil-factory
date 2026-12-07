// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { confirmPassword, expect, PASSWORD, signInOnScreen, test } from './support/fixtures.js';

test('an administrator adds a viewer, who signs in, is shown what they may not do, and is refused a change with a clear message', { tag: '@smoke' }, async ({ page, signIn }) => {
  // Path 7.
  const viewer = 'vera-viewer';
  await signIn('admin');
  await page.goto('/#/users');
  await expect(page.getByRole('heading', { name: 'Users', level: 1 })).toBeVisible();

  await page.getByLabel('Username').fill(viewer);
  await page.getByLabel('First password (at least 12 characters)').fill(PASSWORD);
  await page.getByRole('combobox', { name: 'Role', exact: true }).selectOption({ label: 'Viewer' });
  await page.getByRole('button', { name: 'Add user' }).click();
  await confirmPassword(page);

  // The key for the new account's authenticator app is shown once.
  const notice = page.getByRole('status').filter({ hasText: `Give this to ${viewer} now` });
  await expect(notice.getByRole('img', { name: `QR code for ${viewer}'s authenticator app` })).toBeVisible();
  const secret = (await notice.getByLabel('Authenticator secret').innerText()).trim();
  expect(secret, 'the authenticator key shown for the new account').toMatch(/^[A-Z2-7]{32}$/);
  await notice.getByRole('button', { name: 'They have it' }).click();
  await expect(page.getByRole('row', { name: viewer })).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await signInOnScreen(page, viewer, PASSWORD, secret);
  await expect(page.getByRole('banner')).toContainText(viewer);
  await expect(page.getByRole('banner')).toContainText('Viewer');

  // A viewer is told on the settings screens that they cannot change them, and has no Users tab.
  await page.goto('/#/settings');
  await expect(page.getByRole('note')).toContainText('You are signed in as a viewer, so you can see what is set here but not change it.');
  await expect(page.getByRole('navigation', { name: 'Setup' }).getByRole('link', { name: 'Users' })).toHaveCount(0);

  // A control the viewer may not use is shown disabled, with the reason on it.
  const refusal = 'Your account can only view. Ask an administrator to do this, or to make you an operator.';
  await page.goto('/#/queue');
  const pause = page.getByRole('button', { name: 'Pause new jobs' });
  await expect(pause).toBeDisabled();
  await expect(pause).toHaveAttribute('title', refusal);
  // So is Refresh on the Claude models card, which shows the list the factory fetched when it started.
  const models = page.getByRole('region', { name: 'Claude models' });
  await expect(models.getByText(/^Fetched .* with the Claude API key\.$/)).toBeVisible();
  await expect(models.getByRole('button', { name: 'Refresh the list of Claude models' })).toHaveAttribute('title', refusal);

  // The dashboard only saves the click. The server is what refuses: sending the change anyway,
  // as the button would, is answered in the same words, and nothing changes.
  const answer = await page.request.post('/api/queue/pause', { headers: { 'x-sigil-factory': '1' }, data: { paused: true } });
  expect(answer.status()).toBe(403);
  expect(await answer.json()).toEqual({ error: refusal });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Pause new jobs' })).toBeVisible();
  await expect(page.getByText('Queue paused')).toHaveCount(0);
});
