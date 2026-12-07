// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { fakePerson, FakePullRequestGateway, FakeWorkItemGateway } from '../orchestrator/fakes.js';
import { recordSource } from './azure-devops.js';

describe("what a record reads from Azure DevOps, through the factory's gateways", () => {
  it("reads the work item's plans, their history and the pull request's state, and changes nothing", async () => {
    const workItems = new FakeWorkItemGateway();
    workItems.add({ project: 'Contoso Labs', id: 42, title: 'Add export', tags: [] });
    const plan = await workItems.createChild('Contoso Labs', 42, { type: 'Plan', title: 'Plan: Add export', markdown: '1. Add it.', tags: ['factory:plan-item'] });
    workItems.movePlan('Contoso Labs', plan.id, 'Approved', fakePerson('ana@example.com'));
    const pullRequests = new FakePullRequestGateway();
    const source = recordSource(workItems, pullRequests);

    expect((await source.childrenOfType('Contoso Labs', 42, 'Plan')).map((child) => [child.id, child.state])).toEqual([[plan.id, 'Approved']]);
    expect((await source.changes('Contoso Labs', plan.id)).map((change) => [change.rev, change.state?.to])).toEqual([
      [1, 'Draft'],
      [2, 'Approved'],
    ]);
    expect((await source.changes('Contoso Labs', plan.id)).at(-1)!.by?.name).toBe('ana@example.com');
    expect(await source.getState({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7 })).toMatchObject({ status: 'active', closed: null });
    expect(pullRequests.stateReads).toEqual([7]);
    expect(workItems.comments).toEqual([]);
  });
});
