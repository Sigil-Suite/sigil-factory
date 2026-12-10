// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { isGone } from './pull-request-watch.js';
import { RevisionConflictError, type BuildGateway, type ChildWorkItemSource, type PlanItemGateway, type PullRequestGateway, type PullRequestLocation, type PullRequestState, type StoryTextGateway, type TagAdder, type WorkItemContextSource, type WorkItemGateway, type WorkItemStateGateway } from './ports.js';

/**
 * What the factory assumes of Azure DevOps, written once and run against every stand-in for
 * it: the gateways kept in memory (`fakes.ts`, in `fakes.test.ts`) and the real gateways
 * talking to the HTTP fake that the end-to-end and browser tests use (in
 * `ado/gateways.integration.test.ts`). A fake that drifts from the other fails here, instead
 * of passing every test that leans on it. The live checks in `live/` check the same things
 * against the real service; see docs/testing.md.
 *
 * Shared test code: left out of the build like a test file, and out of coverage.
 */

export const CONTRACT_PROJECT = 'Contoso Labs';
export const CONTRACT_REPO = 'Contoso Web';

/** A work item of any type, as `ContractWorld.addTyped` creates it. */
export interface ContractTyped {
  type: string;
  state: string;
  title: string;
  fields: Record<string, string | number | boolean>;
}

/** A stand-in for Azure DevOps: the gateways the factory uses, and what people do there. */
export interface ContractWorld {
  workItems: Pick<WorkItemGateway, 'getWorkItem' | 'setTags' | 'whoAddedTag'> & Pick<WorkItemContextSource, 'getContext' | 'textAsOf'> & PlanItemGateway & WorkItemStateGateway & ChildWorkItemSource & StoryTextGateway;
  pullRequests: Pick<PullRequestGateway, 'ensureOpen' | 'getState' | 'complete' | 'publish' | 'updateDescription' | 'addThread' | 'replyToThread' | 'setThreadStatus' | 'listOpenThreads' | 'listConflicts' | 'restartMerge' | 'branchHead'>;
  /** Who the gateways act as: a tag they add is recorded as added by this identity. */
  actingAs: TagAdder;
  /** A person creates a work item with these tags, added by the person with this sign-in name. Returns its ID. */
  addWorkItem(tags: string[], addedBy: string): number;
  /**
   * A person files a Bug with these fields. Repro Steps and System Info are given as lines of
   * plain text; where Azure DevOps keeps them as HTML, the stand-in writes each line as a
   * `<div>`, as its editor does. Returns its ID.
   */
  addBug(bug: ContractBug): number;
  /**
   * A person creates a work item of a type of one of the processes in `ado/process-shapes.ts`,
   * in a state, with its title and other fields as Azure DevOps keeps them: a multi-line field
   * as HTML. It has no Description unless `fields` gives one. Returns its ID.
   */
  addTyped(item: ContractTyped): number;
  /**
   * A person creates a work item under another, as its child: of a type, in a State, with its
   * Description and, for a Bug, its Repro Steps given as lines of plain text, written as
   * `addBug` writes them. Returns its ID.
   */
  addChild(parentId: number, child: ContractChild): number;
  /** A person links one work item to another, with a link of the type by its reference name and the name it shows: Related by default. */
  link(from: number, to: number, type?: { rel: string; name: string }): void;
  /** A person deletes a work item. */
  deleteWorkItem(id: number): void;
  /** A person assigns a work item to someone, by their identity, display name and sign-in name. */
  assign(id: number, person: { id: string; name: string; uniqueName: string }): void;
  /** A person edits a work item's Description in the web page, as Markdown. */
  editPlan(id: number, markdown: string, by: string): void;
  /**
   * A person edits a story's Description, its Acceptance Criteria, or both, in the web page, in
   * one change. Each is given as lines of plain text, written as `addBug` writes them.
   */
  editStory(id: number, text: { description?: string[]; acceptanceCriteria?: string[] }, by: string): void;
  /** A person moves a work item to a state, such as a Plan to Approved. */
  moveTo(id: number, state: string, by: string): void;
  /** A pull request that is open, as a stage opened it. */
  openPullRequest(): PullRequestLocation;
  /** A branch with no open pull request, which a stage has pushed. Returns its name, without `refs/heads/`. */
  branchWithoutPullRequest(): string;
  /** Azure DevOps creates the next pull request without the links to work items it was asked for, as it did pull request 224 in Contoso Web. */
  dropPullRequestLinks(): void;
  /** Azure DevOps refuses a Pull Request link written to a work item. */
  refusePullRequestLinks(): void;
  /** A pull request's description, as people see it on the pull request. */
  pullRequestDescription(location: PullRequestLocation): string;
  /** The pull requests a work item has a Pull Request link to, by number, as people see them on it. */
  pullRequestsLinkedTo(workItemId: number): number[];
  /** Where no pull request is: one that never existed, or was deleted. */
  missingPullRequest(): PullRequestLocation;
  /** A reviewer votes on a pull request. */
  vote(location: PullRequestLocation, reviewer: { id: string; name: string; uniqueName: string }, vote: number): void;
  /** A reviewer starts a thread with one comment. Returns the thread's ID. */
  startThread(location: PullRequestLocation, author: string, text: string): number;
  /**
   * The branch a pull request targets moves on, and Azure DevOps works out that the pull
   * request now conflicts in these files (paths from the root of the repo), with its branch at
   * `sourceCommit`.
   */
  conflict(location: PullRequestLocation, files: string[], sourceCommit: string): void;
  /** Azure DevOps works out that the pull request merges, with its branch at `sourceCommit`. */
  mergeCleanly(location: PullRequestLocation, sourceCommit: string): void;
  /**
   * The branch a pull request targets moves to `head`, and Azure DevOps does not work the merge
   * out again by itself: once restarted, the merge conflicts in `conflicts`, or merges with none.
   */
  targetMoves(location: PullRequestLocation, head: string, conflicts: string[]): void;
  /**
   * A push moves a pull request's branch to `head`, and Azure DevOps has not taken it into the
   * pull request yet: it reads the commit before until `mergeCleanly` or `conflict` gives it the
   * new one (bug 793).
   */
  sourcePushed(location: PullRequestLocation, head: string): void;
  builds: Pick<BuildGateway, 'failedSteps'>;
  /**
   * A pipeline run finishes with these jobs, each with its steps in order. A step's log is given
   * as its lines, without the timestamp Azure DevOps starts each with. Returns the run's ID.
   */
  addRun(jobs: ContractRunJob[]): number;
}

/** A job of a pipeline run as `addRun` takes it: its name, such as a platform of a matrix, and its steps. */
export interface ContractRunJob {
  name: string;
  steps: { name: string; result: 'succeeded' | 'failed' | 'skipped'; errors?: string[]; log?: string[] }[];
}

/** A child work item as `addChild` creates it. */
export interface ContractChild {
  type: string;
  state: string;
  title: string;
  description: string[];
  reproSteps?: string[];
  /** Its Acceptance Criteria, as lines of plain text; none when left out. */
  acceptanceCriteria?: string[];
}

/** A Bug as `addBug` files it. */
export interface ContractBug {
  reproSteps: string[];
  systemInfo: string[];
  severity: string;
  priority: number;
}

const failure = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error('expected the call to fail, and it succeeded');
    },
    (error: unknown) => error,
  );

/** The scenarios, each against a world of its own from `makeWorld`. */
export function gatewayContract(name: string, makeWorld: () => ContractWorld): void {
  describe(`${name}: the gateways' contract`, () => {
    it('names who a work item is assigned to, with their sign-in name, and nobody for one that is not assigned', async () => {
      const world = makeWorld();
      const assigned = world.addWorkItem(['mvp'], 'owner@example.com');
      const unassigned = world.addWorkItem(['mvp'], 'owner@example.com');
      world.assign(assigned, { id: 'id-olga', name: 'Olga Owner', uniqueName: 'olga@example.com' });

      expect((await world.workItems.getWorkItem(CONTRACT_PROJECT, assigned)).assignedTo).toEqual({ id: 'id-olga', name: 'Olga Owner', signIn: 'olga@example.com' });
      expect((await world.workItems.getWorkItem(CONTRACT_PROJECT, unassigned)).assignedTo).toBeNull();
    });

    it('replaces the tags, and does not merge them into those there were', async () => {
      const world = makeWorld();
      const id = world.addWorkItem(['mvp', 'factory:plan'], 'owner@example.com');
      const before = await world.workItems.getWorkItem(CONTRACT_PROJECT, id);

      const after = await world.workItems.setTags(CONTRACT_PROJECT, id, before.rev, ['factory:planning']);

      expect(before.tags).toEqual(['mvp', 'factory:plan']);
      expect(after.tags).toEqual(['factory:planning']);
      expect(after.rev).toBeGreaterThan(before.rev);
      expect(await world.workItems.getWorkItem(CONTRACT_PROJECT, id)).toMatchObject({ id, rev: after.rev, tags: ['factory:planning'] });
    });

    it('refuses a change at a revision that is no longer the latest, and leaves the tags as they were', async () => {
      const world = makeWorld();
      const id = world.addWorkItem(['factory:plan'], 'owner@example.com');
      const stale = await world.workItems.getWorkItem(CONTRACT_PROJECT, id);
      await world.workItems.setTags(CONTRACT_PROJECT, id, stale.rev, ['factory:planning']);

      expect(await failure(world.workItems.setTags(CONTRACT_PROJECT, id, stale.rev, ['factory:should-not-be-written']))).toBeInstanceOf(RevisionConflictError);
      expect((await world.workItems.getWorkItem(CONTRACT_PROJECT, id)).tags).toEqual(['factory:planning']);
    });

    it('reads a work item that was deleted, and a pull request that does not exist, as gone (404)', async () => {
      const world = makeWorld();
      const id = world.addWorkItem([], 'owner@example.com');
      await world.workItems.getWorkItem(CONTRACT_PROJECT, id);

      world.deleteWorkItem(id);

      expect(isGone(await failure(world.workItems.getWorkItem(CONTRACT_PROJECT, id)))).toBe(true);
      expect(isGone(await failure(world.pullRequests.getState(world.missingPullRequest())))).toBe(true);
    });

    it('records a tag under whoever added it: a person, then the identity the gateways act as, in every change it makes', async () => {
      const world = makeWorld();
      const id = world.addWorkItem(['mvp', 'factory:auto'], 'ana@example.com');
      const first = await world.workItems.setTags(CONTRACT_PROJECT, id, (await world.workItems.getWorkItem(CONTRACT_PROJECT, id)).rev, ['mvp', 'factory:auto', 'factory:plan']);
      // A second change by the same identity: the history may name it only once, and it still made this change.
      await world.workItems.setTags(CONTRACT_PROJECT, id, first.rev, ['mvp', 'factory:auto', 'factory:plan', 'factory:fix']);

      expect(await world.workItems.whoAddedTag(CONTRACT_PROJECT, id, 'factory:auto')).toEqual({ id: 'id-ana@example.com', name: 'ana@example.com', displayName: 'ana@example.com', kind: 'person' });
      expect(await world.workItems.whoAddedTag(CONTRACT_PROJECT, id, 'factory:plan')).toEqual(world.actingAs);
      expect(await world.workItems.whoAddedTag(CONTRACT_PROJECT, id, 'factory:fix')).toEqual(world.actingAs);
      expect(await world.workItems.whoAddedTag(CONTRACT_PROJECT, id, 'factory:review')).toBeNull();
    });

    it("reads a Bug's Repro Steps and System Info as text, with its Severity and Priority, and a User Story with none of them", async () => {
      const world = makeWorld();
      const bug = world.addBug({ reproSteps: ['1. Open the orders page', '2. Export as PDF'], systemInfo: ['Windows 11, Edge 131'], severity: '2 - High', priority: 1 });
      const story = world.addWorkItem([], 'owner@example.com');

      const read = await world.workItems.getContext(CONTRACT_PROJECT, bug);
      const plain = await world.workItems.getContext(CONTRACT_PROJECT, story);

      expect(read.workItem.type).toBe('Bug');
      expect(read).toMatchObject({ reproSteps: '1. Open the orders page\n2. Export as PDF', systemInfo: 'Windows 11, Edge 131', severity: '2 - High', priority: 1 });
      expect(plain.workItem.type).toBe('User Story');
      expect(plain).toMatchObject({ reproSteps: '', systemInfo: '', severity: '', priority: null });
    });

    it("reads a Bug's Repro Steps as text into the work item intake is given, and none for a User Story", async () => {
      const world = makeWorld();
      const bug = world.addBug({ reproSteps: ['Repo: Contoso Web', '1. Reload the page'], systemInfo: [], severity: '3 - Medium', priority: 2 });
      const story = world.addWorkItem([], 'owner@example.com');

      expect((await world.workItems.getWorkItem(CONTRACT_PROJECT, bug)).reproSteps).toBe('Repo: Contoso Web\n1. Reload the page');
      expect((await world.workItems.getWorkItem(CONTRACT_PROJECT, story)).reproSteps).toBe('');
    });

    it("reads a work item's parent whole, as text, with the context, and none for a work item without one", async () => {
      const world = makeWorld();
      const feature = world.addWorkItem([], 'owner@example.com');
      const story = await world.workItems.createChild(CONTRACT_PROJECT, feature, { type: 'Task', title: 'Build the header', markdown: 'See the parent.', tags: [] });
      const shown = await world.workItems.getWorkItem(CONTRACT_PROJECT, feature);

      const child = await world.workItems.getContext(CONTRACT_PROJECT, story.id);
      const top = await world.workItems.getContext(CONTRACT_PROJECT, feature);

      expect(child.parent).toEqual({ id: feature, type: shown.type, state: 'New', title: shown.title, description: shown.description, acceptanceCriteria: '' });
      expect(child.parentUnreadable).toBeUndefined();
      expect(top.parent ?? null).toBeNull();
      expect(top.parentUnreadable).toBeUndefined();
    });

    it("reads a work item's related work items whole, by their types and fields: a custom requirement as one, a custom Spec as background, and not one removed or deleted", async () => {
      const world = makeWorld();
      const story = world.addWorkItem([], 'owner@example.com');
      const requirement = world.addTyped({
        type: 'Requirement',
        state: 'Agreed',
        title: 'ContosoApp 6.3 – Broken-reference checker',
        fields: { 'System.Description': '<div>Broken-reference checker</div>', 'Microsoft.VSTS.Common.AcceptanceCriteria': '<div>@req-6.3 lists missing targets</div>', 'Custom.RequirementID': '6.3' },
      });
      const spec = world.addTyped({ type: 'Spec', state: 'Open', title: 'Export format', fields: { 'Custom.Rationale': '<div>Auditors ask for it</div>', 'Custom.Clause': '4.2', 'Custom.Verified': true } });
      const removed = world.addTyped({ type: 'User Story', state: 'Removed', title: 'Dropped', fields: { 'System.Description': '<div>No</div>' } });
      const gone = world.addTyped({ type: 'User Story', state: 'New', title: 'Gone', fields: {} });
      world.link(story, spec);
      world.link(story, requirement, { rel: 'System.LinkTypes.Dependency-Reverse', name: 'Predecessor' });
      world.link(story, removed);
      world.link(story, gone);
      world.deleteWorkItem(gone);

      const read = await world.workItems.getContext(CONTRACT_PROJECT, story);

      expect(read.related).toEqual([
        {
          relation: 'Predecessor',
          id: requirement,
          type: 'Requirement',
          state: 'Agreed',
          stateCategory: 'InProgress',
          title: 'ContosoApp 6.3 – Broken-reference checker',
          requirement: true,
          attributes: [{ name: 'Requirement ID', value: '6.3' }],
          fields: [
            { name: 'Description', text: 'Broken-reference checker' },
            { name: 'Acceptance Criteria', text: '@req-6.3 lists missing targets' },
          ],
        },
        {
          relation: 'Related',
          id: spec,
          type: 'Spec',
          state: 'Open',
          stateCategory: 'Proposed',
          title: 'Export format',
          requirement: false,
          attributes: [
            { name: 'Clause', value: '4.2' },
            { name: 'Verified', value: 'true' },
          ],
          fields: [{ name: 'Rationale', text: 'Auditors ask for it' }],
        },
      ]);
      expect(read.relatedNotRead).toEqual([
        { id: removed, reason: 'removed' },
        { id: gone, reason: 'unreadable', error: `Work item ${gone} was not returned: deleted, or not readable by the factory` },
      ]);
      expect(read.links).toEqual(expect.arrayContaining([{ relation: 'Predecessor', id: requirement, type: 'Requirement', state: 'Agreed', title: 'ContosoApp 6.3 – Broken-reference checker' }]));

      const named = await world.workItems.getContext(CONTRACT_PROJECT, story, { limit: 1, requirementTypes: ['Spec'] });
      expect(named.related!.map((each) => [each.id, each.requirement])).toEqual([[spec, true]]);
      expect(named.relatedNotRead).toContainEqual({ id: requirement, reason: 'limit' });
      const none = await world.workItems.getContext(CONTRACT_PROJECT, story, { limit: 0, requirementTypes: [] });
      expect(none.related).toBeUndefined();
    });

    it("lists the work item types of the project's process, the Plan type among them", async () => {
      const world = makeWorld();

      const types = await world.workItems.workItemTypes(CONTRACT_PROJECT);

      expect(types).toEqual(expect.arrayContaining(['Bug', 'Task', 'User Story', 'Plan']));
    });

    it("creates a child of a given type with its Description kept as Markdown, in the type's first state, and lists it among the children of that type only", async () => {
      const world = makeWorld();
      const parent = world.addWorkItem([], 'owner@example.com');
      const markdown = '## Summary\n\nUse `Map<string, number>` & keep it <small>.\n\n- one\n- two';

      const plan = await world.workItems.createChild(CONTRACT_PROJECT, parent, { type: 'Plan', title: 'Plan: Add export', markdown, tags: ['factory:plan-item'] });
      const task = await world.workItems.createChild(CONTRACT_PROJECT, parent, { type: 'Task', title: 'Plan: Add export', markdown: 'A task.', tags: ['factory:plan-item'] });

      expect(plan).toMatchObject({ project: CONTRACT_PROJECT, type: 'Plan', title: 'Plan: Add export', state: 'Draft', tags: ['factory:plan-item'], description: markdown, markdown: true, rev: 1 });
      expect(plan.url).toMatch(new RegExp(`/_workitems/edit/${plan.id}$`));
      expect(task.state).toBe('New');
      expect(await world.workItems.childrenOfType(CONTRACT_PROJECT, parent, 'Plan')).toEqual([plan]);
      expect((await world.workItems.childrenOfType(CONTRACT_PROJECT, parent, 'Task')).map((child) => child.id)).toEqual([task.id]);
      expect(await world.workItems.childrenOfType(CONTRACT_PROJECT, task.id, 'Plan')).toEqual([]);
    });

    it("creates a child assigned to the person given by their sign-in name, and one given nobody assigned to nobody", async () => {
      const world = makeWorld();
      const feature = world.addTyped({ type: 'Feature', state: 'Active', title: 'Feature runs', fields: {} });
      world.assign(feature, { id: 'id-olga', name: 'Olga Owner', uniqueName: 'olga@example.com' });
      const olga = (await world.workItems.getWorkItem(CONTRACT_PROJECT, feature)).assignedTo ?? null;

      const owned = await world.workItems.createChild(CONTRACT_PROJECT, feature, { type: 'Plan', title: 'Plan: Feature runs', markdown: 'A plan.', tags: [], assignedTo: olga });
      const unowned = await world.workItems.createChild(CONTRACT_PROJECT, feature, { type: 'Plan', title: 'Plan: Feature runs', markdown: 'A plan.', tags: [], assignedTo: null });

      expect(owned.rev).toBe(1);
      expect((await world.workItems.getWorkItem(CONTRACT_PROJECT, owned.id)).assignedTo).toEqual({ id: 'id-olga', name: 'Olga Owner', signIn: 'olga@example.com' });
      expect((await world.workItems.getWorkItem(CONTRACT_PROJECT, unowned.id)).assignedTo).toBeNull();
    });

    it('keeps a Description written again as Markdown, and reads its history: each revision, who moved it to which state and when, and which changes edited the text', async () => {
      const world = makeWorld();
      const parent = world.addWorkItem([], 'owner@example.com');
      const plan = await world.workItems.createChild(CONTRACT_PROJECT, parent, { type: 'Plan', title: 'Plan: Add export', markdown: 'First.', tags: [] });

      const revised = await world.workItems.setDescription(CONTRACT_PROJECT, plan.id, 'Second, *revised*.');
      world.moveTo(plan.id, 'Approved', 'ana@example.com');
      world.editPlan(plan.id, 'Third, edited by a person.', 'ben@example.com');
      const superseded = await world.workItems.setState(CONTRACT_PROJECT, plan.id, 'Superseded');

      expect(revised).toMatchObject({ rev: 2, description: 'Second, *revised*.', markdown: true, state: 'Draft' });
      expect(superseded).toMatchObject({ rev: 5, state: 'Superseded', description: 'Third, edited by a person.', markdown: true });
      const changes = await world.workItems.changes(CONTRACT_PROJECT, plan.id);
      expect(changes.map((change) => [change.rev, change.state, change.edited])).toEqual([
        [1, { from: null, to: 'Draft' }, true],
        [2, null, true],
        [3, { from: 'Draft', to: 'Approved' }, false],
        [4, null, true],
        [5, { from: 'Approved', to: 'Superseded' }, false],
      ]);
      expect(changes[0]!.by).toEqual(world.actingAs);
      expect(changes[2]!.by).toEqual({ id: 'id-ana@example.com', name: 'ana@example.com', displayName: 'ana@example.com', kind: 'person' });
      expect(changes[3]!.by?.name).toBe('ben@example.com');
      expect(changes[4]!.by).toEqual(world.actingAs);
      expect(changes.every((change) => !Number.isNaN(Date.parse(change.at)))).toBe(true);
    });

    it('finds the work items with a tag that have a child of a type in a state, and no others', async () => {
      const world = makeWorld();
      const held = world.addWorkItem(['factory:awaiting-review'], 'owner@example.com');
      const draft = world.addWorkItem(['factory:awaiting-review'], 'owner@example.com');
      const untagged = world.addWorkItem([], 'owner@example.com');
      for (const parent of [held, draft, untagged]) {
        const plan = await world.workItems.createChild(CONTRACT_PROJECT, parent, { type: 'Plan', title: `Plan ${parent}`, markdown: 'A plan.', tags: [] });
        if (parent !== draft) {
          world.moveTo(plan.id, 'Approved', 'ana@example.com');
        }
      }

      expect(await world.workItems.parentsWithChildIn(CONTRACT_PROJECT, 'factory:awaiting-review', { type: 'Plan', state: 'Approved' })).toEqual([held]);
      expect(await world.workItems.parentsWithChildIn(CONTRACT_PROJECT, 'factory:awaiting-review', { type: 'Plan', state: 'Superseded' })).toEqual([]);
    });

    it("lists a type's States in its process's order, each with its category, and fails for a type the process does not have", async () => {
      const world = makeWorld();

      // As the Agile process gives them (read live on 5 Dec 2026): a User Story's and a Feature's Resolved is in the InProgress category; only a Bug's is in Resolved.
      for (const type of ['User Story', 'Feature']) {
        expect(await world.workItems.typeStates(CONTRACT_PROJECT, type)).toEqual([
          { name: 'New', category: 'Proposed' },
          { name: 'Active', category: 'InProgress' },
          { name: 'Resolved', category: 'InProgress' },
          { name: 'Closed', category: 'Completed' },
          { name: 'Removed', category: 'Removed' },
        ]);
      }
      expect(await world.workItems.typeStates(CONTRACT_PROJECT, 'Bug')).toEqual([
        { name: 'New', category: 'Proposed' },
        { name: 'Active', category: 'InProgress' },
        { name: 'Resolved', category: 'Resolved' },
        { name: 'Closed', category: 'Completed' },
      ]);
      expect((await world.workItems.typeStates(CONTRACT_PROJECT, 'Product Backlog Item')).map((state) => state.name)).toEqual(['New', 'Approved', 'Committed', 'Done', 'Removed']);
      expect((await world.workItems.typeStates(CONTRACT_PROJECT, 'Task')).map((state) => state.name)).toEqual(['New', 'Active', 'Closed', 'Removed']);
      expect(isGone(await failure(world.workItems.typeStates(CONTRACT_PROJECT, 'No Such Type')))).toBe(true);
    });

    it('moves a work item of any type to a State its type has, as a new revision whose history names the factory, and the stage is given the State', async () => {
      const world = makeWorld();
      const story = world.addWorkItem(['mvp'], 'owner@example.com');
      const feature = world.addTyped({ type: 'Feature', state: 'New', title: 'Feature runs', fields: {} });
      const item = world.addTyped({ type: 'Product Backlog Item', state: 'Approved', title: 'Export', fields: {} });
      const before = await world.workItems.getWorkItem(CONTRACT_PROJECT, story);

      const active = await world.workItems.setWorkItemState(CONTRACT_PROJECT, story, 'Active');
      const resolved = await world.workItems.setWorkItemState(CONTRACT_PROJECT, story, 'Resolved');

      expect(active).toEqual({ project: CONTRACT_PROJECT, id: story, rev: before.rev + 1, type: 'User Story', state: 'Active', assignedTo: null });
      expect(resolved).toMatchObject({ rev: before.rev + 2, state: 'Resolved' });
      expect((await world.workItems.getContext(CONTRACT_PROJECT, story)).state).toBe('Resolved');
      // The tags are as they were, and the work item is read at its new revision.
      expect(await world.workItems.getWorkItem(CONTRACT_PROJECT, story)).toMatchObject({ rev: resolved.rev, tags: ['mvp'] });
      const changes = await world.workItems.changes(CONTRACT_PROJECT, story);
      expect(changes.slice(-2).map((change) => [change.rev, change.state, change.by])).toEqual([
        [active.rev, { from: 'New', to: 'Active' }, world.actingAs],
        [resolved.rev, { from: 'Active', to: 'Resolved' }, world.actingAs],
      ]);
      expect(await world.workItems.setWorkItemState(CONTRACT_PROJECT, feature, 'Active')).toMatchObject({ type: 'Feature', state: 'Active' });
      expect(await world.workItems.setWorkItemState(CONTRACT_PROJECT, item, 'Committed')).toMatchObject({ type: 'Product Backlog Item', state: 'Committed' });
    });

    it("refuses a State the work item's type does not have (400), and leaves the work item as it was", async () => {
      const world = makeWorld();
      const story = world.addWorkItem([], 'owner@example.com');
      const task = world.addTyped({ type: 'Task', state: 'Active', title: 'Add the field', fields: {} });
      const before = await world.workItems.getWorkItem(CONTRACT_PROJECT, story);

      const refused = await failure(world.workItems.setWorkItemState(CONTRACT_PROJECT, story, 'Committed'));

      expect(refused).toMatchObject({ status: 400 });
      expect((refused as Error).message).toContain('TF401320');
      expect(await failure(world.workItems.setWorkItemState(CONTRACT_PROJECT, task, 'Resolved'))).toMatchObject({ status: 400 });
      expect(await world.workItems.getWorkItem(CONTRACT_PROJECT, story)).toMatchObject({ rev: before.rev });
      expect((await world.workItems.getContext(CONTRACT_PROJECT, story)).state).toBe('New');
      expect((await world.workItems.getContext(CONTRACT_PROJECT, task)).state).toBe('Active');
    });

    it('assigns a work item to a person by their sign-in name, whoever it was assigned to, and to nobody, and reads the owner back', async () => {
      const world = makeWorld();
      const feature = world.addTyped({ type: 'Feature', state: 'Active', title: 'Feature runs', fields: {} });
      const story = world.addWorkItem([], 'owner@example.com');
      world.assign(feature, { id: 'id-olga', name: 'Olga Owner', uniqueName: 'olga@example.com' });
      world.assign(story, { id: 'id-sam', name: 'Sam Else', uniqueName: 'sam@example.com' });
      const olga = (await world.workItems.getWorkItem(CONTRACT_PROJECT, feature)).assignedTo ?? null;
      expect(olga).not.toBeNull();
      const before = await world.workItems.getWorkItem(CONTRACT_PROJECT, story);

      const assigned = await world.workItems.setAssignedTo(CONTRACT_PROJECT, story, olga);

      expect(assigned).toEqual({ project: CONTRACT_PROJECT, id: story, rev: before.rev + 1, type: 'User Story', state: 'New', assignedTo: { id: 'id-olga', name: 'Olga Owner', signIn: 'olga@example.com' } });
      expect((await world.workItems.getWorkItem(CONTRACT_PROJECT, story)).assignedTo).toEqual(olga);
      const nobody = await world.workItems.setAssignedTo(CONTRACT_PROJECT, story, null);
      expect(nobody).toMatchObject({ rev: assigned.rev + 1, assignedTo: null });
      expect((await world.workItems.getWorkItem(CONTRACT_PROJECT, story)).assignedTo).toBeNull();
    });

    it("reads a work item with its State and its children of every type by ID, each with its State, its text and its owner, and not one that was deleted", async () => {
      const world = makeWorld();
      const feature = world.addTyped({ type: 'Feature', state: 'New', title: 'Feature runs', fields: {} });
      const story = world.addChild(feature, { type: 'User Story', state: 'Active', title: 'A story', description: ['Build it.', 'Repo: Contoso Web'], acceptanceCriteria: ['It is built.', 'It is tested.'] });
      const bug = world.addChild(feature, { type: 'Bug', state: 'New', title: 'A bug', description: [], reproSteps: ['Open it.', 'Repo: Contoso Web'] });
      const task = world.addChild(feature, { type: 'Task', state: 'New', title: 'A task', description: ['Do it.'] });
      const deleted = world.addChild(feature, { type: 'User Story', state: 'New', title: 'Gone', description: [] });
      // Not a child: a work item of its own, and one the Feature is only related to.
      const other = world.addWorkItem([], 'owner@example.com');
      world.link(feature, other);
      world.assign(story, { id: 'id-olga', name: 'Olga Owner', uniqueName: 'olga@example.com' });
      world.deleteWorkItem(deleted);

      const family = await world.workItems.withChildren(CONTRACT_PROJECT, feature);

      expect(family.parent).toMatchObject({ id: feature, type: 'Feature', state: 'New', title: 'Feature runs', assignedTo: null });
      expect(family.children).toMatchObject([
        { project: CONTRACT_PROJECT, id: story, type: 'User Story', state: 'Active', title: 'A story', description: 'Build it.\nRepo: Contoso Web', acceptanceCriteria: 'It is built.\nIt is tested.', reproSteps: '', assignedTo: { id: 'id-olga', name: 'Olga Owner', signIn: 'olga@example.com' } },
        { project: CONTRACT_PROJECT, id: bug, type: 'Bug', state: 'New', title: 'A bug', description: '', acceptanceCriteria: '', reproSteps: 'Open it.\nRepo: Contoso Web', assignedTo: null },
        { project: CONTRACT_PROJECT, id: task, type: 'Task', state: 'New', title: 'A task', description: 'Do it.', reproSteps: '', assignedTo: null },
      ]);
      expect(family.children).toHaveLength(3);
      // Each child is read at the revision a change to it would be made at.
      expect(family.children[0]!.rev).toBe((await world.workItems.getWorkItem(CONTRACT_PROJECT, story)).rev);
      expect((await world.workItems.withChildren(CONTRACT_PROJECT, story)).children).toEqual([]);
    });

    it("reads each child's Predecessor and Successor links by the IDs they name, each once, and no link of another kind", async () => {
      const world = makeWorld();
      const feature = world.addTyped({ type: 'Feature', state: 'New', title: 'Feature runs', fields: {} });
      const first = world.addChild(feature, { type: 'User Story', state: 'New', title: 'First', description: [] });
      const second = world.addChild(feature, { type: 'User Story', state: 'New', title: 'Second', description: [] });
      const third = world.addChild(feature, { type: 'User Story', state: 'New', title: 'Third', description: [] });
      const elsewhere = world.addWorkItem([], 'owner@example.com');
      world.link(second, first, { rel: 'System.LinkTypes.Dependency-Reverse', name: 'Predecessor' });
      world.link(second, elsewhere, { rel: 'System.LinkTypes.Dependency-Reverse', name: 'Predecessor' });
      world.link(first, third, { rel: 'System.LinkTypes.Dependency-Forward', name: 'Successor' });
      world.link(third, second);

      const family = await world.workItems.withChildren(CONTRACT_PROJECT, feature);

      expect(family.children.map((child) => [child.id, child.predecessors, child.successors])).toEqual([
        [first, [], [third]],
        [second, [first, elsewhere].sort((a, b) => a - b), []],
        [third, [], []],
      ]);
    });

    it("writes a story's Description and Acceptance Criteria as Markdown at the revision read, as one new revision whose history says which text it changed, and reads them back as written", async () => {
      const world = makeWorld();
      const feature = world.addTyped({ type: 'Feature', state: 'Active', title: 'Feature runs', fields: {} });
      const story = world.addChild(feature, { type: 'User Story', state: 'New', title: 'A story', description: ['Build it.', 'Repo: Contoso Web'], acceptanceCriteria: ['It is built.'] });
      const before = await world.workItems.getWorkItem(CONTRACT_PROJECT, story);
      const description = '## Goal\n\nUse `Map<string, number>` & keep it <small>.\n\nRepo: Contoso Web';
      const criteria = '- [ ] It is built.\n- [ ] `a < b` holds.';

      const written = await world.workItems.setStoryText(CONTRACT_PROJECT, story, before.rev, { description, acceptanceCriteria: criteria });

      expect(written).toEqual({ project: CONTRACT_PROJECT, id: story, rev: before.rev + 1, type: 'User Story', state: 'New', assignedTo: null });
      expect(await world.workItems.getContext(CONTRACT_PROJECT, story)).toMatchObject({ description, acceptanceCriteria: criteria });
      // The tags, the State and the parent are as they were.
      expect(await world.workItems.getWorkItem(CONTRACT_PROJECT, story)).toMatchObject({ rev: written.rev, tags: [] });
      expect((await world.workItems.withChildren(CONTRACT_PROJECT, feature)).children.map((child) => [child.id, child.state])).toEqual([[story, 'New']]);
      const changes = await world.workItems.changes(CONTRACT_PROJECT, story);
      expect(changes.at(-1)).toMatchObject({ rev: written.rev, by: world.actingAs, state: null, edited: true, criteria: true });
    });

    it("writes only the text it is given, and refuses a story's text at a revision that is no longer the latest, leaving the story as it was", async () => {
      const world = makeWorld();
      const story = world.addWorkItem([], 'owner@example.com');
      const read = await world.workItems.getWorkItem(CONTRACT_PROJECT, story);
      const original = (await world.workItems.getContext(CONTRACT_PROJECT, story)).description;

      const written = await world.workItems.setStoryText(CONTRACT_PROJECT, story, read.rev, { description: null, acceptanceCriteria: '- It exports.' });
      const refused = await failure(world.workItems.setStoryText(CONTRACT_PROJECT, story, read.rev, { description: 'Too late.', acceptanceCriteria: null }));

      expect(refused).toBeInstanceOf(RevisionConflictError);
      expect(await world.workItems.getContext(CONTRACT_PROJECT, story)).toMatchObject({ description: original, acceptanceCriteria: '- It exports.' });
      expect((await world.workItems.getWorkItem(CONTRACT_PROJECT, story)).rev).toBe(written.rev);
      expect((await world.workItems.changes(CONTRACT_PROJECT, story)).at(-1)).toMatchObject({ rev: written.rev, edited: false, criteria: true });
    });

    it("reads a person's edit of a story in its history: who made it, and whether it changed the Description, the Acceptance Criteria or neither", async () => {
      const world = makeWorld();
      const story = world.addWorkItem([], 'owner@example.com');
      const before = await world.workItems.getWorkItem(CONTRACT_PROJECT, story);

      world.editStory(story, { acceptanceCriteria: ['It exports a PDF.'] }, 'ana@example.com');
      world.editStory(story, { description: ['Export the plan.', 'Repo: Contoso Web'] }, 'ben@example.com');
      world.moveTo(story, 'Active', 'ana@example.com');

      const changes = await world.workItems.changes(CONTRACT_PROJECT, story);
      expect(changes.slice(-3).map((change) => [change.rev, change.by?.name, change.edited, change.criteria ?? false])).toEqual([
        [before.rev + 1, 'ana@example.com', false, true],
        [before.rev + 2, 'ben@example.com', true, false],
        [before.rev + 3, 'ana@example.com', false, false],
      ]);
      expect(await world.workItems.getContext(CONTRACT_PROJECT, story)).toMatchObject({ description: 'Export the plan.\nRepo: Contoso Web', acceptanceCriteria: 'It exports a PDF.' });
    });

    it("reads a story's title, description and acceptance criteria as they were at a time, before an edit since, as getContext reads them now (bug 749)", async () => {
      const world = makeWorld();
      const story = world.addWorkItem([], 'owner@example.com');
      const first = await world.workItems.getContext(CONTRACT_PROJECT, story);
      // Times a few milliseconds apart, so that the edit is after the time asked for.
      const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
      await tick();
      const before = new Date().toISOString();
      await tick();

      world.editStory(story, { description: ['Export the plan as a PDF.', 'Repo: Contoso Web'], acceptanceCriteria: ['It exports a PDF.'] }, 'ana@example.com');
      await tick();
      const now = await world.workItems.getContext(CONTRACT_PROJECT, story);

      expect(await world.workItems.textAsOf(CONTRACT_PROJECT, story, before)).toEqual({ title: first.workItem.title, description: first.description, acceptanceCriteria: first.acceptanceCriteria });
      expect(await world.workItems.textAsOf(CONTRACT_PROJECT, story, new Date().toISOString())).toEqual({ title: now.workItem.title, description: 'Export the plan as a PDF.\nRepo: Contoso Web', acceptanceCriteria: 'It exports a PDF.' });
      expect(now).toMatchObject({ description: 'Export the plan as a PDF.\nRepo: Contoso Web', acceptanceCriteria: 'It exports a PDF.' });
    });

    it("reads a reviewer's vote back, under their identity and sign-in name", async () => {
      const world = makeWorld();
      const location = world.openPullRequest();

      world.vote(location, { id: 'id-ana', name: 'Ana Reviewer', uniqueName: 'ana@example.com' }, -5);

      expect(await world.pullRequests.getState(location)).toMatchObject({ status: 'active', reviewers: [{ id: 'id-ana', name: 'Ana Reviewer', uniqueName: 'ana@example.com', vote: -5 }] });
    });

    it('reads the merge of a new pull request as not worked out yet: neither conflicts nor succeeded, with no conflicts listed', async () => {
      const world = makeWorld();
      const location = world.openPullRequest();

      const state = await world.pullRequests.getState(location);

      expect(state.mergeStatus).not.toBe('conflicts');
      expect(state.mergeStatus).not.toBe('succeeded');
      expect(state.targetBranch).toBe('main');
      expect(await world.pullRequests.listConflicts(location)).toEqual([]);
    });

    it('reads a pull request that conflicts, with the head of its branch and the files it conflicts in by path from the root, each once', async () => {
      const world = makeWorld();
      const location = world.openPullRequest();

      world.conflict(location, ['src/list.ts', 'docs/read me.md'], 'aaa111');

      expect(await world.pullRequests.getState(location)).toMatchObject({ status: 'active', mergeStatus: 'conflicts', sourceCommit: 'aaa111', targetBranch: 'main' });
      expect(await world.pullRequests.listConflicts(location)).toEqual(['src/list.ts', 'docs/read me.md']);
    });

    it('reads a pull request whose conflict was resolved as merging, with no conflicts listed', async () => {
      const world = makeWorld();
      const location = world.openPullRequest();
      world.conflict(location, ['src/list.ts'], 'aaa111');

      world.mergeCleanly(location, 'bbb222');

      expect(await world.pullRequests.getState(location)).toMatchObject({ mergeStatus: 'succeeded', sourceCommit: 'bbb222' });
      expect(await world.pullRequests.listConflicts(location)).toEqual([]);
    });

    /** Reads the pull request until its merge is worked out, as the fix stage and the live check do; a fake may answer `queued` first. */
    const settled = async (world: ContractWorld, location: PullRequestLocation) => {
      let state = await world.pullRequests.getState(location);
      for (let reads = 1; (state.mergeStatus === 'queued' || state.mergeStatus === 'notSet') && reads < 20; reads += 1) {
        state = await world.pullRequests.getState(location);
      }
      return state;
    };

    it('keeps a merge status of succeeded when the target branch moves, until the merge is restarted, which then finds the conflict at the new head (bug 754)', async () => {
      const world = makeWorld();
      const location = world.openPullRequest();
      world.mergeCleanly(location, 'aaa111');
      const before = await world.pullRequests.getState(location);

      world.targetMoves(location, 'ccc333', ['README.md']);

      expect(await world.pullRequests.branchHead({ project: location.project, repo: location.repo, branch: 'main' })).toBe('ccc333');
      const stale = await world.pullRequests.getState(location);
      expect(stale).toMatchObject({ mergeStatus: 'succeeded', sourceCommit: 'aaa111' });
      expect(stale.targetCommit).not.toBe('ccc333');
      expect(stale.mergeCommit).toBe(before.mergeCommit);

      await world.pullRequests.restartMerge(location);

      expect(await settled(world, location)).toMatchObject({ mergeStatus: 'conflicts', sourceCommit: 'aaa111', targetCommit: 'ccc333' });
      expect(await world.pullRequests.listConflicts(location)).toEqual(['README.md']);
    });

    it('makes a new merge commit with the target branch at its new head when a restarted merge succeeds (bug 754)', async () => {
      const world = makeWorld();
      const location = world.openPullRequest();
      world.mergeCleanly(location, 'aaa111');
      const before = await world.pullRequests.getState(location);
      world.targetMoves(location, 'ddd444', []);

      await world.pullRequests.restartMerge(location);

      const after = await settled(world, location);
      expect(after).toMatchObject({ mergeStatus: 'succeeded', targetCommit: 'ddd444' });
      expect(after.mergeCommit).toEqual(expect.any(String));
      expect(after.mergeCommit).not.toBe(before.mergeCommit);
    });

    it('reads no head for a branch the repo does not have', async () => {
      const world = makeWorld();
      const location = world.openPullRequest();

      expect(await world.pullRequests.branchHead({ project: location.project, repo: location.repo, branch: 'no-such-branch' })).toBeNull();
    });

    it("puts a reply inside the thread, under the thread's first comment, and refuses one that names a comment the thread does not have", async () => {
      const world = makeWorld();
      const location = world.openPullRequest();
      const threadId = world.startThread(location, 'Ana', 'This is off by one.');
      const [listed] = await world.pullRequests.listOpenThreads(location);

      await world.pullRequests.replyToThread(location, { threadId, parentCommentId: listed!.firstCommentId, content: 'Changed.' });

      expect(listed).toMatchObject({ id: threadId, firstCommentId: expect.any(Number) });
      const [replied, ...others] = await world.pullRequests.listOpenThreads(location);
      expect(others).toEqual([]);
      expect(replied!.id).toBe(threadId);
      expect(replied!.comments.map((comment) => comment.text)).toEqual(['This is off by one.', 'Changed.']);
      expect(replied!.comments[0]!.author).toBe('Ana');
      await failure(world.pullRequests.replyToThread(location, { threadId, parentCommentId: 99, content: 'Lost.' }));
      expect((await world.pullRequests.listOpenThreads(location))[0]!.comments).toHaveLength(2);
    });

    describe('opening a pull request for a work item', () => {
      const opening = (world: ContractWorld, workItemId: number) => ({
        project: CONTRACT_PROJECT,
        repo: CONTRACT_REPO,
        sourceBranch: world.branchWithoutPullRequest(),
        targetBranch: 'main',
        title: 'Add the export button',
        description: 'What changed.',
        workItemId,
        draft: true,
      });

      it('links it to the work item, and says the link is there', async () => {
        const world = makeWorld();
        const item = world.addWorkItem(['factory:implement'], 'owner@example.com');

        const opened = await world.pullRequests.ensureOpen(opening(world, item));

        expect(opened).toMatchObject({ created: true, workItemLink: 'linked' });
        expect(world.pullRequestsLinkedTo(item)).toEqual([opened.id]);
      });

      it('adds the link itself when Azure DevOps created the pull request without it', async () => {
        const world = makeWorld();
        const item = world.addWorkItem(['factory:implement'], 'owner@example.com');
        world.dropPullRequestLinks();

        const opened = await world.pullRequests.ensureOpen(opening(world, item));

        expect(opened).toMatchObject({ created: true, workItemLink: 'added' });
        expect(world.pullRequestsLinkedTo(item)).toEqual([opened.id]);
      });

      it('still opens it when the link can be neither made nor added, and says so instead of failing', async () => {
        const world = makeWorld();
        const item = world.addWorkItem(['factory:implement'], 'owner@example.com');
        world.dropPullRequestLinks();
        world.refusePullRequestLinks();

        const opened = await world.pullRequests.ensureOpen(opening(world, item));

        expect(opened).toMatchObject({ created: true, workItemLink: 'failed' });
        expect(world.pullRequestsLinkedTo(item)).toEqual([]);
      });

      it('opens it into the branch asked for, which need not be main, and reads that branch as its target', async () => {
        const world = makeWorld();
        const item = world.addWorkItem(['factory:implement'], 'owner@example.com');

        const opened = await world.pullRequests.ensureOpen({ ...opening(world, item), targetBranch: 'feature/export' });

        expect(opened).toMatchObject({ created: true });
        expect((await world.pullRequests.getState({ project: CONTRACT_PROJECT, repo: CONTRACT_REPO, pullRequestId: opened.id })).targetBranch).toBe('feature/export');
      });

      it('completes it into the branch it targets with its work items left as they are: it reads as completed, and the work item keeps its State and its link', async () => {
        const world = makeWorld();
        const item = world.addWorkItem(['factory:implement'], 'owner@example.com');
        await world.workItems.setWorkItemState(CONTRACT_PROJECT, item, 'Active');
        const opened = await world.pullRequests.ensureOpen({ ...opening(world, item), targetBranch: 'feature/export' });
        const location = { project: CONTRACT_PROJECT, repo: CONTRACT_REPO, pullRequestId: opened.id };
        world.mergeCleanly(location, 'source-9');
        // Opened as a draft, which is published before it can be completed.
        await world.pullRequests.publish(location);

        const completed = await world.pullRequests.complete(location, { sourceCommit: 'source-9', transitionWorkItems: false, deleteSourceBranch: true });

        expect(completed).toMatchObject({ status: 'completed', targetBranch: 'feature/export', sourceCommit: 'source-9' });
        expect((await world.pullRequests.getState(location)).status).toBe('completed');
        expect((await world.workItems.getContext(CONTRACT_PROJECT, item)).state).toBe('Active');
        expect(world.pullRequestsLinkedTo(item)).toEqual([opened.id]);
      });

      it('refuses to complete it at a commit its branch was last merged before (409, TF401192), and leaves it active (bug 793, seen live with both credentials)', async () => {
        const world = makeWorld();
        const item = world.addWorkItem(['factory:implement'], 'owner@example.com');
        const opened = await world.pullRequests.ensureOpen({ ...opening(world, item), targetBranch: 'feature/export' });
        const location = { project: CONTRACT_PROJECT, repo: CONTRACT_REPO, pullRequestId: opened.id };
        world.mergeCleanly(location, 'source-9');
        await world.pullRequests.publish(location);
        world.mergeCleanly(location, 'source-10');

        const refused = await failure(world.pullRequests.complete(location, { sourceCommit: 'source-9', transitionWorkItems: false, deleteSourceBranch: true }));

        expect(refused).toBeInstanceOf(Error);
        expect(String(refused)).toContain('TF401192');
        expect(await world.pullRequests.getState(location)).toMatchObject({ status: 'active', sourceCommit: 'source-10' });
      });

      it('does not merge a completion sent before a push is taken into the pull request: it is refused, or answered active and never done (bug 793: as the app it was answered, with a token refused)', async () => {
        const world = makeWorld();
        const item = world.addWorkItem(['factory:implement'], 'owner@example.com');
        const opened = await world.pullRequests.ensureOpen({ ...opening(world, item), targetBranch: 'feature/export' });
        const location = { project: CONTRACT_PROJECT, repo: CONTRACT_REPO, pullRequestId: opened.id };
        world.mergeCleanly(location, 'source-9');
        await world.pullRequests.publish(location);
        world.sourcePushed(location, 'source-10');

        const answer = await world.pullRequests.complete(location, { sourceCommit: 'source-9', transitionWorkItems: false, deleteSourceBranch: true }).catch((error: unknown) => error);

        expect(answer instanceof Error || (answer as PullRequestState).status === 'active').toBe(true);
        expect((await world.pullRequests.getState(location)).status).toBe('active');
        world.mergeCleanly(location, 'source-10');
        expect(await world.pullRequests.getState(location)).toMatchObject({ status: 'active', sourceCommit: 'source-10' });
      });

      it('reads a pull request opened as a draft as one, refuses to complete it, and reads it as published once it is', async () => {
        const world = makeWorld();
        const item = world.addWorkItem(['factory:implement'], 'owner@example.com');
        const opened = await world.pullRequests.ensureOpen({ ...opening(world, item), targetBranch: 'feature/export' });
        const location = { project: CONTRACT_PROJECT, repo: CONTRACT_REPO, pullRequestId: opened.id };
        world.mergeCleanly(location, 'source-9');

        expect((await world.pullRequests.getState(location)).isDraft).toBe(true);
        const refused = await failure(world.pullRequests.complete(location, { sourceCommit: 'source-9', transitionWorkItems: false, deleteSourceBranch: true }));
        expect(refused).toBeInstanceOf(Error);
        expect((await world.pullRequests.getState(location)).status).toBe('active');

        await world.pullRequests.publish(location);
        // Publishing one that is published already changes nothing.
        await world.pullRequests.publish(location);

        expect(await world.pullRequests.getState(location)).toMatchObject({ status: 'active', isDraft: false });
      });

      it("writes an open pull request's description again, and leaves the rest of it as it was", async () => {
        const world = makeWorld();
        const item = world.addWorkItem(['factory:implement'], 'owner@example.com');
        const opened = await world.pullRequests.ensureOpen({ ...opening(world, item), targetBranch: 'main', description: 'First list.' });
        const location = { project: CONTRACT_PROJECT, repo: CONTRACT_REPO, pullRequestId: opened.id };
        expect(world.pullRequestDescription(location)).toBe('First list.');

        await world.pullRequests.updateDescription(location, 'Second list, with #12.');

        expect(world.pullRequestDescription(location)).toBe('Second list, with #12.');
        expect(await world.pullRequests.getState(location)).toMatchObject({ status: 'active', targetBranch: 'main' });
      });

      it('fails to write the description of a pull request that does not exist (404)', async () => {
        const world = makeWorld();

        expect(isGone(await failure(world.pullRequests.updateDescription(world.missingPullRequest(), 'A list.')))).toBe(true);
      });

      it('fails to complete a pull request that does not exist (404)', async () => {
        const world = makeWorld();

        expect(isGone(await failure(world.pullRequests.complete(world.missingPullRequest(), { sourceCommit: 'source-9', transitionWorkItems: false, deleteSourceBranch: false })))).toBe(true);
      });

      it('says nothing of the link of a pull request that was already open', async () => {
        const world = makeWorld();
        const item = world.addWorkItem(['factory:implement'], 'owner@example.com');
        const request = opening(world, item);
        const first = await world.pullRequests.ensureOpen(request);

        const again = await world.pullRequests.ensureOpen(request);

        expect(again).toEqual({ id: first.id, url: first.url, created: false });
      });
    });

    it('lists only open threads: one set to fixed and one posted as closed are not, a new one on a line is, with its place', async () => {
      const world = makeWorld();
      const location = world.openPullRequest();
      const fixed = world.startThread(location, 'Ana', 'Rename this.');
      const kept = world.startThread(location, 'Ben', 'Why a constant?');

      await world.pullRequests.setThreadStatus(location, fixed, 'fixed');
      await world.pullRequests.addThread(location, { content: 'A report, closed at once.', status: 'closed' });
      await world.pullRequests.addThread(location, { content: 'On a line.', filePath: 'src/list.ts', line: 3 });

      const open = await world.pullRequests.listOpenThreads(location);
      expect(open.map((thread) => thread.comments.map((comment) => comment.text))).toEqual([['Why a constant?'], ['On a line.']]);
      expect(open[0]!.id).toBe(kept);
      expect(open[1]).toMatchObject({ filePath: 'src/list.ts', line: 3 });
    });

    it("reads a run's failed steps in order, each with its job, its errors and the end of its log, as many as asked for (story 712)", async () => {
      const world = makeWorld();
      const run = world.addRun([
        {
          name: 'Desktop (Linux)',
          steps: [
            { name: 'Checkout', result: 'succeeded', log: ['Syncing repository'] },
            { name: 'Unit tests', result: 'failed', errors: ['Bash exited with code 101.'], log: ['running 3 tests', 'test parses ... ok', 'test saves ... FAILED', 'error: test failed, to rerun pass `--lib`'] },
            { name: 'Lint', result: 'skipped' },
          ],
        },
        { name: 'Desktop (Windows)', steps: [{ name: 'Build', result: 'failed', errors: ['The linker failed.'] }] },
        { name: 'Desktop (macOS)', steps: [{ name: 'Unit tests', result: 'failed', log: ['error: test failed'] }] },
      ]);

      expect(await world.builds.failedSteps(CONTRACT_PROJECT, run, { steps: 2, lines: 2 })).toEqual({
        total: 3,
        steps: [
          { step: 'Unit tests', job: 'Desktop (Linux)', errors: ['Bash exited with code 101.'], logTail: ['test saves ... FAILED', 'error: test failed, to rerun pass `--lib`'], logLines: 4, command: null },
          { step: 'Build', job: 'Desktop (Windows)', errors: ['The linker failed.'], logTail: [], logLines: 0, command: null },
        ],
      });
      expect(await world.builds.failedSteps(CONTRACT_PROJECT, world.addRun([{ name: 'Build', steps: [{ name: 'Test', result: 'succeeded', log: ['ok'] }] }]), { steps: 5, lines: 150 })).toEqual({ total: 0, steps: [] });
    });

    it("gives the command a failed step's log shows it ran, and none where the log shows only a generated script (bug 738)", async () => {
      // As the logs of build 551 (a `script:` step) and build 614 (a `bash:` step) read on 8 December 2026.
      const world = makeWorld();
      const run = world.addRun([
        {
          name: 'Tests',
          steps: [
            {
              name: 'Browser tests',
              result: 'failed',
              log: ['Generating script.', 'Script contents:', 'npm run test:browser', '========================== Starting Command Output ===========================', '[command]/usr/bin/bash --noprofile --norc /home/vsts/work/_temp/a2541fef-060c-449d-b430-6325ba8dfaa7.sh', '1 failed'],
            },
            {
              name: 'Smoke tests',
              result: 'failed',
              log: ['Generating script.', '[command]/usr/bin/bash -c pwd', '========================== Starting Command Output ===========================', '[command]/usr/bin/bash /home/vsts/work/_temp/a12dcf5a-2e95-41a0-80f6-d1d5bdbb60d5.sh', 'test failed'],
            },
          ],
        },
      ]);

      const read = await world.builds.failedSteps(CONTRACT_PROJECT, run, { steps: 5, lines: 1 });

      expect(read.steps.map((step) => [step.step, step.command, step.logTail])).toEqual([
        ['Browser tests', 'npm run test:browser', ['1 failed']],
        ['Smoke tests', null, ['test failed']],
      ]);
    });
  });
}
