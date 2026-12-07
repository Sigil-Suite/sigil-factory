// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { JobActions } from './actions.js';
import { FakeWorkItemGateway } from './fakes.js';
import { signedWorkItems } from './signed.js';

const PROJECT = 'Contoso Labs';

/**
 * What a cancelled job says on the work item, under the deployment's name and with its
 * signature. The rest of what the actions do is tested through the routes that call them,
 * in `api/routes.integration.test.ts`.
 */
describe('JobActions, cancelling a queued job', () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let gateway: FakeWorkItemGateway;
  const logger = createLogger('silent');
  /** No job is running in this worker, so a cancel is carried out at once. */
  const idle = { cancel: () => false };

  const queue = (automatic = false) =>
    jobs.create({ project: PROJECT, workItemId: 42, repo: 'Contoso Web', stage: automatic ? 'review' : 'plan', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: 0, automatic });

  beforeEach(async () => {
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
    gateway = new FakeWorkItemGateway();
    gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:planning'] });
  });

  afterEach(() => handle.close());

  it('says so as Sigil Factory when it was given no name to read', async () => {
    const job = await queue();

    expect(await new JobActions(jobs, gateway, idle, logger).cancel(job.id, 'ana')).toBe('cancelled');

    expect(gateway.comments).toEqual([{ id: 42, markdown: 'Sigil Factory cancelled the **plan** stage before it started, at the request of ana.' }]);
  });

  it("says so under the deployment's name, written as plain text, with its signature as the last line", async () => {
    const actions = new JobActions(jobs, signedWorkItems(gateway, () => 'Questions to the platform team', logger), idle, logger, Date.now, async () => 'Acme_Forge [QA]');

    await actions.cancel((await queue()).id, 'ana');
    await actions.cancel((await queue(true)).id, 'ana');

    expect(gateway.comments.map((comment) => comment.markdown)).toEqual([
      'Acme\\_Forge \\[QA\\] cancelled the **plan** stage before it started, at the request of ana.\n\n_— Questions to the platform team_',
      'Acme\\_Forge \\[QA\\] cancelled the automatic review of the pull request, at the request of ana. The implementation is not affected: its pull request is still open and waiting for review.\n\n_— Questions to the platform team_',
    ]);
    // Cancelled as a plan, the item is let go; cancelled as an automatic review, it is awaiting review again.
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:awaiting-review']);
  });

  it.each(['factory:planning', 'factory:running'])('releases a work item that carried %s, and claims it with the tag of its stage on a retry', async (running) => {
    const item = await gateway.getWorkItem(PROJECT, 42);
    await gateway.setTags(PROJECT, 42, item.rev, ['mvp', running]);
    const actions = new JobActions(jobs, gateway, idle, logger);
    const job = await queue();

    await actions.cancel(job.id, 'ana');
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp']);

    const retried = await actions.retry(job.id, 'ana');
    expect(retried).toMatchObject({ stage: 'plan', status: 'queued' });
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:planning']);
  });

  it('still cancels and says so, as Sigil Factory, when the name cannot be read', async () => {
    const actions = new JobActions(jobs, gateway, idle, logger, Date.now, () => {
      throw new Error('The database is locked.');
    });
    const job = await queue();

    expect(await actions.cancel(job.id, 'ana')).toBe('cancelled');

    expect((await jobs.get(job.id))?.status).toBe('cancelled');
    expect(gateway.comments[0]!.markdown).toBe('Sigil Factory cancelled the **plan** stage before it started, at the request of ana.');
  });
});
