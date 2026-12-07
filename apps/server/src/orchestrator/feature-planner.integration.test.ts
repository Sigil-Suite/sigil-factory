// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../db/client.js';
import { FeatureProposalRepository } from '../db/feature-proposals.js';
import { FeatureRunRepository } from '../db/feature-runs.js';
import { JobRepository } from '../db/jobs.js';
import { eq } from 'drizzle-orm';
import { jobs as jobsTable, type JobRow } from '../db/schema.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { fakePerson, FakeWorkItemGateway } from './fakes.js';
import { featurePhaseHandlers } from './feature-phases.js';
import { FeaturePlanner } from './feature-planner.js';
import { FeatureRefiner } from './feature-refiner.js';
import { FeatureRunJobRouter } from './feature-run-jobs.js';
import { Intake } from './intake.js';
import { PlanApprovals } from './plan-approvals.js';
import type { FinishedAfter, StageOutcome, StageRunner, WorkItemSnapshot } from './ports.js';
import { StuckTagRepair } from './stuck-tag-repair.js';
import { Worker } from './worker.js';

const PROJECT = 'Contoso Labs';
const FEATURE = 70;
const PREDECESSOR = { rel: 'System.LinkTypes.Dependency-Reverse', name: 'Predecessor' };
const ana = fakePerson('ana@example.com');
const stranger = fakePerson('stranger@example.com');

const planText = (order: number[], extra = '') => ['## Summary', '', 'Three stories.', '', '## Build order', '', ...order.map((id, index) => `${index + 1}. #${id} Story ${id}`), extra].join('\n');

describe('plan on a Feature', () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let runs: FeatureRunRepository;
  let gateway: FakeWorkItemGateway;
  let planner: FeaturePlanner;
  let router: FeatureRunJobRouter;
  let intake: Intake;
  let approvals: PlanApprovals;
  let now: number;
  /** What the plan job writes as the Plan's Description, or why it fails. */
  let answer: string | { fails: string };
  let notices: { job: JobRow | undefined; after: FinishedAfter }[];
  /** Whether the repo allows factory:auto. */
  let autoAllowed: boolean;

  /** A stage runner that does what the plan stage does for a Feature's plan job: writes the Plan under the Feature, in Draft. */
  const runner: StageRunner = {
    run: async (job, item): Promise<StageOutcome> => {
      if (typeof answer !== 'string') {
        return { status: 'failed', error: answer.fails };
      }
      const plan = await gateway.createChild(job.project, item.id, { type: 'Plan', title: `Plan: ${item.title}`, markdown: answer, tags: ['factory:plan-item'] });
      return { status: 'succeeded', summary: `## Implementation plan\n\nThe implementation plan is in Plan #${plan.id} (Draft).`, plan: { id: plan.id, type: 'Plan', rev: plan.rev, url: plan.url, approval: 'state' } };
    },
  };
  const work = async () => {
    const worker = new Worker(jobs, gateway, runner, createLogger('silent'), { concurrency: 1, pollIntervalMs: 60_000, featureRuns: router });
    while ((await worker.pump()) > 0) {
      await worker.drain();
    }
  };

  const addStory = (id: number, state = 'New') => gateway.add({ project: PROJECT, id, title: `Story ${id}`, tags: [], parent: FEATURE, description: `Build ${id}.\nRepo: Contoso Web`, state });
  const tagFeature = async (tag: string): Promise<WorkItemSnapshot> => {
    gateway.actingAs = fakePerson('owner@example.com');
    const current = await gateway.getWorkItem(PROJECT, FEATURE);
    const tagged = await gateway.setTags(PROJECT, FEATURE, current.rev, [...current.tags, tag]);
    gateway.actingAs = null;
    return tagged;
  };
  const commentsOn = (id: number) => gateway.comments.filter((comment) => comment.id === id).map((comment) => comment.markdown);
  const run = async () => (await runs.find(PROJECT, FEATURE))!;
  const planOf = async () => (await gateway.childrenOfType(PROJECT, FEATURE, 'Plan')).at(-1)!;
  const intakeWith = (allowed: (user: string) => boolean) =>
    new Intake(
      jobs,
      gateway,
      {
        isAllowedUser: (user) => allowed(user),
        resolveRepo: (_project, repo) => (repo.toLowerCase() === 'contoso web' ? 'Contoso Web' : null),
        enabledRepos: () => ['Contoso Web'],
        allowsFactoryAuto: () => autoAllowed,
        featureRuns: { runs, workItems: gateway, handlers: featurePhaseHandlers({ refine: async () => undefined, plan: planner.handler }), busy: (found) => jobs.hasActiveFeatureRunJob(found.id) },
      },
      createLogger('silent'),
      () => now,
    );
  /** Plans the Feature to the end: its Plan is written, and the Feature waits for its approval. */
  const planned = async () => {
    await intake.consider(await tagFeature('factory:plan'));
    await work();
    return planOf();
  };

  beforeEach(async () => {
    handle = await openTestDatabase();
    now = 5_000;
    jobs = new JobRepository(handle.db, () => now);
    runs = new FeatureRunRepository(handle.db, () => now);
    gateway = new FakeWorkItemGateway();
    gateway.add({ project: PROJECT, id: FEATURE, title: 'Feature runs', type: 'Feature', tags: ['mvp'], description: 'The whole Feature.', state: 'Active' });
    addStory(71);
    addStory(72);
    addStory(73);
    addStory(74, 'Closed');
    gateway.add({ project: PROJECT, id: 75, title: 'A bug', type: 'Bug', tags: [], parent: FEATURE, description: 'Repo: Contoso Web' });
    // 73 is built after 71.
    gateway.link(PROJECT, 73, 71, PREDECESSOR);
    answer = planText([71, 72, 73]);
    notices = [];
    autoAllowed = true;
    const refiner = new FeatureRefiner({ workItems: gateway, jobs, runs, proposals: new FeatureProposalRepository(handle.db, () => now), organizationUrl: 'https://dev.azure.com/example', logger: createLogger('silent') });
    planner = new FeaturePlanner({
      workItems: gateway,
      jobs,
      runs,
      proposals: refiner,
      planSettings: () => ({ planWorkItemType: 'Plan', planFallbackToTask: true, planApproval: true }),
      notify: (job, after) => void notices.push({ job, after }),
      logger: createLogger('silent'),
      now: () => now,
    });
    router = new FeatureRunJobRouter(
      [
        { phase: 'refine', stages: ['refine'], jobs: refiner },
        { phase: 'plan', stages: ['plan'], jobs: planner },
      ],
      runs,
      createLogger('silent'),
    );
    intake = intakeWith((user) => user === 'owner@example.com' || user === 'ana@example.com');
    approvals = new PlanApprovals(gateway, jobs, intake, { settingsFor: () => ({ planWorkItemType: 'Plan', planFallbackToTask: true }) }, createLogger('silent'));
  });

  afterEach(() => handle.close());

  it('queues one plan job for the Feature in the run, and gives it the stories still to be built with the Predecessor links between them', async () => {
    const decision = await intake.consider(await tagFeature('factory:plan'));

    expect(decision).toMatchObject({ action: 'feature-run', started: true });
    const [job] = await jobs.list();
    const found = await run();
    expect(job).toMatchObject({ workItemId: FEATURE, stage: 'plan', status: 'queued', repo: 'Contoso Web', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', featureRunId: found.id, workItemType: 'Feature' });
    expect(found).toMatchObject({ phase: 'plan', state: 'running', phaseJobs: [{ workItemId: FEATURE, jobId: job!.id }] });
    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:planning']);

    const part = await router.partOf(job!);
    expect(part).toMatchObject({ role: 'plan', featureId: FEATURE });
    expect(part!.stories.map((story) => [story.id, story.description, story.predecessors])).toEqual([
      [71, 'Build 71.\nRepo: Contoso Web', []],
      [72, 'Build 72.\nRepo: Contoso Web', []],
      [73, 'Build 73.\nRepo: Contoso Web', [71]],
    ]);
    // A story's job, or a job whose run is not on record, is given nothing.
    expect(await planner.partOf({ featureRunId: found.id, workItemId: 71 })).toBeNull();
    expect(await planner.partOf({ featureRunId: null, workItemId: FEATURE })).toBeNull();
  });

  it("posts the plan's comment on the Feature, leaves the Feature waiting for the Plan's approval, and tells its owner", async () => {
    const plan = await planned();

    expect(plan).toMatchObject({ title: 'Plan: Feature runs', state: 'Draft' });
    expect(commentsOn(FEATURE)).toEqual([expect.stringContaining(`The implementation plan is in Plan #${plan.id} (Draft).`)]);
    expect(commentsOn(FEATURE)[0]).toContain(`Move Plan #${plan.id} to Approved to start implement.`);
    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:awaiting-review']);
    expect(await run()).toMatchObject({ phase: 'plan', state: 'waiting', approvedPlan: null });
    expect(notices).toMatchObject([{ job: { workItemId: FEATURE, status: 'succeeded' }, after: { awaitingPerson: true, plan: { id: plan.id, type: 'Plan' } } }]);
  });

  it('stops the run and marks the Feature as failed when the plan job fails', async () => {
    answer = { fails: 'The agent stopped.' };

    await intake.consider(await tagFeature('factory:plan'));
    await work();

    expect(await run()).toMatchObject({ phase: 'plan', state: 'stopped' });
    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:failed']);
    expect(commentsOn(FEATURE)).toEqual([expect.stringContaining('The agent stopped.\n\nRe-add the `factory:plan` tag to retry.')]);
    expect(notices).toMatchObject([{ after: { awaitingPerson: false, plan: null } }]);
  });

  it('starts implement on the Feature under the approver once the Plan is Approved, keeping the approved Build order with the run', async () => {
    answer = planText([71, 73, 72], '\n## If a story gets stuck\n\nskip, retries: 2');
    const plan = await planned();
    expect(await approvals.run([PROJECT])).toBe(0);

    gateway.movePlan(PROJECT, plan.id, 'Approved', ana);
    const approvedRev = (await planOf()).rev;

    expect(await approvals.run([PROJECT])).toBe(1);
    const found = await run();
    expect(found.approvedPlan).toEqual({ planId: plan.id, planType: 'Plan', approvedRev, sha256: expect.stringMatching(/^[0-9a-f]{64}$/), approvedBy: 'ana@example.com', approvedAt: expect.any(String), order: [71, 73, 72], stuck: { action: 'skip', retries: 2 } });
    // Implement on a Feature is not built yet (FR-06): the approval reaches its seam, under the approver's name.
    expect(found).toMatchObject({ phase: 'implement', state: 'waiting', phaseStartedBy: 'ana@example.com' });
    expect(commentsOn(FEATURE).at(-1)).toContain('did not start **implement**: on a Feature, this phase is not available yet.');
    // Its Plan is not looked at again.
    const said = commentsOn(FEATURE).length;
    expect(await approvals.run([PROJECT])).toBe(0);
    expect(commentsOn(FEATURE)).toHaveLength(said);
  });

  it('refuses a Plan edited after its approval until it is approved again', async () => {
    const plan = await planned();
    gateway.movePlan(PROJECT, plan.id, 'Approved', ana);
    gateway.editPlan(PROJECT, plan.id, planText([71, 72, 73], '\nOne more risk.'), ana);

    expect(await approvals.run([PROJECT])).toBe(0);
    expect(commentsOn(FEATURE).at(-1)).toContain('and edited after that');
    expect(await run()).toMatchObject({ phase: 'plan', state: 'waiting', approvedPlan: null });

    gateway.movePlan(PROJECT, plan.id, 'Draft', ana);
    gateway.movePlan(PROJECT, plan.id, 'Approved', ana);
    expect(await approvals.run([PROJECT])).toBe(1);
    expect((await run()).approvedPlan).toMatchObject({ order: [71, 72, 73] });
  });

  it('refuses an approved Plan whose Build order breaks a Predecessor link or leaves out a story added since, once for each approval, and the Feature waits', async () => {
    const plan = await planned();
    gateway.editPlan(PROJECT, plan.id, planText([73, 71, 72]), ana);
    addStory(76);
    gateway.movePlan(PROJECT, plan.id, 'Approved', ana);

    expect(await approvals.run([PROJECT])).toBe(0);
    expect(await approvals.run([PROJECT])).toBe(0);

    const refusals = commentsOn(FEATURE).filter((comment) => comment.includes('cannot be read'));
    expect(refusals).toEqual([
      [
        `Sigil Factory did not start **implement**: the Build order in Plan #${plan.id} cannot be read.`,
        '',
        '- #76 Story 76 is an open child story of this Feature, and is not in the Build order.',
        '- #73 comes before #71 in the Build order, but #73 has a Predecessor link to #71: #71 must be built first.',
        '',
        `Correct the Plan's Description, then approve it again: move Plan #${plan.id} to Draft, then back to Approved. The format is in "The Plan's fixed part" in docs/using-the-factory.md.`,
      ].join('\n'),
    ]);
    expect(await run()).toMatchObject({ phase: 'plan', state: 'waiting', approvedPlan: null });
    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:awaiting-review']);
  });

  it('says once for each approval why an approved Plan did not start implement, and records no approval (review A3)', async () => {
    const plan = await planned();
    // factory:auto is put on the Feature, in a repo that does not allow it.
    autoAllowed = false;
    await tagFeature('factory:auto');
    gateway.movePlan(PROJECT, plan.id, 'Approved', ana);

    for (let poll = 0; poll < 3; poll += 1) {
      expect(await approvals.run([PROJECT])).toBe(0);
    }
    expect(commentsOn(FEATURE).filter((comment) => comment.includes('factory:auto'))).toHaveLength(1);
    expect(await run()).toMatchObject({ phase: 'plan', state: 'waiting', approvedPlan: null });

    // The repo allows it now, and the Plan is approved again: implement starts.
    autoAllowed = true;
    gateway.movePlan(PROJECT, plan.id, 'Draft', ana);
    gateway.movePlan(PROJECT, plan.id, 'Approved', ana);
    expect(await approvals.run([PROJECT])).toBe(1);
    expect(await run()).toMatchObject({ phase: 'implement', approvedPlan: { order: [71, 72, 73] } });
  });

  it('says once on a Feature with no run that its Plan, written before Feature runs, starts nothing, and how to have one (review B1)', async () => {
    // Before the upgrade: an ordinary plan job of the Feature wrote a Draft Plan, and the Feature waits for its approval.
    const job = await jobs.create({ project: PROJECT, repo: 'Contoso Web', stage: 'plan', workItemId: FEATURE, triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: now });
    await handle.db.update(jobsTable).set({ status: 'succeeded', finishedAt: now }).where(eq(jobsTable.id, job.id));
    await tagFeature('factory:awaiting-review');
    const plan = await gateway.createChild(PROJECT, FEATURE, { type: 'Plan', title: 'Plan: Feature runs', markdown: '1. Build it all.', tags: ['factory:plan-item'] });
    gateway.movePlan(PROJECT, plan.id, 'Approved', ana);

    expect(await approvals.run([PROJECT])).toBe(0);
    expect(await approvals.run([PROJECT])).toBe(0);
    const said = commentsOn(FEATURE).filter((comment) => comment.includes('Feature run'));
    expect(said).toEqual([expect.stringContaining(`did not start **implement**: Plan #${plan.id} is Approved, but a Feature is now built by a Feature run`)]);
    expect(said[0]).toContain('Add `factory:plan` to the Feature to write its Plan with a Build order');
    expect(await runs.find(PROJECT, FEATURE)).toBeUndefined();
    expect(await jobs.list()).toHaveLength(1);
  });

  it('refuses a Plan approved by someone not allowed to start jobs for the run\'s repo', async () => {
    const plan = await planned();
    gateway.movePlan(PROJECT, plan.id, 'Approved', stranger);

    expect(await approvals.run([PROJECT])).toBe(0);
    expect(commentsOn(FEATURE).at(-1)).toContain('was approved by stranger@example.com, who is not on the list of people allowed to start jobs for this repo');
    expect(await run()).toMatchObject({ phase: 'plan', state: 'waiting' });
  });

  it("refuses plan on a Feature where the project's process has no Plan type, naming the playbook, and writes nothing", async () => {
    gateway.types = ['Bug', 'Feature', 'Task', 'User Story'];

    await expect(intake.consider(await tagFeature('factory:plan'))).rejects.toThrow('docs/playbooks/plans.md');

    expect(await jobs.list()).toEqual([]);
    expect(await run()).toMatchObject({ phase: 'plan', state: 'stopped' });
    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:failed']);
    expect(commentsOn(FEATURE)).toEqual([expect.stringContaining('Plan on a Feature needs the work item type "Plan"')]);
  });

  it("refuses plan on a Feature when the project's types cannot be read", async () => {
    gateway.failWorkItemTypes = true;

    await expect(intake.consider(await tagFeature('factory:plan'))).rejects.toThrow("The project's work item types could not be read");
    expect(await jobs.list()).toEqual([]);
  });

  describe('the stuck-tag repair', () => {
    const repair = () => new StuckTagRepair(gateway, gateway, jobs, async () => undefined, { resolveRepo: (_project, repo) => repo, featureRunOnRecord: async (project, id) => (await runs.find(project, id)) !== undefined, stuckAfterMs: 1_000, featureRuns: router }, createLogger('silent'), () => now);

    it("leaves the Feature's running tag while its plan job is queued, and ends a plan whose job ended without ending it", async () => {
      gateway.now = () => now;
      await intake.consider(await tagFeature('factory:plan'));
      now += 60_000;

      expect(await repair().run([PROJECT])).toMatchObject({ found: 1, repaired: 0 });
      expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:planning']);

      // The job ended, and the factory stopped before the run heard of it.
      const [job] = await jobs.list();
      await jobs.finish(job!.id, { status: 'succeeded' });
      expect(await router.standsBehind(PROJECT, FEATURE)).toBe(true);
      expect(await run()).toMatchObject({ state: 'waiting' });
      expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(await router.standsBehind(PROJECT, FEATURE)).toBe(false);
    });

    it('stops a plan that queued no job, and stands behind nothing for a Feature with no run', async () => {
      const found = await runs.start({ project: PROJECT, featureId: FEATURE, featureTitle: 'Feature runs', repo: 'Contoso Web', phase: 'plan', state: 'running', startedBy: 'owner@example.com', children: [] });

      expect(await planner.standsBehind(PROJECT, FEATURE)).toBe(false);
      expect(await runs.get(found.id)).toMatchObject({ state: 'stopped' });
      expect(await router.standsBehind(PROJECT, 999)).toBe(false);
    });
  });

  it('logs and goes on when its job says it belongs to a run that is not on record, or of a stage no phase runs', async () => {
    const orphan = await jobs.create({ project: PROJECT, workItemId: FEATURE, repo: 'Contoso Web', stage: 'plan', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: now, featureRunId: 'no-such-run' });
    await router.jobEnded(orphan, { status: 'succeeded', comment: 'A comment.', proposal: null });
    await router.jobEnded({ ...orphan, stage: 'review' }, { status: 'failed', comment: 'A comment.' });

    expect(gateway.comments).toEqual([]);
    expect(await router.partOf({ ...orphan, stage: 'review' })).toBeNull();
  });
});
