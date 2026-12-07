// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../db/client.js';
import { FeatureRunRepository } from '../db/feature-runs.js';
import { JobRepository } from '../db/jobs.js';
import { featureRuns } from '../db/schema.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { fakePerson, FakeWorkItemGateway } from './fakes.js';
import type { FeaturePhaseHandlers, FeaturePhaseStart } from './feature-phases.js';
import { Intake, type IntakeOptions } from './intake.js';
import type { StateAndOwner, WorkItemPerson } from './ports.js';

const PROJECT = 'Contoso Labs';
const FEATURE = 70;
const olga: WorkItemPerson = { id: 'id-olga', name: 'Olga Owner', signIn: 'olga@example.com' };
const ben: WorkItemPerson = { id: 'id-ben', name: 'Ben', signIn: 'ben@example.com' };

/** A fake Azure DevOps that refuses to assign some work items, as a rule of the process would. */
class RefusingOwners extends FakeWorkItemGateway {
  readonly refuseOwnerOf = new Set<number>();

  override async setAssignedTo(project: string, id: number, person: WorkItemPerson | null): Promise<StateAndOwner> {
    if (this.refuseOwnerOf.has(id)) {
      throw new Error('TF401320: Rule Error for field Assigned To.');
    }
    return super.setAssignedTo(project, id, person);
  }
}

describe('a phase tag on a Feature', () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let runs: FeatureRunRepository;
  let gateway: RefusingOwners;
  let now: number;
  let asked: { project: string; repo: string | null }[];
  let autoAllowed: boolean;

  const intakeWith = (handlers: FeaturePhaseHandlers = {}, over: Partial<IntakeOptions> = {}) =>
    new Intake(
      jobs,
      gateway,
      {
        isAllowedUser: (user, scope) => {
          asked.push(scope);
          return user === 'owner@example.com';
        },
        resolveRepo: (_project, repo) => (repo.toLowerCase() === 'contoso web' ? 'Contoso Web' : repo.toLowerCase() === 'contoso app' ? 'Contoso App' : null),
        enabledRepos: () => ['Contoso Web', 'Contoso App'],
        allowsFactoryAuto: () => autoAllowed,
        featureRuns: { runs, workItems: gateway, handlers },
        ...over,
      },
      createLogger('silent'),
      () => now,
    );

  /** A Feature that names no repo itself, tagged by `owner@example.com` unless said otherwise. */
  const addFeature = (tags: string[], over: { addedBy?: string; state?: string } = {}) => gateway.add({ project: PROJECT, id: FEATURE, title: 'Feature runs', type: 'Feature', tags, description: 'The whole Feature.', ...over });
  const addChild = (id: number, over: { type?: string; state?: string; description?: string; reproSteps?: string } = {}) =>
    gateway.add({ project: PROJECT, id, title: `Child ${id}`, tags: [], type: over.type ?? 'User Story', parent: FEATURE, ...(over.state ? { state: over.state } : {}), description: over.description ?? 'Repo: Contoso Web', ...(over.reproSteps ? { bug: { reproSteps: over.reproSteps } } : {}) });
  /** A person, `owner@example.com`, sets the Feature's tags, as when they add a tag to it. */
  const tagFeature = async (tags: string[]) => {
    gateway.actingAs = fakePerson('owner@example.com');
    const tagged = await gateway.setTags(PROJECT, FEATURE, (await gateway.getWorkItem(PROJECT, FEATURE)).rev, tags);
    gateway.actingAs = null;
    return tagged;
  };
  const ownerOf = async (id: number) => (await gateway.getWorkItem(PROJECT, id)).assignedTo?.signIn ?? null;
  const commentsOn = (id: number) => gateway.comments.filter((comment) => comment.id === id).map((comment) => comment.markdown);
  const allRuns = () => handle.db.select().from(featureRuns);

  beforeEach(async () => {
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
    now = 5_000;
    runs = new FeatureRunRepository(handle.db, () => now);
    gateway = new RefusingOwners();
    asked = [];
    autoAllowed = true;
  });

  afterEach(() => handle.close());

  it('records the run in the repo its stories name, moves the Feature to Active, gives it and its children to whoever started it, and answers that the phase is not available yet', async () => {
    const feature = addFeature(['mvp', 'factory:refine']);
    addChild(71);
    addChild(72, { type: 'Bug', description: '', reproSteps: 'Open it.\nRepo: contoso web' });
    addChild(73, { type: 'Task' });
    addChild(74, { state: 'Closed', description: 'Repo: Contoso App' });
    addChild(75, { description: 'No repo here.' });
    gateway.assign(PROJECT, 71, ben);
    gateway.assign(PROJECT, 73, ben);
    gateway.assign(PROJECT, 74, ben);

    const decision = await intakeWith().consider(feature);

    expect(decision).toMatchObject({ action: 'feature-run', started: false });
    const [run] = await allRuns();
    expect(run).toMatchObject({
      project: PROJECT,
      featureId: FEATURE,
      featureTitle: 'Feature runs',
      repo: 'Contoso Web',
      phase: 'refine',
      state: 'waiting',
      startedBy: 'owner@example.com',
      phaseStartedBy: 'owner@example.com',
      createdAt: 5_000,
      children: [
        { id: 71, type: 'User Story', kind: 'story', title: 'Child 71', state: 'New', open: true, repo: 'Contoso Web', assignedTo: 'ben@example.com' },
        { id: 72, type: 'Bug', kind: 'bug', title: 'Child 72', state: 'New', open: true, repo: 'contoso web', assignedTo: null },
        { id: 74, type: 'User Story', kind: 'story', title: 'Child 74', state: 'Closed', open: false, repo: 'Contoso App', assignedTo: 'ben@example.com' },
        { id: 75, type: 'User Story', kind: 'story', title: 'Child 75', state: 'New', open: true, repo: null, assignedTo: null },
      ],
    });
    expect(decision).toMatchObject({ run: { id: run!.id } });
    // Who may start jobs is asked for the run's repo.
    expect(asked).toEqual([{ project: PROJECT, repo: 'Contoso Web' }]);
    // The Feature's first phase starts: New to Active. Its children's States are left alone.
    expect(gateway.stateOf(PROJECT, FEATURE)).toBe('Active');
    expect(gateway.stateOf(PROJECT, 71)).toBe('New');
    // The Feature had no owner: it and its open stories and bugs go to the person who added the tag, whoever they were assigned to.
    expect(await ownerOf(FEATURE)).toBe('owner@example.com');
    expect(await Promise.all([71, 72, 75].map(ownerOf))).toEqual(['owner@example.com', 'owner@example.com', 'owner@example.com']);
    // A Task is not the run's, and a story that is Closed is left as it is.
    expect(await Promise.all([73, 74].map(ownerOf))).toEqual(['ben@example.com', 'ben@example.com']);
    // Only the tag that was answered goes; no job is queued.
    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp']);
    expect(await jobs.list()).toEqual([]);
    expect(commentsOn(FEATURE)).toEqual([
      'Sigil Factory did not start **refine**: on a Feature, this phase is not available yet.\n\nThe Feature\'s run is on record, for the repo "Contoso Web", and the `factory:refine` tag was taken off. The phase itself did nothing: no job was started. On a story or a bug the tag works as before.',
    ]);
    expect(gateway.comments).toHaveLength(1);
  });

  it("gives every open child the Feature's owner, including one assigned to someone else, and leaves the Feature its owner", async () => {
    const feature = addFeature(['factory:plan'], { state: 'Active' });
    gateway.assign(PROJECT, FEATURE, olga);
    addChild(71);
    addChild(72);
    addChild(73);
    gateway.assign(PROJECT, 71, ben);
    gateway.assign(PROJECT, 73, olga);
    const before = (await gateway.getWorkItem(PROJECT, 73)).rev;

    await intakeWith().consider(await gateway.getWorkItem(PROJECT, feature.id));

    expect(await Promise.all([FEATURE, 71, 72, 73].map(ownerOf))).toEqual(['olga@example.com', 'olga@example.com', 'olga@example.com', 'olga@example.com']);
    // One that was the owner's already is not written again.
    expect((await gateway.getWorkItem(PROJECT, 73)).rev).toBe(before);
    expect(gateway.stateOf(PROJECT, FEATURE)).toBe('Active');
    expect((await allRuns())[0]).toMatchObject({ phase: 'plan', startedBy: 'owner@example.com' });
  });

  it('continues the run with a later tag: the same record, the children read again, and the owner given to a child added since, not to one a person reassigned', async () => {
    addFeature(['factory:refine']);
    gateway.assign(PROJECT, FEATURE, olga);
    addChild(71);
    addChild(72);
    const intake = intakeWith();
    await intake.consider(await gateway.getWorkItem(PROJECT, FEATURE));
    const [first] = await allRuns();

    // During the run a person gives one story to someone else, and adds a story.
    gateway.assign(PROJECT, 71, ben);
    addChild(76);
    now = 9_000;
    const decision = await intake.consider(await tagFeature(['factory:plan']));

    expect(decision).toMatchObject({ action: 'feature-run', started: false, run: { id: first!.id } });
    const all = await allRuns();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: first!.id, phase: 'plan', state: 'waiting', createdAt: 5_000, phaseStartedAt: 9_000, childrenReadAt: 9_000 });
    expect(all[0]!.children.map((child) => [child.id, child.assignedTo])).toEqual([
      [71, 'ben@example.com'],
      [72, 'olga@example.com'],
      [76, null],
    ]);
    expect(await Promise.all([71, 72, 76].map(ownerOf))).toEqual(['ben@example.com', 'olga@example.com', 'olga@example.com']);
    expect(commentsOn(FEATURE)).toHaveLength(2);
  });

  it('refuses a tag from someone not allowed as for a story: the tag goes, the Feature is told, and nothing else is touched', async () => {
    const feature = addFeature(['mvp', 'factory:implement'], { addedBy: 'stranger@example.com' });
    addChild(71);

    const decision = await intakeWith().consider(feature);

    expect(decision).toEqual({ action: 'refused', reason: 'not-allowed' });
    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp']);
    expect(commentsOn(FEATURE)).toEqual(['Sigil Factory did not start **implement**: stranger@example.com is not on the list of people allowed to trigger the factory.']);
    expect(await allRuns()).toEqual([]);
    expect(gateway.stateOf(PROJECT, FEATURE)).toBe('New');
    expect(await Promise.all([FEATURE, 71].map(ownerOf))).toEqual([null, null]);
  });

  it('refuses a Feature whose stories name more than one repo, listing the stories by repo and those that name none', async () => {
    const feature = addFeature(['factory:refine']);
    addChild(71);
    addChild(72, { description: 'Repo: Contoso App' });
    addChild(73, { description: 'Nothing about a repo.' });
    addChild(74);

    const decision = await intakeWith().consider(feature);

    expect(decision).toEqual({ action: 'refused', reason: 'several-repos' });
    expect(commentsOn(FEATURE)).toEqual([
      [
        'Sigil Factory did not start **refine**: the stories and bugs under this Feature name more than one repo, and a Feature run works in one repo.',
        '',
        '- `Contoso Web`: #71 Child 71; #74 Child 74',
        '- `Contoso App`: #72 Child 72',
        '- No repo named: #73 Child 73',
        '',
        'Make them all name the same repo, or move the ones for another repo to a Feature of their own, then re-add the `factory:refine` tag.',
      ].join('\n'),
    ]);
    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual([]);
    expect(await allRuns()).toEqual([]);
    expect(gateway.stateOf(PROJECT, FEATURE)).toBe('New');
    expect(await ownerOf(71)).toBeNull();
    // Who may start jobs was asked for the project, there being no one repo.
    expect(asked).toEqual([{ project: PROJECT, repo: null }]);
  });

  it('refuses a Feature whose stories name no repo, or that has no stories, or whose one repo is not switched on', async () => {
    const feature = addFeature(['factory:refine']);
    const intake = intakeWith();

    expect(await intake.consider(feature)).toEqual({ action: 'refused', reason: 'no-repo-reference' });
    expect(commentsOn(FEATURE).at(-1)).toContain('this Feature has no child story or bug that is still open');

    addChild(71, { description: 'Words.' });
    expect(await intake.consider(await tagFeature(['factory:refine']))).toEqual({ action: 'refused', reason: 'no-repo-reference' });
    expect(commentsOn(FEATURE).at(-1)).toContain('- No repo named: #71 Child 71');
    expect(commentsOn(FEATURE).at(-1)).toContain('Repos switched on for this project: `Contoso Web`, `Contoso App`.');

    addChild(72, { description: 'Repo: Somewhere Else' });
    expect(await intake.consider(await tagFeature(['factory:refine']))).toEqual({ action: 'refused', reason: 'repo-not-enabled' });
    expect(commentsOn(FEATURE).at(-1)).toContain('name the repo "Somewhere Else", which is not switched on');
    expect(await allRuns()).toEqual([]);
  });

  it('refuses a Feature tagged factory:auto where the repo does not allow it, and takes one where it does', async () => {
    const feature = addFeature(['factory:refine', 'factory:auto']);
    addChild(71);
    autoAllowed = false;

    expect(await intakeWith().consider(feature)).toEqual({ action: 'refused', reason: 'auto-not-allowed' });
    expect(commentsOn(FEATURE)).toEqual([expect.stringContaining('this work item is tagged `factory:auto`, and the factory is set not to chain stages by itself for the repo "Contoso Web"')]);
    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['factory:auto']);
    expect(await allRuns()).toEqual([]);

    autoAllowed = true;
    expect(await intakeWith().consider(await tagFeature(['factory:refine', 'factory:auto']))).toMatchObject({ action: 'feature-run' });
    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['factory:auto']);
  });

  it('leaves a Feature that someone edited meanwhile for the next poll, with nothing recorded or assigned', async () => {
    const feature = addFeature(['factory:refine']);
    addChild(71);
    gateway.conflictOnNextSetTags = true;

    expect(await intakeWith().consider(feature)).toEqual({ action: 'ignored', reason: 'conflict' });

    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['factory:refine']);
    expect(await allRuns()).toEqual([]);
    expect(gateway.comments).toEqual([]);
    expect(await ownerOf(71)).toBeNull();
    expect(gateway.stateOf(PROJECT, FEATURE)).toBe('New');
  });

  it('leaves a refusal that met an edit for the next poll too', async () => {
    const feature = addFeature(['factory:refine'], { addedBy: 'stranger@example.com' });
    gateway.conflictOnNextSetTags = true;

    expect(await intakeWith().consider(feature)).toEqual({ action: 'ignored', reason: 'conflict' });
    expect(gateway.comments).toEqual([]);
  });

  it('does nothing while a job of the Feature is queued or running, or while it carries a running tag', async () => {
    const feature = addFeature(['factory:refine']);
    addChild(71);
    await jobs.create({ project: PROJECT, workItemId: FEATURE, workItemTitle: 'Feature runs', workItemType: 'Feature', repo: 'Contoso Web', stage: 'refine', triggeredBy: 'owner@example.com', triggerTag: 'factory:refine', triggeredAt: 1 });

    expect(await intakeWith().consider(feature)).toEqual({ action: 'ignored', reason: 'active-job' });
    expect(await intakeWith().consider({ ...feature, id: 77, tags: ['factory:plan', 'factory:refining'] })).toEqual({ action: 'ignored', reason: 'no-trigger' });
    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['factory:refine']);
    expect(await allRuns()).toEqual([]);
  });

  it('carries on when Azure DevOps refuses the State or an owner, and says so in comments', async () => {
    const feature = addFeature(['factory:refine']);
    addChild(71);
    addChild(72);
    addChild(73);
    gateway.refuseStateChanges = 'TF401320: Rule Error for field Risk.';
    gateway.refuseOwnerOf.add(71).add(73);

    const decision = await intakeWith().consider(feature);

    expect(decision).toMatchObject({ action: 'feature-run', started: false });
    expect(await allRuns()).toHaveLength(1);
    expect(gateway.stateOf(PROJECT, FEATURE)).toBe('New');
    expect(await Promise.all([FEATURE, 71, 72, 73].map(ownerOf))).toEqual(['owner@example.com', null, 'owner@example.com', null]);
    expect(commentsOn(FEATURE)).toEqual([
      expect.stringContaining('could not move this work item to **Active**'),
      'Sigil Factory could not assign #71, #73 to owner\\@example\\.com, and went on without that.\n\nTF401320: Rule Error for field Assigned To.\n\nAssign them by hand if owner\\@example\\.com should own them.',
      expect.stringContaining('this phase is not available yet'),
    ]);
  });

  it("judges the children by Agile's States when their types cannot be read, and assigns nothing when the tag is the factory's own app's", async () => {
    const app = { id: 'app-id', name: 'tenant\\object', displayName: 'tenant\\object', kind: 'app' as const };
    const feature = gateway.add({ project: PROJECT, id: FEATURE, title: 'Feature runs', type: 'Feature', tags: ['factory:plan'], description: '', addedBy: app });
    addChild(71);
    addChild(72, { state: 'Removed', description: 'Repo: Contoso App' });
    gateway.failTypeStates = true;
    const intake = intakeWith({}, { isAllowedUser: () => false, factoryIdentity: async () => ({ credential: 'service-principal', identity: { id: 'app-id', name: 'Sigil Factory', kind: 'app' } }) });

    const decision = await intake.consider(feature);

    expect(decision).toMatchObject({ action: 'feature-run', run: { repo: 'Contoso Web', startedBy: 'Sigil Factory' } });
    expect((await allRuns())[0]!.children.map((child) => [child.id, child.open])).toEqual([
      [71, true],
      [72, false],
    ]);
    expect(await Promise.all([FEATURE, 71].map(ownerOf))).toEqual([null, null]);
  });

  it('gives the Feature its tags back when the run cannot be recorded', async () => {
    const feature = addFeature(['mvp', 'factory:refine']);
    addChild(71);
    const failing = intakeWith({}, {
      featureRuns: {
        workItems: gateway,
        runs: {
          find: async () => undefined,
          get: async () => undefined,
          start: async () => {
            throw new Error('the database is locked');
          },
          setState: async () => undefined,
          approvePlan: async () => false,
        },
      },
    });

    await expect(failing.consider(feature)).rejects.toThrow('the database is locked');

    expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:refine']);
    expect(gateway.comments).toEqual([]);
    expect(gateway.stateOf(PROJECT, FEATURE)).toBe('New');
  });

  describe('for a phase that is built', () => {
    it("claims the Feature with the phase's running tag, records the run as running, and hands the phase its start", async () => {
      const feature = addFeature(['mvp', 'factory:refine', 'factory:awaiting-review', 'factory:auto']);
      addChild(71);
      const starts: FeaturePhaseStart[] = [];
      const intake = intakeWith({ refine: async (start) => void starts.push(start) });

      const decision = await intake.consider(feature);

      const [run] = await allRuns();
      expect(decision).toEqual({ action: 'feature-run', run, started: true });
      expect(run).toMatchObject({ phase: 'refine', state: 'running', repo: 'Contoso Web' });
      expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:auto', 'factory:refining']);
      expect(starts).toHaveLength(1);
      expect(starts[0]).toMatchObject({ run: { id: run!.id }, phase: 'refine', startedBy: 'owner@example.com', triggerTag: 'factory:refine', auto: true, feature: { id: FEATURE, tags: ['mvp', 'factory:auto', 'factory:refining'] }, children: [{ id: 71 }] });
      // The Feature is Active and owned before the phase begins, and nothing is said on it.
      expect(gateway.stateOf(PROJECT, FEATURE)).toBe('Active');
      expect(await ownerOf(71)).toBe('owner@example.com');
      expect(gateway.comments).toEqual([]);
      // While the phase runs, another tag starts nothing.
      const running = await gateway.getWorkItem(PROJECT, FEATURE);
      expect(await intake.consider({ ...running, tags: [...running.tags, 'factory:plan'] })).toEqual({ action: 'ignored', reason: 'no-trigger' });
    });

    it('stops the run when the phase cannot start: the Feature is tagged factory:failed and told why, as a story is', async () => {
      const feature = addFeature(['mvp', 'factory:plan']);
      addChild(71);
      const intake = intakeWith({
        plan: async () => {
          throw new Error('The plan could not be queued.');
        },
      });

      await expect(intake.consider(feature)).rejects.toThrow('The plan could not be queued.');

      expect((await allRuns())[0]).toMatchObject({ phase: 'plan', state: 'stopped' });
      expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['mvp', 'factory:failed']);
      expect(commentsOn(FEATURE)).toEqual(['Sigil Factory could not finish the **plan** stage.\n\nThe plan could not be queued.\n\nRe-add the `factory:plan` tag to retry.']);
    });

    it("tells the Feature's owner that the run stopped when the phase cannot start", async () => {
      const feature = addFeature(['factory:plan']);
      addChild(71);
      const stopped: unknown[] = [];
      const plan = async () => {
        throw new Error('The plan could not be queued.\nMore detail.');
      };
      const intake = intakeWith({ plan }, { featureRuns: { runs, workItems: gateway, handlers: { plan }, notifyStopped: async (about) => void stopped.push(about) } });

      await expect(intake.consider(feature)).rejects.toThrow('The plan could not be queued.');
      expect(stopped).toEqual([{ project: PROJECT, featureId: FEATURE, phase: 'plan', reason: 'plan could not be started: The plan could not be queued.' }]);
    });
  });

  describe('a phase started on a person\'s word, from the dashboard or Slack', () => {
    /** A Feature whose run waits after its refine, and a plan handler that queues the Feature's plan job as the planner does. */
    const refined = async () => {
      addFeature(['factory:awaiting-review']);
      addChild(71);
      const started = await runs.start({ project: PROJECT, featureId: FEATURE, featureTitle: 'Feature runs', repo: 'Contoso Web', phase: 'refine', state: 'waiting', startedBy: 'owner@example.com', children: [] });
      const own = await jobs.create({ project: PROJECT, repo: 'Contoso Web', stage: 'refine', workItemId: FEATURE, workItemType: 'Feature', triggeredBy: 'owner@example.com', triggerTag: 'factory:refine', triggeredAt: now, featureRunId: started.id });
      await jobs.finish(own.id, { status: 'failed', error: 'Out of turns.' });
      return intakeWith({
        plan: async (start) => {
          await jobs.create({ project: PROJECT, repo: start.run.repo, stage: 'plan', workItemId: FEATURE, workItemType: 'Feature', triggeredBy: start.startedBy, triggerTag: 'factory:plan', triggeredAt: now, featureRunId: start.run.id });
        },
      });
    };

    it("starts plan from Slack's Start Plan button as the tag would, for someone allowed, and gives the plan job", async () => {
      const intake = await refined();
      const job = await intake.startFromChat(PROJECT, FEATURE, 'plan', 'owner@example.com');

      expect(job).toMatchObject({ workItemId: FEATURE, stage: 'plan', triggeredBy: 'owner@example.com (Slack)' });
      expect((await allRuns())[0]).toMatchObject({ phase: 'plan', state: 'running', phaseStartedBy: 'owner@example.com (Slack)' });
      expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['factory:planning']);
      // Who may start jobs is asked for the run's repo.
      expect(asked).toContainEqual({ project: PROJECT, repo: 'Contoso Web' });
    });

    it('starts plan from the dashboard, and refuses someone not on the list from Slack, with nothing changed', async () => {
      const intake = await refined();
      await expect(intake.startFromChat(PROJECT, FEATURE, 'plan', 'ben@example.com')).rejects.toThrow('ben@example.com is not on the list of people allowed to start jobs for Contoso Web.');
      expect((await allRuns())[0]).toMatchObject({ phase: 'refine', state: 'waiting' });
      expect(gateway.tagsOf(PROJECT, FEATURE)).toEqual(['factory:awaiting-review']);
      expect(gateway.comments).toEqual([]);

      expect(await intake.startStage(PROJECT, FEATURE, 'plan', 'ana')).toMatchObject({ stage: 'plan', triggeredBy: 'ana (dashboard)' });
    });

    it('waits while a job of the run is still going, and says a phase that is not built is not available', async () => {
      const intake = await refined();
      const [run] = await allRuns();
      const going = await jobs.create({ project: PROJECT, repo: 'Contoso Web', stage: 'refine', workItemId: 71, triggeredBy: 'x', triggerTag: 'factory:refine', triggeredAt: now, featureRunId: run!.id });
      const busy = intakeWith({}, { featureRuns: { runs, workItems: gateway, handlers: {}, busy: () => true } });
      await expect(busy.startStage(PROJECT, FEATURE, 'plan', 'ana')).rejects.toThrow('A job of the Feature run is still queued or running.');
      await jobs.finish(going.id, { status: 'succeeded' });
      await expect(intakeWith().startStage(PROJECT, FEATURE, 'implement', 'ana')).rejects.toThrow('Implement on a Feature is not available yet');
      expect(intake).toBeDefined();
    });

    it("refuses Retry of a job of no run, and resumes a stopped refine from its Feature's failed job", async () => {
      const intake = await refined();
      const [run] = await allRuns();
      await runs.setState(run!.id, 'stopped');
      const own = (await jobs.forFeatureRun(run!.id))[0]!;
      await expect(intake.retryFeatureRun({ ...own, featureRunId: null }, 'ana (dashboard)')).rejects.toThrow('is not on record');
      const resumed = intakeWith({ refine: async (start) => void (await jobs.create({ project: PROJECT, repo: start.run.repo, stage: 'refine', workItemId: FEATURE, triggeredBy: start.startedBy, triggerTag: 'factory:refine', triggeredAt: now, featureRunId: start.run.id })) });
      expect(await resumed.retryFeatureRun(own, 'ana (dashboard)')).toMatchObject({ stage: 'refine', triggeredBy: 'ana (dashboard)' });
      expect((await allRuns())[0]).toMatchObject({ phase: 'refine', state: 'running' });
      expect(intake).toBeDefined();
    });

    it('still passes the failure on when the Feature cannot be told of it', async () => {
      const feature = addFeature(['factory:plan']);
      addChild(71);
      const intake = intakeWith({
        plan: async () => {
          gateway.remove(PROJECT, FEATURE);
          throw new Error('The plan could not be queued.');
        },
      });

      await expect(intake.consider(feature)).rejects.toThrow('The plan could not be queued.');
      expect((await allRuns())[0]).toMatchObject({ state: 'stopped' });
    });
  });

  describe('everything else', () => {
    it('queues a job for a phase tag on a story as before, with Feature runs switched on', async () => {
      const story = gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['mvp', 'factory:refine'] });

      const decision = await intakeWith().consider(story);

      expect(decision).toMatchObject({ action: 'queued', job: { workItemId: 42, stage: 'refine', repo: 'Contoso Web', triggeredBy: 'owner@example.com' } });
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:refining']);
      expect(await allRuns()).toEqual([]);
    });

    it('handles a tag on a Feature that is no phase, triage or test, as on any work item', async () => {
      const feature = addFeature(['factory:triage']);
      addChild(71);

      const decision = await intakeWith().consider(feature);

      // The Feature names no repo itself, which a stage's job needs.
      expect(decision).toEqual({ action: 'refused', reason: 'no-repo-reference' });
      expect(commentsOn(FEATURE)).toEqual([expect.stringContaining('Sigil Factory did not start **triage**: neither the description nor, on a bug, the Repro Steps say which repo this work item is for.')]);
      expect(await allRuns()).toEqual([]);
    });

    it('handles a Feature as any work item where Feature runs are not set up', async () => {
      const feature = gateway.add({ project: PROJECT, id: FEATURE, title: 'Feature runs', type: 'Feature', tags: ['factory:plan'] });
      const without = new Intake(jobs, gateway, { isAllowedUser: () => true, resolveRepo: () => 'Contoso Web', enabledRepos: () => ['Contoso Web'], allowsFactoryAuto: () => true }, createLogger('silent'));

      expect(await without.consider(feature)).toMatchObject({ action: 'queued', job: { workItemId: FEATURE, stage: 'plan' } });
    });
  });
});
