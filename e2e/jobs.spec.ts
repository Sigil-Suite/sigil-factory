// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { childrenOf, commentsOf, confirmPassword, control, expect, tagAndOpenJob, tagsOf, test } from './support/fixtures.js';

test('a tagged work item becomes a job, its transcript fills in live, and the result is posted to the work item', { tag: '@smoke' }, async ({ page, signIn }) => {
  // Path 2. The agent stops twice, so the page is seen with part of the transcript and more to come.
  await control.scriptAgent({
    steps: [{ say: 'Reading the work item.' }, { wait: true }, { tool: 'Read', input: { file_path: 'README.md' }, output: '# Sandbox' }, { say: 'Drafting the plan.' }, { wait: true }],
    result: '1. Add an export button.',
  });
  await signIn();
  const title = 'Export orders as CSV';
  const id = await tagAndOpenJob(page, title);

  await expect(page.getByRole('heading', { name: `Plan: ${title}` })).toBeVisible();
  await expect(page.getByText('Running', { exact: true })).toBeVisible();
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  await expect(page.getByText('Reading the work item.')).toBeVisible();
  await expect(page.getByText('Drafting the plan.')).toHaveCount(0);
  await expect.poll(tagsOf(id)).toEqual(['factory:planning']);

  await control.releaseAgent();
  await expect(page.getByText('Read README.md')).toBeVisible();
  await expect(page.getByText('Drafting the plan.')).toBeVisible();
  await expect(page.getByText('Run finished')).toHaveCount(0);
  await expect(page.getByText('Running', { exact: true })).toBeVisible();

  await control.releaseAgent();
  await expect(page.getByText('Run finished')).toBeVisible();
  await expect(page.getByText('Succeeded', { exact: true })).toBeVisible();
  await expect(page.getByText('Comment posted')).toBeVisible();

  // The plan is written into a Plan under the work item, as Markdown and a Draft; the comment says where, and how to approve it.
  await expect.poll(childrenOf(id, 'Plan')).toEqual([expect.objectContaining({ title: `Plan: ${title}`, state: 'Draft', description: '1. Add an export button.', markdown: true })]);
  const [plan] = await childrenOf(id, 'Plan')();
  await expect.poll(commentsOf(id)).toContain(`## Implementation plan\n\nThe implementation plan is in [Plan #${plan!.id}](`);
  await expect.poll(commentsOf(id)).toContain(`**This plan is waiting for approval.** Move Plan #${plan!.id} to Approved`);
  await expect.poll(tagsOf(id)).toEqual(['factory:awaiting-review']);
  expect(await control.unexpectedAzureDevOpsCalls()).toEqual([]);
});

test('a stage is started from a job page once the password is given again', async ({ page, signIn }) => {
  // Path 3.
  const account = await signIn();
  const title = 'Show the last sign-in time';
  const id = await tagAndOpenJob(page, title);
  await expect(page.getByText('Succeeded', { exact: true })).toBeVisible();
  await expect.poll(tagsOf(id)).toEqual(['factory:awaiting-review']);
  const planJob = page.url();

  await page.getByLabel('Run a stage on this work item').selectOption({ label: 'Refine' });
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await confirmPassword(page);

  await expect(page.getByRole('heading', { name: `Refine: ${title}` })).toBeVisible();
  expect(page.url()).not.toBe(planJob);
  await expect(page.getByText(`Triggered by ${account.username} (dashboard) with factory:refine`)).toBeVisible();
  await expect(page.getByText('Succeeded', { exact: true })).toBeVisible();
  await expect.poll(commentsOf(id)).toContain('## Refinement');
});

test('a running job is cancelled from its page', async ({ page, signIn }) => {
  // Path 4, first half. The agent waits for a release that never comes.
  await control.scriptAgent({ steps: [{ say: 'Starting on it.' }, { wait: true }] });
  await signIn();
  const id = await tagAndOpenJob(page, 'Rename the billing tab');
  await expect(page.getByText('Starting on it.')).toBeVisible();

  await page.getByRole('button', { name: 'Cancel job' }).click();

  await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
  await expect(page.getByText('The job was cancelled')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel job' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  await expect.poll(commentsOf(id)).toContain('Sigil Factory cancelled the **plan** stage.');
  await expect.poll(tagsOf(id)).not.toContain('factory:planning');
});

test('a failed job says why, and Retry runs the stage again as a new job', async ({ page, signIn }) => {
  // Path 4, second half. The first run fails; the retry plays the default script and succeeds.
  await control.scriptAgent({ steps: [{ say: 'Looking for the report.' }], fail: 'The scripted agent failed on purpose.' });
  await signIn();
  const id = await tagAndOpenJob(page, 'Fix the totals on the monthly report');

  await expect(page.getByText('Failed', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Why it failed' })).toBeVisible();
  await expect(page.getByText('The scripted agent failed on purpose.').first()).toBeVisible();
  await expect.poll(commentsOf(id)).toContain('Sigil Factory could not finish the **plan** stage.');
  await expect.poll(tagsOf(id)).toEqual(['factory:failed']);
  const failedJob = page.url();

  await page.getByRole('button', { name: 'Retry' }).click();

  await expect(page).not.toHaveURL(failedJob);
  await expect(page.getByText('Succeeded', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Why it failed' })).toHaveCount(0);
  await expect.poll(tagsOf(id)).toEqual(['factory:awaiting-review']);
});

test('an operator sees what the agent was told and exports the record of the work item, whose hash matches the file', async ({ page, signIn }) => {
  await signIn('operator');
  const title = 'Keep the record of a change';
  const id = await tagAndOpenJob(page, title);
  await expect(page.getByText('Succeeded', { exact: true })).toBeVisible();
  await expect.poll(commentsOf(id)).toContain('## Implementation plan');

  // The job's page is read once it has finished, as someone coming back to it would.
  await page.reload();
  const told = page.getByRole('region', { name: 'What the agent was told' });
  await told.getByRole('button', { name: 'Show what the agent was told' }).click();
  await expect(told.getByText(`Work item ${id} in the project`)).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: `Export the record of User Story #${id}` }).click()]);
  const bytes = fs.readFileSync(await download.path());
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  expect(download.suggestedFilename()).toMatch(new RegExp(`-work-item-${id}-${sha256.slice(0, 12)}\\.json$`));
  await expect(page.getByRole('status')).toContainText(`Its SHA-256 is ${sha256}`);
  const record = JSON.parse(bytes.toString('utf8')) as { format: number; jobs: { told: { kept: boolean }; postedResult: string | null }[] };
  expect(record.format).toBe(1);
  expect(record.jobs).toHaveLength(1);
  expect(record.jobs[0]!.told.kept).toBe(true);
  expect(record.jobs[0]!.postedResult).toContain('## Implementation plan');
});
