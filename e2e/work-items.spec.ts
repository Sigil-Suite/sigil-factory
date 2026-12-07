// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { expect, tagAndOpenJob, tagsOf, test } from './support/fixtures.js';

test('a work item whose plan ran is a card in the Plan column of the board, which leads to its page', async ({ page, signIn }) => {
  // Path 8. The default script succeeds, so the item ends up waiting for a person.
  await signIn();
  const title = 'Sort the invoices by date';
  const id = await tagAndOpenJob(page, title);
  await expect.poll(tagsOf(id)).toEqual(['factory:awaiting-review']);

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Work items' }).click();
  await expect(page.getByRole('row', { name: new RegExp(`#${id} ${title}`) })).toBeVisible();
  await page.getByRole('button', { name: 'Board', exact: true }).click();

  await expect(page).toHaveURL(/#\/work-items\/board$/);
  const card = page.getByRole('region', { name: 'Plan', exact: true }).getByRole('listitem').filter({ hasText: `#${id} ${title}` });
  await expect(card.getByText('Succeeded', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Implement', exact: true }).getByRole('link', { name: `#${id} ${title}` })).toHaveCount(0);

  // The choice is remembered: the plain address opens on the board again.
  await page.goto('/#/work-items');
  await expect(page.getByRole('button', { name: 'Board', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('region', { name: 'Plan', exact: true }).getByRole('link', { name: `#${id} ${title}` }).click();
  await expect(page.getByRole('heading', { level: 1, name: `#${id} ${title}` })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run again: Plan' })).toBeVisible();
});
