// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { FeatureRunRow, JobRow } from '../db/schema.js';
import type { BuiltFrom } from '../stages/plan-items.js';
import type { FeatureApprovalDecision } from './feature-run-intake.js';
import { createLogger } from '../logger.js';
import { fakePerson, FakeWorkItemGateway } from './fakes.js';
import type { IntakeDecision } from './intake.js';
import { PlanApprovals, type PlanApprovalsOptions } from './plan-approvals.js';
import type { TagAdder, WorkItemSnapshot } from './ports.js';

const PROJECT = 'Contoso Labs';
const logger = createLogger('silent');
const ana = fakePerson('ana@example.com');

/** A work item held for its plan's approval, with its Plan, the jobs on record for it, and a stand-in for intake. */
async function world(
  options: {
    lastJob?: Partial<JobRow> | null;
    allowed?: (approver: TagAdder) => boolean;
    types?: string[];
    settings?: { planWorkItemType: string; planFallbackToTask: boolean };
    slack?: Pick<PlanApprovalsOptions, 'slackApproval' | 'isFactoryApprover' | 'approvingFromSlack'>;
    /** For a Feature: whether its run waits for its Plan, and what starting implement on the Feature comes to. */
    feature?: { waits: boolean; start?: FeatureApprovalDecision };
  } = {},
) {
  const gateway = new FakeWorkItemGateway();
  if (options.types) {
    gateway.types = options.types;
  }
  gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:awaiting-review'] });
  const plan = await gateway.createChild(PROJECT, 42, { type: 'Plan', title: 'Plan: Add export', markdown: '1. Add it.', tags: ['factory:plan-item'] });
  const started: { workItem: WorkItemSnapshot; approver: TagAdder; startedBy?: string }[] = [];
  const features: { workItem: WorkItemSnapshot; built: BuiltFrom }[] = [];
  const lastJob = options.lastJob === undefined ? { stage: 'plan', status: 'succeeded' } : options.lastJob;
  const approvals = new PlanApprovals(
    gateway,
    { listForWorkItem: async () => (lastJob ? [{ stage: 'refine', status: 'succeeded' } as JobRow, lastJob as JobRow] : []) },
    {
      isAllowedApprover: async (approver) => (options.allowed ?? (() => true))(approver),
      startOnApproval: async (workItem, approver, startedBy): Promise<IntakeDecision> => {
        started.push({ workItem, approver, ...(startedBy ? { startedBy } : {}) });
        return { action: 'queued', job: { id: 'job-9' } as JobRow };
      },
      ...(options.feature
        ? {
            featureWaitsForPlan: async () => options.feature!.waits,
            startFeatureOnApproval: async (workItem: WorkItemSnapshot, _approver: TagAdder, built: BuiltFrom): Promise<FeatureApprovalDecision> => {
              features.push({ workItem, built });
              return options.feature!.start ?? { action: 'feature-run', run: {} as FeatureRunRow, started: true };
            },
          }
        : {}),
    },
    {
      settingsFor: (project) => {
        if (project !== PROJECT) {
          throw new Error(`The project "${project}" is not known to the factory`);
        }
        return options.settings ?? { planWorkItemType: 'Plan', planFallbackToTask: true };
      },
      ...options.slack,
    },
    logger,
  );
  return { gateway, plan, approvals, started, features };
}

describe('the approval of a plan, found by the poll', () => {
  it('starts implement for a work item held for its plan once the plan is Approved, under the approver', async () => {
    const { gateway, plan, approvals, started } = await world();
    expect(await approvals.run([PROJECT])).toBe(0);

    gateway.movePlan(PROJECT, plan.id, 'Approved', ana);

    expect(await approvals.run([PROJECT])).toBe(1);
    expect(started.map((entry) => [entry.workItem.id, entry.approver.name])).toEqual([[42, 'ana@example.com']]);
  });

  it('starts nothing for a work item whose last job is not a plan that succeeded, or that has none', async () => {
    for (const lastJob of [{ stage: 'implement', status: 'succeeded' }, { stage: 'plan', status: 'failed' }, null]) {
      const { gateway, plan, approvals, started } = await world({ lastJob });
      gateway.movePlan(PROJECT, plan.id, 'Approved', ana);
      expect(await approvals.run([PROJECT]), JSON.stringify(lastJob)).toBe(0);
      expect(started).toEqual([]);
    }
  });

  it('starts nothing when the Approved plan is not the current one: a newer plan is still a Draft', async () => {
    const { gateway, plan, approvals, started } = await world();
    gateway.movePlan(PROJECT, plan.id, 'Approved', ana);
    await gateway.createChild(PROJECT, 42, { type: 'Plan', title: 'Plan: Add export', markdown: '1. Something else.', tags: [] });

    expect(await approvals.run([PROJECT])).toBe(0);
    expect(started).toEqual([]);
    expect(gateway.comments).toEqual([]);
  });

  it('starts nothing where the project has no plan type, whose plans are approved by the tag', async () => {
    const { gateway, plan, approvals, started } = await world({ settings: { planWorkItemType: 'Implementation Plan', planFallbackToTask: true } });
    gateway.movePlan(PROJECT, plan.id, 'Approved', ana);
    expect(await approvals.run([PROJECT])).toBe(0);
    expect(started).toEqual([]);
  });

  it('says once on the work item why implement did not start from a plan edited after its approval, and starts it once it is approved again', async () => {
    const { gateway, plan, approvals, started } = await world();
    gateway.movePlan(PROJECT, plan.id, 'Approved', ana);
    gateway.editPlan(PROJECT, plan.id, '1. Add it, and test it.', fakePerson('ben@example.com'));

    expect(await approvals.run([PROJECT])).toBe(0);
    expect(await approvals.run([PROJECT])).toBe(0);
    expect(gateway.comments.map((comment) => comment.markdown)).toEqual([
      `Implement did not start: Plan #${plan.id} was approved at revision 2 and edited after that, at revision 3; it is at revision 3 now. Only the plan that was approved is built from. Approve it again: move Plan #${plan.id} to Draft, then back to Approved.`,
    ]);
    expect(started).toEqual([]);

    gateway.movePlan(PROJECT, plan.id, 'Draft', ana);
    gateway.movePlan(PROJECT, plan.id, 'Approved', ana);
    expect(await approvals.run([PROJECT])).toBe(1);
  });

  it('refuses a plan approved by someone not allowed to start jobs, naming them', async () => {
    const { gateway, plan, approvals, started } = await world({ allowed: (approver) => approver.name !== 'mallory@example.com' });
    gateway.movePlan(PROJECT, plan.id, 'Approved', fakePerson('mallory@example.com'));

    expect(await approvals.run([PROJECT])).toBe(0);
    expect(gateway.comments[0]!.markdown).toContain('was approved by mallory@example.com, who is not on the list of people allowed to start jobs for this repo');
    expect(started).toEqual([]);
  });

  it('goes on to the next project, and the next work item, when one fails', async () => {
    const { gateway, plan, approvals, started } = await world();
    gateway.movePlan(PROJECT, plan.id, 'Approved', ana);
    gateway.add({ project: PROJECT, id: 43, title: 'Gone', tags: ['factory:awaiting-review'] });
    const other = await gateway.createChild(PROJECT, 43, { type: 'Plan', title: 'Plan: Gone', markdown: 'x', tags: [] });
    gateway.movePlan(PROJECT, other.id, 'Approved', ana);
    const changes = gateway.changes.bind(gateway);
    gateway.changes = async (project, id) => (id === other.id ? Promise.reject(new Error('the history could not be read')) : changes(project, id));

    expect(await approvals.run(['Missing project', PROJECT])).toBe(1);
    expect(started.map((entry) => entry.workItem.id)).toEqual([42]);
  });

  it('says nothing when the refusal cannot be posted, and tries no more for that approval', async () => {
    const { gateway, plan, approvals } = await world({ allowed: () => false });
    gateway.movePlan(PROJECT, plan.id, 'Approved', ana);
    let attempts = 0;
    gateway.addComment = () => {
      attempts += 1;
      return Promise.reject(new Error('Azure DevOps refused the comment'));
    };

    expect(await approvals.run([PROJECT])).toBe(0);
    expect(await approvals.run([PROJECT])).toBe(0);
    expect(attempts).toBe(1);
  });

  describe('from Slack', () => {
    const factoryApp: TagAdder = { id: 'id-app', name: 'Sigil Factory', displayName: 'Sigil Factory', kind: 'app' };
    const isFactoryApprover = async (by: TagAdder) => by.id === factoryApp.id;

    it('starts implement under the person who pressed Approve, by the factory’s record of the press, held to the list by their email', async () => {
      const asked: TagAdder[] = [];
      const record = { by: 'Ana Lima (ana@example.com)', rev: 1, at: '2026-11-27T10:05:00.000Z', email: 'ana@example.com' };
      const { gateway, plan, approvals, started } = await world({
        allowed: (approver) => {
          asked.push(approver);
          return true;
        },
        slack: { slackApproval: async (project, planId, rev) => (project === PROJECT && planId === plan.id && rev === 2 ? record : null), isFactoryApprover },
      });
      gateway.movePlan(PROJECT, plan.id, 'Approved', factoryApp);

      expect(await approvals.run([PROJECT])).toBe(1);
      expect(started.map((entry) => [entry.approver.name, entry.startedBy])).toEqual([['ana@example.com', 'ana@example.com (Slack)']]);
      expect(asked).toEqual([{ id: '', name: 'ana@example.com', displayName: 'ana@example.com', kind: 'person' }]);
    });

    it("refuses a move by the factory's own app that it has no record of, and says so once", async () => {
      const { gateway, plan, approvals, started } = await world({ slack: { slackApproval: async () => null, isFactoryApprover } });
      gateway.movePlan(PROJECT, plan.id, 'Approved', factoryApp);

      expect(await approvals.run([PROJECT])).toBe(0);
      expect(gateway.comments.map((comment) => comment.markdown)).toEqual([expect.stringContaining("was moved to Approved by the factory's own identity at revision 2")]);
      expect(started).toEqual([]);
    });

    it('leaves a plan that a press is moving to Approved for a later poll', async () => {
      const { gateway, plan, approvals, started } = await world({ slack: { approvingFromSlack: (project, planId) => project === PROJECT && planId === plan.id } });
      gateway.movePlan(PROJECT, plan.id, 'Approved', factoryApp);

      expect(await approvals.run([PROJECT])).toBe(0);
      expect(gateway.comments).toEqual([]);
      expect(started).toEqual([]);
    });
  });
});

describe("a Feature's Plan, held by its run", () => {
  it('starts implement again on a Plan approved again while the run waits for it, whatever the Feature last ran (review A4)', async () => {
    // The run was in review; a late bug sent it back to implement, and its Plan was taken back: the Feature's last job is its review.
    const { gateway, plan, approvals, features, started } = await world({ lastJob: { stage: 'review', status: 'succeeded' }, feature: { waits: true } });
    gateway.movePlan(PROJECT, plan.id, 'Approved', ana);

    expect(await approvals.run([PROJECT])).toBe(1);
    expect(features.map((entry) => [entry.workItem.id, entry.built.id])).toEqual([[42, plan.id]]);
    expect(started).toEqual([]);
  });

  it('leaves a Feature whose run does not wait for its Plan', async () => {
    const { gateway, plan, approvals, features } = await world({ feature: { waits: false } });
    gateway.movePlan(PROJECT, plan.id, 'Approved', ana);
    expect(await approvals.run([PROJECT])).toBe(0);
    expect(features).toEqual([]);
  });
});
