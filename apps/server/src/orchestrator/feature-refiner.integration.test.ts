// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DbHandle } from '../db/client.js';
import { FeatureProposalRepository } from '../db/feature-proposals.js';
import { FeatureRunRepository } from '../db/feature-runs.js';
import { JobRepository, type NewJob } from '../db/jobs.js';
import type { JobRow } from '../db/schema.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { ActionError, JobActions } from './actions.js';
import { fakePerson, FakeWorkItemGateway } from './fakes.js';
import { featurePhaseHandlers } from './feature-phases.js';
import { FeaturePlanner, type FeaturePlannerDependencies } from './feature-planner.js';
import { FeatureRefiner } from './feature-refiner.js';
import { FeatureRunJobRouter } from './feature-run-jobs.js';
import { Intake } from './intake.js';
import type { FinishedAfter, StageOutcome, StageRunner, StateAndOwner, StoryText, WorkItemSnapshot } from './ports.js';
import { StuckTagRepair } from './stuck-tag-repair.js';
import { Worker } from './worker.js';

const PROJECT = 'Contoso Labs';
const ORG = 'https://dev.azure.com/example';
const FEATURE = 70;
const FOOTER = '\n\n---\n_Sigil Factory, refine stage. Prompt abc, repo at 01234567._';
const BREAKDOWN = `## Refinement\n\n**Verdict.** No story covers the export.${FOOTER}`;

/** What a story's refine job answers: a comment with or without a proposal, or nothing. */
type StoryAnswer = { proposal: StoryText } | { questions: string } | 'nothing' | { fails: string };

/** A fake Azure DevOps that can refuse a story's text, as a process without the field would, or change the story under the write. */
class RefusingText extends FakeWorkItemGateway {
  readonly refuseTextOf = new Set<number>();
  /** The stories somebody else changes, each so many times, between the factory's read and its write. */
  readonly conflictsOn = new Map<number, number>();
  failNextComment = false;

  override async setStoryText(project: string, id: number, rev: number, text: StoryText): Promise<StateAndOwner> {
    if (this.refuseTextOf.has(id)) {
      throw new Error('TF51535: Cannot find field Microsoft.VSTS.Common.AcceptanceCriteria.');
    }
    const left = this.conflictsOn.get(id) ?? 0;
    if (left > 0) {
      this.conflictsOn.set(id, left - 1);
      await this.setAssignedTo(project, id, null);
    }
    return super.setStoryText(project, id, rev, text);
  }

  override async addComment(project: string, id: number, markdown: string): Promise<void> {
    if (this.failNextComment) {
      this.failNextComment = false;
      throw new Error('The comment was refused.');
    }
    return super.addComment(project, id, markdown);
  }
}

describe('refine on a Feature', () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let runs: FeatureRunRepository;
  let proposals: FeatureProposalRepository;
  let gateway: RefusingText;
  let refiner: FeatureRefiner;
  let planner: FeaturePlanner;
  let router: FeatureRunJobRouter;
  let intake: Intake;
  let now: number;
  let answers: Map<number, StoryAnswer>;
  let breakdown: StageOutcome;
  let ran: number[];
  let started: number[];
  let finished: number[];
  let notices: { job: JobRow | undefined; after: FinishedAfter }[];

  /** A stage runner that answers as the refine stage does for a job of a Feature run: the Feature's breakdown, or the story's answer. */
  const runner: StageRunner = {
    run: async (job, item) => {
      ran.push(job.workItemId);
      if (job.workItemId === FEATURE) {
        return breakdown;
      }
      const answer = answers.get(job.workItemId) ?? 'nothing';
      if (answer === 'nothing') {
        return { status: 'succeeded', summary: `## Refinement\n\nNo changes proposed.${FOOTER}`, refinement: { comment: false, proposal: null } };
      }
      if ('fails' in answer) {
        return { status: 'failed', error: answer.fails };
      }
      if ('questions' in answer) {
        return { status: 'succeeded', summary: `## Refinement\n\n${answer.questions}${FOOTER}`, refinement: { comment: true, proposal: null } };
      }
      return { status: 'succeeded', summary: `## Refinement\n\nA proposal for #${job.workItemId}.${FOOTER}`, refinement: { comment: true, proposal: { ...answer.proposal, rev: item.rev } } };
    },
  };

  const worker = (stages: StageRunner = runner, concurrency = 3) =>
    new Worker(jobs, gateway, stages, createLogger('silent'), {
      concurrency,
      pollIntervalMs: 60_000,
      featureRuns: router,
      jobUrl: (job) => `https://factory.example/#/jobs/${job.id}`,
      onStarted: (job) => void started.push(job.workItemId),
      onFinished: (job) => void finished.push(job!.workItemId),
    });
  /** Runs every queued job to its end. */
  const work = async (stages: StageRunner = runner) => {
    const running = worker(stages);
    while ((await running.pump()) > 0) {
      await running.drain();
    }
  };

  const addFeature = (tags: string[] = ['mvp', 'factory:refine']) => gateway.add({ project: PROJECT, id: FEATURE, title: 'Feature runs', type: 'Feature', tags, description: 'The whole Feature.' });
  const addStory = (id: number, over: { type?: string; state?: string; tags?: string[]; acceptanceCriteria?: string } = {}) =>
    gateway.add({ project: PROJECT, id, title: `Story ${id}`, tags: over.tags ?? [], type: over.type ?? 'User Story', parent: FEATURE, description: `Build ${id}.\nRepo: Contoso Web`, ...(over.state ? { state: over.state } : {}), ...(over.acceptanceCriteria ? { acceptanceCriteria: over.acceptanceCriteria } : {}) });
  /** A person, `owner@example.com`, adds a tag to the Feature. */
  const tagFeature = async (tag: string): Promise<WorkItemSnapshot> => {
    gateway.actingAs = fakePerson('owner@example.com');
    const current = await gateway.getWorkItem(PROJECT, FEATURE);
    const tagged = await gateway.setTags(PROJECT, FEATURE, current.rev, [...current.tags, tag]);
    gateway.actingAs = null;
    return tagged;
  };
  const commentsOn = (id: number) => gateway.comments.filter((comment) => comment.id === id).map((comment) => comment.markdown);
  const textOf = async (id: number) => {
    const context = await gateway.getContext(PROJECT, id);
    return { description: context.description, acceptanceCriteria: context.acceptanceCriteria };
  };
  const run = async () => (await runs.find(PROJECT, FEATURE))!;
  const plannerWith = (proposals: FeaturePlannerDependencies['proposals']) =>
    new FeaturePlanner({ workItems: gateway, jobs, runs, proposals, planSettings: () => ({ planWorkItemType: 'Plan', planFallbackToTask: true, planApproval: true }), logger: createLogger('silent'), now: () => now });
  const proposalsOf = async () => (await proposals.forRun((await run()).id)).map((proposal) => [proposal.storyId, proposal.status, proposal.reason]);
  const proposal = (id: number): StoryText => ({ description: `## Goal\n\nBuild ${id} well.\n\nRepo: Contoso Web`, acceptanceCriteria: `- [ ] ${id} is built.` });

  beforeEach(async () => {
    handle = await openTestDatabase();
    now = 5_000;
    jobs = new JobRepository(handle.db, () => now);
    runs = new FeatureRunRepository(handle.db, () => now);
    proposals = new FeatureProposalRepository(handle.db, () => now);
    gateway = new RefusingText();
    answers = new Map();
    breakdown = { status: 'succeeded', summary: BREAKDOWN };
    ran = [];
    started = [];
    finished = [];
    notices = [];
    refiner = new FeatureRefiner({ workItems: gateway, jobs, runs, proposals, organizationUrl: ORG, notify: (job, after) => void notices.push({ job, after }), logger: createLogger('silent'), now: () => now });
    // Plan on a Feature writes the proposals first: the apply step is reached through its handler.
    planner = plannerWith(refiner);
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
        allowsFactoryAuto: () => true,
        featureRuns: { runs, workItems: gateway, handlers: featurePhaseHandlers({ refine: refiner.handler, plan: planner.handler }), busy: (found) => jobs.hasActiveFeatureRunJob(found.id) },
      },
      createLogger('silent'),
      () => now,
    );
  });

  afterEach(() => handle.close());

  describe('with several stories', () => {
    beforeEach(() => {
      addStory(71, { tags: ['mvp'], acceptanceCriteria: '- 71 works.' });
      addStory(72);
      addStory(73, { tags: ['factory:awaiting-review'] });
      addStory(74, { state: 'Closed' });
      addStory(75, { state: 'Resolved' });
      addStory(76, { type: 'Bug' });
      addStory(77);
      addStory(78);
      addStory(79);
      answers.set(71, { proposal: proposal(71) });
      answers.set(72, { questions: '**Open questions.** Which format?' });
      answers.set(73, 'nothing');
      answers.set(77, { fails: 'The agent stopped.' });
      answers.set(78, { proposal: { description: null, acceptanceCriteria: '- [ ] 78 is built.' } });
      answers.set(79, { proposal: proposal(79) });
    });

    it('queues one refine job for the Feature and one for each story that is not Closed, Removed or Resolved, in the run, and leaves the stories as they are', async () => {
      const decision = await intake.consider(addFeature());

      expect(decision).toMatchObject({ action: 'feature-run', started: true });
      const queued = await jobs.list();
      const found = await run();
      expect(queued.map((job) => job.workItemId).sort()).toEqual([70, 71, 72, 73, 77, 78, 79]);
      expect(queued.every((job) => job.stage === 'refine' && job.status === 'queued' && job.repo === 'Contoso Web' && job.triggeredBy === 'owner@example.com' && job.triggerTag === 'factory:refine' && job.featureRunId === found.id)).toBe(true);
      expect(queued.find((job) => job.workItemId === 70)).toMatchObject({ workItemTitle: 'Feature runs', workItemType: 'Feature' });
      expect(queued.find((job) => job.workItemId === 71)).toMatchObject({ workItemTitle: 'Story 71', workItemType: 'User Story' });
      expect(found).toMatchObject({ phase: 'refine', state: 'running' });
      expect(found.phaseJobs.map((each) => each.workItemId)).toEqual([70, 71, 72, 73, 77, 78, 79]);
      expect(found.phaseJobs.map((each) => each.jobId).sort()).toEqual(queued.map((job) => job.id).sort());
      expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:refining']);
      expect([71, 73].map((id) => gateway.tagsOf(PROJECT, id))).toEqual([['mvp'], ['factory:awaiting-review']]);
      expect(gateway.comments).toEqual([]);
    });

    it("posts each story's proposal on the story and nothing on a story that needs nothing, gives the Feature one comment with the count and the link, and leaves the Feature for a person", async () => {
      await intake.consider(addFeature());

      await work();

      expect(ran.sort()).toEqual([70, 71, 72, 73, 77, 78, 79]);
      const jobOf = async (id: number) => (await jobs.list()).find((job) => job.workItemId === id)!;
      // A story's comment is its result with the link to its job; a story that needs nothing, or whose job failed, has none.
      expect(commentsOn(71)).toEqual([`## Refinement\n\nA proposal for #71.${FOOTER}\n\n[Open this job in Sigil Factory](https://factory.example/#/jobs/${(await jobOf(71)).id})`]);
      expect(commentsOn(72)).toEqual([expect.stringContaining('**Open questions.** Which format?')]);
      expect([73, 74, 75, 76, 77].map((id) => commentsOn(id))).toEqual([[], [], [], [], []]);
      expect([78, 79].map((id) => commentsOn(id).length)).toEqual([1, 1]);
      // The stories' tags are theirs: the run touches the Feature's alone.
      expect([71, 73, 77].map((id) => gateway.tagsOf(PROJECT, id))).toEqual([['mvp'], ['factory:awaiting-review'], []]);
      // The proposals are kept beside the comments, each with the revision its job read the story at.
      expect(await proposals.pending((await run()).id)).toMatchObject([
        { storyId: 71, jobId: (await jobOf(71)).id, ...proposal(71), rev: 2, status: 'pending' },
        { storyId: 78, description: null, acceptanceCriteria: '- [ ] 78 is built.', rev: 2, status: 'pending' },
        { storyId: 79, ...proposal(79), rev: 2, status: 'pending' },
      ]);

      // The Feature gets one comment: what its own job found, the count with the link, and no story's changes.
      const [comment, ...more] = commentsOn(FEATURE);
      expect(more).toEqual([]);
      const query = `${ORG}/Contoso%20Labs/_workitems?_a=query&wiql=${encodeURIComponent('SELECT [System.Id], [System.WorkItemType], [System.Title], [System.State] FROM WorkItems WHERE [System.Id] IN (71, 78, 79) ORDER BY [System.Id]').replace(/[()]/g, (char) => (char === '(' ? '%28' : '%29'))}`;
      expect(comment).toBe(
        [
          '## Refinement',
          '',
          '**Verdict.** No story covers the export.',
          '',
          `**3 of 6 stories have proposed changes.** [List them](${query}). Each proposal is a comment on its story.`,
          '',
          'Adding `factory:plan` to this Feature first writes each proposal to its story. A story that someone edits or comments on before then is left as it is.',
          '',
          '1 story has a comment with no proposed text: #72.',
          '',
          '1 story could not be refined, because its job failed or was cancelled: #77. Re-add the `factory:refine` tag to this Feature to refine again.',
          '',
          '---',
          '_Sigil Factory, refine stage. Prompt abc, repo at 01234567._',
          '',
          `[Open this job in Sigil Factory](https://factory.example/#/jobs/${(await jobOf(FEATURE)).id})`,
        ].join('\n'),
      );
      expect(comment).not.toContain('Build 71 well');
      expect((await jobOf(FEATURE)).resultComment).toBe(comment);

      // The Feature waits for a person, and its owner is told as of any result: once, for the Feature's own job.
      expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(await run()).toMatchObject({ phase: 'refine', state: 'waiting' });
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ job: { workItemId: FEATURE, status: 'succeeded', resultComment: comment }, after: { awaitingPerson: true, plan: null } });
      // A hundred stories start one message, and the worker's own notice of a finished job is the run's to give.
      expect(started).toEqual([FEATURE]);
      expect(finished).toEqual([]);
      expect((await jobs.list()).map((job) => job.status).sort()).toEqual(['failed', 'succeeded', 'succeeded', 'succeeded', 'succeeded', 'succeeded', 'succeeded']);
    });

    it('writes each pending proposal to its story when plan is asked for on the Feature, leaves alone a story a person edited or commented on since, and lists those on the Feature', async () => {
      await intake.consider(addFeature());
      await work();
      // Since the proposals: one story's criteria were edited by a person, another was commented on, and a third only had its tags moved.
      gateway.editStory(PROJECT, 78, { acceptanceCriteria: '- 78, as Ana wants it.' }, fakePerson('ana@example.com'));
      gateway.addPersonComment(79, 'Ana', 'Keep the old description, please.');
      await gateway.setTags(PROJECT, 71, (await gateway.getWorkItem(PROJECT, 71)).rev, ['mvp', 'sprint-4']);
      const before = commentsOn(FEATURE).length;

      const decision = await intake.consider(await tagFeature('factory:plan'));

      // Plan writes the proposals first, then queues the Feature's plan.
      expect(decision).toMatchObject({ action: 'feature-run', started: true });
      expect((await jobs.list()).filter((job) => job.status === 'queued').map((job) => [job.workItemId, job.stage])).toEqual([[FEATURE, 'plan']]);
      expect(await textOf(71)).toEqual(proposal(71));
      expect(await textOf(78)).toEqual({ description: 'Build 78.\nRepo: Contoso Web', acceptanceCriteria: '- 78, as Ana wants it.' });
      expect(await textOf(79)).toEqual({ description: 'Build 79.\nRepo: Contoso Web', acceptanceCriteria: '' });
      expect(await textOf(72)).toEqual({ description: 'Build 72.\nRepo: Contoso Web', acceptanceCriteria: '' });
      expect(commentsOn(FEATURE).slice(before)).toEqual([
        [
          'Sigil Factory wrote the proposed Description and Acceptance Criteria to 1 story: #71.',
          '',
          '2 stories with a proposal were left as they are:',
          '',
          '- #78: it was edited after its proposal.',
          '- #79: it was commented on after its proposal.',
          '',
          'Their proposals are still in the comments on them.',
        ].join('\n'),
      ]);
      expect(await proposalsOf()).toEqual([
        [71, 'applied', null],
        [78, 'skipped', 'edited'],
        [79, 'skipped', 'commented'],
      ]);
      const applied = (await proposals.forRun((await run()).id))[0]!;
      expect(applied.appliedRev).toBe((await gateway.getWorkItem(PROJECT, 71)).rev);
      // The story's history has the write, as a change to both texts; its tags are as its owner left them.
      expect((await gateway.changes(PROJECT, 71)).at(-1)).toMatchObject({ edited: true, criteria: true });
      expect(gateway.tagsOf(PROJECT, 71)).toEqual(['mvp', 'sprint-4']);

      // Asked again once the plan has ended, nothing waits: no story is written twice, and nothing more is said about proposals.
      await work();
      const again = commentsOn(FEATURE).length;
      expect(await intake.consider(await tagFeature('factory:plan'))).toMatchObject({ action: 'feature-run', started: true });
      expect(commentsOn(FEATURE).slice(again)).toEqual([]);
      expect(await textOf(78)).toMatchObject({ acceptanceCriteria: '- 78, as Ana wants it.' });
    });

    it('holds a phase tag on the Feature while a story of the run is still being refined, and takes it once the refine has ended', async () => {
      await intake.consider(addFeature());
      // The Feature's own job runs first and ends; the stories' jobs are still queued.
      const one = worker(runner, 1);
      await one.pump();
      await one.drain();
      expect((await jobs.list()).filter((job) => job.status === 'queued').length).toBeGreaterThan(0);
      expect(commentsOn(FEATURE)).toEqual([]);
      expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:refining']);

      // Beside the running tag, a phase tag is no trigger, as on a story.
      expect(await intake.consider(await tagFeature('factory:plan'))).toEqual({ action: 'ignored', reason: 'no-trigger' });
      // With the running tag taken off by hand, the run's own record still holds the phase tag back.
      const current = await gateway.getWorkItem(PROJECT, FEATURE);
      const tagged = await gateway.setTags(PROJECT, FEATURE, current.rev, ['mvp', 'factory:plan']);
      expect(await intake.consider(tagged)).toEqual({ action: 'ignored', reason: 'active-job' });
      expect(await run()).toMatchObject({ phase: 'refine', state: 'running' });
      expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:plan']);

      await work();
      expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:plan', 'factory:awaiting-review']);
      expect(await intake.consider(await gateway.getWorkItem(PROJECT, FEATURE))).toMatchObject({ action: 'feature-run', started: true });
      expect(await textOf(71)).toEqual(proposal(71));
    });

    it("replaces a story's proposal when the Feature is refined again, takes back one the story no longer needs, and counts this refine's alone", async () => {
      await intake.consider(addFeature());
      await work();
      answers.set(71, { proposal: { description: null, acceptanceCriteria: '- [ ] 71, revised.' } });
      answers.set(78, 'nothing');
      answers.set(79, { fails: 'The agent stopped.' });
      answers.set(77, 'nothing');
      now += 60_000;

      await intake.consider(await tagFeature('factory:refine'));
      await work();

      expect(await proposalsOf()).toEqual([
        [71, 'pending', null],
        [78, 'withdrawn', null],
        // Its job failed this time: what the first refine proposed still waits, and its comment is still on the story.
        [79, 'pending', null],
      ]);
      expect((await proposals.pending((await run()).id))[0]).toMatchObject({ storyId: 71, description: null, acceptanceCriteria: '- [ ] 71, revised.' });
      const last = commentsOn(FEATURE).at(-1)!;
      expect(last).toContain('**1 of 6 stories has proposed changes.**');
      expect(last).toContain('WHERE%20%5BSystem.Id%5D%20IN%20%2871%29');
      expect(last).toContain('1 story could not be refined, because its job failed or was cancelled: #79.');
      expect(commentsOn(78)).toHaveLength(1);
      expect(notices).toHaveLength(2);
    });
  });

  it("stops the run and marks the Feature as failed when the job that checks the breakdown fails, with the stories' count under the notice", async () => {
    addStory(71);
    answers.set(71, { proposal: proposal(71) });
    breakdown = { status: 'failed', error: 'The agent stopped.' };
    await intake.consider(addFeature());

    await work();

    const [comment, ...more] = commentsOn(FEATURE);
    expect(more).toEqual([]);
    expect(comment).toMatch(/^Sigil Factory could not finish the \*\*refine\*\* stage\.\n\nThe agent stopped\.\n\nRe-add the `factory:refine` tag to retry\.\n\n\[Open this job in Sigil Factory\]\(.+\)\n\n\*\*1 of 1 story has proposed changes\.\*\*/);
    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:failed']);
    expect(await run()).toMatchObject({ state: 'stopped' });
    expect(notices).toMatchObject([{ job: { workItemId: FEATURE, status: 'failed' }, after: { awaitingPerson: false, plan: null } }]);
    // The story's proposal stands, and is written when plan is asked for.
    expect(commentsOn(71)).toHaveLength(1);
    await intake.consider(await tagFeature('factory:plan'));
    expect(await textOf(71)).toEqual(proposal(71));
  });

  it('refines a Feature with no story still to be built by its own job alone', async () => {
    addStory(74, { state: 'Resolved' });
    gateway.add({ project: PROJECT, id: 76, title: 'A bug', tags: [], type: 'Bug', parent: FEATURE, description: '', bug: { reproSteps: 'Open it.\nRepo: Contoso Web' } });
    await intake.consider(addFeature());

    await work();

    expect(ran).toEqual([FEATURE]);
    expect(commentsOn(FEATURE)).toEqual([expect.stringContaining('**Stories.** This Feature has no open story to refine.')]);
    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:awaiting-review']);
  });

  it('ends the refine once, whichever job is the last to end, and only when every job has', async () => {
    addStory(71);
    addStory(72);
    answers.set(71, { proposal: proposal(71) });
    const release = new Map<number, () => void>();
    const held: StageRunner = {
      run: async (job, item, signal, settings) => {
        await new Promise<void>((resolve) => release.set(job.workItemId, resolve));
        return runner.run(job, item, signal, settings);
      },
    };
    // The worker deals with a job's end on its own time: count the ends the run has been told of.
    let ended = 0;
    const jobEnded = router.jobEnded.bind(router);
    router.jobEnded = async (job, end) => {
      await jobEnded(job, end);
      ended += 1;
    };
    await intake.consider(addFeature());
    const running = worker(held);
    await running.pump();

    release.get(72)!();
    release.get(FEATURE)!();
    await vi.waitFor(() => expect(ended).toBe(2));
    expect(commentsOn(FEATURE)).toEqual([]);
    expect(await run()).toMatchObject({ state: 'running' });
    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:refining']);

    release.get(71)!();
    await running.drain();
    expect(commentsOn(FEATURE)).toEqual([expect.stringContaining('**1 of 2 stories has proposed changes.**')]);
    expect(await run()).toMatchObject({ state: 'waiting' });
    expect(notices).toHaveLength(1);
    // Told again that its phase may have ended, the run does nothing more.
    expect(await refiner.settle((await run()).id)).toBe(false);
    expect(commentsOn(FEATURE)).toHaveLength(1);
  });

  it("keeps no proposal whose comment could not be posted on the story, and still ends the refine", async () => {
    addStory(71);
    answers.set(71, { proposal: proposal(71) });
    await intake.consider(addFeature());
    // The story's job is the first to post: its comment is refused.
    const first: StageRunner = {
      run: async (job, item, signal, settings) => {
        if (job.workItemId === 71) {
          gateway.failNextComment = true;
        }
        return runner.run(job, item, signal, settings);
      },
    };
    const running = worker(first, 1);
    // The Feature's own job, then the story's.
    while ((await running.pump()) > 0) {
      await running.drain();
    }

    expect(commentsOn(71)).toEqual([]);
    expect(await proposalsOf()).toEqual([]);
    expect(commentsOn(FEATURE)).toEqual([expect.stringContaining('**None of the 1 story has proposed changes.**')]);
  });

  describe('the proposals, when plan starts', () => {
    const refined = async (ids: number[]) => {
      for (const id of ids) {
        addStory(id);
        answers.set(id, { proposal: proposal(id) });
      }
      await intake.consider(addFeature());
      await work();
      return run();
    };
    const children = async () => (await runs.find(PROJECT, FEATURE))!.children;

    it('leaves a story that was closed or resolved since, or is no longer under the Feature, as it is', async () => {
      const found = await refined([71, 72, 73]);
      const open = await children();

      const result = await refiner.applyProposals(found, [{ ...open[0]!, open: false, state: 'Closed' }, { ...open[1]!, resolved: true, state: 'Resolved' }]);

      expect(result).toEqual({ applied: [], skipped: [71, 72, 73].map((id) => ({ id, reason: 'not-open' })), failed: [] });
      expect(await textOf(71)).toEqual({ description: 'Build 71.\nRepo: Contoso Web', acceptanceCriteria: '' });
      expect(commentsOn(FEATURE).at(-1)).toBe(
        ['Sigil Factory wrote none of the proposed changes to the stories of this Feature.', '', '3 stories with a proposal were left as they are:', '', '- #71, #72, #73: they are no longer open stories under this Feature.', '', 'Their proposals are still in the comments on them.'].join('\n'),
      );
    });

    it('writes to the revision it read: a story changed under the write is read and decided again, and one that keeps changing is left as it is', async () => {
      const found = await refined([71, 72]);
      // Somebody moves 71 once while it is written to, and 72 every time.
      gateway.conflictsOn.set(71, 1);
      gateway.conflictsOn.set(72, 5);

      const result = await refiner.applyProposals(found, await children());

      expect(result).toEqual({ applied: [71], skipped: [{ id: 72, reason: 'edited' }], failed: [] });
      expect(await textOf(71)).toEqual(proposal(71));
      expect(await textOf(72)).toEqual({ description: 'Build 72.\nRepo: Contoso Web', acceptanceCriteria: '' });
      expect(gateway.conflictsOn.get(72)).toBe(2);
    });

    it('keeps a proposal waiting when Azure DevOps refuses its text, says what it answered, and writes it the next time', async () => {
      const found = await refined([71, 72]);
      gateway.refuseTextOf.add(72);

      const result = await refiner.applyProposals(found, await children());

      expect(result).toEqual({ applied: [71], skipped: [], failed: [{ id: 72, error: 'TF51535: Cannot find field Microsoft.VSTS.Common.AcceptanceCriteria.' }] });
      expect(commentsOn(FEATURE).at(-1)).toContain('Azure DevOps refused the proposed text of 1 story, and its proposal still waits:\n\n- #72: TF51535');
      expect(await proposalsOf()).toEqual([
        [71, 'applied', null],
        [72, 'pending', null],
      ]);

      gateway.refuseTextOf.clear();
      expect(await refiner.applyProposals(found, await children())).toEqual({ applied: [72], skipped: [], failed: [] });
    });

    it('says nothing on the Feature when no proposal waits, and does not fail when its comment is refused', async () => {
      addStory(71);
      await intake.consider(addFeature());
      await work();
      const before = commentsOn(FEATURE).length;

      expect(await refiner.applyProposals(await run(), await children())).toEqual({ applied: [], skipped: [], failed: [] });
      expect(commentsOn(FEATURE)).toHaveLength(before);

      answers.set(71, { proposal: proposal(71) });
      await intake.consider(await tagFeature('factory:refine'));
      await work();
      gateway.failNextComment = true;
      expect(await refiner.applyProposals(await run(), await children())).toMatchObject({ applied: [71] });
    });
  });

  describe("what a job of the run is given", () => {
    it("gives the Feature's own job every child, the stories still to be built with their text as it is now, and a story's job the others' titles", async () => {
      addStory(71, { acceptanceCriteria: '- 71 works.' });
      addStory(72);
      addStory(74, { state: 'Closed' });
      addStory(76, { type: 'Bug' });
      await intake.consider(addFeature());
      gateway.editStory(PROJECT, 72, { description: 'Build 72, as edited.\nRepo: Contoso Web' });
      const queued = await jobs.list();
      const jobOf = (id: number) => queued.find((job) => job.workItemId === id)!;

      expect(await refiner.partOf(jobOf(FEATURE))).toEqual({
        role: 'feature',
        featureId: FEATURE,
        stories: [
          { id: 71, type: 'User Story', state: 'New', title: 'Story 71', description: 'Build 71.\nRepo: Contoso Web', acceptanceCriteria: '- 71 works.' },
          { id: 72, type: 'User Story', state: 'New', title: 'Story 72', description: 'Build 72, as edited.\nRepo: Contoso Web', acceptanceCriteria: '' },
          { id: 74, type: 'User Story', state: 'Closed', title: 'Story 74' },
          { id: 76, type: 'Bug', state: 'New', title: 'Story 76' },
        ],
      });
      expect(await refiner.partOf(jobOf(72))).toEqual({
        role: 'story',
        featureId: FEATURE,
        stories: [
          { id: 71, type: 'User Story', state: 'New', title: 'Story 71' },
          { id: 74, type: 'User Story', state: 'Closed', title: 'Story 74' },
          { id: 76, type: 'Bug', state: 'New', title: 'Story 76' },
        ],
      });
      // A story deleted since the run read it has no text to give.
      gateway.remove(PROJECT, 71);
      expect((await refiner.partOf(jobOf(FEATURE)))!.stories[0]).toEqual({ id: 71, type: 'User Story', state: 'New', title: 'Story 71', description: '', acceptanceCriteria: '' });
      expect(await refiner.partOf({ featureRunId: null, workItemId: 72 })).toBeNull();
      expect(await refiner.partOf({ featureRunId: 'no-such-run', workItemId: 72 })).toBeNull();
    });
  });

  describe('when the refine cannot be started', () => {
    it('cancels the jobs it had queued, stops the run and marks the Feature as failed', async () => {
      addStory(71);
      addStory(72);
      let created = 0;
      const failing = Object.create(jobs) as JobRepository;
      failing.create = async (input: NewJob) => {
        created += 1;
        if (created === 3) {
          throw new Error('The database is locked.');
        }
        return jobs.create(input);
      };
      refiner = new FeatureRefiner({ workItems: gateway, jobs: failing, runs, proposals, organizationUrl: ORG, logger: createLogger('silent') });
      const failingIntake = new Intake(
        jobs,
        gateway,
        { isAllowedUser: () => true, resolveRepo: () => 'Contoso Web', enabledRepos: () => ['Contoso Web'], allowsFactoryAuto: () => true, featureRuns: { runs, workItems: gateway, handlers: { refine: refiner.handler } } },
        createLogger('silent'),
      );

      await expect(failingIntake.consider(addFeature())).rejects.toThrow('The database is locked.');

      expect((await jobs.list()).map((job) => [job.status, job.error])).toEqual([
        ['cancelled', "The Feature's refine could not be started."],
        ['cancelled', "The Feature's refine could not be started."],
      ]);
      expect(await run()).toMatchObject({ state: 'stopped', phaseJobs: [] });
      expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:failed']);
      expect(commentsOn(FEATURE)).toEqual([expect.stringContaining('The database is locked.')]);
    });
  });

  describe('the stuck-tag repair', () => {
    const repair = () => new StuckTagRepair(gateway, gateway, jobs, async () => undefined, { resolveRepo: (_project, repo) => repo, featureRunOnRecord: async (project, id) => (await runs.find(project, id)) !== undefined, stuckAfterMs: 1_000, featureRuns: refiner }, createLogger('silent'), () => now);

    it("leaves the Feature's running tag while a story of its run is still queued, though the Feature's own job has long ended", async () => {
      gateway.now = () => now;
      addStory(71);
      await intake.consider(addFeature());
      const one = worker(runner, 1);
      await one.pump();
      await one.drain();
      now += 3_600_000;

      expect(await repair().run([PROJECT])).toMatchObject({ found: 1, repaired: 0, errors: 0 });
      expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:refining']);
      expect(commentsOn(FEATURE)).toEqual([]);
    });

    it('ends a refine whose jobs have all ended and that nothing ended, as after a crash, in place of clearing the tag', async () => {
      gateway.now = () => now;
      addStory(71);
      await intake.consider(addFeature());
      // The jobs ended and the service died before the run was told.
      for (const job of await jobs.list()) {
        await jobs.finish(job.id, { status: 'succeeded' });
      }
      now += 3_600_000;

      expect(await repair().run([PROJECT])).toMatchObject({ found: 1, repaired: 0, errors: 0 });

      expect(await run()).toMatchObject({ state: 'waiting' });
      expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:awaiting-review']);
      expect(commentsOn(FEATURE)).toEqual([expect.stringContaining('the job that checks how this Feature is broken down into stories left no result')]);
    });

    it('stops a run whose refine queued no job, and clears its tag as any stuck one', async () => {
      gateway.now = () => now;
      const feature = addFeature(['mvp', 'factory:refining']);
      await runs.start({ project: PROJECT, featureId: FEATURE, featureTitle: feature.title, repo: 'Contoso Web', phase: 'refine', state: 'running', startedBy: 'owner@example.com', children: [] });
      now += 3_600_000;

      expect(await repair().run([PROJECT])).toMatchObject({ found: 1, repaired: 1 });

      expect(await run()).toMatchObject({ state: 'stopped' });
      expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:failed']);
    });

    it('clears a running tag on a Feature whose run is not running, and on one with no run', async () => {
      gateway.now = () => now;
      addStory(71);
      await intake.consider(addFeature());
      await work();
      const current = await gateway.getWorkItem(PROJECT, FEATURE);
      await gateway.setTags(PROJECT, FEATURE, current.rev, ['mvp', 'factory:refining']);
      gateway.add({ project: PROJECT, id: 90, title: 'Another Feature', type: 'Feature', tags: ['factory:planning'] });
      now += 3_600_000;

      expect(await repair().run([PROJECT])).toMatchObject({ found: 2, repaired: 2 });
      expect(await refiner.standsBehind(PROJECT, 90)).toBe(false);
    });
  });

  describe('a person acting on a job of the run', () => {
    const actions = (running: Pick<Worker, 'cancel'> = { cancel: () => false }) => new JobActions(jobs, gateway, running, createLogger('silent'), () => now, undefined, refiner);

    it("cancels a queued story's job without a word on the story or a change to its tags, and the Feature's comment names the story", async () => {
      addStory(71, { tags: ['mvp'] });
      addStory(72);
      await intake.consider(addFeature());
      const story = (await jobs.list()).find((job) => job.workItemId === 71)!;

      expect(await actions().cancel(story.id, 'ana')).toBe('cancelled');

      expect((await jobs.get(story.id))!.status).toBe('cancelled');
      expect(commentsOn(71)).toEqual([]);
      expect(gateway.tagsOf(PROJECT, 71)).toEqual(['mvp']);
      await work();
      expect(commentsOn(FEATURE)).toEqual([expect.stringContaining('1 story could not be refined, because its job failed or was cancelled: #71.')]);
    });

    it("cancels the Feature's own queued job, which stops the run once the stories' jobs have ended", async () => {
      addStory(71);
      await intake.consider(addFeature());
      const own = (await jobs.list()).find((job) => job.workItemId === FEATURE)!;

      await actions().cancel(own.id, 'ana');
      expect(commentsOn(FEATURE)).toEqual([]);
      await work();

      expect(commentsOn(FEATURE)).toEqual([expect.stringMatching(/^Sigil Factory cancelled the \*\*refine\*\* stage before it started, at the request of ana\.\n\n\*\*None of the 1 story has proposed changes\.\*\*$/)]);
      expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:failed']);
      expect(await run()).toMatchObject({ state: 'stopped' });
    });

    it('does not retry a job of the run by itself', async () => {
      addStory(71);
      answers.set(71, { fails: 'The agent stopped.' });
      await intake.consider(addFeature());
      await work();
      const story = (await jobs.list()).find((job) => job.workItemId === 71)!;

      const refused = await actions().retry(story.id, 'ana').catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(ActionError);
      expect((refused as ActionError).message).toBe('A job of a Feature run is not retried by itself. Re-add the `factory:refine` tag to the Feature to run the phase again.');
      expect(await jobs.list()).toHaveLength(2);
    });

    it("tells the run of a running job's cancellation as the worker reports it", async () => {
      addStory(71);
      await intake.consider(addFeature());
      const waiting: StageRunner = {
        run: (job, item, signal, settings) =>
          job.workItemId === 71 ? new Promise<StageOutcome>((resolve) => signal.addEventListener('abort', () => resolve({ status: 'failed', error: 'aborted' }))) : runner.run(job, item, signal, settings),
      };
      const running = worker(waiting);
      await running.pump();
      const story = (await jobs.list()).find((job) => job.workItemId === 71)!;

      expect(await actions(running).cancel(story.id, 'ana')).toBe('cancelling');
      await running.drain();

      expect(commentsOn(71)).toEqual([]);
      expect(commentsOn(FEATURE)).toEqual([expect.stringContaining('1 story could not be refined')]);
      expect(await run()).toMatchObject({ state: 'waiting' });
    });
  });

  it("says on the Feature, and not on a story, that a job of the run waits for Claude's usage limit", async () => {
    addStory(71);
    await intake.consider(addFeature());
    const limited: StageRunner = { run: async () => ({ status: 'failed', error: 'Rate limited.', reason: 'rate_limit' }) };

    const running = worker(limited);
    await running.pump();
    await running.drain();

    expect(commentsOn(71)).toEqual([]);
    expect(commentsOn(FEATURE)).toEqual([expect.stringContaining("Claude's usage limit was reached during the **refine** stage.")]);
    expect((await jobs.list()).map((job) => job.status)).toEqual(['queued', 'queued']);
    expect(await run()).toMatchObject({ state: 'running' });
  });

  it('plans all the same when the proposals cannot be dealt with, and only plan writes them', async () => {
    addStory(71);
    answers.set(71, { proposal: proposal(71) });
    await intake.consider(addFeature());
    await work();
    const withProposals = (applyProposals: () => Promise<unknown>) =>
      new Intake(
        jobs,
        gateway,
        { isAllowedUser: () => true, resolveRepo: () => 'Contoso Web', enabledRepos: () => ['Contoso Web'], allowsFactoryAuto: () => true, featureRuns: { runs, workItems: gateway, handlers: featurePhaseHandlers({ refine: refiner.handler, plan: plannerWith({ applyProposals }).handler }) } },
        createLogger('silent'),
      );
    const asked: number[] = [];

    // Another phase that is not built leaves them waiting.
    await withProposals(async () => void asked.push(1)).consider(await tagFeature('factory:implement'));
    expect(asked).toEqual([]);
    expect(commentsOn(FEATURE).at(-1)).toContain('this phase is not available yet');

    expect(
      await withProposals(async () => {
        throw new Error('The database is locked.');
      }).consider(await tagFeature('factory:plan')),
    ).toMatchObject({ action: 'feature-run', started: true });
    expect((await jobs.list()).filter((job) => job.status === 'queued').map((job) => job.stage)).toEqual(['plan']);
    expect(await textOf(71)).toMatchObject({ acceptanceCriteria: '' });
    expect(await proposalsOf()).toEqual([[71, 'pending', null]]);
  });

  it('says nothing and goes on when a job says it belongs to a run that is not on record', async () => {
    addStory(71);
    const orphan = await jobs.create({ project: PROJECT, workItemId: 71, repo: 'Contoso Web', stage: 'refine', triggeredBy: 'owner@example.com', triggerTag: 'factory:refine', triggeredAt: now, featureRunId: 'no-such-run' });

    await refiner.jobEnded(orphan, { status: 'succeeded', comment: 'A comment.', proposal: null });

    expect(gateway.comments).toEqual([]);
  });

  it('retries the Feature\'s tags when the Feature is edited while its refine ends', async () => {
    addStory(71);
    await intake.consider(addFeature());
    gateway.conflictOnNextSetTags = true;

    await work();

    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:awaiting-review']);
  });
});
