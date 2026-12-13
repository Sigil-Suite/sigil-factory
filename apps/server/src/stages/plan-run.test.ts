// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { defaultJobSettings, type JobSettings } from '../db/job-settings.js';
import type { JobRow } from '../db/schema.js';
import { createLogger } from '../logger.js';
import { fakePerson, FakeWorkItemGateway } from '../orchestrator/fakes.js';
import type { WorkItemSnapshot } from '../orchestrator/ports.js';
import { findPlan, gateImplement, planComments, writePlan, type PlanRun } from './plan-run.js';
import type { FactoryStageRunnerDependencies } from './runner.js';

const PROJECT = 'Contoso Labs';
const log = createLogger('silent');
const ana = fakePerson('ana@example.com');

const job = (over: Partial<JobRow> = {}): JobRow => ({ id: 'job-1', project: PROJECT, workItemId: 42, repo: 'Contoso Web', stage: 'implement', triggeredBy: 'ben@example.com', triggeredAt: Date.parse('2026-11-26T11:00:00Z'), ...over }) as JobRow;
const settings = (over: Partial<JobSettings['values']> = {}): JobSettings => {
  const base = defaultJobSettings();
  return { ...base, values: { ...base.values, ...over } };
};

/** A work item with a fake Azure DevOps to keep its plans in, and the dependencies the plan's steps use. */
function world(over: Partial<FactoryStageRunnerDependencies> = {}) {
  const gateway = new FakeWorkItemGateway();
  gateway.actingAs = fakePerson('factory@example.com');
  const workItem: WorkItemSnapshot = gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: [] });
  const recorded: unknown[] = [];
  const deps = {
    plans: gateway,
    context: gateway,
    mayApprove: (approver: { name: string }) => approver.name === 'ana@example.com',
    recordPlan: (_job: JobRow, built: unknown) => void recorded.push(built),
    ...over,
  } as unknown as FactoryStageRunnerDependencies;
  return { gateway, workItem, deps, recorded };
}

describe("finding a stage's plan", () => {
  it('finds where the plans go and the current plan among the children', async () => {
    const { gateway, deps } = world();
    const plan = await gateway.createChild(PROJECT, 42, { type: 'Plan', title: 'Plan: Add export', markdown: 'x', tags: [] });

    expect(await findPlan(deps, job(), settings(), true, log)).toMatchObject({ target: { kind: 'type', type: 'Plan' }, current: { id: plan.id }, built: null });
  });

  it('refuses a plan job where the type is missing and the fallback is off, and lets implement go on there without one', async () => {
    const { gateway, deps } = world();
    gateway.types = ['Bug', 'Task'];

    expect(await findPlan(deps, job(), settings({ planFallbackToTask: false }), true, log)).toEqual({ error: expect.stringContaining('has no work item type "Plan"') });
    expect(await findPlan(deps, job(), settings({ planFallbackToTask: false }), false, log)).toBeNull();
    expect(await findPlan(deps, job(), settings(), true, log)).toMatchObject({ target: { kind: 'task', type: 'Task' }, current: null });
  });

  it('fails when the types or the children cannot be read', async () => {
    const { gateway, deps } = world();
    gateway.failWorkItemTypes = true;
    expect(await findPlan(deps, job(), settings(), true, log)).toEqual({ error: "The project's work item types could not be read, so the factory could not tell where the plan of this work item is kept (Contoso Labs): The process could not be read" });

    gateway.failWorkItemTypes = false;
    gateway.childrenOfType = () => Promise.reject(new Error('it answered 500'));
    expect(await findPlan(deps, job(), settings(), true, log)).toEqual({ error: "The work item's plan could not be read from its children (Plan): it answered 500" });
  });

  it("reads the comments on the plan's work item, and none when they cannot be read", async () => {
    const { gateway, deps } = world();
    const plan = await gateway.createChild(PROJECT, 42, { type: 'Plan', title: 'P', markdown: 'x', tags: [] });
    gateway.addPersonComment(plan.id, 'Ana', 'Name the file.');

    expect(await planComments(deps, job(), plan, log)).toEqual([{ author: 'Ana', createdAt: '', text: 'Name the file.' }]);
    gateway.listComments = () => Promise.reject(new Error('refused'));
    expect(await planComments(deps, job(), plan, log)).toEqual([]);
  });
});

describe('the gate implement starts through', () => {
  const planned = async (state?: string) => {
    const made = world();
    const plan = await made.gateway.createChild(PROJECT, 42, { type: 'Plan', title: 'Plan: Add export', markdown: '1. Add it.', tags: [] });
    if (state) {
      made.gateway.movePlan(PROJECT, plan.id, state, ana);
    }
    const run: PlanRun = { target: { kind: 'type', type: 'Plan' }, current: (await made.gateway.childrenOfType(PROJECT, 42, 'Plan'))[0]!, built: null };
    return { ...made, plan, run };
  };

  it('builds from an Approved plan and records it on the job', async () => {
    const { deps, workItem, run, plan, recorded } = await planned('Approved');

    const gate = await gateImplement(deps, job(), workItem, settings(), run, log);

    expect(gate).toEqual({ built: expect.objectContaining({ id: plan.id, rev: 2, state: 'Approved', approval: { rev: 2, by: 'ana@example.com', at: expect.any(String), how: 'state' } }) });
    expect(recorded).toEqual([(gate as { built: unknown }).built]);
  });

  it('refuses a Draft where approval is required, and builds from it on a factory:auto item with the override off', async () => {
    const { deps, workItem, run } = await planned();

    expect(await gateImplement(deps, job(), workItem, settings(), run, log)).toEqual({ error: expect.stringContaining('is Draft, not Approved') });
    expect(await gateImplement(deps, job(), { ...workItem, tags: ['factory:auto'] }, settings({ planApproval: false }), run, log)).toEqual({ built: expect.objectContaining({ state: 'Draft', approval: null }) });
    expect(await gateImplement(deps, job(), { ...workItem, tags: ['factory:auto'] }, settings({ planApproval: true }), run, log)).toEqual({ error: expect.stringContaining('is Draft, not Approved') });
  });

  it('refuses an approver who may not start jobs, and one nobody was asked about', async () => {
    const { deps, workItem, run } = await planned('Approved');

    expect(await gateImplement({ ...deps, mayApprove: () => false }, job(), workItem, settings(), run, log)).toEqual({ error: expect.stringContaining('was approved by ana@example.com, who is not on the list') });
    expect(await gateImplement({ ...deps, mayApprove: undefined }, job(), workItem, settings(), run, log)).toEqual({ error: expect.stringContaining('who is not on the list') });
  });

  it('fails when the history cannot be read, and goes on when the plan cannot be recorded on the job', async () => {
    const { gateway, deps, workItem, run } = await planned('Approved');
    const changes = gateway.changes.bind(gateway);
    gateway.changes = () => Promise.reject(new Error('it answered 503'));
    expect(await gateImplement(deps, job(), workItem, settings(), run, log)).toEqual({ error: expect.stringMatching(/^Implement did not start: the history of Plan #\d+ could not be read, so the factory cannot tell who approved it and at which revision: it answered 503$/) });

    gateway.changes = changes;
    expect(await gateImplement({ ...deps, recordPlan: () => Promise.reject(new Error('the database is busy')) }, job(), workItem, settings(), run, log)).toEqual({ built: expect.objectContaining({ state: 'Approved' }) });
  });

  it('takes a move to Approved the factory made for a press in Slack as the approval of whoever pressed, held to the list by their email', async () => {
    const made = world();
    const plan = await made.gateway.createChild(PROJECT, 42, { type: 'Plan', title: 'Plan: Add export', markdown: '1. Add it.', tags: [] });
    const app = { id: 'id-app', name: 'Sigil Factory', displayName: 'Sigil Factory', kind: 'app' as const };
    made.gateway.movePlan(PROJECT, plan.id, 'Approved', app);
    const run: PlanRun = { target: { kind: 'type', type: 'Plan' }, current: (await made.gateway.childrenOfType(PROJECT, 42, 'Plan'))[0]!, built: null };
    const asked: string[] = [];
    const record = { by: 'Ana Lima (ana@example.com)', rev: 1, at: '2026-11-27T10:05:00.000Z', email: 'ana@example.com' };
    const deps = {
      ...made.deps,
      mayApprove: (approver: { name: string; kind: string }) => {
        asked.push(`${approver.name} as ${approver.kind}`);
        return approver.name === 'ana@example.com';
      },
      slackApproval: async (project: string, planId: number, rev: number) => (project === PROJECT && planId === plan.id && rev === 2 ? record : null),
      isFactoryApprover: async (by: { id: string }) => by.id === 'id-app',
    } as unknown as FactoryStageRunnerDependencies;

    expect(await gateImplement(deps, job(), made.workItem, settings(), run, log)).toEqual({ built: expect.objectContaining({ approval: { rev: 1, by: 'Ana Lima (ana@example.com)', at: '2026-11-27T10:05:00.000Z', how: 'slack' } }) });
    expect(asked).toEqual(['ana@example.com as person']);

    // Without the record, the factory's own move approves nothing.
    expect(await gateImplement({ ...deps, slackApproval: async () => null }, job(), made.workItem, settings(), run, log)).toEqual({ error: expect.stringContaining("by the factory's own identity") });
    // And without a way to tell the factory's own moves, the mover is held to the list like anyone.
    expect(await gateImplement({ ...deps, slackApproval: undefined, isFactoryApprover: undefined }, job(), made.workItem, settings(), run, log)).toEqual({ error: expect.stringContaining('was approved by Sigil Factory, who is not on the list') });
  });

  it('goes on with nothing to build from for a work item with no plan, and reads no history for a Task', async () => {
    const { gateway, deps, workItem } = world();
    expect(await gateImplement(deps, job(), workItem, settings(), { target: { kind: 'type', type: 'Plan' }, current: null, built: null }, log)).toEqual({ built: null });

    const task = await gateway.createChild(PROJECT, 42, { type: 'Task', title: 'Plan: Add export', markdown: 'x', tags: ['factory:plan-item'] });
    gateway.changes = () => Promise.reject(new Error('not asked'));
    expect(await gateImplement(deps, job(), workItem, settings(), { target: { kind: 'task', type: 'Task', missing: 'Plan' }, current: task, built: null }, log)).toEqual({
      built: expect.objectContaining({ type: 'Task', approval: { rev: 1, by: 'ben@example.com', at: '2026-11-26T11:00:00.000Z', how: 'tag' } }),
    });
  });
});

describe("writing a plan job's result into its work item", () => {
  const run = (current: PlanRun['current'] = null, target: PlanRun['target'] = { kind: 'type', type: 'Plan' }): PlanRun => ({ target, current, built: null });

  it('creates the first plan in Draft, titled after the work item and tagged as the factory\'s', async () => {
    const { gateway, deps, workItem } = world();

    const written = await writePlan(deps, { job: job(), workItem, log }, run(), '1. Add it.', null);

    const [plan] = await gateway.childrenOfType(PROJECT, 42, 'Plan');
    expect(plan).toMatchObject({ title: 'Plan: Add export', state: 'Draft', description: '1. Add it.', tags: ['factory:plan-item'] });
    expect(written).toEqual({ note: expect.stringContaining(`[Plan #${plan!.id}]`), plan: { id: plan!.id, type: 'Plan', rev: plan!.rev, url: plan!.url, approval: 'state', state: 'Draft', superseded: null } });
  });

  it("assigns a new plan to the work item's owner, and to nobody for a work item assigned to nobody", async () => {
    const owned = world();
    const olga = { id: 'id-olga', name: 'Olga Owner', signIn: 'olga@example.com' };
    await writePlan(owned.deps, { job: job(), workItem: { ...owned.workItem, assignedTo: olga }, log }, run(), '1. Add it.', null);
    const unowned = world();
    await writePlan(unowned.deps, { job: job(), workItem: { ...unowned.workItem, assignedTo: null }, log }, run(), '1. Add it.', null);

    const [plan] = await owned.gateway.childrenOfType(PROJECT, 42, 'Plan');
    expect((await owned.gateway.getWorkItem(PROJECT, plan!.id)).assignedTo).toEqual(olga);
    const [none] = await unowned.gateway.childrenOfType(PROJECT, 42, 'Plan');
    expect((await unowned.gateway.getWorkItem(PROJECT, none!.id)).assignedTo).toBeNull();
  });

  it('revises a Draft in place, saying so on it, and a Task approved by the tag', async () => {
    const { gateway, deps, workItem } = world();
    const draft = await gateway.createChild(PROJECT, 42, { type: 'Plan', title: 'P', markdown: 'First.', tags: [] });

    await writePlan(deps, { job: job(), workItem, log }, run(draft), 'Second.', '**This is a revision of the earlier result.**');
    await writePlan(deps, { job: job(), workItem, log }, run(draft), 'Third.', null);

    expect((await gateway.childrenOfType(PROJECT, 42, 'Plan')).map((each) => [each.id, each.description])).toEqual([[draft.id, 'Third.']]);
    expect(gateway.comments.filter((comment) => comment.id === draft.id).map((comment) => comment.markdown)).toEqual([expect.stringContaining('The plan stage revised this plan. This is a revision of the earlier result.')]);

    const task = await gateway.createChild(PROJECT, 42, { type: 'Task', title: 'Plan: Add export', markdown: 'x', tags: ['factory:plan-item'] });
    expect(await writePlan(deps, { job: job(), workItem, log }, run(task, { kind: 'task', type: 'Task', missing: 'Plan' }), 'y', null)).toMatchObject({ plan: { id: task.id, type: 'Task', approval: 'tag' } });
  });

  it('supersedes an approved plan with a new one, leaving its text as it was', async () => {
    const { gateway, deps, workItem } = world();
    const approved = await gateway.createChild(PROJECT, 42, { type: 'Plan', title: 'P', markdown: 'Approved text.', tags: [] });
    gateway.movePlan(PROJECT, approved.id, 'Approved', ana);
    const current = (await gateway.childrenOfType(PROJECT, 42, 'Plan'))[0]!;

    const written = await writePlan(deps, { job: job(), workItem, log }, run(current), 'Revised text.', null);

    const plans = await gateway.childrenOfType(PROJECT, 42, 'Plan');
    expect(plans.map((each) => [each.id === approved.id, each.state, each.description])).toEqual([
      [true, 'Superseded', 'Approved text.'],
      [false, 'Draft', 'Revised text.'],
    ]);
    expect(written).toMatchObject({ note: expect.stringContaining('was approved, so it was left as it was and moved to Superseded'), plan: { state: 'Draft', superseded: { id: approved.id, type: 'Plan' } } });
    expect(gateway.comments.find((comment) => comment.id === approved.id)?.markdown).toContain('so this plan was left as it was and moved to Superseded');
  });

  it('writes the new plan even when the old one cannot be moved to Superseded or commented on', async () => {
    const { gateway, deps, workItem } = world();
    const approved = await gateway.createChild(PROJECT, 42, { type: 'Plan', title: 'P', markdown: 'Approved text.', tags: [] });
    gateway.movePlan(PROJECT, approved.id, 'Approved', ana);
    gateway.setState = () => Promise.reject(new Error('the rules refuse it'));
    gateway.addComment = () => Promise.reject(new Error('comments are off'));

    const written = await writePlan(deps, { job: job(), workItem, log }, run((await gateway.childrenOfType(PROJECT, 42, 'Plan'))[0]!), 'Revised.', null);

    expect(written).toMatchObject({ plan: { type: 'Plan' } });
    expect((await gateway.childrenOfType(PROJECT, 42, 'Plan')).map((each) => each.state)).toEqual(['Approved', 'Draft']);
  });

  it('fails when the plan cannot be written into its work item', async () => {
    const { gateway, deps, workItem } = world();
    gateway.types = ['Bug'];

    expect(await writePlan(deps, { job: job(), workItem, log }, run(), 'x', null)).toEqual({ error: 'The plan was written, but could not be put in its work item (Plan): VS402323: Work item type Plan does not exist in project Contoso Labs.' });
  });
});
