// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { expect, test as base, type Page } from '@playwright/test';
import { totpCode, totpStep } from '../../apps/server/src/auth/totp.js';
import { control, type Role } from './control.js';

export { control, expect };

/** The password of every account the tests create. Made up, and used nowhere else. */
export const PASSWORD = 'not-a-real-password';

/** The code an authenticator app would show now for `secret`. */
export const codeFor = (secret: string) => totpCode(secret, totpStep(Date.now()));

export interface Account {
  username: string;
  totpSecret: string;
}

interface Fixtures {
  /**
   * Creates an account of its own for the test and signs the page in as it, without going
   * through the sign-in screen. Every test gets a new account, so no authenticator code is
   * used twice and no test inherits a password another has just confirmed.
   */
  signIn: (role?: Role) => Promise<Account>;
  cleanAgent: void;
}

export const test = base.extend<Fixtures>({
  // The page may talk to the harness and to nothing else: the dashboard's font requests stop here.
  context: async ({ context }, use) => {
    await context.route(
      (url) => url.hostname !== '127.0.0.1',
      (route) => route.abort(),
    );
    await use(context);
  },

  signIn: async ({ page }, use) => {
    await use(async (role = 'admin') => {
      const account = await control.createAccount(role, PASSWORD);
      const response = await page.request.post('/api/auth/sign-in', {
        headers: { 'x-sigil-factory': '1' },
        data: { username: account.username, password: PASSWORD, code: codeFor(account.totpSecret) },
      });
      expect(response.ok(), `signing in as ${account.username}`).toBe(true);
      await page.goto('/');
      return account;
    });
  },

  // A run left waiting by a failed test must not hold up the tests after it.
  cleanAgent: [
    // Playwright reads a fixture's dependencies from this pattern, so it has to be written out.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      await use();
      await control.resetAgent();
    },
    { auto: true },
  ],
});

/** Signs in through the sign-in screen, as a person does. */
export async function signInOnScreen(page: Page, username: string, password: string, totpSecret: string): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByLabel('Six-digit code from your authenticator app').fill(codeFor(totpSecret));
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** Answers the "Confirm it is you" prompt that a sensitive change opens. */
export async function confirmPassword(page: Page, password = PASSWORD): Promise<void> {
  const prompt = page.getByRole('dialog', { name: 'Confirm it is you' });
  await expect(prompt).toBeVisible();
  await prompt.getByLabel('Your password').fill(password);
  await prompt.getByRole('button', { name: 'Confirm' }).click();
}

/**
 * Adds a work item and tags it, as its owner would in Azure DevOps, then opens the page of
 * the job the factory starts for it from the Jobs screen. Returns the work item's ID.
 */
export async function tagAndOpenJob(page: Page, title: string, tag = 'factory:plan'): Promise<number> {
  const item = await control.addWorkItem(title);
  await page.goto('/#/');
  await expect(page.getByRole('heading', { name: 'Jobs', level: 1 })).toBeVisible();
  await control.tagWorkItem(item.id, [tag]);
  const row = page.getByRole('row', { name: `#${item.id} ${title}` });
  await expect(row).toBeVisible();
  await row.getByRole('link').first().click();
  // The job's page is headed by its stage and the work item's title.
  await expect(page.getByRole('heading', { level: 1, name: new RegExp(`: ${title}$`) })).toBeVisible();
  return item.id;
}

/** The work item's tags as they stand in the fake Azure DevOps, for `expect.poll`. */
export const tagsOf = (id: number) => async () => (await control.workItem(id)).tags;
/** Everything the factory has posted to the work item, joined, for `expect.poll`. */
export const commentsOf = (id: number) => async () => (await control.workItem(id)).comments.join('\n\n');
/** The work item's children of the type, as they stand in the fake Azure DevOps, for `expect.poll`. */
export const childrenOf = (id: number, type: string) => async () => (await control.workItem(id)).children.filter((child) => child.type === type);
