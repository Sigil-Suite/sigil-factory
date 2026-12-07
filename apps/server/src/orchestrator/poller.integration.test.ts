// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { FakeWorkItemGateway } from './fakes.js';
import { Intake } from './intake.js';
import { Poller } from './poller.js';

const PROJECT = 'Contoso Labs';
const OTHER = 'Sandbox';

describe('Poller', () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let gateway: FakeWorkItemGateway;
  let intake: Intake;
  let enabled: string[];
  const logger = createLogger('silent');

  const poller = (considered: Pick<Intake, 'consider'> = intake) =>
    new Poller(gateway, considered, { intervalMs: 60_000, enabledProjects: () => enabled }, logger, () => 9_000);

  beforeEach(async () => {
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
    gateway = new FakeWorkItemGateway();
    enabled = [PROJECT];
    intake = new Intake(
      jobs,
      gateway,
      { isAllowedUser: (user) => user === 'owner@example.com', resolveRepo: () => 'Contoso Web', enabledRepos: () => ['Contoso Web'], allowsFactoryAuto: () => true },
      logger,
    );
  });

  afterEach(() => handle.close());

  it('queues a job for each tagged work item in an enabled project', async () => {
    gateway.add({ project: PROJECT, id: 1, title: 'Plan me', tags: ['factory:plan'] });
    gateway.add({ project: PROJECT, id: 2, title: 'Not tagged', tags: ['mvp'] });
    gateway.add({ project: OTHER, id: 3, title: 'Project is off', tags: ['factory:plan'] });

    const result = await poller().pollOnce();

    expect(result).toEqual({ projects: 1, seen: 1, queued: 1, refused: 0, errors: 0, finishedAt: 9_000 });
    expect((await jobs.list()).map((job) => job.workItemId)).toEqual([1]);
    expect(gateway.tagsOf(PROJECT, 1)).toEqual(['factory:planning']);
  });

  it('does not queue the same work item twice', async () => {
    gateway.add({ project: PROJECT, id: 1, title: 'Plan me', tags: ['factory:plan'] });
    const p = poller();

    await p.pollOnce();
    const second = await p.pollOnce();

    expect(second.queued).toBe(0);
    expect(await jobs.list()).toHaveLength(1);
  });

  it('counts refusals', async () => {
    gateway.add({ project: PROJECT, id: 1, title: 'Stranger', tags: ['factory:plan'], addedBy: 'stranger@example.com' });

    const result = await poller().pollOnce();

    expect(result).toMatchObject({ seen: 1, queued: 0, refused: 1 });
  });

  it('keeps going when one project cannot be searched', async () => {
    enabled = [OTHER, PROJECT];
    gateway.failFindTriggeredFor.add(OTHER);
    gateway.add({ project: PROJECT, id: 1, title: 'Plan me', tags: ['factory:plan'] });

    const result = await poller().pollOnce();

    expect(result).toMatchObject({ projects: 2, queued: 1, errors: 1 });
  });

  it('looks for approved plans in the enabled projects on each poll, counting what that queued, and an error when it fails', async () => {
    enabled = [OTHER, PROJECT];
    const looked: string[][] = [];
    let fail = false;
    const approvals = async (projects: string[]) => {
      looked.push(projects);
      if (fail) {
        throw new Error('Azure DevOps answered 503');
      }
      return 2;
    };
    const withApprovals = new Poller(gateway, intake, { intervalMs: 60_000, enabledProjects: () => enabled, approvals }, logger, () => 9_000);

    expect(await withApprovals.pollOnce()).toMatchObject({ queued: 2, errors: 0 });
    fail = true;
    expect(await withApprovals.pollOnce()).toMatchObject({ queued: 0, errors: 1 });
    expect(looked).toEqual([
      [OTHER, PROJECT],
      [OTHER, PROJECT],
    ]);
  });

  it("looks at the running Feature runs' children on each poll, after the approvals, and counts an error when that fails", async () => {
    enabled = [PROJECT];
    const looked: string[] = [];
    let fail = false;
    const featureRuns = async (projects: string[]) => {
      looked.push(`runs:${projects.join(',')}`);
      if (fail) {
        throw new Error('Azure DevOps answered 503');
      }
    };
    const watching = new Poller(gateway, intake, { intervalMs: 60_000, enabledProjects: () => enabled, approvals: async () => (looked.push('approvals'), 0), featureRuns }, logger, () => 9_000);

    expect(await watching.pollOnce()).toMatchObject({ errors: 0 });
    fail = true;
    expect(await watching.pollOnce()).toMatchObject({ errors: 1 });
    expect(looked).toEqual(['approvals', `runs:${PROJECT}`, 'approvals', `runs:${PROJECT}`]);
  });

  it('keeps going when one work item cannot be processed', async () => {
    gateway.add({ project: PROJECT, id: 1, title: 'Breaks', tags: ['factory:plan'] });
    gateway.add({ project: PROJECT, id: 2, title: 'Works', tags: ['factory:plan'] });
    const flaky: Pick<Intake, 'consider'> = {
      consider: (item) => (item.id === 1 ? Promise.reject(new Error('boom')) : intake.consider(item)),
    };

    const result = await poller(flaky).pollOnce();

    expect(result).toMatchObject({ seen: 2, queued: 1, errors: 1 });
  });

  it('never runs two polls at once', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    const slow = new Poller(
      {
        findTriggered: async () => {
          calls += 1;
          await gate;
          return [];
        },
      },
      intake,
      { intervalMs: 60_000, enabledProjects: () => enabled },
      logger,
    );

    const first = slow.pollOnce();
    const second = slow.pollOnce();
    release();

    expect(await second).toBe(await first);
    expect(calls).toBe(1);
  });

  it('remembers the last result and stops cleanly', async () => {
    const p = poller();
    expect(p.lastResult).toBeNull();

    p.start();
    await p.stop();

    expect(p.lastResult).toMatchObject({ projects: 1, errors: 0 });
  });
});
