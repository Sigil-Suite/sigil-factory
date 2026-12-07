// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';
import { confirmPassword, expect, test } from './support/fixtures.js';

// Path 5. Sigil Docs is the repo the harness leaves switched off, in the project Contoso Labs.
const PROJECT = 'Contoso Labs';
const REPO = 'Sigil Docs';

/** The picker of levels on the left of the screen, and its link to the repo. */
const levels = (page: Page) => page.getByRole('navigation', { name: 'Levels' });
/** The list of the sections of the level shown, beside the picker. */
const sections = (page: Page) => page.getByRole('navigation', { name: /^Sections of / });

/** Chooses a section of the level shown, and waits for it to be the current one. */
const openSection = async (page: Page, name: string) => {
  const link = sections(page).getByRole('link', { name, exact: true });
  await link.click();
  await expect(link).toHaveAttribute('aria-current', 'page');
};
const repoLink = (page: Page) => levels(page).getByRole('link', { name: `Repo ${REPO} in ${PROJECT}`, exact: true });

/** Chooses the repo in the picker, and waits for its Overview. */
const openRepo = async (page: Page) => {
  await repoLink(page).click();
  await expect(page.getByRole('region', { name: `Repo ${REPO} in ${PROJECT}`, exact: true })).toBeVisible();
};

/** Chooses the project in the picker, and waits for its Overview. */
const openProject = async (page: Page) => {
  await levels(page).getByRole('link', { name: `Project ${PROJECT}`, exact: true }).click();
  await expect(page.getByRole('region', { name: `Project ${PROJECT}`, exact: true })).toBeVisible();
};

/** The repo's own row of the table of repos, in the project's Repos section. */
const repoRow = (page: Page) =>
  page
    .getByRole('region', { name: 'Repos', exact: true })
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: REPO, exact: true }) });

test.beforeEach(async ({ page, signIn }) => {
  await signIn();
  await page.goto('/#/settings');
  await expect(page.getByRole('heading', { name: 'General settings', level: 1 })).toBeVisible();
  await expect(levels(page).getByRole('link', { name: 'Whole factory', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('a repo is switched on only after the right password is given', { tag: '@smoke' }, async ({ page }) => {
  await expect(repoLink(page)).toHaveAccessibleDescription('off');
  await openRepo(page);
  const allow = page.getByRole('switch', { name: `Allow the factory to work in ${REPO}` });
  await expect(allow).not.toBeChecked();

  await allow.click();
  const prompt = page.getByRole('dialog', { name: 'Confirm it is you' });
  await confirmPassword(page, 'not-the-right-password');
  await expect(prompt.getByRole('alert')).toHaveText('Your password is not right, or the account is locked for a few minutes.');
  await expect(allow).not.toBeChecked();

  await confirmPassword(page);
  await expect(prompt).toHaveCount(0);
  await expect(allow).toBeChecked();
  // On, and setting nothing for itself, the picker says nothing beside it.
  await expect(repoLink(page)).toHaveAccessibleDescription('');

  // The address names the repo, so a reload comes back to its Overview.
  await page.reload();
  await expect(repoLink(page)).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('switch', { name: `Allow the factory to work in ${REPO}` })).toBeChecked();
});

test("a repo's setup and verification commands are edited and kept", async ({ page }) => {
  await openRepo(page);
  await openSection(page, 'Commands');
  await page.getByRole('button', { name: `Edit: Verification commands for ${REPO}` }).click();
  await page.getByRole('textbox', { name: `Verification commands for ${REPO}, one per line` }).fill('npm run lint\nnpm test');
  await page.getByRole('button', { name: `Save: Verification commands for ${REPO}` }).click();
  await expect(page.getByRole('button', { name: `Edit: Verification commands for ${REPO}` })).toBeVisible();

  await page.getByRole('button', { name: `Edit: Setup commands for ${REPO}` }).click();
  await page.getByRole('textbox', { name: `Setup commands for ${REPO}, one per line` }).fill('npm ci');
  await page.getByRole('button', { name: `Save: Setup commands for ${REPO}` }).click();
  await expect(page.getByRole('button', { name: `Edit: Setup commands for ${REPO}` })).toBeVisible();

  // Kept, and the address names the section, so a reload comes back to it.
  await page.reload();
  const commands = page.getByRole('region', { name: 'Commands', exact: true });
  await expect(commands.getByRole('group', { name: 'Setup commands' }).getByText('npm ci')).toBeVisible();
  await expect(commands.getByRole('group', { name: 'Verification commands' }).getByText('npm run lint')).toBeVisible();
  await expect(commands.getByRole('group', { name: 'Verification commands' }).getByText('npm test')).toBeVisible();

  // And counted in the list of sections, and shown at a glance in the project's table of repos.
  await expect(sections(page).getByRole('link', { name: 'Commands', exact: true })).toHaveAccessibleDescription('2 set');
  await openProject(page);
  await openSection(page, 'Repos');
  await expect(repoRow(page).getByText('npm ci')).toBeVisible();
  await expect(repoRow(page).getByText('npm run lint')).toBeVisible();
  await expect(repoRow(page).getByText('npm test')).toBeVisible();
});

test('guidance for the agent, for a repo and for every repository, is edited and kept', async ({ page }) => {
  await openRepo(page);
  await openSection(page, 'Guidance');
  const own = page.getByRole('form', { name: `Guidance for ${REPO}`, exact: true });
  // The section is longer than the window. However far it scrolls, the top bar, the picker of levels and the list of sections stay in view.
  await own.getByRole('button', { name: `Save guidance for ${REPO}` }).scrollIntoViewIfNeeded();
  await expect(page.getByRole('banner')).toBeInViewport({ ratio: 1 });
  await expect(levels(page)).toBeInViewport({ ratio: 1 });
  await expect(sections(page)).toBeInViewport({ ratio: 1 });
  await own.getByRole('textbox', { name: 'Every stage' }).fill('Use British spelling in comments.');
  await own.getByRole('textbox', { name: 'Plan only' }).fill('Keep plans to five steps.');
  await page.getByRole('button', { name: `Save guidance for ${REPO}` }).click();
  // Guidance changes what agents are told, so saving it asks for the password. The answer holds for the next save too.
  await confirmPassword(page);
  await expect(page.getByRole('region', { name: 'Guidance for this repo', exact: true }).getByText('Saved.')).toBeVisible();

  // The factory's own guidance, which every repo is given before its own.
  await levels(page).getByRole('link', { name: 'Whole factory', exact: true }).click();
  await openSection(page, 'Guidance');
  const everywhere = page.getByRole('form', { name: 'Guidance for every repository' });
  await everywhere.getByRole('textbox', { name: 'Every stage' }).fill('A story is ready when it has acceptance criteria.');
  await page.getByRole('button', { name: 'Save guidance for every repository' }).click();
  await expect(page.getByRole('region', { name: 'Guidance for every repository' }).getByText('Saved.')).toBeVisible();

  await page.reload();
  await expect(everywhere.getByRole('textbox', { name: 'Every stage' })).toHaveValue('A story is ready when it has acceptance criteria.');

  // The repo keeps its own text, and is shown what the factory says above it.
  await openRepo(page);
  await openSection(page, 'Guidance');
  await expect(own.getByRole('textbox', { name: 'Every stage' })).toHaveValue('Use British spelling in comments.');
  await expect(own.getByRole('textbox', { name: 'Plan only' })).toHaveValue('Keep plans to five steps.');
  const above = page.getByRole('region', { name: 'Guidance from the levels above' });
  await expect(above.getByRole('group', { name: 'For every repository' }).getByText('A story is ready when it has acceptance criteria.')).toBeVisible();
  await expect(above.getByText('Use British spelling in comments.')).toHaveCount(0);

  await openProject(page);
  await openSection(page, 'Repos');
  await expect(repoRow(page).getByText('2 notes')).toBeVisible();
});

test("a repo's setting is found by a search, changed in its row, listed in the repo's Overview and put back from there", async ({ page }) => {
  await openRepo(page);
  await page.getByRole('searchbox', { name: 'Find a setting' }).fill('draft or');
  const found = page.getByRole('region', { name: 'Settings found', exact: true });
  await expect(found.getByRole('status')).toHaveText(`1 setting at ${REPO} matches "draft or".`);
  await found.getByRole('link', { name: 'Draft or ready pull request, in Plans and pull requests' }).click();

  // The result opens the row in its section, with its editor open.
  const change = page.getByRole('button', { name: `Change: Draft or ready pull request, for ${REPO}` });
  await expect(change).toHaveAttribute('aria-expanded', 'true');
  await expect(change).toHaveText('Changing');
  await page.getByRole('combobox', { name: 'Draft or ready pull request', exact: true }).selectOption({ label: 'Open pull requests ready for review' });
  const line = page.getByRole('group', { name: 'Draft or ready pull request', exact: true });
  await expect(line.getByText('Set here', { exact: true })).toBeVisible();
  await expect(sections(page).getByRole('link', { name: 'Plans and pull requests', exact: true })).toHaveAccessibleDescription('1 set');

  // The repo's Overview lists it, with what its project would give, and puts it back.
  await openSection(page, 'Overview');
  const own = page.getByRole('region', { name: `What ${REPO} sets for itself`, exact: true });
  await expect(own.getByRole('group', { name: 'Draft or ready pull request', exact: true })).toContainText(`Open pull requests ready for review (${PROJECT}: Open pull requests as drafts)`);
  await own.getByRole('button', { name: `Reset: Draft or ready pull request, for ${REPO}` }).click();
  await expect(own.getByRole('group', { name: 'Draft or ready pull request', exact: true })).toHaveCount(0);
  await expect(sections(page).getByRole('link', { name: 'Plans and pull requests', exact: true })).toHaveAccessibleDescription('');
});
