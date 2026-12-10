// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planSha256 } from '../stages/plan-items.js';
import type { DbHandle } from '../db/client.js';
import { FeatureRunStoryRepository } from '../db/feature-run-stories.js';
import { FeatureRunRepository } from '../db/feature-runs.js';
import { JobRepository } from '../db/jobs.js';
import { jobs as jobsTable } from '../db/schema.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { fakePerson, FakeWorkItemGateway } from './fakes.js';
import type { FeatureRunStuckNotice } from '../notify/messages.js';
import { FeatureImplementer, type FeatureImplementerDependencies } from './feature-implementer.js';
import { featurePhaseHandlers } from './feature-phases.js';
import { FeatureRunJobRouter } from './feature-run-jobs.js';
import { JobActions } from './actions.js';
import { Intake } from './intake.js';
import type { PullRequestCompletion, PullRequestGateway, PullRequestLocation, PullRequestState, StageOutcome, StageRunner, StoryJobStep, WorkItemSnapshot } from './ports.js';
import { Worker } from './worker.js';

const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const FEATURE = 70;
const logger = createLogger('silent');

/**
 * The stories' pull requests into the Feature branch, as Azure DevOps keeps them: each a draft
 * until it is published, merged as it is completed unless told otherwise, at whatever commit the
 * completion names (as the app may have it complete one, bug 793). Story 72's is pull request 172,
 * from `factory/wi-72`.
 */
class StoryPullRequests implements Pick<PullRequestGateway, 'getState' | 'publish' | 'complete' | 'branchHead'> {
  readonly open = new Map<number, PullRequestState & { completion?: PullRequestCompletion }>();
  /** A branch's head where it has moved on from what its pull request reads: a push Azure DevOps has not taken in yet. */
  readonly heads = new Map<number, string>();
  /** When set, a completed pull request is still being merged until it is read this many times more. */
  mergeReads = 0;
  refuse: string | null = null;

  create(id: number, commit: string): void {
    if (!this.open.has(id)) {
      this.open.set(id, { status: 'active', reviewers: [], mergeStatus: 'succeeded', sourceCommit: commit, isDraft: true, targetBranch: 'feature/70-export' });
    }
    this.open.get(id)!.sourceCommit = commit;
  }

  async getState(location: PullRequestLocation): Promise<PullRequestState> {
    const found = this.open.get(location.pullRequestId)!;
    if (found.completion && found.status === 'active') {
      if (this.mergeReads > 0) {
        this.mergeReads -= 1;
      } else {
        found.status = 'completed';
      }
    }
    return { ...found };
  }

  async publish(location: PullRequestLocation): Promise<void> {
    this.open.get(location.pullRequestId)!.isDraft = false;
  }

  async branchHead(location: { project: string; repo: string; branch: string }): Promise<string | null> {
    const id = Number(location.branch.replace('factory/wi-', '')) + 100;
    return this.heads.get(id) ?? this.open.get(id)?.sourceCommit ?? null;
  }

  async complete(location: PullRequestLocation, completion: PullRequestCompletion): Promise<PullRequestState> {
    const found = this.open.get(location.pullRequestId)!;
    if (found.isDraft) {
      throw new Error('A draft cannot be completed.');
    }
    if (this.refuse !== null) {
      throw new Error(this.refuse);
    }
    found.completion = completion;
    if (this.mergeReads === 0) {
      found.status = 'completed';
    }
    return { ...found };
  }
}

type Answer = Partial<StageOutcome & { status: 'succeeded' }> | { status: 'failed'; error: string };

describe('implement on a Feature', () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let runs: FeatureRunRepository;
  let stories: FeatureRunStoryRepository;
  let gateway: FakeWorkItemGateway;
  let pullRequests: StoryPullRequests;
  let implementer: FeatureImplementer;
  let router: FeatureRunJobRouter;
  let intake: Intake;
  let now: number;
  let rounds: number;
  /** The settings for a stuck story. FR-06's tests below keep the story stopping at once (no retry, stop), as they were written for. */
  let stuck: { stuckRetries: number; stuckAction: 'stop' | 'skip' };
  /** What the Feature's owner was notified of. */
  let notices: FeatureRunStuckNotice[];
  /** Each job the stories ran, as [story, step]. */
  let ran: [number, StoryJobStep][];
  /** What a step answers for a story, the n-th time it runs for that story (from 1); left out, it succeeds as a step that has nothing to say. */
  let script: (id: number, step: StoryJobStep, nth: number) => Answer | undefined;
  /** Keeping the Feature branch up to date with the default branch; left out, as most tests are written without it. */
  let catchUp: FeatureImplementerDependencies['catchUp'];
  /** The catch-up jobs the run queued, each as the part it was given, and what each answers. */
  let caughtUp: unknown[];
  let catchUpAnswer: Answer;

  const commit = (id: number, n: number) => `${id}-${n}`.padEnd(40, '0');

  /** A stage runner that does what each step of a story does, as far as the run can tell. */
  const runner: StageRunner = {
    run: async (job): Promise<StageOutcome> => {
      const part = await implementer.partOf(job);
      // The first job of the run gives the remote the Feature branch, as the stage runner does.
      await runs.markBranchSeen(job.featureRunId!);
      if (part?.catchUp) {
        caughtUp.push(part);
        return { status: 'succeeded', summary: 'Merged `main` into the Feature branch.', ...catchUpAnswer } as StageOutcome;
      }
      const step = part!.build!.step;
      ran.push([job.workItemId, step]);
      const nth = ran.filter(([id, each]) => id === job.workItemId && each === step).length;
      const scripted = script(job.workItemId, step, nth);
      if (scripted?.status === 'failed') {
        return scripted;
      }
      const pullRequestId = 100 + job.workItemId;
      const changes = ran.filter(([id, each]) => id === job.workItemId && ['implement', 'address', 'fix'].includes(each)).length;
      const head = commit(job.workItemId, changes);
      switch (step) {
        case 'plan':
          return { status: 'succeeded', summary: `## Plan\n\n1. Build #${job.workItemId}.`, model: 'claude-sonnet-4-6', story: { plan: `1. Build #${job.workItemId}.` }, ...scripted } as StageOutcome;
        case 'check':
          return { status: 'succeeded', summary: 'Checked.', model: 'claude-opus-4-7', story: { check: { approved: true, reasons: '' } }, ...scripted } as StageOutcome;
        case 'implement':
        case 'address':
        case 'fix':
          pullRequests.create(pullRequestId, head);
          return { status: 'succeeded', summary: `Pushed ${step}.`, pullRequestId, repoCommit: head, story: { verification: 'passed' }, ...scripted } as StageOutcome;
        case 'review':
          return {
            status: 'succeeded',
            summary: 'Reviewed.',
            pullRequestId,
            repoCommit: pullRequests.open.get(pullRequestId)!.sourceCommit!,
            story: { review: { findings: [{ severity: 'low', comment: `Tidy #${job.workItemId}.`, file: 'a.ts', line: 2 }], criteriaMet: true, conflict: false } },
            ...scripted,
          } as StageOutcome;
      }
    },
  };

  /** How the run sleeps between looks at a pull request being merged: the clock moves on at once, unless a test holds it. */
  let sleep: (ms: number) => Promise<void>;
  /** A run's implementer as one process of the factory has it. */
  const makeImplementer = () =>
    new FeatureImplementer({
      workItems: gateway,
      jobs,
      runs,
      stories,
      pullRequests,
      branchHead: (location) => pullRequests.branchHead(location),
      rounds: () => rounds,
      stuckSettings: () => stuck,
      notify: (notice) => void notices.push(notice),
      logger,
      now: () => now,
      mergeWait: { maxWaitMs: 50, pollMs: 10, sleep: (ms) => sleep(ms) },
      ...(catchUp ? { catchUp } : {}),
    });
  const newImplementer = () => {
    implementer = makeImplementer();
    router = new FeatureRunJobRouter([{ phase: 'implement', stages: ['plan', 'implement', 'review', 'address', 'fix'], jobs: implementer }], runs, logger);
    intake = new Intake(
      jobs,
      gateway,
      {
        isAllowedUser: () => true,
        resolveRepo: (_project, repo) => (repo.toLowerCase() === 'contoso web' ? REPO : null),
        enabledRepos: () => [REPO],
        allowsFactoryAuto: () => true,
        featureRuns: { runs, workItems: gateway, handlers: featurePhaseHandlers({ refine: async () => undefined, plan: async () => undefined, implement: implementer.handler }), busy: (found) => jobs.hasActiveFeatureRunJob(found.id) },
      },
      logger,
      () => now,
    );
  };

  const work = async () => {
    const worker = new Worker(jobs, gateway, runner, logger, { concurrency: 1, pollIntervalMs: 60_000, featureRuns: router });
    while ((await worker.pump()) > 0) {
      await worker.drain();
    }
  };
  const tagFeature = async (change: (tags: string[]) => string[]): Promise<WorkItemSnapshot> => {
    gateway.actingAs = fakePerson('owner@example.com');
    const current = await gateway.getWorkItem(PROJECT, FEATURE);
    const tagged = await gateway.setTags(PROJECT, FEATURE, current.rev, change(current.tags));
    gateway.actingAs = null;
    return tagged;
  };
  /** Puts `factory:implement` on the Feature, as its owner, and builds until nothing more runs. */
  const implement = async () => {
    await intake.consider(await tagFeature((tags) => [...tags, 'factory:implement']));
    await work();
  };
  const run = async () => (await runs.find(PROJECT, FEATURE))!;
  const records = async () => stories.forRun((await run()).id);
  const commentsOn = (id: number) => gateway.comments.filter((comment) => comment.id === id).map((comment) => comment.markdown);
  const stateOf = async (id: number) => (await gateway.withChildren(PROJECT, FEATURE)).children.find((child) => child.id === id)!.state;
  const tagsOfFeature = async () => (await gateway.getWorkItem(PROJECT, FEATURE)).tags;
  const steps = (id: number, list: StoryJobStep[]) => list.map((step) => [id, step]);
  const FULL: StoryJobStep[] = ['plan', 'check', 'implement', 'review'];

  /** A Feature whose run waits with its Plan approved, building 72, 71, then 73. */
  const approved = async (order = [72, 71, 73], stuckLine: { action: 'stop' | 'skip'; retries: number | null } | null = null) => {
    const started = await runs.start({ project: PROJECT, featureId: FEATURE, featureTitle: 'Export', repo: REPO, phase: 'plan', state: 'waiting', startedBy: 'owner@example.com', children: [] });
    gateway.add({ project: PROJECT, id: 90, title: 'Plan: Export', type: 'Plan', tags: [], parent: FEATURE, description: '## Build order\n\n1. #72\n2. #71\n3. #73', state: 'Approved' });
    expect(await runs.approvePlan(started.id, { planId: 90, planType: 'Plan', approvedRev: 1, sha256: planSha256('## Build order\n\n1. #72\n2. #71\n3. #73'), approvedBy: 'owner@example.com', approvedAt: new Date(0).toISOString(), order, stuck: stuckLine })).toBe(true);
  };

  beforeEach(async () => {
    handle = await openTestDatabase();
    now = 10_000;
    rounds = 4;
    stuck = { stuckRetries: 0, stuckAction: 'stop' };
    notices = [];
    ran = [];
    script = () => undefined;
    catchUp = undefined;
    caughtUp = [];
    catchUpAnswer = { status: 'succeeded' };
    sleep = async (ms) => void (now += ms);
    jobs = new JobRepository(handle.db, () => now);
    runs = new FeatureRunRepository(handle.db, () => now);
    stories = new FeatureRunStoryRepository(handle.db, () => now);
    pullRequests = new StoryPullRequests();
    gateway = new FakeWorkItemGateway();
    gateway.add({ project: PROJECT, id: FEATURE, title: 'Export', type: 'Feature', tags: ['mvp'], description: 'The whole Feature.', state: 'Active' });
    for (const id of [71, 72, 73]) {
      gateway.add({ project: PROJECT, id, title: `Story ${id}`, tags: [], parent: FEATURE, description: `Build ${id}.\nRepo: ${REPO}` });
    }
    gateway.add({ project: PROJECT, id: 74, title: 'Story 74', tags: [], parent: FEATURE, description: `Repo: ${REPO}`, state: 'Closed' });
    newImplementer();
  });

  afterEach(() => handle.close());

  it('builds the stories one at a time in the Build order, each planned, checked, implemented, reviewed and merged into the Feature branch, then waits (the FR-09 default)', async () => {
    await approved();
    await implement();

    expect(ran).toEqual([...steps(72, FULL), ...steps(71, FULL), ...steps(73, FULL)]);
    // Every job was the run's, under the tag that started it; the review was automatic, posting the findings reviewPostSeverity lets through.
    const all = (await jobs.list()).reverse();
    const runId = (await run()).id;
    expect(all.every((job) => job.featureRunId === runId && job.triggerTag === 'factory:implement' && job.status === 'succeeded')).toBe(true);
    expect(all.filter((job) => job.stage === 'review').map((job) => job.automatic)).toEqual([true, true, true]);
    expect(all.map((job) => job.stage).slice(0, 4)).toEqual(['plan', 'plan', 'implement', 'review']);
    // Each pull request was a draft: published, then completed at the commit reviewed, leaving its work items alone and deleting its branch.
    expect([...pullRequests.open.entries()].map(([id, state]) => [id, state.status, state.isDraft, state.completion])).toEqual(
      [172, 171, 173].map((id) => [id, 'completed', false, { sourceCommit: commit(id - 100, 1), transitionWorkItems: false, deleteSourceBranch: true }]),
    );
    // Each story is Resolved and told so; the closed one is left alone.
    expect(await Promise.all([71, 72, 73, 74].map(stateOf))).toEqual(['Resolved', 'Resolved', 'Resolved', 'Closed']);
    expect(commentsOn(72).at(-1)).toContain('merged pull request 172 into the Feature branch `feature/70-export`');
    expect(commentsOn(72).at(-1)).toContain('This story is now **Resolved**');
    // The record holds each story's merge and the lower findings of its review, which were not posted.
    expect((await records()).map((row) => [row.storyId, row.step, row.rounds, row.mergedCommit, row.resolvedState, row.lowerFindings])).toEqual(
      [72, 71, 73].map((id) => [id, 'merged', 0, commit(id, 1), 'Resolved', [{ severity: 'low', comment: `Tidy #${id}.`, file: 'a.ts', line: 2 }]]),
    );
    expect((await records())[0]).toMatchObject({ plan: '1. Build #72.', planModel: 'claude-sonnet-4-6', verification: 'passed', criteriaMet: true, highFindings: 0, stuck: null });
    // The Feature is told of each merge, then that every story is merged; the run waits for a person (FR-09's default).
    const feature = commentsOn(FEATURE);
    expect(feature.slice(-4, -1)).toEqual([
      expect.stringContaining('merged story #72 Story 72 into `feature/70-export` (pull request 172): 1 of 3 stories in the Build order merged.'),
      expect.stringContaining('merged story #71 Story 71 into `feature/70-export` (pull request 171): 2 of 3 stories'),
      expect.stringContaining('3 of 3 stories'),
    ]);
    expect(feature.at(-1)).toBe(
      "Sigil Factory built every story of this Feature: each is merged into the Feature branch `feature/70-export`.\n\n- #72 Story 72\n- #71 Story 71\n- #73 Story 73\n\nOpening the Feature's pull request into the default branch is not built yet: open it from the Feature branch by hand. The run waits for a person.",
    );
    expect(await run()).toMatchObject({ phase: 'implement', state: 'waiting' });
    expect(await tagsOfFeature()).toEqual(['mvp', 'factory:awaiting-review']);
  });

  it("gives a story's jobs the Feature's Plan and the story's plan, and starts the story Active", async () => {
    await approved([72]);
    const parts: unknown[] = [];
    const original = runner.run;
    runner.run = async (job, item, ...rest) => {
      parts.push((await implementer.partOf(job))!.build);
      return original(job, item, ...rest);
    };
    await intake.consider(await tagFeature((tags) => [...tags, 'factory:implement']));
    // Its turn came: it is Active as its plan is queued.
    expect(await stateOf(72)).toBe('Active');
    await work();
    runner.run = original;

    const featurePlan = { id: 90, type: 'Plan', text: '## Build order\n\n1. #72\n2. #71\n3. #73' };
    expect(parts).toEqual([
      { step: 'plan', branch: 'feature/70-export', featurePlan, planModel: null },
      { step: 'check', branch: 'feature/70-export', featurePlan, storyPlan: '1. Build #72.', planModel: 'claude-sonnet-4-6' },
      { step: 'implement', branch: 'feature/70-export', featurePlan, storyPlan: '1. Build #72.', planModel: 'claude-sonnet-4-6' },
      { step: 'review', branch: 'feature/70-export', featurePlan, storyPlan: '1. Build #72.', planModel: 'claude-sonnet-4-6' },
    ]);
  });

  it('addresses high-severity findings and unmet criteria, and fixes a conflict, reviewing after each round, then merges', async () => {
    await approved([72]);
    script = (_id, step, nth) => {
      if (step !== 'review') {
        return undefined;
      }
      const review = [
        { findings: [{ severity: 'high' as const, comment: 'It is wrong.' }, { severity: 'medium' as const, comment: 'Split it.' }], criteriaMet: true, conflict: false },
        { findings: [], criteriaMet: false, conflict: false },
        { findings: [], criteriaMet: true, conflict: true },
        { findings: [], criteriaMet: true, conflict: false },
      ][nth - 1]!;
      return { story: { review } };
    };
    await implement();

    expect(ran).toEqual(steps(72, ['plan', 'check', 'implement', 'review', 'address', 'review', 'address', 'review', 'fix', 'review']));
    expect(pullRequests.open.get(172)!.completion?.sourceCommit).toBe(commit(72, 4));
    // The rounds are counted; the last review's findings are the ones kept.
    expect((await records())[0]).toMatchObject({ step: 'merged', rounds: 3, lowerFindings: [], highFindings: 0 });
  });

  it('stops the run at a story still not clearing the bar after the rounds the setting allows, and resumes it there when factory:implement is put back (the FR-07 default)', async () => {
    rounds = 1;
    await approved();
    let fixed = false;
    script = (id, step) => (id === 71 && step === 'review' && !fixed ? { story: { review: { findings: [{ severity: 'high', comment: 'It is wrong.' }], criteriaMet: true, conflict: false } } } : undefined);
    await implement();

    // 72 is merged; 71 had its one round and stopped; 73 was never started.
    expect(ran).toEqual([...steps(72, FULL), ...steps(71, [...FULL, 'address', 'review'])]);
    expect(await run()).toMatchObject({ phase: 'implement', state: 'stopped' });
    expect(await tagsOfFeature()).toEqual(['mvp', 'factory:failed']);
    expect(await Promise.all([70, 71, 73].map(async (id) => (id === FEATURE ? (await gateway.withChildren(PROJECT, FEATURE)).parent.state : stateOf(id))))).toEqual(['Active', 'Active', 'New']);
    const reason = 'after 1 round of address and review, 1 high-severity finding is left.';
    expect(commentsOn(71).at(-1)).toBe(
      `Sigil Factory could not finish the build of this story in the run of Feature #70: ${reason}\n\nThe run stopped here, and nothing more of the Feature is built. Put \`factory:implement\` back on Feature #70 to carry on: the run resumes at this story, from where it stands.`,
    );
    expect(commentsOn(FEATURE).at(-1)).toContain(`could not finish the **implement** phase of this Feature, at story #71 Story 71: ${reason}`);
    expect((await records()).find((row) => row.storyId === 71)).toMatchObject({ step: 'review', rounds: 1, stuck: { kind: 'findings-remain', rounds: 1, high: 1, criteriaMet: true } });

    // A person deals with it, and puts the tag back: 71 is reviewed again with its rounds counted afresh, and the run goes on to 73.
    fixed = true;
    ran = [];
    await implement();
    expect(ran).toEqual([...steps(71, ['review']), ...steps(73, FULL)]);
    expect((await records()).map((row) => [row.storyId, row.step, row.stuck])).toEqual([72, 71, 73].map((id) => [id, 'merged', null]));
    expect(await run()).toMatchObject({ state: 'waiting' });
  });

  it('stops at a story whose plan the check did not approve, or whose job failed, and plans it again on resuming', async () => {
    await approved([72]);
    script = (_id, step, nth) => (step === 'check' && nth === 1 ? { story: { check: { approved: false, reasons: 'It skips a criterion.' } } } : undefined);
    await implement();
    expect(ran).toEqual(steps(72, ['plan', 'check']));
    expect(commentsOn(FEATURE).at(-1)).toContain("the independent check did not approve the story's plan:\n\nIt skips a criterion.");

    ran = [];
    script = (_id, step) => (step === 'implement' ? { status: 'failed', error: 'The agent gave up.' } : undefined);
    await implement();
    expect(ran).toEqual(steps(72, ['plan', 'check', 'implement']));
    expect(commentsOn(FEATURE).at(-1)).toContain('its implement step failed');
    expect((await records())[0]).toMatchObject({ step: 'implement', stuck: { kind: 'stage-failed', step: 'implement', status: 'failed' } });
  });

  it('reviews again a story whose branch moved after its review, and merges it at the commit reviewed last', async () => {
    await approved([72]);
    let pushed = false;
    const original = pullRequests.getState.bind(pullRequests);
    pullRequests.getState = async (location) => {
      if (!pushed && ran.filter(([, step]) => step === 'review').length === 1) {
        pushed = true;
        pullRequests.open.get(172)!.sourceCommit = 'f'.repeat(40);
      }
      return original(location);
    };
    await implement();

    expect(ran).toEqual(steps(72, [...FULL, 'review']));
    expect(pullRequests.open.get(172)!.completion?.sourceCommit).toBe('f'.repeat(40));
  });

  it("does not complete a story's pull request at the commit reviewed once its branch has moved on, while the pull request still reads it, and reviews the new head before merging it (bug 793)", async () => {
    await approved([72]);
    const pushed = 'f'.repeat(40);
    const original = pullRequests.getState.bind(pullRequests);
    pullRequests.getState = async (location) => {
      // A push lands after the review, and Azure DevOps has not taken it into the pull request yet.
      if (!pullRequests.heads.has(172) && ran.filter(([, step]) => step === 'review').length === 1) {
        pullRequests.heads.set(172, pushed);
      }
      return original(location);
    };
    await implement();

    expect(pullRequests.open.get(172)).toMatchObject({ status: 'active', sourceCommit: commit(72, 1) });
    expect(pullRequests.open.get(172)!.completion).toBeUndefined();
    expect((await records())[0]).toMatchObject({ step: 'merge' });

    // Azure DevOps takes the push in, and the repair looks again.
    pullRequests.open.get(172)!.sourceCommit = pushed;
    pullRequests.heads.delete(172);
    expect(await implementer.standsBehind(PROJECT, FEATURE)).toBe(true);
    await work();

    expect(ran).toEqual(steps(72, [...FULL, 'review']));
    expect(pullRequests.open.get(172)).toMatchObject({ status: 'completed', completion: { sourceCommit: pushed } });
  });

  it("stops at a story whose branch is gone when it is to be merged, and does not complete its pull request", async () => {
    await approved([72]);
    pullRequests.branchHead = async () => null;
    await implement();

    expect(pullRequests.open.get(172)!.completion).toBeUndefined();
    expect((await records())[0]).toMatchObject({ stuck: { kind: 'not-merged', pullRequestId: 172, error: 'Its branch factory/wi-72 is gone.' } });
  });

  it('leaves the State of a story whose type has no Resolved State, and records its merge on the run', async () => {
    gateway.add({ project: PROJECT, id: 75, title: 'Backlog item', type: 'Product Backlog Item', tags: [], parent: FEATURE, description: `Repo: ${REPO}` });
    await approved([75]);
    await implement();

    expect(await stateOf(75)).toBe('Committed');
    expect(commentsOn(75).at(-1)).toContain("Its type, Product Backlog Item, has no Resolved State, so its State is left as it is; the Feature's run records it as merged.");
    expect((await records())[0]).toMatchObject({ step: 'merged', resolvedState: null, mergedCommit: commit(75, 1) });
  });

  it('waits for a person between stories once factory:implement is off the Feature (the FR-08 default), and carries on when it is put back', async () => {
    await approved();
    script = (id, step) => {
      if (id === 72 && step === 'review') {
        void tagFeature((tags) => tags.filter((tag) => !tag.startsWith('factory:')));
      }
      return undefined;
    };
    await implement();

    expect(ran).toEqual(steps(72, FULL));
    expect(await run()).toMatchObject({ state: 'waiting' });
    expect(commentsOn(FEATURE).at(-1)).toBe(
      'Sigil Factory started no further story: `factory:implement` is no longer on this Feature. The stories merged so far stay in the Feature branch. Put `factory:implement` back to carry on.',
    );

    script = () => undefined;
    ran = [];
    await implement();
    expect(ran).toEqual([...steps(71, FULL), ...steps(73, FULL)]);
  });

  it('skips a story that was Resolved, Closed or taken out of the Feature since the Plan was approved, reading the children between stories', async () => {
    await approved();
    script = (id, step) => {
      if (id === 72 && step === 'review') {
        void gateway.setWorkItemState(PROJECT, 71, 'Resolved');
      }
      return undefined;
    };
    await implement();

    expect(ran).toEqual([...steps(72, FULL), ...steps(73, FULL)]);
    expect((await run()).children.find((child) => child.id === 71)).toMatchObject({ state: 'Resolved', resolved: true });
  });

  describe('a story a person closes or removes while it is built (review A2)', () => {
    it('stops building a story Removed while its job ran, leaves its pull request open and names it on the Feature, and builds the next', async () => {
      await approved([72, 71]);
      script = (id, step) => {
        if (id === 72 && step === 'review') {
          void gateway.setWorkItemState(PROJECT, 72, 'Removed');
        }
        return undefined;
      };
      await implement();

      expect(ran).toEqual([...steps(72, FULL), ...steps(71, FULL)]);
      expect(pullRequests.open.get(172)).toMatchObject({ status: 'active' });
      expect(pullRequests.open.get(172)!.completion).toBeUndefined();
      expect(await stateOf(72)).toBe('Removed');
      expect((await records()).map((row) => [row.storyId, row.step])).toEqual([
        [72, 'dropped'],
        [71, 'merged'],
      ]);
      expect(commentsOn(FEATURE)).toContainEqual(expect.stringContaining('stopped building story #72 Story 72: it was set to **Removed** while the run built it. Its pull request 172 into the Feature branch is left open'));
      expect(await run()).toMatchObject({ state: 'waiting' });
    });

    it('does not complete the pull request of a story Closed before its merge, nor set it Resolved', async () => {
      await approved([72]);
      pullRequests.mergeReads = 100;
      await implement();
      expect((await records())[0]).toMatchObject({ step: 'merge' });
      await gateway.setWorkItemState(PROJECT, 72, 'Closed');
      pullRequests.mergeReads = 0;
      const completion = pullRequests.open.get(172)!.completion;
      expect(await implementer.standsBehind(PROJECT, FEATURE)).toBe(false);
      expect(pullRequests.open.get(172)!.completion).toBe(completion);
      expect(pullRequests.open.get(172)).toMatchObject({ status: 'active' });
      expect(await stateOf(72)).toBe('Closed');
      expect((await records())[0]).toMatchObject({ step: 'dropped' });
    });

    it('never writes Resolved over a State a person set as Azure DevOps merged the story', async () => {
      await approved([72]);
      // The person closes the story as Azure DevOps merges its pull request.
      const complete = pullRequests.complete.bind(pullRequests);
      pullRequests.complete = async (location, completion) => {
        await gateway.setWorkItemState(PROJECT, 72, 'Closed');
        return complete(location, completion);
      };
      await implement();
      expect((await records())[0]).toMatchObject({ step: 'merged', resolvedState: null });
      expect(await stateOf(72)).toBe('Closed');
      expect(commentsOn(72).at(-1)).toContain('Its State, Closed, was set while the run built it, so it is left as it is');
    });

    it('builds a story again from where it stood when a person opens it again', async () => {
      await approved([72, 71]);
      script = (id, step) => {
        if (id === 72 && step === 'review') {
          void gateway.setWorkItemState(PROJECT, 72, 'Removed');
        }
        return undefined;
      };
      await implement();
      expect((await records())[0]).toMatchObject({ storyId: 72, step: 'dropped' });
      script = () => undefined;
      await gateway.setWorkItemState(PROJECT, 72, 'Active');
      ran = [];
      await implement();
      expect(ran).toEqual(steps(72, ['review']));
      expect((await records()).map((row) => [row.storyId, row.step])).toEqual([
        [72, 'merged'],
        [71, 'merged'],
      ]);
    });
  });

  it('carries on after the service restarts: from a job still queued, and from a job whose end was never dealt with', async () => {
    await approved([72, 71]);
    await intake.consider(await tagFeature((tags) => [...tags, 'factory:implement']));
    const [queued] = await jobs.list();
    expect(queued).toMatchObject({ stage: 'plan', status: 'queued', workItemId: 72 });

    // The run has the story in hand: the pull request watcher leaves it alone. Another story, or another project's, it does not.
    expect([await stories.building(PROJECT, 72), await stories.building(PROJECT, 71), await stories.building('Other', 72)]).toEqual([true, false, false]);
    // The service stops with the plan job queued; a new one starts and finds the run building.
    newImplementer();
    await implementer.resumeAll();
    expect(await jobs.list()).toHaveLength(1);
    await work();
    expect(ran).toEqual([...steps(72, FULL), ...steps(71, FULL)]);
    expect(await run()).toMatchObject({ state: 'waiting' });
    // Merged, and the run waits: the story is no longer the run's.
    expect(await stories.building(PROJECT, 72)).toBe(false);
  });

  it('runs a step again when its job ended while the service was down, as the stuck-tag repair finds the run', async () => {
    await approved([72]);
    await intake.consider(await tagFeature((tags) => [...tags, 'factory:implement']));
    const [job] = await jobs.list();
    // The job ended, but the service stopped before the run was told.
    await handle.db.update(jobsTable).set({ status: 'failed', finishedAt: now }).where(eq(jobsTable.id, job!.id));
    newImplementer();
    expect(await implementer.standsBehind(PROJECT, FEATURE)).toBe(true);

    const [again] = await jobs.list();
    expect(again).toMatchObject({ stage: 'plan', status: 'queued', workItemId: 72 });
    expect(again!.id).not.toBe(job!.id);
    expect((await jobs.get(job!.id))!.featureRunReportedAt).toBe(now);
    await work();
    expect((await records())[0]).toMatchObject({ step: 'merged' });
  });

  it('stops at a story whose pull request Azure DevOps refuses to complete, and merges it once it is put back', async () => {
    await approved([72]);
    pullRequests.refuse = 'TF401027: A policy of the branch is not met.';
    await implement();
    expect(commentsOn(FEATURE).at(-1)).toContain('Azure DevOps did not merge pull request 172 into the Feature branch:\n\nTF401027: A policy of the branch is not met.');
    expect((await records())[0]).toMatchObject({ step: 'merge', stuck: { kind: 'not-merged' } });

    pullRequests.refuse = null;
    ran = [];
    await implement();
    expect(ran).toEqual([]);
    expect((await records())[0]).toMatchObject({ step: 'merged', stuck: null });
  });

  it('does not start without an approved Plan', async () => {
    await runs.start({ project: PROJECT, featureId: FEATURE, featureTitle: 'Export', repo: REPO, phase: 'plan', state: 'waiting', startedBy: 'owner@example.com', children: [] });
    await expect(intake.consider(await tagFeature((tags) => [...tags, 'factory:implement']))).rejects.toThrow('has none');
    expect(await jobs.list()).toEqual([]);
    expect(await run()).toMatchObject({ phase: 'implement', state: 'stopped' });
    expect(commentsOn(FEATURE).at(-1)).toContain("Feature #70 has none. Add `factory:plan`, then move the Plan it writes to Approved: implement starts by itself.");
  });

  it('ignores the end of a job no story waits on', async () => {
    await approved([72]);
    const job = await jobs.create({ project: PROJECT, repo: REPO, stage: 'review', workItemId: 72, triggeredBy: 'x', triggerTag: 'factory:implement', triggeredAt: now, featureRunId: (await run()).id });
    await implementer.jobEnded(job, { status: 'succeeded', comment: null, proposal: null });
    expect(await records()).toEqual([]);
    expect(await implementer.partOf(job)).toBeNull();
  });

  describe('keeping the Feature branch up to date with the default branch', () => {
    /** The heads the remote lists: the default branch, `main`, and the Feature branch. */
    let heads: { main: string; feature: string };
    let enabled: boolean;
    beforeEach(() => {
      heads = { main: 'main1', feature: 'feat1' };
      enabled = true;
      catchUp = {
        enabled: () => enabled,
        remoteHeads: async (_project, _repo, branch) => ({ defaultBranch: 'main', head: branch === 'main' ? heads.main : heads.feature }),
      };
      newImplementer();
    });
    /** Another Feature is merged into the default branch while the first story is reviewed. */
    const mainMovesDuring72 = () => {
      script = (id, step) => {
        if (id === 72 && step === 'review') {
          heads.main = 'main2';
        }
        return undefined;
      };
    };
    const catchUpJobs = async () => (await jobs.list()).filter((job) => job.workItemId === FEATURE);

    it('merges the default branch into the Feature branch between stories once it has moved on, and only then starts the next story', async () => {
      await approved([72, 71]);
      mainMovesDuring72();
      await implement();

      expect(ran).toEqual([...steps(72, FULL), ...steps(71, FULL)]);
      // One catch-up, a fix job of the Feature, given the Feature branch and no story.
      expect(caughtUp).toEqual([{ role: 'implement', featureId: FEATURE, stories: [], catchUp: { branch: 'feature/70-export' } }]);
      const [job] = await catchUpJobs();
      expect(job).toMatchObject({ stage: 'fix', status: 'succeeded', automatic: true, triggerTag: 'factory:implement', workItemTitle: 'Export', workItemType: 'Feature', featureRunId: (await run()).id });
      // It ran after 72 was merged and before 71 was planned.
      const order = (await jobs.list()).reverse().map((each) => [each.workItemId, each.stage]);
      expect(order.slice(3, 6)).toEqual([[72, 'review'], [FEATURE, 'fix'], [71, 'plan']]);
      expect(commentsOn(FEATURE)).toContainEqual(expect.stringContaining('Merged `main` into the Feature branch.'));
      expect(await run()).toMatchObject({ caughtUpTo: 'main2', catchUpJobId: null, state: 'waiting' });
    });

    it('notes the default branch the Feature branch is made from, and queues nothing while it stays there', async () => {
      await approved([72, 71]);
      await implement();

      expect(ran).toEqual([...steps(72, FULL), ...steps(71, FULL)]);
      expect(await catchUpJobs()).toEqual([]);
      expect(await run()).toMatchObject({ caughtUpTo: 'main1', catchUpJobId: null });
    });

    it('goes on to the next story when the catch-up fails, and does not try again until the default branch moves once more', async () => {
      await approved([72, 71, 73]);
      mainMovesDuring72();
      catchUpAnswer = { status: 'failed', error: 'The merge did not pass the verification.' };
      await implement();

      expect(ran).toEqual([...steps(72, FULL), ...steps(71, FULL), ...steps(73, FULL)]);
      expect((await catchUpJobs()).map((job) => job.status)).toEqual(['failed']);
      expect(commentsOn(FEATURE)).toContainEqual(expect.stringContaining('The merge did not pass the verification.'));
      expect(await run()).toMatchObject({ caughtUpTo: 'main2', catchUpJobId: null });
    });

    it('merges nothing where the factory may not fix conflicts by itself', async () => {
      enabled = false;
      await approved([72, 71]);
      mainMovesDuring72();
      await implement();

      expect(ran).toEqual([...steps(72, FULL), ...steps(71, FULL)]);
      expect(await catchUpJobs()).toEqual([]);
      expect(await run()).toMatchObject({ caughtUpTo: null });
    });

    it('starts the next story without catching up when the remote cannot be read', async () => {
      await approved([72, 71]);
      mainMovesDuring72();
      catchUp = { enabled: () => true, remoteHeads: async () => Promise.reject(new Error('ls-remote timed out')) };
      newImplementer();
      await implement();

      expect(ran).toEqual([...steps(72, FULL), ...steps(71, FULL)]);
      expect(await catchUpJobs()).toEqual([]);
    });

    it('waits on a catch-up job still queued after a restart, and goes on from one whose end was never dealt with', async () => {
      await approved([72]);
      const id = (await run()).id;
      await runs.markBranchSeen(id);
      await runs.recordCaughtUp(id, 'main0');
      await intake.consider(await tagFeature((tags) => [...tags, 'factory:implement']));
      const [job] = await jobs.list();
      expect(job).toMatchObject({ stage: 'fix', status: 'queued', workItemId: FEATURE });
      expect(await run()).toMatchObject({ caughtUpTo: 'main1', catchUpJobId: job!.id });

      // A restart finds it queued: nothing more is queued.
      newImplementer();
      await implementer.resumeAll();
      expect(await jobs.list()).toHaveLength(1);
      // It ended, and the service stopped before the run was told: the stuck-tag repair moves the run on.
      await handle.db.update(jobsTable).set({ status: 'succeeded', finishedAt: now }).where(eq(jobsTable.id, job!.id));
      newImplementer();
      expect(await implementer.standsBehind(PROJECT, FEATURE)).toBe(true);
      expect((await jobs.get(job!.id))!.featureRunReportedAt).toBe(now);
      expect(await run()).toMatchObject({ caughtUpTo: 'main1', catchUpJobId: null });
      expect((await jobs.list())[0]).toMatchObject({ stage: 'plan', workItemId: 72, status: 'queued' });
      await work();
      expect(ran).toEqual(steps(72, FULL));
    });

    it('lets go of a catch-up whose job was never created, once the moment for creating it has passed', async () => {
      await approved([72]);
      const id = (await run()).id;
      await runs.markBranchSeen(id);
      await tagFeature((tags) => [...tags, 'factory:implement']);
      expect(await runs.enterPhase(id, { phase: 'plan', states: ['waiting'] }, 'implement')).toBe(true);
      // A process claimed the catch-up and died before creating its job.
      expect(await runs.claimCatchUp(id, 'gone', 'main1')).toBe(true);
      expect(await runs.claimCatchUp(id, 'second', 'main1')).toBe(false);
      await implementer.advance(id);
      expect(await jobs.list()).toEqual([]);
      now += 60_000;
      await implementer.advance(id);
      expect(await run()).toMatchObject({ catchUpJobId: null, caughtUpTo: 'main1' });
      expect((await jobs.list()).map((each) => [each.workItemId, each.stage])).toEqual([[72, 'plan']]);
    });
  });

  describe('a stuck story (FR-07)', () => {
    const PREDECESSOR = { rel: 'System.LinkTypes.Dependency-Reverse', name: 'Predecessor' };

    it('runs a failed step again as many times as the setting allows, and merges the story when a retry succeeds', async () => {
      stuck = { stuckRetries: 1, stuckAction: 'stop' };
      await approved([72]);
      script = (_id, step, nth) => (step === 'implement' && nth === 1 ? { status: 'failed', error: 'The agent gave up.' } : undefined);
      await implement();

      expect(ran).toEqual(steps(72, ['plan', 'check', 'implement', 'implement', 'review']));
      expect(commentsOn(72)).toContainEqual(expect.stringContaining('Its **implement** step runs again: retry 1 of 1.'));
      // The retry is counted against the step; nothing stopped, and nobody was notified.
      expect((await records())[0]).toMatchObject({ step: 'merged', stuck: null, retries: { implement: 1 } });
      expect(notices).toEqual([]);
      expect(await run()).toMatchObject({ state: 'waiting' });
    });

    it('stops once the retries are used, says so, notifies the owner, and resumes at the story with its retries counted afresh', async () => {
      stuck = { stuckRetries: 1, stuckAction: 'stop' };
      await gateway.setAssignedTo(PROJECT, FEATURE, { id: 'id-olga', signIn: 'owner@example.com', name: 'Olga Owner' });
      await approved([72, 71]);
      let broken = true;
      script = (id, step) => (id === 72 && step === 'implement' && broken ? { status: 'failed', error: 'The agent gave up.' } : undefined);
      await implement();

      expect(ran).toEqual(steps(72, ['plan', 'check', 'implement', 'implement']));
      expect(await run()).toMatchObject({ state: 'stopped' });
      expect(await tagsOfFeature()).toEqual(['mvp', 'factory:failed']);
      expect(commentsOn(72).at(-1)).toContain('The run stopped here');
      expect(commentsOn(72).at(-1)).toContain('It was retried once first.');
      expect(commentsOn(FEATURE).at(-1)).toContain('at story #72 Story 72: its implement step failed');
      expect(notices).toEqual([
        {
          kind: 'stopped',
          project: PROJECT,
          repo: REPO,
          feature: { id: FEATURE, title: 'Export' },
          story: { id: 72, title: 'Story 72', type: 'User Story' },
          owner: 'Olga Owner',
          reason: 'its implement step failed',
          dependents: [],
          // Its last job failed, so Slack's Retry button can resume the run from it.
          retry: { jobId: (await jobs.forFeatureRun((await run()).id)).at(-1)!.id, workItemId: 72, stage: 'implement' },
        },
      ]);

      broken = false;
      ran = [];
      await implement();
      expect(ran).toEqual([...steps(72, ['implement', 'review']), ...steps(71, FULL)]);
      expect((await records())[0]).toMatchObject({ step: 'merged', retries: {} });
    });

    it("resumes the run at the stopped story on Retry of its failed job, from the dashboard, and refuses a Retry once it runs again", async () => {
      stuck = { stuckRetries: 0, stuckAction: 'stop' };
      await approved([72, 71]);
      let broken = true;
      script = (id, step) => (id === 72 && step === 'implement' && broken ? { status: 'failed', error: 'The agent gave up.' } : undefined);
      await implement();
      expect(await run()).toMatchObject({ state: 'stopped' });
      const failed = (await jobs.forFeatureRun((await run()).id)).at(-1)!;
      expect(failed).toMatchObject({ workItemId: 72, status: 'failed' });

      const actions = new JobActions(jobs, gateway, { cancel: () => false }, logger, () => now, undefined, router, (job, startedBy) => intake.retryFeatureRun(job, startedBy));
      broken = false;
      ran = [];
      const resumed = await actions.retry(failed.id, 'ana');
      // The run is resumed as putting factory:implement back resumes it: its step runs again as a job of the run, under who retried it.
      expect(resumed).toMatchObject({ workItemId: 72, stage: 'implement', featureRunId: (await run()).id, status: 'queued' });
      expect(await run()).toMatchObject({ state: 'running', phaseStartedBy: 'ana (dashboard)' });
      expect(await tagsOfFeature()).toContain('factory:implementing');
      await expect(actions.retry(failed.id, 'ana')).rejects.toThrow('The Feature run is still running implement, and carries on by itself.');
      await work();
      expect(ran).toEqual([...steps(72, ['implement', 'review']), ...steps(71, FULL)]);
      expect(await run()).toMatchObject({ state: 'waiting' });
      // Once every story is built, the run waits for a person: a Retry does not start it again.
      await expect(actions.retry(failed.id, 'ana')).rejects.toThrow(/waiting for a person in implement/);
    });

    it('a story job held by the daily spend limit stays queued: the run neither stops nor marks the story stuck, and carries on once it may run', async () => {
      await approved([72]);
      let underLimit = false;
      const held = new Worker(jobs, gateway, runner, logger, { concurrency: 1, pollIntervalMs: 60_000, featureRuns: router, canRun: () => underLimit });
      await intake.consider(await tagFeature((tags) => [...tags, 'factory:implement']));
      expect(await held.pump()).toBe(0);
      const queued = (await jobs.forFeatureRun((await run()).id)).at(-1)!;
      expect(queued).toMatchObject({ workItemId: 72, stage: 'plan', status: 'queued' });
      // The stuck-tag repair asks the run whether it stands behind the Feature's running tag, and a later poll looks again: nothing changes.
      expect(await implementer.standsBehind(PROJECT, FEATURE)).toBe(true);
      await implementer.advance((await run()).id);
      expect(await run()).toMatchObject({ state: 'running', phase: 'implement' });
      expect((await records())[0]).toMatchObject({ step: 'plan', jobId: queued.id, stuck: null });
      expect(await tagsOfFeature()).toContain('factory:implementing');
      expect(notices).toEqual([]);

      // The next day the limit allows it again.
      underLimit = true;
      while ((await held.pump()) > 0) {
        await held.drain();
      }
      expect(ran).toEqual(steps(72, FULL));
      expect((await records())[0]).toMatchObject({ step: 'merged', stuck: null });
    });

    it("writes the plan again with the check's reasons when the check does not approve it", async () => {
      stuck = { stuckRetries: 1, stuckAction: 'stop' };
      await approved([72]);
      const parts: unknown[] = [];
      const original = runner.run;
      runner.run = async (job, item, ...rest) => {
        parts.push((await implementer.partOf(job))!.build);
        return original(job, item, ...rest);
      };
      script = (_id, step, nth) => (step === 'check' && nth === 1 ? { story: { check: { approved: false, reasons: 'It skips a criterion.' } } } : undefined);
      await implement();
      runner.run = original;

      expect(ran).toEqual(steps(72, ['plan', 'check', 'plan', 'check', 'implement', 'review']));
      expect(parts[2]).toMatchObject({ step: 'plan', rejectedPlan: { plan: '1. Build #72.', reasons: 'It skips a criterion.' } });
      expect(parts[3]).not.toHaveProperty('rejectedPlan');
      expect(commentsOn(72)).toContainEqual(expect.stringContaining("Its plan is written again, given the check's reasons: retry 1 of 1."));
      expect((await records())[0]).toMatchObject({ step: 'merged', retries: { check: 1 } });
    });

    it('merges again a pull request Azure DevOps did not complete', async () => {
      stuck = { stuckRetries: 1, stuckAction: 'stop' };
      await approved([72]);
      const complete = pullRequests.complete.bind(pullRequests);
      let refusals = 1;
      pullRequests.complete = async (location, completion) => {
        if (refusals-- > 0) {
          throw new Error('TF401027: A policy of the branch is not met.');
        }
        return complete(location, completion);
      };
      await implement();

      expect(ran).toEqual(steps(72, FULL));
      expect(commentsOn(72)).toContainEqual(expect.stringContaining('Its pull request is merged again: retry 1 of 1.'));
      expect((await records())[0]).toMatchObject({ step: 'merged', retries: { merge: 1 } });
    });

    it('stops at once, with no retry, at a story whose address round changed no file and left the findings for a person, saying what it left (bug 691)', async () => {
      stuck = { stuckRetries: 3, stuckAction: 'stop' };
      await approved([72, 71]);
      const PR_URL = 'https://dev.azure.com/example/Contoso%20Labs/_git/Contoso%20Web/pullrequest/172';
      script = (id, step) =>
        id !== 72
          ? undefined
          : step === 'review'
            ? { story: { review: { findings: [{ severity: 'high', comment: 'The font files are missing.' }], criteriaMet: true, conflict: false } } }
            : step === 'address'
              ? { summary: 'Answered the open review comments without changing any files.', story: { verification: 'passed', unchanged: { pullRequestUrl: PR_URL, left: [{ threadId: 12, text: 'Add the IBM Plex files by hand: the sandbox cannot reach github.com.' }] } } }
              : undefined;
      await implement();

      // One address round, then nothing more: no review of the same commit, no retry, and 71 is not started.
      expect(ran).toEqual(steps(72, [...FULL, 'address']));
      expect(await run()).toMatchObject({ phase: 'implement', state: 'stopped' });
      expect(await tagsOfFeature()).toEqual(['mvp', 'factory:failed']);
      expect((await records())[0]).toMatchObject({ step: 'address', rounds: 1, stuck: { kind: 'left-for-person', high: 1, pullRequestId: 172 } });
      const said = `its address job changed no file and left the review's findings for a person: 1 high-severity finding is left.\n\nA review of the same commit would find the same, so no further review or address round was run. What the address job said a person has to do, in its replies on pull request [172](${PR_URL}):\n\n> **Thread 12.** Add the IBM Plex files by hand: the sandbox cannot reach github.com.`;
      expect(commentsOn(FEATURE).at(-1)).toContain(`at story #72 Story 72: ${said}`);
      expect(commentsOn(72).at(-1)).toContain(said);
      expect(commentsOn(72).some((comment) => comment.includes('runs again'))).toBe(false);
      expect(notices).toEqual([expect.objectContaining({ kind: 'stopped', reason: "its address job changed no file and left the review's findings for a person: 1 high-severity finding is left." })]);
    });

    it("follows the Plan's stuck line over the settings", async () => {
      stuck = { stuckRetries: 3, stuckAction: 'stop' };
      await approved([72, 71], { action: 'skip', retries: 0 });
      script = (id, step) => (id === 72 && step === 'implement' ? { status: 'failed', error: 'The agent gave up.' } : undefined);
      await implement();

      // No retry, and the story is skipped: 71 is built.
      expect(ran).toEqual([...steps(72, ['plan', 'check', 'implement']), ...steps(71, FULL)]);
      expect((await run()).parked.map((story) => story.storyId)).toEqual([72]);
    });

    it('skips a stuck story with the stories that depend on it, builds the rest, waits with them listed, and builds them in order once factory:implement is put back', async () => {
      stuck = { stuckRetries: 0, stuckAction: 'skip' };
      gateway.add({ project: PROJECT, id: 76, title: 'Story 76', tags: [], parent: FEATURE, description: `Repo: ${REPO}` });
      // 73 needs 71; 76 needs 73: both depend on 71, one of them through the other. 72 needs nothing.
      gateway.link(PROJECT, 73, 71, PREDECESSOR);
      gateway.link(PROJECT, 76, 73, PREDECESSOR);
      await approved([71, 72, 73, 76]);
      let broken = true;
      script = (id, step) => (id === 71 && step === 'implement' && broken ? { status: 'failed', error: 'The agent gave up.' } : undefined);
      await implement();

      expect(ran).toEqual([...steps(71, ['plan', 'check', 'implement']), ...steps(72, FULL)]);
      const parked = (await run()).parked;
      expect(parked).toEqual([
        { storyId: 71, title: 'Story 71', stuck: expect.objectContaining({ kind: 'stage-failed', step: 'implement' }), parkedAt: now },
        { storyId: 73, title: 'Story 73', dependsOn: 71, parkedAt: now },
        { storyId: 76, title: 'Story 76', dependsOn: 71, parkedAt: now },
      ].map((story) => ({ ...story, parkedAt: expect.any(Number) })));
      // The parked stories stay in their State; each is told; the Feature has them listed, then the run waits for a person and the Feature does not finish.
      expect(await Promise.all([71, 72, 73, 76].map(stateOf))).toEqual(['Active', 'Resolved', 'New', 'New']);
      expect(commentsOn(71).at(-1)).toContain('The story is parked, with the stories that depend on it (#73 Story 73, #76 Story 76), and the run builds the rest of the Feature.');
      expect(commentsOn(73).at(-1)).toContain('parked this story in the run of Feature #70: it depends on #71 Story 71, which is stuck.');
      const list = '- #71 Story 71: stuck: its implement step failed\n- #73 Story 73: depends on #71 Story 71\n- #76 Story 76: depends on #71 Story 71';
      expect(commentsOn(FEATURE)).toContainEqual(expect.stringContaining(`parked 3 stories of this Feature's run, and builds the rest. Parked so far:\n\n${list}`));
      expect(commentsOn(FEATURE).at(-1)).toContain(`3 stories are parked, so the Feature does not finish yet:\n\n${list}\n\nThe run waits for a person.`);
      expect(commentsOn(FEATURE).some((comment) => comment.includes('built every story of this Feature: each is merged'))).toBe(false);
      expect(await run()).toMatchObject({ state: 'waiting' });
      expect(await tagsOfFeature()).toEqual(['mvp', 'factory:awaiting-review']);
      expect(notices).toEqual([expect.objectContaining({ kind: 'parked', story: expect.objectContaining({ id: 71 }), reason: 'its implement step failed', dependents: [73, 76] })]);

      // A person deals with 71 and puts the tag back: 71 resumes at implement, then 73 and 76 are built, in the Build order; then the Feature has every story.
      broken = false;
      ran = [];
      await implement();
      expect(ran).toEqual([...steps(71, ['implement', 'review']), ...steps(73, FULL), ...steps(76, FULL)]);
      expect((await run()).parked).toEqual([]);
      expect((await records()).map((row) => [row.storyId, row.step, row.stuck])).toEqual([71, 72, 73, 76].map((id) => [id, 'merged', null]));
      expect(commentsOn(FEATURE).at(-1)).toContain('built every story of this Feature: each is merged');
    });

    it('builds stories parked at different times again in the Build order, not in the order they were parked', async () => {
      stuck = { stuckRetries: 0, stuckAction: 'skip' };
      await approved([72, 71, 73]);
      let broken = true;
      script = (id, step) => ((id === 72 || id === 71) && step === 'review' && broken ? { status: 'failed', error: 'The review failed.' } : undefined);
      await implement();
      expect(ran).toEqual([...steps(72, FULL), ...steps(71, FULL), ...steps(73, FULL)]);
      expect((await run()).parked.map((story) => story.storyId)).toEqual([72, 71]);
      expect(await run()).toMatchObject({ state: 'waiting' });

      broken = false;
      ran = [];
      await implement();
      expect(ran).toEqual([...steps(72, ['review']), ...steps(71, ['review'])]);
      expect(await run()).toMatchObject({ state: 'waiting', parked: [] });
    });

    it('lets go of a parked story a person closed: the Feature finishes without it', async () => {
      stuck = { stuckRetries: 0, stuckAction: 'skip' };
      await approved([72, 71]);
      script = (id, step) => {
        if (id === 72 && step === 'implement') {
          return { status: 'failed', error: 'The agent gave up.' };
        }
        if (id === 71 && step === 'plan') {
          void gateway.setWorkItemState(PROJECT, 72, 'Closed');
        }
        return undefined;
      };
      await implement();

      expect(ran).toEqual([...steps(72, ['plan', 'check', 'implement']), ...steps(71, FULL)]);
      expect(commentsOn(FEATURE).at(-1)).toContain('built every story of this Feature: each is merged');
    });
  });

  describe('one move of the run at a time (review A1)', () => {
    const held = () => {
      let open!: () => void;
      const opened = new Promise<void>((resolve) => (open = resolve));
      return { open, opened };
    };
    /** Lets the other callers run until `done`, or gives up. */
    const until = async (done: () => boolean) => {
      for (let turn = 0; turn < 1000 && !done(); turn += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(done()).toBe(true);
    };
    /** Leaves 72 at merge, with Azure DevOps taking a while to merge it, and holds the run's wait for it until `wait` opens. */
    const mergeHeld = async () => {
      await approved([72, 71]);
      pullRequests.mergeReads = 100;
      await implement();
      expect((await records())[0]).toMatchObject({ step: 'merge' });
      pullRequests.mergeReads = 2;
      const wait = held();
      const waiting = { count: 0 };
      sleep = async (ms) => {
        waiting.count += 1;
        await wait.opened;
        now += ms;
      };
      return { wait, waiting };
    };
    const mergedOnce = async () => {
      expect(commentsOn(72).filter((text) => text.includes('merged pull request 172'))).toHaveLength(1);
      expect(commentsOn(FEATURE).filter((text) => text.includes('merged story #72'))).toHaveLength(1);
      expect((await jobs.list()).filter((job) => job.workItemId === 71)).toHaveLength(1);
      await work();
      expect(ran).toEqual([...steps(72, FULL), ...steps(71, FULL)]);
      expect(await run()).toMatchObject({ state: 'waiting' });
    };

    it('does not merge a story twice when the repair looks while the run waits for Azure DevOps to merge it', async () => {
      const { wait, waiting } = await mergeHeld();
      const first = implementer.standsBehind(PROJECT, FEATURE);
      await until(() => waiting.count > 0);
      // The repair looks again, and something else moves the run on, while the first still waits.
      const second = implementer.standsBehind(PROJECT, FEATURE);
      const third = implementer.advance((await run()).id);
      expect(await second).toBe(true);
      wait.open();
      expect(await first).toBe(true);
      await third;
      await mergedOnce();
    });

    it('does not merge a story twice when another process looks at the same run (the claim in SQL)', async () => {
      const { wait, waiting } = await mergeHeld();
      const first = implementer.standsBehind(PROJECT, FEATURE);
      await until(() => waiting.count > 0);
      const other = makeImplementer();
      expect(await other.standsBehind(PROJECT, FEATURE)).toBe(true);
      await other.advance((await run()).id);
      wait.open();
      await first;
      await mergedOnce();
    });

    it('merges a story whose merge was claimed by a process that died, once the claim is old enough', async () => {
      await approved([72, 71]);
      pullRequests.mergeReads = 100;
      await implement();
      const row = (await records())[0]!;
      // The service died part-way through the merge: the claim is still on the story.
      expect(await stories.claimMerge(row.id, now, now - 1)).toBeDefined();
      pullRequests.mergeReads = 0;
      newImplementer();
      await implementer.resumeAll();
      expect(await implementer.standsBehind(PROJECT, FEATURE)).toBe(true);
      expect((await records())[0]).toMatchObject({ step: 'merge' });
      expect(await jobs.list()).toHaveLength(4);

      now += 11 * 60_000;
      expect(await implementer.standsBehind(PROJECT, FEATURE)).toBe(true);
      expect((await records())[0]).toMatchObject({ step: 'merged', mergingAt: null });
      await work();
      expect(ran).toEqual([...steps(72, FULL), ...steps(71, FULL)]);
    });

    it("does not run a step again when the repair looks while the job's end is being dealt with", async () => {
      await approved([72]);
      await intake.consider(await tagFeature((tags) => [...tags, 'factory:implement']));
      const [job] = await jobs.list();
      await handle.db.update(jobsTable).set({ status: 'succeeded', finishedAt: now }).where(eq(jobsTable.id, job!.id));
      // The run posts the job's comment on the story first, and Azure DevOps is slow to answer.
      const posting = held();
      const addComment = gateway.addComment.bind(gateway);
      gateway.addComment = async (project, id, markdown) => {
        if (markdown === 'Planned.') {
          await posting.opened;
        }
        return addComment(project, id, markdown);
      };
      const ended = implementer.jobEnded((await jobs.get(job!.id))!, { status: 'succeeded', comment: 'Planned.', proposal: null, story: { plan: '1. Build #72.' } });
      expect(await implementer.standsBehind(PROJECT, FEATURE)).toBe(true);
      posting.open();
      await ended;

      expect((await jobs.list()).reverse().map((each) => [each.stage, each.status])).toEqual([
        ['plan', 'succeeded'],
        ['plan', 'queued'],
      ]);
      expect((await records())[0]).toMatchObject({ step: 'check', plan: '1. Build #72.' });
    });

    it('queues a step once when the process died between claiming it and creating its job (review A7)', async () => {
      await approved([72]);
      // The process dies as it creates the check's job: the story waits on a job that was never created.
      const create = jobs.create.bind(jobs);
      let calls = 0;
      jobs.create = async (input) => {
        calls += 1;
        if (calls === 2) {
          throw new Error('The service stopped.');
        }
        return create(input);
      };
      await implement();
      jobs.create = create;
      expect(ran).toEqual(steps(72, ['plan']));
      expect((await records())[0]).toMatchObject({ step: 'check', jobId: expect.any(String) });
      expect((await jobs.list()).map((each) => each.status)).toEqual(['succeeded']);

      // A new process: a moment later, the claim is taken to be in hand; after that, the step is queued again, once.
      newImplementer();
      await implementer.resumeAll();
      expect(await jobs.list()).toHaveLength(1);
      now += 61_000;
      expect(await implementer.standsBehind(PROJECT, FEATURE)).toBe(true);
      expect(await implementer.standsBehind(PROJECT, FEATURE)).toBe(true);
      expect((await jobs.list()).map((each) => [each.stage, each.status])).toEqual([
        ['plan', 'queued'],
        ['plan', 'succeeded'],
      ]);
      await work();
      expect(ran).toEqual(steps(72, FULL));
      expect((await jobs.list()).every((each) => each.status === 'succeeded')).toBe(true);
    });

    it('queues one plan when two callers start the run at once', async () => {
      await approved([72]);
      await tagFeature((tags) => [...tags, 'factory:implement']);
      const id = (await run()).id;
      expect(await runs.enterPhase(id, { phase: 'plan', states: ['waiting'] }, 'implement')).toBe(true);
      await Promise.all([implementer.advance(id), implementer.advance(id), makeImplementer().advance(id)]);
      expect((await jobs.list()).map((each) => each.stage)).toEqual(['plan']);
      await work();
      expect(ran).toEqual(steps(72, FULL));
    });
  });
});
