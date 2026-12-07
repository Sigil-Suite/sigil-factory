// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../db/client.js';
import { FeatureProposalRepository } from '../db/feature-proposals.js';
import { FeatureRunRepository } from '../db/feature-runs.js';
import { defaultJobSettings } from '../db/job-settings.js';
import { JobRepository } from '../db/jobs.js';
import type { FeatureRunRow, JobRow } from '../db/schema.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { fakePerson, FakeWorkItemGateway } from './fakes.js';
import { withRefineChanged } from './feature-auto.js';
import { featurePhaseHandlers } from './feature-phases.js';
import { FeaturePlanner } from './feature-planner.js';
import { FeatureRefiner } from './feature-refiner.js';
import { FeatureRunJobRouter } from './feature-run-jobs.js';
import { Intake } from './intake.js';
import type { FinishedAfter, StageOutcome, StageRunner } from './ports.js';
import { Worker } from './worker.js';

const PROJECT = 'Contoso Labs';
const ORG = 'https://dev.azure.com/example';
const FEATURE = 70;
const FOOTER = '\n\n---\n_Sigil Factory, refine stage._';
const owner = fakePerson('owner@example.com');

/**
 * `factory:auto` on a Feature (story 680): refine is followed by plan, which writes refine's
 * proposals first, and the Plan says what refine changed; the Plan waits for approval while plan
 * approval is on, and with it off implement builds from the Plan as written. Each phase's tag goes
 * through intake, held to `allow-factory-auto` as a story's chained tag is.
 */
describe('factory:auto on a Feature', () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let runs: FeatureRunRepository;
  let gateway: FakeWorkItemGateway;
  let router: FeatureRunJobRouter;
  let intake: Intake;
  let planApproval: boolean;
  let autoAllowed: boolean;
  /** The Plan the plan job writes, before the factory's section is added. */
  let planAnswer: string;
  let notices: { job: JobRow | undefined; after: FinishedAfter }[];
  /** The runs implement was started for, as its handler was given them. */
  let implemented: FeatureRunRow[];

  /** Answers as the refine and plan stages do for a Feature run; the plan job adds what refine changed, as the stage runner does. */
  const runner: StageRunner = {
    run: async (job, item): Promise<StageOutcome> => {
      if (job.stage === 'refine') {
        if (job.workItemId === FEATURE) {
          return { status: 'succeeded', summary: `## Refinement\n\n**Verdict.** No story covers printing.${FOOTER}` };
        }
        return {
          status: 'succeeded',
          summary: `## Refinement\n\nA proposal for #${job.workItemId}.${FOOTER}`,
          refinement: { comment: true, proposal: { description: `Build ${job.workItemId} well.\nRepo: Contoso Web`, acceptanceCriteria: `- [ ] ${job.workItemId} works.`, rev: item.rev } },
        };
      }
      const part = await router.partOf(job);
      const plan = await gateway.createChild(job.project, item.id, { type: 'Plan', title: `Plan: ${item.title}`, markdown: withRefineChanged(planAnswer, part?.refineChanged), tags: ['factory:plan-item'] });
      return { status: 'succeeded', summary: `## Implementation plan\n\nThe implementation plan is in Plan #${plan.id} (Draft).`, plan: { id: plan.id, type: 'Plan', rev: plan.rev, url: plan.url, approval: 'state' } };
    },
  };
  /** Runs every queued job to its end, then lets intake look at the Feature, as each poll does, until nothing more starts. */
  const settle = async () => {
    const worker = new Worker(jobs, gateway, runner, createLogger('silent'), {
      concurrency: 3,
      pollIntervalMs: 60_000,
      featureRuns: router,
      settingsFor: () => {
        const defaults = defaultJobSettings();
        return { ...defaults, values: { ...defaults.values, planApproval } };
      },
    });
    for (let poll = 0; poll < 10; poll += 1) {
      while ((await worker.pump()) > 0) {
        await worker.drain();
      }
      const decision = await intake.consider(await gateway.getWorkItem(PROJECT, FEATURE));
      if (decision.action !== 'feature-run') {
        return;
      }
    }
  };
  const tags = () => gateway.tagsOf(PROJECT, FEATURE);
  const commentsOn = (id: number) => gateway.comments.filter((comment) => comment.id === id).map((comment) => comment.markdown);
  const run = async () => (await runs.find(PROJECT, FEATURE))!;
  const planOf = async () => (await gateway.childrenOfType(PROJECT, FEATURE, 'Plan')).at(-1)!;

  beforeEach(async () => {
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
    runs = new FeatureRunRepository(handle.db);
    gateway = new FakeWorkItemGateway();
    // The factory signs in with the owner's token: its tags are the owner's, as a story's chained tag is with a personal access token.
    gateway.actingAs = owner;
    gateway.add({ project: PROJECT, id: FEATURE, title: 'Feature runs', type: 'Feature', tags: ['mvp', 'factory:auto', 'factory:refine'], description: 'The whole Feature.', state: 'Active' });
    for (const id of [71, 72]) {
      gateway.add({ project: PROJECT, id, title: `Story ${id}`, tags: [], parent: FEATURE, description: `Build ${id}.\nRepo: Contoso Web` });
    }
    planApproval = true;
    autoAllowed = true;
    planAnswer = '## Summary\n\nTwo stories.\n\n## Build order\n\n1. #72 Story 72\n2. #71 Story 71';
    notices = [];
    implemented = [];
    const proposals = new FeatureProposalRepository(handle.db);
    const notify = (job: JobRow | undefined, after: FinishedAfter) => void notices.push({ job, after });
    const refiner = new FeatureRefiner({ workItems: gateway, jobs, runs, proposals, organizationUrl: ORG, notify, logger: createLogger('silent') });
    const planner = new FeaturePlanner({ workItems: gateway, jobs, runs, proposals: refiner, planSettings: () => ({ planWorkItemType: 'Plan', planFallbackToTask: true, planApproval }), notify, logger: createLogger('silent') });
    router = new FeatureRunJobRouter(
      [
        { phase: 'refine', stages: ['refine'], jobs: refiner },
        { phase: 'plan', stages: ['plan'], jobs: planner },
      ],
      runs,
      createLogger('silent'),
    );
    intake = new Intake(
      jobs,
      gateway,
      {
        isAllowedUser: (user) => user === 'owner@example.com',
        resolveRepo: (_project, repo) => (repo.toLowerCase() === 'contoso web' ? 'Contoso Web' : null),
        enabledRepos: () => ['Contoso Web'],
        allowsFactoryAuto: () => autoAllowed,
        featureRuns: {
          runs,
          workItems: gateway,
          handlers: featurePhaseHandlers({ refine: refiner.handler, plan: planner.handler, implement: async (start) => void implemented.push(start.run) }),
          busy: (found) => jobs.hasActiveFeatureRunJob(found.id),
          planApproval: () => planApproval,
          writtenPlan: (found) => planner.asWritten(found),
        },
      },
      createLogger('silent'),
    );
  });

  afterEach(() => handle.close());

  it("follows refine with plan, which writes refine's proposals first, and the Plan says what refine changed; with plan approval on, it waits", async () => {
    await settle();

    // Refine ended, and plan followed by itself: the proposals are written to the stories, and the Plan is written.
    const comments = commentsOn(FEATURE);
    expect(comments[0]).toContain('This Feature carries `factory:auto`, so plan follows by itself and first writes each proposal to its story');
    expect(comments[1]).toContain('wrote the proposed Description and Acceptance Criteria to 2 stories: #71, #72.');
    expect((await gateway.getContext(PROJECT, 71)).description).toBe('Build 71 well.\nRepo: Contoso Web');
    const plan = await planOf();
    expect(plan.description.startsWith(`${planAnswer}\n\n## What refine changed\n\n`)).toBe(true);
    expect(plan.description).toContain("refine's proposals were written to 2 stories without waiting for anyone: #71, #72. [List the changed stories](https://dev.azure.com/example/");
    expect(plan.description).toContain('> **Verdict.** No story covers printing.');
    expect(plan.description).not.toContain('Sigil Factory, refine stage.');

    // Plan approval is on: the Plan waits for a person, as it does without factory:auto, and the owner is told it waits.
    expect(await run()).toMatchObject({ phase: 'plan', state: 'waiting', approvedPlan: null });
    expect(tags()).toEqual(['mvp', 'factory:auto', 'factory:awaiting-review']);
    expect(commentsOn(FEATURE).at(-1)).toContain('This plan is waiting for approval.');
    expect(notices.map((notice) => [notice.job?.stage, notice.after.awaitingPerson, notice.after.chained])).toEqual([
      ['refine', false, true],
      ['plan', true, false],
    ]);
    expect(implemented).toEqual([]);
  });

  it('starts implement from the Plan as written when plan approval is off, approved by nobody', async () => {
    planApproval = false;

    await settle();

    const plan = await planOf();
    expect(plan.state).toBe('Draft');
    expect(commentsOn(FEATURE).some((comment) => comment.includes('waiting for approval'))).toBe(false);
    expect(implemented).toHaveLength(1);
    expect(implemented[0]!.approvedPlan).toEqual({
      planId: plan.id,
      planType: 'Plan',
      approvedRev: plan.rev,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      approvedBy: '',
      approvedAt: expect.any(String),
      order: [72, 71],
      stuck: null,
      withoutApproval: true,
    });
    expect(await run()).toMatchObject({ phase: 'implement', state: 'running', phaseStartedBy: 'owner@example.com' });
    expect(tags()).toEqual(['mvp', 'factory:auto', 'factory:implementing']);
    expect(notices.map((notice) => [notice.job?.stage, notice.after.awaitingPerson, notice.after.chained])).toEqual([
      ['refine', false, true],
      ['plan', false, true],
    ]);
  });

  it('takes the tag off with what is wrong when the Plan as written has a Build order it cannot read', async () => {
    planApproval = false;
    planAnswer = '## Summary\n\nNo order.';

    await settle();

    expect(implemented).toEqual([]);
    expect(await run()).toMatchObject({ phase: 'plan', state: 'waiting', approvedPlan: null });
    expect(tags()).toEqual(['mvp', 'factory:auto']);
    expect(commentsOn(FEATURE).at(-1)).toContain('so implement builds from the Plan as it is written. Correct the Plan\'s Description, then add the `factory:implement` tag to this Feature again.');
  });

  it('takes the Plan as written when implement is started from the dashboard, as the tag does', async () => {
    gateway.add({ project: PROJECT, id: FEATURE, title: 'Feature runs', type: 'Feature', tags: ['mvp', 'factory:auto', 'factory:plan'], description: 'The whole Feature.', state: 'Active' });
    await settle();
    expect(await run()).toMatchObject({ phase: 'plan', state: 'waiting', approvedPlan: null });

    // Plan approval is switched off for the repo while the Plan waits, and its owner presses Start on the dashboard.
    planApproval = false;
    // The stand-in implement queues no job of its own: what matters is what implement was given.
    await intake.startStage(PROJECT, FEATURE, 'implement', 'owner@example.com');

    expect(implemented).toHaveLength(1);
    expect(implemented[0]!.approvedPlan).toMatchObject({ planId: (await planOf()).id, approvedBy: '', order: [72, 71], withoutApproval: true });
    expect(await run()).toMatchObject({ phase: 'implement', state: 'running', phaseStartedBy: 'owner@example.com (dashboard)' });
  });

  it('refuses a start from the dashboard with what is wrong when the Plan as written cannot be read', async () => {
    planAnswer = '## Summary\n\nNo order.';
    gateway.add({ project: PROJECT, id: FEATURE, title: 'Feature runs', type: 'Feature', tags: ['mvp', 'factory:auto', 'factory:plan'], description: 'The whole Feature.', state: 'Active' });
    await settle();
    planApproval = false;

    await expect(intake.startStage(PROJECT, FEATURE, 'implement', 'owner@example.com')).rejects.toThrow('the comment on the Feature says why');

    expect(implemented).toEqual([]);
    expect(await run()).toMatchObject({ phase: 'plan', state: 'waiting', approvedPlan: null });
    expect(commentsOn(FEATURE).at(-1)).toContain('did not start **implement**: the Build order in Plan #');
  });

  it('builds only from an approved Plan without factory:auto, whatever plan approval says', async () => {
    planApproval = false;
    gateway.add({ project: PROJECT, id: FEATURE, title: 'Feature runs', type: 'Feature', tags: ['mvp', 'factory:plan'], description: 'The whole Feature.', state: 'Active' });

    await settle();
    expect(tags()).toEqual(['mvp', 'factory:awaiting-review']);
    // A person asks for implement with the Plan still in Draft: implement is not given it.
    const current = await gateway.getWorkItem(PROJECT, FEATURE);
    await gateway.setTags(PROJECT, FEATURE, current.rev, [...current.tags, 'factory:implement']);
    await settle();

    expect(implemented).toHaveLength(1);
    expect(implemented[0]!.approvedPlan).toBeNull();
    // Nor does the Plan get a section on what refine changed: the Feature was not refined in its run, and has no factory:auto.
    expect((await planOf()).description).toBe(planAnswer);
  });

  it("refuses the chained tag as a story's is where the repo no longer allows factory:auto, and leaves factory:auto for a person", async () => {
    // Refine starts while factory:auto is allowed; the setting is switched off before plan follows.
    await intake.consider(await gateway.getWorkItem(PROJECT, FEATURE));
    autoAllowed = false;

    await settle();

    expect(tags()).toEqual(['mvp', 'factory:auto']);
    expect(await gateway.childrenOfType(PROJECT, FEATURE, 'Plan')).toEqual([]);
    expect(commentsOn(FEATURE).at(-1)).toContain('this work item is tagged `factory:auto`, and the factory is set not to chain stages by itself for the repo "Contoso Web".');
    expect(await run()).toMatchObject({ phase: 'refine', state: 'waiting' });
    // The proposals were not written: plan never started.
    expect((await gateway.getContext(PROJECT, 71)).description).toBe('Build 71.\nRepo: Contoso Web');
  });

  it('refuses a Feature tagged factory:auto from the start where the repo does not allow it, as a story is', async () => {
    autoAllowed = false;

    await settle();

    expect(await jobs.list()).toEqual([]);
    expect(tags()).toEqual(['mvp', 'factory:auto']);
    expect(commentsOn(FEATURE)).toEqual([expect.stringContaining('this work item is tagged `factory:auto`, and the factory is set not to chain stages by itself')]);
  });
});
