// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { REPO_ROOT } from '../harness/addresses.js';
import { control } from '../support/control.js';
import { codeFor, PASSWORD } from '../support/fixtures.js';

/**
 * Takes the pictures of the dashboard that the guides show, into docs/images. It runs once, in
 * order, on a harness with no account yet: first-run setup, then jobs made by tagging work
 * items in the fake Azure DevOps. Every name in them is made up. A picture's file name is the
 * name the guides link to, so a renamed picture fails `npm run lint` until the guide is changed.
 */

test.describe.configure({ mode: 'serial' });

const IMAGES = path.join(REPO_ROOT, 'docs', 'images');
const USERNAME = 'admin';

/**
 * Waits for the page to settle, its web fonts included, and saves it under docs/images twice:
 * `name.png` in the light theme and `name-dark.png` in the dark one. The dashboard follows the
 * system's theme until someone picks one, and the wiki shows the picture of the reader's theme.
 */
async function shoot(page: Page, name: string): Promise<void> {
  await page.waitForLoadState('networkidle');
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  // Nothing focused or hovered: a picture shows the page as it is first seen.
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (const [scheme, file] of [
    ['light', `${name}.png`],
    ['dark', `${name}-dark.png`],
  ] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    // The theme's colours change at once; a frame later they are drawn.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: path.join(IMAGES, file) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/** Tags a new work item as its owner would in Azure DevOps, and waits for its job to show on the Jobs screen. */
async function tag(page: Page, title: string, stage = 'factory:plan'): Promise<number> {
  const item = await control.addWorkItem(title);
  await control.tagWorkItem(item.id, [stage]);
  await page.goto('/#/');
  await expect(page.getByRole('row', { name: `#${item.id} ${title}` })).toBeVisible();
  return item.id;
}

async function openJob(page: Page, id: number, title: string): Promise<void> {
  await page.goto('/#/');
  await page.getByRole('row', { name: `#${id} ${title}` }).getByRole('link').first().click();
  await expect(page.getByRole('heading', { level: 1, name: new RegExp(`: ${title}$`) })).toBeVisible();
}

let secret = '';

test('first-run setup and sign-in', async ({ page }) => {
  const code = await control.setupCode();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Set up Sigil Factory' })).toBeVisible();
  await page.getByLabel('Setup code').fill(code!);
  await page.getByLabel('Username').fill(USERNAME);
  await page.getByLabel('Password (at least 12 characters)').fill(PASSWORD);
  await page.getByLabel('The same password again').fill(PASSWORD);
  await shoot(page, 'first-run-setup');

  await page.getByRole('button', { name: 'Create the account' }).click();
  await expect(page.getByRole('heading', { name: 'Add your authenticator app' })).toBeVisible();
  await page.getByText('Cannot scan it? Enter the key by hand').click();
  secret = (await page.getByLabel('Authenticator secret').innerText()).trim();
  await page.getByRole('button', { name: 'I have added it. Continue to sign in' }).click();

  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Username').fill(USERNAME);
  await page.getByLabel('Password').fill(PASSWORD);
  await shoot(page, 'sign-in');
});

test('the dashboard with work under way', async ({ page }) => {
  const signedIn = await page.request.post('/api/auth/sign-in', {
    headers: { 'x-sigil-factory': '1' },
    data: { username: USERNAME, password: PASSWORD, code: codeFor(secret) },
  });
  expect(signedIn.ok()).toBe(true);

  // A plan that finished and waits for approval.
  await control.scriptAgent({
    steps: [
      { say: 'Reading the work item and the orders page.' },
      { tool: 'Read', input: { file_path: 'src/orders/OrdersPage.tsx' }, output: 'export function OrdersPage() { … }' },
      { tool: 'Grep', input: { pattern: 'toCsv' }, output: 'No matches.' },
      { say: 'There is no CSV helper yet, so the plan adds one beside the page.' },
    ],
    result: [
      '1. Add `toCsv(orders)` in `src/orders/csv.ts`, quoting fields that hold a comma.',
      '2. Add an **Export as CSV** button to the orders page that downloads the visible orders.',
      '3. Unit-test `toCsv` with an empty list, a comma in a name and a non-ASCII name.',
    ].join('\n'),
  });
  const planned = 'Export orders as CSV';
  const plannedId = await tag(page, planned);
  await expect.poll(async () => (await control.workItem(plannedId)).tags).toEqual(['factory:awaiting-review']);

  // A job that failed, for the troubleshooting guide.
  await control.scriptAgent({
    steps: [{ say: 'Looking for where the monthly totals are added up.' }],
    fail: 'The agent reached its turn limit before finishing',
  });
  const failed = 'Fix the totals on the monthly report';
  const failedId = await tag(page, failed, 'factory:refine');
  await expect.poll(async () => (await control.workItem(failedId)).tags).toEqual(['factory:failed']);

  // A job still running, held at a wait step until the pictures are taken.
  await control.scriptAgent({
    steps: [{ say: 'Reading the work item.' }, { tool: 'Read', input: { file_path: 'README.md' }, output: '# demo-web' }, { say: 'Checking how sign-ins are recorded.' }, { wait: true }],
    result: '1. Show the time of the last sign-in in the account menu.',
  });
  const running = 'Show the last sign-in time';
  await tag(page, running);

  await page.goto('/#/');
  await expect(page.getByRole('heading', { name: 'Jobs', level: 1 })).toBeVisible();
  await expect(page.getByText('Running', { exact: true }).first()).toBeVisible();
  await shoot(page, 'jobs');

  await openJob(page, plannedId, planned);
  await expect(page.getByText('Succeeded', { exact: true })).toBeVisible();
  await shoot(page, 'job');

  await openJob(page, failedId, failed);
  await expect(page.getByRole('heading', { name: 'Why it failed' })).toBeVisible();
  await shoot(page, 'job-failed');

  const repo = `${encodeURIComponent('Demo Project')}/${encodeURIComponent('demo-web')}`;
  for (const [route, heading, name] of [
    ['#/work-items/list', 'Work items', 'work-items'],
    ['#/work-items/board', 'Work items', 'work-items-board'],
    [`#/work-items/${encodeURIComponent('Demo Project')}/${plannedId}`, new RegExp(planned), 'work-item'],
    ['#/analytics', 'Analytics', 'analytics'],
    ['#/queue', 'Queue and health', 'health'],
    ['#/validation', /Validation/, 'validation'],
    ['#/settings', 'Settings', 'settings'],
    [`#/settings/repo/${repo}`, 'General settings', 'settings-repo'],
    [`#/settings/repo/${repo}/commands`, 'General settings', 'settings-repo-commands'],
    ['#/credentials', 'Credentials', 'credentials'],
    ['#/users', 'Users', 'users'],
    ['#/audit', 'Audit log', 'audit'],
    // The whole factory's sections that the guide to using the factory shows.
    ...(['access', 'models', 'plans', 'safety', 'capacity', 'spending', 'notifications', 'retention', 'branding'] as const).map(
      (section) => [`#/settings/factory/${section}`, 'General settings', `settings-${section}`] as const,
    ),
  ] as const) {
    await page.goto(`/${route}`);
    await expect(page.getByRole('heading', { name: heading, level: 1 }).first()).toBeVisible();
    await shoot(page, name);
  }

  // Starting stages on several work items at once, from the Work items screen.
  await page.goto('/#/work-items/list');
  await page.getByText('Triage, refine or plan several work items at once').click();
  await expect(page.getByRole('button', { name: /Start/ }).first()).toBeVisible();
  await shoot(page, 'work-items-several');

  await control.resetAgent();
});
