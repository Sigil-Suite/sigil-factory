// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planSha256 } from '../stages/plan-items.js';
import type { DbHandle } from '../db/client.js';
import { FeatureRunStoryRepository } from '../db/feature-run-stories.js';
import { FeatureRunRepository } from '../db/feature-runs.js';
import { JobRepository } from '../db/jobs.js';
import { PullRequestRecords } from '../db/pull-requests.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { fakePerson, FakeWorkItemGateway } from './fakes.js';
import { FeatureImplementer } from './feature-implementer.js';
import { featurePhaseHandlers } from './feature-phases.js';
import { FeatureReviewer, featurePullRequestRoutes, guardCompletions } from './feature-reviewer.js';
import { FeatureRunJobRouter } from './feature-run-jobs.js';
import { Intake } from './intake.js';
import type { FeatureRunRoundsNotice } from '../notify/messages.js';
import type { NewPullRequest, PullRequestCompletion, PullRequestGateway, PullRequestLocation, PullRequestRef, PullRequestState, ReviewThread, StageOutcome, StageRunner, WorkItemSnapshot } from './ports.js';
import { PullRequestWatcher } from './pull-request-watcher.js';
import { Worker } from './worker.js';

const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const FEATURE = 70;
const BRANCH = 'feature/70-export';
const logger = createLogger('silent');
const OWNER = { id: 'id-owner', name: 'Olive Owner', signIn: 'owner@example.com' };


type Kept = PullRequestState & { id: number; sourceBranch: string; description: string; title: string; workItemId: number; reviewer?: NewPullRequest['reviewer']; completion?: PullRequestCompletion; threads: ReviewThread[] };

/** Every pull request of the run, as Azure DevOps keeps them: the stories' into the Feature branch, and the Feature's into main. */
class PullRequests implements Pick<PullRequestGateway, 'getState' | 'publish' | 'complete' | 'ensureOpen' | 'addLabel' | 'updateDescription' | 'addThread' | 'listOpenThreads' | 'listConflicts'> {
  readonly all = new Map<number, Kept>();
  readonly labels: [number, string][] = [];

  story(id: number, commit: string): void {
    const found = this.all.get(id) ?? { id, sourceBranch: `factory/wi-${id - 100}`, description: '', title: '', workItemId: id - 100, status: 'active', reviewers: [], mergeStatus: 'succeeded', sourceCommit: commit, isDraft: false, targetBranch: BRANCH, threads: [] };
    found.sourceCommit = commit;
    this.all.set(id, found);
  }

  feature(): Kept | undefined {
    return [...this.all.values()].find((each) => each.sourceBranch === BRANCH);
  }

  async getState(location: PullRequestLocation): Promise<PullRequestState> {
    const { status, reviewers, mergeStatus, sourceCommit, isDraft, targetBranch, closed } = this.all.get(location.pullRequestId)!;
    return { status, reviewers, mergeStatus, sourceCommit, isDraft, targetBranch, closed: closed ?? null };
  }

  async publish(location: PullRequestLocation): Promise<void> {
    this.all.get(location.pullRequestId)!.isDraft = false;
  }

  async complete(location: PullRequestLocation, completion: PullRequestCompletion): Promise<PullRequestState> {
    const found = this.all.get(location.pullRequestId)!;
    found.completion = completion;
    found.status = 'completed';
    return this.getState(location);
  }

  async ensureOpen(request: NewPullRequest): Promise<PullRequestRef> {
    const open = [...this.all.values()].find((each) => each.sourceBranch === request.sourceBranch && each.status === 'active');
    if (open) {
      return { id: open.id, url: `https://example/pr/${open.id}`, created: false };
    }
    const id = 500 + this.all.size;
    this.all.set(id, {
      id,
      sourceBranch: request.sourceBranch,
      targetBranch: request.targetBranch,
      title: request.title,
      description: request.description,
      workItemId: request.workItemId,
      ...(request.reviewer ? { reviewer: request.reviewer } : {}),
      status: 'active',
      reviewers: [],
      mergeStatus: 'succeeded',
      sourceCommit: 'head-1',
      isDraft: request.draft,
      threads: [],
    });
    return { id, url: `https://example/pr/${id}`, created: true, workItemLink: 'linked' };
  }

  async addLabel(location: PullRequestLocation, name: string): Promise<void> {
    this.labels.push([location.pullRequestId, name]);
  }

  async updateDescription(location: PullRequestLocation, description: string): Promise<void> {
    this.all.get(location.pullRequestId)!.description = description;
  }

  async addThread(location: PullRequestLocation, thread: ReviewThread): Promise<void> {
    this.all.get(location.pullRequestId)!.threads.push(thread);
  }

  async listOpenThreads(): Promise<never[]> {
    return [];
  }

  async listConflicts(): Promise<string[]> {
    return ['src/a.ts'];
  }
}

describe('the Feature’s pull request into the default branch', () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let runs: FeatureRunRepository;
  let stories: FeatureRunStoryRepository;
  let records: PullRequestRecords;
  let gateway: FakeWorkItemGateway;
  let pullRequests: PullRequests;
  let implementer: FeatureImplementer;
  let reviewer: FeatureReviewer;
  let router: FeatureRunJobRouter;
  let intake: Intake;
  let watcher: PullRequestWatcher;
  let now: number;
  let autoFix: boolean;
  /** The Feature branch on the remote: its head, null once deleted. */
  let remoteHead: string | null;
  let deleted: string[];
  /** Each job that ran, as [work item, stage]. */
  let ran: [number, string][];
  let told: [number, number][];
  /** What the Feature's own jobs were given. */
  let parts: unknown[];
  /** What each review of the whole Feature reports, in turn (story 680); with none left, it reports nothing. */
  let reviews: { pipeline: 'failed' | 'passed' | 'unknown'; high: number }[];
  /** The settings factory:auto reads for the repo, and the notices the owner was sent. */
  let autoAllowed: boolean;
  let rounds: number;
  let notices: FeatureRunRoundsNotice[];
  /** A stage of the Feature's own jobs that fails the next time it runs. */
  let failNext: string | null;
  /** True for a Feature's address that answers its threads without changing a file (bug 691). */
  let addressUnchanged: boolean;

  const commit = (id: number, n: number) => `${id}-${n}`.padEnd(40, '0');

  const runner: StageRunner = {
    run: async (job): Promise<StageOutcome> => {
      ran.push([job.workItemId, job.stage]);
      if (job.workItemId === FEATURE) {
        const part = await router.partOf(job);
        parts.push(part);
        if (job.stage === failNext) {
          failNext = null;
          return { status: 'failed', error: 'The agent gave up.' };
        }
        const report = job.stage === 'review' ? reviews.shift() : undefined;
        return {
          status: 'succeeded',
          summary: `The ${job.stage} of the whole Feature.`,
          pullRequestId: part!.pullRequest!.pullRequestId,
          ...(job.stage === 'address' && addressUnchanged
            ? { story: { unchanged: { pullRequestUrl: `https://example/pr/${part!.pullRequest!.pullRequestId}`, left: [{ threadId: 9, text: 'Only a person can add the fonts.' }] } } }
            : {}),
          ...(report
            ? { story: { review: { findings: Array.from({ length: report.high }, () => ({ severity: 'high' as const, comment: 'Broken.' })), criteriaMet: null, conflict: false, pipeline: report.pipeline } } }
            : {}),
        };
      }
      const step = (await implementer.partOf(job))!.build!.step;
      const pullRequestId = 100 + job.workItemId;
      const head = commit(job.workItemId, 1);
      switch (step) {
        case 'plan':
          return { status: 'succeeded', summary: 'Planned.', model: 'claude-sonnet-4-6', story: { plan: `1. Build #${job.workItemId}.` } };
        case 'check':
          return { status: 'succeeded', summary: 'Checked.', story: { check: { approved: true, reasons: '' } } };
        case 'review':
          return { status: 'succeeded', summary: 'Reviewed.', pullRequestId, repoCommit: head, story: { review: { findings: [{ severity: 'low', comment: `Tidy #${job.workItemId}.` }], criteriaMet: true, conflict: false } } };
        default:
          pullRequests.story(pullRequestId, head);
          return { status: 'succeeded', summary: `Pushed ${step}.`, pullRequestId, repoCommit: head, story: { verification: 'passed' } };
      }
    },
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
  /** Adds a tag to the Feature, as its owner, and works until nothing more runs. A phase that cannot start throws, once intake has stopped the run and said why. */
  const tag = async (name: string) => {
    await intake.consider(await tagFeature((tags) => [...tags, name])).catch(() => undefined);
    await work();
  };
  const run = async () => (await runs.find(PROJECT, FEATURE))!;
  const commentsOn = (id: number) => gateway.comments.filter((comment) => comment.id === id).map((comment) => comment.markdown);
  const family = () => gateway.withChildren(PROJECT, FEATURE);
  const stateOf = async (id: number) => (id === FEATURE ? (await family()).parent.state : (await family()).children.find((child) => child.id === id)!.state);
  const tagsOfFeature = async () => (await gateway.getWorkItem(PROJECT, FEATURE)).tags;
  /** A person completes, or abandons, the Feature's pull request in Azure DevOps. */
  const finish = (status: 'completed' | 'abandoned') => {
    const found = pullRequests.feature()!;
    found.status = status;
    found.sourceCommit = remoteHead;
    found.closed = { by: { id: 'id-ana', name: 'Ana', uniqueName: 'ana@example.com' }, at: '2026-12-05T10:00:00Z' };
  };

  /** A Feature whose run waits with its Plan approved, building `order`; then implement, which merges them and opens the pull request. */
  const implemented = async (order = [72]) => {
    const started = await runs.start({ project: PROJECT, featureId: FEATURE, featureTitle: 'Export', repo: REPO, phase: 'plan', state: 'waiting', startedBy: 'owner@example.com', children: [] });
    gateway.add({ project: PROJECT, id: 90, title: 'Plan: Export', type: 'Plan', tags: [], parent: FEATURE, description: '## Build order\n\n1. #72', state: 'Approved' });
    await runs.approvePlan(started.id, { planId: 90, planType: 'Plan', approvedRev: 1, sha256: planSha256('## Build order\n\n1. #72'), approvedBy: 'owner@example.com', approvedAt: new Date(0).toISOString(), order, stuck: null });
    await tag('factory:implement');
  };

  beforeEach(async () => {
    handle = await openTestDatabase();
    now = 10_000;
    autoFix = true;
    remoteHead = 'head-1';
    deleted = [];
    ran = [];
    told = [];
    parts = [];
    reviews = [];
    autoAllowed = true;
    rounds = 4;
    notices = [];
    failNext = null;
    addressUnchanged = false;
    jobs = new JobRepository(handle.db, () => now);
    runs = new FeatureRunRepository(handle.db, () => now);
    stories = new FeatureRunStoryRepository(handle.db, () => now);
    records = new PullRequestRecords(handle.db, () => now);
    pullRequests = new PullRequests();
    gateway = new FakeWorkItemGateway();
    gateway.add({ project: PROJECT, id: FEATURE, title: 'Export', type: 'Feature', tags: ['mvp'], description: 'The whole Feature.', state: 'Active', assignedTo: OWNER });
    gateway.add({ project: PROJECT, id: 72, title: 'Story 72', tags: [], parent: FEATURE, description: `Build 72.\nRepo: ${REPO}`, acceptanceCriteria: 'It builds.' });
    gateway.add({ project: PROJECT, id: 80, title: 'Bug 80', type: 'Bug', tags: [], parent: FEATURE, description: '', bug: { reproSteps: `Crash.\nRepo: ${REPO}` } });
    const remote = {
      remoteHeads: async (_project: string, _repo: string, branch: string) => ({ defaultBranch: 'main', head: branch === BRANCH ? remoteHead : null }),
      deleteBranch: async (_project: string, _repo: string, branch: string, at: string) => {
        if (at !== remoteHead) {
          return false;
        }
        deleted.push(branch);
        remoteHead = null;
        return true;
      },
    };
    implementer = new FeatureImplementer({
      workItems: gateway,
      jobs,
      runs,
      stories,
      // The guard of the running factory: the stories' pull requests into the Feature branch may be completed, and no other.
      pullRequests: { getState: (location) => pullRequests.getState(location), publish: (location) => pullRequests.publish(location), complete: guardCompletions(pullRequests, async () => 'main').complete },
      rounds: () => 4,
      // A stuck story stops the run at once, as before FR-07.
      stuckSettings: () => ({ stuckRetries: 0, stuckAction: 'stop' }),
      logger,
      now: () => now,
      mergeWait: { maxWaitMs: 50, pollMs: 10, sleep: async (ms) => void (now += ms) },
      review: { fromImplement: (found, rows) => reviewer.fromImplement(found, rows) },
    });
    reviewer = new FeatureReviewer({
      workItems: gateway,
      jobs,
      runs,
      stories,
      pullRequests,
      ownership: records,
      remote,
      reviewerMode: () => 'optional',
      implement: implementer,
      autoSettings: () => ({ allowFactoryAuto: autoAllowed, fixAndAddressRounds: rounds }),
      notify: (notice) => void notices.push(notice),
      notifyOpened: async (found, pullRequest) => void told.push([found.featureId, pullRequest.id]),
      logger,
      now: () => now,
    });
    router = new FeatureRunJobRouter([{ phase: 'implement', stages: ['plan', 'implement', 'review', 'address', 'fix'], jobs: implementer }, ...featurePullRequestRoutes(reviewer)], runs, logger);
    intake = new Intake(
      jobs,
      gateway,
      {
        isAllowedUser: () => true,
        resolveRepo: (_project, repo) => (repo.toLowerCase() === 'contoso web' ? REPO : null),
        enabledRepos: () => [REPO],
        allowsFactoryAuto: () => true,
        featureRuns: {
          runs,
          workItems: gateway,
          handlers: featurePhaseHandlers({ refine: async () => undefined, plan: async () => undefined, implement: implementer.handler, pullRequest: reviewer.handler }),
          busy: (found) => jobs.hasActiveFeatureRunJob(found.id),
        },
      },
      logger,
      () => now,
    );
    watcher = new PullRequestWatcher(
      records,
      jobs,
      gateway,
      pullRequests,
      { intervalMs: 60_000, isWatched: () => true, autoAddress: () => true, autoFixConflicts: () => autoFix, isAllowedUser: () => true, featurePullRequests: reviewer },
      logger,
      () => now,
    );
  });

  afterEach(() => handle.close());

  it('opens it once the last story is merged, reviews the Feature, and closes the Feature and its stories when a person completes it', async () => {
    await implemented();

    // The last story merged: the pull request from the Feature branch into main is open, linked to the Feature, titled after it, the owner asked to review it.
    const opened = pullRequests.feature()!;
    expect(opened).toMatchObject({ targetBranch: 'main', title: 'Export', workItemId: FEATURE, isDraft: false, reviewer: { signIn: 'owner@example.com', required: false } });
    expect(opened.description).toContain('**Bugs not decided yet** (1)');
    expect(opened.description).toContain('- #80 Bug 80 (New)');
    expect(opened.description).toContain('- Story #72 Story 72 (pull request 172)');
    expect(opened.description.indexOf('#80')).toBeLessThan(opened.description.indexOf('#72'));
    expect(pullRequests.labels).toEqual([[opened.id, 'sigil-factory']]);
    // It is the factory's, so that its review, address and fix act on it; the run records it, and the Feature is Resolved.
    expect(await records.isRecorded({ project: PROJECT, repo: REPO, pullRequestId: opened.id })).toBe(true);
    expect(await run()).toMatchObject({ phase: 'review', state: 'waiting', pullRequestId: opened.id, pullRequestUrl: `https://example/pr/${opened.id}`, resolvedState: 'Resolved' });
    expect(await stateOf(FEATURE)).toBe('Resolved');
    expect(commentsOn(FEATURE)).toContainEqual(expect.stringContaining(`Sigil Factory opened [pull request ${opened.id}](https://example/pr/${opened.id}) from the Feature branch \`${BRANCH}\` into \`main\`.`));
    expect(commentsOn(FEATURE).find((text) => text.includes('opened [pull request'))).toContain('- #80 Bug 80');
    // The Feature's owner is told it is open.
    expect(told).toEqual([[FEATURE, opened.id]]);
    // The review of the whole Feature ran as a job of the Feature, automatic, given the pull request, the Plan, the story and its lower finding.
    expect(ran.filter(([id]) => id === FEATURE)).toEqual([[FEATURE, 'review']]);
    const review = (await jobs.list()).find((job) => job.workItemId === FEATURE)!;
    expect(review).toMatchObject({ stage: 'review', automatic: true, triggerTag: 'factory:review', featureRunId: (await run()).id });
    expect(parts[0]).toMatchObject({
      role: 'pull-request',
      featureId: FEATURE,
      stories: [{ id: 72, title: 'Story 72', acceptanceCriteria: 'It builds.' }],
      pullRequest: { branch: BRANCH, pullRequestId: opened.id, featurePlan: { id: 90, type: 'Plan' }, findings: [{ id: 72, title: 'Story 72', findings: [{ severity: 'low', comment: 'Tidy #72.' }] }] },
    });
    expect(commentsOn(FEATURE).at(-1)).toContain('The review of the whole Feature.');
    expect(await tagsOfFeature()).toEqual(['mvp', 'factory:awaiting-review']);
    // The factory completed the story's pull request into the Feature branch, and never the Feature's.
    expect(pullRequests.all.get(172)!.status).toBe('completed');
    expect(opened.status).toBe('active');

    // While it is open and no bug is Active, a poll changes nothing.
    await watcher.pollOnce();
    expect(await run()).toMatchObject({ phase: 'review', state: 'waiting' });

    // A person completes it: the Feature and its merged story are Closed, the bug left New, the run finished, the branch deleted.
    finish('completed');
    expect((await watcher.pollOnce()).tagged).toBe(1);
    expect(await Promise.all([FEATURE, 72, 80].map(stateOf))).toEqual(['Closed', 'Closed', 'New']);
    expect(await run()).toMatchObject({ state: 'finished' });
    expect(await tagsOfFeature()).toEqual(['mvp', 'factory:done']);
    expect(deleted).toEqual([BRANCH]);
    expect(commentsOn(FEATURE).at(-1)).toBe(
      [
        `Pull request ${opened.id} was completed by Ana: this Feature is merged into the default branch, and Sigil Factory's run of it is finished.`,
        '',
        'Set to their Completed State: #70, #72.',
        `The Feature branch \`${BRANCH}\` is deleted.`,
      ].join('\n'),
    );
    // Settled: a later poll does not come back to it.
    expect((await watcher.pollOnce()).seen).toBe(0);
  });

  it('goes back to implement for a bug set to Active while the pull request is open, then reviews the same pull request again', async () => {
    await implemented();
    const opened = pullRequests.feature()!;
    ran = [];

    await gateway.setWorkItemState(PROJECT, 80, 'Active');
    await watcher.pollOnce();
    await work();

    // The bug was built through a story's steps and merged into the Feature branch.
    expect(ran).toEqual([
      [80, 'plan'],
      [80, 'plan'],
      [80, 'implement'],
      [80, 'review'],
      [FEATURE, 'review'],
    ]);
    expect(pullRequests.all.get(180)).toMatchObject({ status: 'completed', targetBranch: BRANCH });
    expect(await stateOf(80)).toBe('Resolved');
    const said = commentsOn(FEATURE);
    expect(said).toContainEqual(expect.stringContaining(`Bug #80 Bug 80 was set to Active while pull request ${opened.id} is open`));
    expect(said).toContainEqual(expect.stringContaining('This Feature is **Active** again until then.'));
    // The same pull request, its description written again with the bug, the Feature Resolved again, and a second review.
    expect([...pullRequests.all.values()].filter((each) => each.sourceBranch === BRANCH)).toHaveLength(1);
    expect(opened.description).toContain('- Bug #80 Bug 80 (pull request 180)');
    expect(opened.description).not.toContain('Bugs not decided');
    expect(said).toContainEqual(expect.stringContaining(`Sigil Factory updated [pull request ${opened.id}]`));
    // The owner was told when it opened, and not again for the same pull request.
    expect(told).toEqual([[FEATURE, opened.id]]);
    expect(await stateOf(FEATURE)).toBe('Resolved');
    expect(await run()).toMatchObject({ phase: 'review', state: 'waiting' });

    finish('completed');
    await watcher.pollOnce();
    expect(await Promise.all([FEATURE, 72, 80].map(stateOf))).toEqual(['Closed', 'Closed', 'Closed']);
  });

  it('stops the run with a comment when the pull request is abandoned, and leaves the branch', async () => {
    await implemented();
    finish('abandoned');
    await watcher.pollOnce();

    expect(await run()).toMatchObject({ state: 'stopped' });
    expect(await tagsOfFeature()).toEqual(['mvp', 'factory:abandoned']);
    expect(commentsOn(FEATURE).at(-1)).toContain(`Pull request ${pullRequests.feature()!.id} was abandoned by Ana: Sigil Factory stopped this Feature's run.`);
    expect(await stateOf(72)).toBe('Resolved');
    expect(deleted).toEqual([]);
  });

  it('leaves a Feature branch that moved since the merge, and says so', async () => {
    await implemented();
    finish('completed');
    remoteHead = 'head-2';
    await watcher.pollOnce();

    expect(deleted).toEqual([]);
    expect(commentsOn(FEATURE).at(-1)).toContain('was left');
  });

  it('runs address and fix on the Feature on its pull request, and release notes from it', async () => {
    await implemented();
    parts = [];
    for (const [name, stage] of [
      ['factory:address', 'address'],
      ['factory:fix', 'fix'],
      ['factory:release-notes', 'release-notes'],
    ] as const) {
      await tag(name);
      expect(await run()).toMatchObject({ phase: stage, state: 'waiting' });
      expect(commentsOn(FEATURE).at(-1)).toBe(`The ${stage} of the whole Feature.`);
    }
    const id = pullRequests.feature()!.id;
    expect(parts).toEqual([0, 1, 2].map(() => ({ role: 'pull-request', featureId: FEATURE, stories: [], pullRequest: { branch: BRANCH, pullRequestId: id } })));
    expect((await jobs.list()).filter((job) => job.workItemId === FEATURE).map((job) => [job.stage, job.automatic, job.triggerTag])).toEqual([
      ['release-notes', false, 'factory:release-notes'],
      ['fix', false, 'factory:fix'],
      ['address', false, 'factory:address'],
      ['review', true, 'factory:review'],
    ]);
  });

  it('refuses address and review on a Feature with no pull request or no Feature branch, and reviews the same pull request again when factory:review is added', async () => {
    await runs.start({ project: PROJECT, featureId: FEATURE, featureTitle: 'Export', repo: REPO, phase: 'plan', state: 'waiting', startedBy: 'owner@example.com', children: [] });
    await tag('factory:address');
    expect(await run()).toMatchObject({ phase: 'address', state: 'stopped' });
    expect(commentsOn(FEATURE).at(-1)).toContain('`factory:address` on a Feature works on its pull request');
    // Review names the run's Feature branch, which implement has not made on the remote yet.
    remoteHead = null;
    await tag('factory:review');
    expect(commentsOn(FEATURE).at(-1)).toContain('The Feature branch `feature/70-export` is not in the repo "Contoso Web"');
    expect(await run()).toMatchObject({ phase: 'review', state: 'stopped' });
    expect(pullRequests.feature()).toBeUndefined();

    remoteHead = 'head-1';
    await implemented();
    const opened = pullRequests.feature()!;
    await tag('factory:review');
    expect([...pullRequests.all.values()].filter((each) => each.sourceBranch === BRANCH)).toHaveLength(1);
    expect(commentsOn(FEATURE)).toContainEqual(expect.stringContaining(`updated [pull request ${opened.id}]`));
    expect(ran.filter(([id]) => id === FEATURE)).toEqual([
      [FEATURE, 'review'],
      [FEATURE, 'review'],
    ]);
    // Implement's review was automatic; the one the tag asked for posts every finding (bug 702).
    expect((await jobs.list()).filter((job) => job.workItemId === FEATURE && job.stage === 'review').map((job) => job.automatic)).toEqual([false, true]);
    expect(await run()).toMatchObject({ phase: 'review', state: 'waiting' });
  });

  it('names the stories still parked in the description when factory:review is added by hand while some are', async () => {
    gateway.add({ project: PROJECT, id: 73, title: 'Story 73', tags: [], parent: FEATURE, description: `Build 73.\nRepo: ${REPO}`, acceptanceCriteria: 'It builds.' });
    gateway.add({ project: PROJECT, id: 74, title: 'Story 74', tags: [], parent: FEATURE, description: `Build 74.\nRepo: ${REPO}`, acceptanceCriteria: 'It builds.', state: 'Closed' });
    await implemented();
    const found = await run();
    // 73 got stuck and is parked; 74 was parked too, and a person has Closed it since, so it no longer holds the Feature.
    await runs.park(found.id, [
      { storyId: 73, title: 'Story 73', stuck: { kind: 'findings-remain', rounds: 4, high: 1, criteriaMet: true }, parkedAt: now },
      { storyId: 74, title: 'Story 74', dependsOn: 73, parkedAt: now },
    ]);
    await tag('factory:review');
    const description = pullRequests.feature()!.description;
    expect(description).toContain('**Stories parked** (1)');
    expect(description).toContain('- Story #73 Story 73');
    expect(description).not.toContain('#74');
    expect(description.indexOf('**Stories parked**')).toBeLessThan(description.indexOf('**Bugs not decided yet**'));
  });

  it('fixes a conflict with the default branch in the run when automatic conflict fixing is on, and only tags it otherwise', async () => {
    await implemented();
    const opened = pullRequests.feature()!;
    opened.mergeStatus = 'conflicts';
    autoFix = false;
    await watcher.pollOnce();
    expect(await tagsOfFeature()).toContain('factory:conflict');
    expect(await run()).toMatchObject({ phase: 'review', state: 'waiting' });

    opened.sourceCommit = 'head-2';
    autoFix = true;
    await watcher.pollOnce();
    expect(await run()).toMatchObject({ phase: 'fix', state: 'running' });
    expect((await jobs.list())[0]).toMatchObject({ stage: 'fix', workItemId: FEATURE, automatic: true, triggeredBy: 'factory', featureRunId: (await run()).id });
    await work();
    expect(await run()).toMatchObject({ phase: 'fix', state: 'waiting' });
  });
  describe('completing the pull request after people changed States (review A9)', () => {
    it("closes only what is still in its type's Resolved State, and names what it left", async () => {
      await implemented();
      await gateway.setWorkItemState(PROJECT, 72, 'Removed');
      finish('completed');
      await watcher.pollOnce();
      expect(await Promise.all([FEATURE, 72].map(stateOf))).toEqual(['Closed', 'Removed']);
      expect(await run()).toMatchObject({ state: 'finished' });
      const said = commentsOn(FEATURE).at(-1)!;
      expect(said).toContain('Set to their Completed State: #70.');
      expect(said).toContain('#72 keeps its State, Removed, which was set after Sigil Factory set it to Resolved.');
    });

    it('leaves a Feature a person set back to Active, and a story set back to Active', async () => {
      await implemented();
      await gateway.setWorkItemState(PROJECT, FEATURE, 'Active');
      await gateway.setWorkItemState(PROJECT, 72, 'Active');
      finish('completed');
      await watcher.pollOnce();
      expect(await Promise.all([FEATURE, 72].map(stateOf))).toEqual(['Active', 'Active']);
      const said = commentsOn(FEATURE).at(-1)!;
      expect(said).not.toContain('Set to their Completed State');
      expect(said).toContain('#70 keeps its State, Active, which was set after Sigil Factory set it to Resolved.');
      expect(said).toContain('#72 keeps its State, Active, which was set after Sigil Factory set it to Resolved.');
    });
  });

  it('does not go back to implement for an Active bug that names another repo, nor list it on the pull request (review B2)', async () => {
    gateway.add({ project: PROJECT, id: 81, title: 'Bug 81', type: 'Bug', tags: [], parent: FEATURE, description: '', bug: { reproSteps: 'Crash.\nRepo: Sigil Docs' } });
    await implemented();
    expect(pullRequests.feature()!.description).not.toContain('#81');
    await gateway.setWorkItemState(PROJECT, 81, 'Active');
    ran = [];
    await watcher.pollOnce();
    await work();
    expect(ran).toEqual([]);
    expect(await run()).toMatchObject({ phase: 'review', state: 'waiting' });
  });

  describe('a conflict while the run is back in implement for a late bug (review A5)', () => {
    it('leaves a run in implement alone: the conflict is fixed only from the pull request phases', async () => {
      await implemented();
      const opened = pullRequests.feature()!;
      // The bug's implement fails: the run stops in implement, with the bug's row not merged.
      const original = runner.run;
      runner.run = async (job, ...rest) => (job.workItemId === 80 && (await implementer.partOf(job))?.build?.step === 'implement' ? { status: 'failed', error: 'The agent gave up.' } : original(job, ...rest));
      await gateway.setWorkItemState(PROJECT, 80, 'Active');
      await watcher.pollOnce();
      await work();
      runner.run = original;
      expect(await run()).toMatchObject({ phase: 'implement', state: 'stopped' });

      opened.mergeStatus = 'conflicts';
      await watcher.pollOnce();
      expect(await run()).toMatchObject({ phase: 'implement', state: 'stopped' });
      expect((await jobs.list()).filter((job) => job.stage === 'fix')).toEqual([]);
      await expect(reviewer.queueConflictFix(await run())).rejects.toThrow('the fix of the conflict waits for it');
    });

    it('sends the run back to implement for an Active bug it started and did not merge', async () => {
      await implemented();
      await gateway.setWorkItemState(PROJECT, 80, 'Active');
      // The run has a row for the bug that is not merged (it went back to the pull request without it).
      await stories.begin({ runId: (await run()).id, project: PROJECT, storyId: 80, position: 1 });
      ran = [];
      await watcher.pollOnce();
      await work();
      expect(ran.map(([id]) => id)).toEqual([80, 80, 80, 80, FEATURE]);
      expect(await run()).toMatchObject({ phase: 'review', state: 'waiting' });
      expect((await stories.find((await run()).id, 80))).toMatchObject({ step: 'merged' });
    });
  });

  describe('with factory:auto on the Feature (story 680)', () => {
    /** The Feature's own jobs on its pull request, oldest first: stage, automatic, who started it. */
    const featureJobs = async () =>
      (await jobs.list())
        .filter((job) => job.workItemId === FEATURE)
        .reverse()
        .map((job) => [job.stage, job.automatic, job.triggeredBy]);
    const withAuto = async () => {
      await tagFeature((tags) => [...tags, 'factory:auto']);
    };

    it('starts fix for a failed pipeline run, reviews again, and leaves completing the pull request to a person', async () => {
      await withAuto();
      reviews = [{ pipeline: 'failed', high: 0 }, { pipeline: 'passed', high: 0 }];

      await implemented();

      expect(await featureJobs()).toEqual([
        ['review', true, 'owner@example.com'],
        ['fix', true, 'factory'],
        ['review', true, 'factory'],
      ]);
      const opened = pullRequests.feature()!;
      expect(commentsOn(FEATURE)).toContainEqual(
        `Sigil Factory started **fix** on pull request ${opened.id} by itself, because the pipeline run of the Feature's pull request failed and this Feature carries \`factory:auto\`: round 1 of 4. The Feature is reviewed again once it is done. Completing the pull request is left to a person.`,
      );
      expect(await run()).toMatchObject({ phase: 'review', state: 'waiting', autoRounds: 1 });
      expect(await tagsOfFeature()).toEqual(['mvp', 'factory:auto', 'factory:awaiting-review']);
      // The factory never completes the Feature's pull request, with factory:auto or without it: the guard refuses it.
      expect(opened).toMatchObject({ status: 'active' });
      expect(opened.completion).toBeUndefined();
      await expect(guardCompletions(pullRequests, async () => 'main').complete({ project: PROJECT, repo: REPO, pullRequestId: opened.id }, { sourceCommit: 'head-1', transitionWorkItems: false, deleteSourceBranch: true })).rejects.toThrow();
      expect(opened.completion).toBeUndefined();
      expect(notices).toEqual([]);
    });

    it('starts address for the findings the review posted, high-severity by default, up to the rounds, then stops the run and tells the owner', async () => {
      await withAuto();
      rounds = 2;
      reviews = [{ pipeline: 'passed', high: 2 }, { pipeline: 'passed', high: 1 }, { pipeline: 'passed', high: 1 }];

      await implemented();

      expect(await featureJobs()).toEqual([
        ['review', true, 'owner@example.com'],
        ['address', true, 'factory'],
        ['review', true, 'factory'],
        ['address', true, 'factory'],
        ['review', true, 'factory'],
      ]);
      const opened = pullRequests.feature()!;
      expect(commentsOn(FEATURE)).toContainEqual(expect.stringContaining('started **address** on pull request'));
      expect(commentsOn(FEATURE)).toContainEqual(expect.stringContaining('round 2 of 2.'));
      expect(await run()).toMatchObject({ phase: 'review', state: 'stopped', autoRounds: 2 });
      expect(await tagsOfFeature()).toEqual(['mvp', 'factory:auto', 'factory:failed']);
      expect(commentsOn(FEATURE).at(-1)).toContain(
        `Sigil Factory stopped the run of this Feature: on pull request ${opened.id}, the review of the whole Feature still leaves high-severity findings open. 2 fix and address rounds did not settle it.`,
      );
      expect(notices).toEqual([
        {
          kind: 'rounds',
          project: PROJECT,
          repo: REPO,
          feature: { id: FEATURE, title: 'Export' },
          owner: 'owner@example.com',
          reason: 'the review of the whole Feature still leaves high-severity findings open',
          pullRequest: { id: opened.id, url: `https://example/pr/${opened.id}` },
        },
      ]);
      expect(opened.status).toBe('active');

      // A person asks for address again: it is theirs, so factory:auto has its rounds again, and starts one for what the review after it finds.
      reviews = [{ pipeline: 'passed', high: 1 }, { pipeline: 'passed', high: 0 }];
      await tag('factory:address');
      expect((await featureJobs()).slice(5)).toEqual([
        ['address', false, 'owner@example.com'],
        ['review', true, 'factory'],
        ['address', true, 'factory'],
        ['review', true, 'factory'],
      ]);
      expect(await run()).toMatchObject({ phase: 'review', state: 'waiting', autoRounds: 1 });
      expect(notices).toHaveLength(1);
    });

    it('stops at once, and tells the owner, when the address changed no file: the same commit is not reviewed again (bug 691)', async () => {
      await withAuto();
      rounds = 4;
      addressUnchanged = true;
      reviews = [{ pipeline: 'passed', high: 2 }, { pipeline: 'passed', high: 2 }];

      await implemented();

      expect(await featureJobs()).toEqual([
        ['review', true, 'owner@example.com'],
        ['address', true, 'factory'],
      ]);
      const opened = pullRequests.feature()!;
      expect(await run()).toMatchObject({ phase: 'address', state: 'stopped', autoRounds: 1 });
      expect(await tagsOfFeature()).toEqual(['mvp', 'factory:auto', 'factory:failed']);
      expect(commentsOn(FEATURE).at(-1)).toContain(`on pull request ${opened.id}, the address job changed no file and left the review's findings for a person.`);
      expect(commentsOn(FEATURE).at(-1)).toContain(`in its replies on pull request [${opened.id}](https://example/pr/${opened.id}):\n\n> **Thread 9.** Only a person can add the fonts.`);
      expect(notices).toEqual([expect.objectContaining({ kind: 'rounds', reason: "the address job changed no file and left the review's findings for a person", left: true })]);
    });

    it('gives the rounds back when a person retries the run after a round of it failed', async () => {
      await withAuto();
      rounds = 2;
      reviews = [{ pipeline: 'failed', high: 0 }];
      failNext = 'fix';
      await implemented();

      expect(await run()).toMatchObject({ phase: 'fix', state: 'stopped', autoRounds: 1 });
      const failed = (await jobs.list()).find((job) => job.workItemId === FEATURE && job.stage === 'fix')!;
      expect(failed.status).toBe('failed');

      // Retry on the failed fix resumes the run in fix, as putting factory:fix back would: a person's word, so the rounds start again.
      reviews = [{ pipeline: 'passed', high: 0 }];
      const resumed = await intake.retryFeatureRun(failed, 'owner@example.com (dashboard)');
      expect(resumed).toMatchObject({ stage: 'fix', automatic: false });
      expect(await run()).toMatchObject({ phase: 'fix', state: 'running', autoRounds: 0 });
      await work();
      expect(await run()).toMatchObject({ phase: 'review', state: 'waiting', autoRounds: 0 });
      expect((await featureJobs()).map(([stage]) => stage)).toEqual(['review', 'fix', 'fix', 'review']);
    });

    it('starts nothing by itself without factory:auto, or where the repo does not allow factory:auto', async () => {
      reviews = [{ pipeline: 'failed', high: 3 }];
      await implemented();
      expect(await featureJobs()).toEqual([['review', true, 'owner@example.com']]);
      expect(await run()).toMatchObject({ phase: 'review', state: 'waiting', autoRounds: 0 });
      expect(await tagsOfFeature()).toEqual(['mvp', 'factory:awaiting-review']);

      // factory:auto is added, and the repo does not allow it: a review asked for again starts nothing either.
      await withAuto();
      autoAllowed = false;
      reviews = [{ pipeline: 'failed', high: 3 }];
      await tag('factory:review');
      expect((await featureJobs()).map(([stage]) => stage)).toEqual(['review', 'review']);
      expect(await run()).toMatchObject({ phase: 'review', state: 'waiting' });
      expect(notices).toEqual([]);
    });

    it('gives the rounds back for the review after a bug set to Active is built into the pull request', async () => {
      await withAuto();
      rounds = 1;
      reviews = [{ pipeline: 'passed', high: 1 }, { pipeline: 'passed', high: 0 }];
      await implemented();
      expect(await run()).toMatchObject({ phase: 'review', state: 'waiting', autoRounds: 1 });

      // The bug sends the run back to implement; the review after it finds a problem, and factory:auto has a round for it again.
      reviews = [{ pipeline: 'failed', high: 0 }, { pipeline: 'passed', high: 0 }];
      await gateway.setWorkItemState(PROJECT, 80, 'Active');
      await watcher.pollOnce();
      await work();

      expect((await featureJobs()).map(([stage]) => stage)).toEqual(['review', 'address', 'review', 'review', 'fix', 'review']);
      expect(await run()).toMatchObject({ phase: 'review', state: 'waiting', autoRounds: 1 });
      expect(notices).toEqual([]);
    });
  });
});
