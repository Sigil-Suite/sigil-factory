// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { isGone } from './pull-request-watch.js';
import {
  RevisionConflictError,
  type AccessGateway,
  type BuildGateway,
  type ChildWorkItemSource,
  type CodeSearchAnswer,
  type DiscoveryGateway,
  type PlanItemGateway,
  type PullRequestGateway,
  type PullRequestLocation,
  type PullRequestState,
  type StoryTextGateway,
  type TagAdder,
  type WorkItemContextSource,
  type WorkItemGateway,
  type WorkItemStateGateway,
} from './ports.js';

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
/** The project's own wiki, named for the project as it was called when the wiki was made: a project renamed since keeps it (seen live). */
export const CONTRACT_WIKI = { name: 'Contoso-Old.wiki', type: 'projectWiki' } as const;

/** A work item of any type, as `ContractWorld.addTyped` creates it. */
export interface ContractTyped {
  type: string;
  state: string;
  title: string;
  fields: Record<string, string | number | boolean>;
}

/** A stand-in for Azure DevOps: the gateways the factory uses, and what people do there. */
export interface ContractWorld {
  workItems: Pick<WorkItemGateway, 'getWorkItem' | 'setTags' | 'whoAddedTag' | 'addComment'> & Pick<WorkItemContextSource, 'getContext' | 'textAsOf'> & PlanItemGateway & WorkItemStateGateway & ChildWorkItemSource & StoryTextGateway;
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
  /**
   * The reader credential's check (`AccessGateway`): as the identity the gateways act as, which
   * can write, and as a reader that may only read, each signing in as `kind` does (a personal
   * access token, or a service principal's Entra token).
   */
  access: { writer: AccessGateway; reader: AccessGateway; kind: 'pat' | 'service-principal' };
  builds: Pick<BuildGateway, 'failedSteps'>;
  /**
   * A pipeline run finishes with these jobs, each with its steps in order. A step's log is given
   * as its lines, without the timestamp Azure DevOps starts each with. Returns the run's ID.
   */
  addRun(jobs: ContractRunJob[], about?: ContractRunAbout): number;
  /** What the discovery tools read, as the reader identity (story 897). */
  discovery: DiscoveryGateway;
  /**
   * A person pushes a commit to a branch of a repo of the project, holding exactly these files,
   * text by path from the root; a repo the project does not have is made. Returns the commit's ID.
   */
  commitFiles(repo: string, branch: string, files: Record<string, string>): string;
  /** A person tags a commit of a repo of the project. */
  tagCommit(repo: string, tag: string, commit: string): void;
  /** An administrator gives the reader identity no membership that lets it read this repo of the project, as one denied it in a project it may read. */
  hideFromReader(repo: string): void;
  /** A person writes a page of a wiki of the project, by its page path: the project's own wiki (`CONTRACT_WIKI`) unless another is named. The wiki is made if it is not there. */
  writeWikiPage(path: string, content: string, wiki?: { name: string; type: 'projectWiki' | 'codeWiki' }): void;
  /** A person opens a pull request in a repo of the project, and people write threads on it. Returns its ID. */
  publishPullRequest(repo: string, pull: ContractPullRequest): number;
  /** A person comments on a work item, in Markdown. */
  commentOn(id: number, author: string, markdown: string): void;
}

/** What a run is of, as `addRun` takes it: its pipeline, and the full ref it ran on. Left out, a pipeline of the project's, and no branch. */
export interface ContractRunAbout {
  pipeline?: { id: number; name: string };
  branch?: string;
}

/** A pull request as `publishPullRequest` opens it, with the threads people write on it, each comment after the first answering the one before. */
export interface ContractPullRequest {
  title: string;
  description: string;
  status: 'active' | 'completed' | 'abandoned';
  author: string;
  /** Its branch, and the branch it goes into (main when left out), without `refs/heads/`. */
  source: string;
  target?: string;
  threads?: { status: string; filePath?: string; line?: number; comments: { author: string; text: string }[] }[];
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

    it('reads no log of a failed step when no line is asked for, giving its errors alone (story 994)', async () => {
      const world = makeWorld();
      const run = world.addRun([{ name: 'Build', steps: [{ name: 'Unit tests', result: 'failed', errors: ['Bash exited with code 101.'], log: ['npm test', 'test saves ... FAILED'] }] }]);

      expect(await world.builds.failedSteps(CONTRACT_PROJECT, run, { steps: 5, lines: 0 })).toEqual({
        total: 1,
        steps: [{ step: 'Unit tests', job: 'Build', errors: ['Bash exited with code 101.'], logTail: [], logLines: 0, command: null }],
      });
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

    it("finds that the identity the gateways act as can write: its probes go past the scope, and it may write in the project, its repo and its work items (story 896, seen live 11 December 2026)", async () => {
      const { access, actingAs } = makeWorld();

      expect((await access.writer.whoAmI())?.id).toBe(actingAs.id);
      // An Entra token has no scopes, so an app's probes go past the scope as a full token's do: why an app is judged by its permissions.
      expect(await access.writer.writeScopes()).toEqual({ workItems: 'granted', code: 'granted', pullRequestThreads: 'granted', wiki: 'granted', builds: 'granted' });
      const permissions = await access.writer.writePermissions();
      expect(permissions).toContainEqual({ project: CONTRACT_PROJECT, repo: null, area: null, permission: 'Contribute' });
      expect(permissions).toContainEqual({ project: CONTRACT_PROJECT, repo: CONTRACT_REPO, area: null, permission: 'Contribute to pull requests' });
      expect(permissions).toContainEqual({ project: CONTRACT_PROJECT, repo: CONTRACT_REPO, area: null, permission: 'Force push (rewrite history, delete branches and tags)' });
      expect(permissions).toContainEqual({ project: CONTRACT_PROJECT, repo: null, area: null, permission: 'Edit work items in this node' });
      // A child area's work items count as the root's do.
      expect(permissions).toContainEqual({ project: CONTRACT_PROJECT, repo: null, area: 'Team', permission: 'Edit work items in this node' });
      expect(permissions).toContainEqual({ project: CONTRACT_PROJECT, repo: null, area: 'Team', permission: 'Edit work item comments in this node' });
      // And the project's own permissions.
      expect(permissions).toContainEqual({ project: CONTRACT_PROJECT, repo: null, area: null, permission: 'Delete and restore work items' });
      expect(permissions).toContainEqual({ project: CONTRACT_PROJECT, repo: null, area: null, permission: 'Start a build' });
    });

    it("finds that a reader may only read: no write permission anywhere, and a reader token's probes refused for want of a scope (not yet seen live)", async () => {
      const { access, actingAs } = makeWorld();

      const reader = await access.reader.whoAmI();
      expect(reader).not.toBeNull();
      expect(reader!.id).not.toBe(actingAs.id);
      expect(await access.reader.writePermissions()).toEqual([]);
      // An Entra token has no scopes: a reader app's probes go past the scope as any app's do (seen with the factory's own app), and only its permissions tell.
      const answer = access.kind === 'pat' ? 'refused' : 'granted';
      expect(await access.reader.writeScopes()).toEqual({ workItems: answer, code: answer, pullRequestThreads: answer, wiki: answer, builds: answer });
    });

    describe('what the discovery tools read (story 897)', () => {
      const DOCS = 'Contoso Docs';

      it("lists the project's repos, and every project's, each with its default branch", async () => {
        const world = makeWorld();
        world.commitFiles(DOCS, 'main', { 'README.md': 'Docs\n' });
        world.commitFiles(CONTRACT_REPO, 'main', { 'README.md': 'Web\n' });

        const inProject = await world.discovery.listRepos(CONTRACT_PROJECT);

        expect(inProject).toEqual([
          { project: CONTRACT_PROJECT, name: DOCS, defaultBranch: 'main' },
          { project: CONTRACT_PROJECT, name: CONTRACT_REPO, defaultBranch: 'main' },
        ]);
        expect(await world.discovery.listRepos(null)).toEqual(inProject);
      });

      it('reads a file at the default branch, a branch, a tag and a commit, and names the commit it read', async () => {
        const world = makeWorld();
        const first = world.commitFiles(DOCS, 'main', { 'docs/format.md': 'Version one\n' });
        const second = world.commitFiles(DOCS, 'main', { 'docs/format.md': 'Version two\nwith a second line\n' });
        const release = world.commitFiles(DOCS, 'release', { 'docs/format.md': 'Release\n' });
        world.tagCommit(DOCS, 'v1.0', first);
        const read = (ref: string | null) => world.discovery.readFile({ project: CONTRACT_PROJECT, repo: DOCS, path: 'docs/format.md', ref, maxBytes: 1_000 });
        const at = (kind: 'branch' | 'tag' | 'commit', name: string, commit: string) => ({ project: CONTRACT_PROJECT, repo: DOCS, path: '/docs/format.md', ref: { kind, name, commit } });

        expect(await read(null)).toEqual({ ...at('branch', 'main', second), kind: 'file', bytes: 31, text: 'Version two\nwith a second line\n' });
        expect(await read('release')).toEqual({ ...at('branch', 'release', release), kind: 'file', bytes: 8, text: 'Release\n' });
        expect(await read('refs/heads/release')).toMatchObject({ kind: 'file', ref: { kind: 'branch', name: 'release', commit: release } });
        expect(await read('v1.0')).toEqual({ ...at('tag', 'v1.0', first), kind: 'file', bytes: 12, text: 'Version one\n' });
        expect(await read(first)).toEqual({ ...at('commit', first, first), kind: 'file', bytes: 12, text: 'Version one\n' });
      });

      it('tells a path that is not there, a folder, a file too large and a ref that is none apart, and refuses a repo that is not there (404)', async () => {
        const world = makeWorld();
        const head = world.commitFiles(DOCS, 'main', { 'docs/format.md': 'Version one\n' });
        const read = (path: string, ref: string | null, maxBytes = 1_000) => world.discovery.readFile({ project: CONTRACT_PROJECT, repo: DOCS, path, ref, maxBytes });
        const main = { kind: 'branch', name: 'main', commit: head };

        expect(await read('docs/missing.md', null)).toEqual({ project: CONTRACT_PROJECT, repo: DOCS, path: '/docs/missing.md', ref: main, kind: 'missing' });
        expect(await read('docs', null)).toEqual({ project: CONTRACT_PROJECT, repo: DOCS, path: '/docs', ref: main, kind: 'folder' });
        expect(await read('docs/format.md', null, 4)).toEqual({ project: CONTRACT_PROJECT, repo: DOCS, path: '/docs/format.md', ref: main, kind: 'too-large', maxBytes: 4 });
        expect(await read('docs/format.md', 'no-such-branch')).toEqual({ kind: 'no-ref', project: CONTRACT_PROJECT, repo: DOCS, ref: 'no-such-branch' });
        // A commit ID the repo does not have is no ref of it either, for a file and a folder alike.
        expect(await read('docs/format.md', 'f'.repeat(40))).toEqual({ kind: 'no-ref', project: CONTRACT_PROJECT, repo: DOCS, ref: 'f'.repeat(40) });
        expect(await world.discovery.listFolder({ project: CONTRACT_PROJECT, repo: DOCS, path: '/', ref: 'f'.repeat(40) })).toEqual({ kind: 'no-ref', project: CONTRACT_PROJECT, repo: DOCS, ref: 'f'.repeat(40) });
        expect(isGone(await failure(world.discovery.readFile({ project: CONTRACT_PROJECT, repo: 'No Such Repo', path: 'README.md', ref: null, maxBytes: 1_000 })))).toBe(true);
        expect(isGone(await failure(world.discovery.listFolder({ project: CONTRACT_PROJECT, repo: 'No Such Repo', path: '/', ref: 'main' })))).toBe(true);
        expect(isGone(await failure(world.discovery.readFile({ project: CONTRACT_PROJECT, repo: 'No Such Repo', path: 'README.md', ref: head, maxBytes: 1_000 })))).toBe(true);
      });

      it('refuses a project that is not there, read and listed at a commit, which is read as given and not looked up first (404, seen live 11 December 2026)', async () => {
        const world = makeWorld();
        const head = world.commitFiles(DOCS, 'main', { 'README.md': 'Docs\n' });
        const elsewhere = { project: 'No Such Project', repo: DOCS, ref: head };

        // Never taken for a path or a commit that is not there: the agent is told it was refused, as the project's refusal.
        for (const refused of [await failure(world.discovery.readFile({ ...elsewhere, path: 'README.md', maxBytes: 1_000 })), await failure(world.discovery.listFolder({ ...elsewhere, path: '/' }))]) {
          expect(isGone(refused)).toBe(true);
          expect(refused).toMatchObject({ typeKey: 'ProjectDoesNotExistWithNameException', message: expect.stringContaining('TF200016') });
        }
      });

      it('neither lists nor reads nor finds a repo the reader identity has no membership that lets it read: it is refused as one that is not there (404) (not yet seen live)', async () => {
        const world = makeWorld();
        const head = world.commitFiles('Contoso Private', 'main', { 'secret.md': 'A private widget\n' });
        world.commitFiles(DOCS, 'main', { 'README.md': 'A public widget\n' });
        world.hideFromReader('Contoso Private');
        const names = async (project: string | null) => (await world.discovery.listRepos(project)).map((repo) => repo.name);

        expect(await names(CONTRACT_PROJECT)).toContain(DOCS);
        expect(await names(CONTRACT_PROJECT)).not.toContain('Contoso Private');
        expect(await names(null)).not.toContain('Contoso Private');
        for (const ref of [null, 'main', head]) {
          expect(isGone(await failure(world.discovery.readFile({ project: CONTRACT_PROJECT, repo: 'Contoso Private', path: 'secret.md', ref, maxBytes: 1_000 }))), String(ref)).toBe(true);
          expect(isGone(await failure(world.discovery.listFolder({ project: CONTRACT_PROJECT, repo: 'Contoso Private', path: '/', ref }))), String(ref)).toBe(true);
        }
        expect((await world.discovery.searchCode({ text: 'widget', top: 10 })).hits.map((hit) => hit.repo)).toEqual([DOCS]);
      });

      it('lists a folder one level down at a commit, folders first, and tells a file and a path that is not there apart', async () => {
        const world = makeWorld();
        const head = world.commitFiles(DOCS, 'main', { 'README.md': 'Docs\n', 'docs/format.md': 'Format\n', 'docs/api/v1.md': 'API\n' });
        const list = (path: string) => world.discovery.listFolder({ project: CONTRACT_PROJECT, repo: DOCS, path, ref: head });
        const at = (path: string) => ({ project: CONTRACT_PROJECT, repo: DOCS, path, ref: { kind: 'commit', name: head, commit: head } });

        expect(await list('/')).toEqual({
          ...at('/'),
          kind: 'folder',
          entries: [
            { path: '/docs', folder: true },
            { path: '/README.md', folder: false },
          ],
        });
        expect(await list('docs')).toEqual({
          ...at('/docs'),
          kind: 'folder',
          entries: [
            { path: '/docs/api', folder: true },
            { path: '/docs/format.md', folder: false },
          ],
        });
        expect(await list('README.md')).toEqual({ ...at('/README.md'), kind: 'file' });
        expect(await list('nowhere')).toEqual({ ...at('/nowhere'), kind: 'missing' });
      });

      it("searches the code on the repos' default branches, in a repo or the whole project, with each file's branch, commit and matches", async () => {
        const world = makeWorld();
        const docs = world.commitFiles(DOCS, 'main', { 'docs/widgets.md': 'A Widget is a widget.\n', 'docs/other.md': 'Nothing here.\n' });
        const web = world.commitFiles(CONTRACT_REPO, 'main', { 'src/widget.ts': 'export const widget = 1;\n' });
        const byPath = (answer: CodeSearchAnswer) => ({ ...answer, hits: [...answer.hits].sort((a, b) => a.path.localeCompare(b.path)) });

        expect(await world.discovery.searchCode({ text: 'widget', project: CONTRACT_PROJECT, repo: DOCS, top: 10 })).toEqual({
          total: 1,
          infoCode: 0,
          hits: [{ project: CONTRACT_PROJECT, repo: DOCS, path: '/docs/widgets.md', branch: 'main', commit: docs, matches: 2 }],
        });
        expect(byPath(await world.discovery.searchCode({ text: 'widget', project: CONTRACT_PROJECT, top: 10 }))).toEqual({
          total: 2,
          infoCode: 0,
          hits: [
            { project: CONTRACT_PROJECT, repo: DOCS, path: '/docs/widgets.md', branch: 'main', commit: docs, matches: 2 },
            { project: CONTRACT_PROJECT, repo: CONTRACT_REPO, path: '/src/widget.ts', branch: 'main', commit: web, matches: 1 },
          ],
        });
        expect(await world.discovery.searchCode({ text: 'gadget', project: CONTRACT_PROJECT, top: 10 })).toEqual({ total: 0, infoCode: 0, hits: [] });
      });

      it('searches work items by their title and description, giving each one found with the passages that matched, without the highlighting', async () => {
        const world = makeWorld();
        const found = world.addTyped({ type: 'Feature', state: 'New', title: 'Gizmo export', fields: { 'System.Description': '<div>Export every gizmo as CSV</div>' } });
        world.addTyped({ type: 'Bug', state: 'New', title: 'Unrelated', fields: { 'System.Description': '<div>Nothing to see</div>' } });

        const answer = await world.discovery.searchWorkItems({ text: 'gizmo', project: CONTRACT_PROJECT, top: 10 });

        expect(answer).toMatchObject({ total: 1, infoCode: 0, hits: [{ id: found, project: CONTRACT_PROJECT, type: 'Feature', state: 'New', title: 'Gizmo export' }] });
        expect(answer.hits[0]!.highlights).toContain('Gizmo export');
        expect(answer.hits[0]!.highlights.join(' ')).not.toMatch(/highlighthit/);
      });

      it('reads a work item whole by its ID alone, as a related item is read, with its links and what they lead to, and refuses one that is not there (404)', async () => {
        const world = makeWorld();
        const spec = world.addTyped({
          type: 'Requirement',
          state: 'Agreed',
          title: 'Export format',
          fields: { 'System.Description': '<div>Rows are comma separated</div>', 'Microsoft.VSTS.Common.AcceptanceCriteria': '<div>A header row</div>', 'Custom.RequirementID': '4.2' },
        });
        const other = world.addTyped({ type: 'User Story', state: 'Active', title: 'Write the exporter', fields: {} });
        world.link(spec, other);

        const read = await world.discovery.readWorkItem(spec);

        expect(read).toMatchObject({
          id: spec,
          project: CONTRACT_PROJECT,
          type: 'Requirement',
          state: 'Agreed',
          stateCategory: 'InProgress',
          title: 'Export format',
          attributes: [{ name: 'Requirement ID', value: '4.2' }],
          fields: [
            { name: 'Description', text: 'Rows are comma separated' },
            { name: 'Acceptance Criteria', text: 'A header row' },
          ],
          links: [{ relation: 'Related', id: other, title: 'Write the exporter', type: 'User Story', state: 'Active' }],
        });
        expect(read.links[0]!.url).toMatch(new RegExp(`/_apis/wit/workItems/${other}$`, 'i'));
        expect(read.rev).toBeGreaterThan(0);
        world.deleteWorkItem(other);
        expect(isGone(await failure(world.discovery.readWorkItem(other)))).toBe(true);
      });

      it("searches the wikis' pages, each by the page path a page is read by, and reads the project's own wiki found by its type, a page with the pages under it, and a code wiki's page (story 994, seen live 12 December 2026)", async () => {
        const world = makeWorld();
        world.writeWikiPage('/Design', '# Design\nEach Feature has a page.');
        world.writeWikiPage('/Design/Export format - v2', 'Rows are tab separated.\nA gizmo per row.');
        world.writeWikiPage('/Design/Import', 'Rows are read as they are.');
        world.writeWikiPage('/Contributing', 'Run the tests.');
        world.writeWikiPage('/API/Gizmos', 'A gizmo has an ID.', { name: 'Contoso Web API', type: 'codeWiki' });

        const found = await world.discovery.searchWiki({ text: 'gizmo', project: CONTRACT_PROJECT, top: 10 });
        const byPath = [...found.hits].sort((a, b) => a.path.localeCompare(b.path));

        expect(found).toMatchObject({ total: 2, infoCode: 0 });
        expect(byPath.map((hit) => [hit.project, hit.wiki, hit.path])).toEqual([
          [CONTRACT_PROJECT, 'Contoso Web API', '/API/Gizmos'],
          [CONTRACT_PROJECT, CONTRACT_WIKI.name, '/Design/Export format - v2'],
        ]);
        expect(byPath[1]!.highlights.join(' ')).toContain('A gizmo per row.');
        expect(byPath.flatMap((hit) => hit.highlights).join(' ')).not.toMatch(/highlighthit/);
        // A page is read by the path search gave it, in the project's own wiki when none is named.
        expect(await world.discovery.readWikiPage({ project: CONTRACT_PROJECT, wiki: null, path: byPath[1]!.path })).toEqual({ kind: 'page', project: CONTRACT_PROJECT, wiki: CONTRACT_WIKI.name, path: '/Design/Export format - v2', content: 'Rows are tab separated.\nA gizmo per row.', subPages: [] });
        expect(await world.discovery.readWikiPage({ project: CONTRACT_PROJECT, wiki: null, path: 'Design' })).toEqual({ kind: 'page', project: CONTRACT_PROJECT, wiki: CONTRACT_WIKI.name, path: '/Design', content: '# Design\nEach Feature has a page.', subPages: ['/Design/Export format - v2', '/Design/Import'] });
        // The root is no page of its own: it lists the top pages.
        expect(await world.discovery.readWikiPage({ project: CONTRACT_PROJECT, wiki: null, path: '/' })).toMatchObject({ kind: 'page', path: '/', content: '', subPages: ['/Design', '/Contributing'] });
        expect(await world.discovery.readWikiPage({ project: CONTRACT_PROJECT, wiki: 'Contoso Web API', path: '/API/Gizmos' })).toMatchObject({ kind: 'page', wiki: 'Contoso Web API', content: 'A gizmo has an ID.' });
      });

      it('tells a wiki page that is not there and a project with no wiki of its own apart, and refuses a wiki that is not there (404) (story 994, seen live 12 December 2026)', async () => {
        const world = makeWorld();
        world.writeWikiPage('/API/Gizmos', 'A gizmo has an ID.', { name: 'Contoso Web API', type: 'codeWiki' });

        expect(await world.discovery.readWikiPage({ project: CONTRACT_PROJECT, wiki: null, path: '/Design' })).toEqual({ kind: 'no-wiki', project: CONTRACT_PROJECT, wikis: ['Contoso Web API'] });
        expect(await world.discovery.readWikiPage({ project: CONTRACT_PROJECT, wiki: 'Contoso Web API', path: '/Nowhere' })).toEqual({ kind: 'missing', project: CONTRACT_PROJECT, wiki: 'Contoso Web API', path: '/Nowhere' });
        const refused = await failure(world.discovery.readWikiPage({ project: CONTRACT_PROJECT, wiki: 'No Such Wiki', path: '/' }));
        expect(isGone(refused)).toBe(true);
        expect(refused).toMatchObject({ typeKey: 'WikiNotFoundException' });
      });

      it("lists the project's pipeline runs newest first, of a pipeline, on a branch and of a result, and reads one with its failed steps, and refuses one that is not there (404) (story 994, seen live 12 December 2026)", async () => {
        const world = makeWorld();
        const web = { id: 1, name: 'Contoso Web CI' };
        const docs = { id: 3, name: 'Contoso Docs CI' };
        const passed = world.addRun([{ name: 'Build', steps: [{ name: 'Test', result: 'succeeded', log: ['ok'] }] }], { pipeline: web, branch: 'refs/heads/main' });
        const failed = world.addRun([{ name: 'Build', steps: [{ name: 'Test', result: 'failed', errors: ['Bash exited with code 1.'], log: ['npm test', '1 failed'] }] }], { pipeline: web, branch: 'refs/heads/main' });
        const other = world.addRun([{ name: 'Build', steps: [{ name: 'Lint', result: 'succeeded' }] }], { pipeline: docs, branch: 'refs/pull/7/merge' });
        const ids = async (query: { pipeline?: number; branch?: string; result?: string }) =>
          (await world.discovery.listPipelineRuns({ project: CONTRACT_PROJECT, pipeline: query.pipeline ?? null, branch: query.branch ?? null, result: query.result ?? null, top: 10 })).map((run) => run.id);

        expect(await ids({})).toEqual([other, failed, passed]);
        expect(await ids({ pipeline: web.id })).toEqual([failed, passed]);
        expect(await ids({ branch: 'refs/pull/7/merge' })).toEqual([other]);
        expect(await ids({ result: 'failed' })).toEqual([failed]);
        const [listed] = await world.discovery.listPipelineRuns({ project: CONTRACT_PROJECT, pipeline: web.id, branch: null, result: 'failed', top: 10 });
        expect(listed).toMatchObject({ id: failed, pipeline: web, status: 'completed', result: 'failed', branch: 'refs/heads/main' });
        expect(listed!.number).not.toBe('');
        expect(Date.parse(listed!.queued ?? '')).toBeLessThanOrEqual(Date.parse(listed!.finished ?? ''));

        expect(await world.discovery.readPipelineRun({ project: CONTRACT_PROJECT, run: failed, steps: 5, lines: 1 })).toEqual({
          ...listed,
          failed: { total: 1, steps: [{ step: 'Test', job: 'Build', errors: ['Bash exited with code 1.'], logTail: ['1 failed'], logLines: 2, command: null }] },
          refused: [],
        });
        expect((await world.discovery.readPipelineRun({ project: CONTRACT_PROJECT, run: passed, steps: 5, lines: 1 })).failed).toEqual({ total: 0, steps: [] });
        const refused = await failure(world.discovery.readPipelineRun({ project: CONTRACT_PROJECT, run: 999_999, steps: 5, lines: 1 }));
        expect(isGone(refused)).toBe(true);
        expect(refused).toMatchObject({ typeKey: 'BuildNotFoundException' });
      });

      it("lists a repo's pull requests newest first, of a status and with any of some words in the title, and reads one with its whole description and the threads people wrote, and refuses one that is not there (404) (story 994, seen live 12 December 2026)", async () => {
        const world = makeWorld();
        // Longer than the 400 characters a list gives of a description.
        const description = `Exports rows as CSV. ${'Each row is one gizmo. '.repeat(30)}`;
        const done = world.publishPullRequest(CONTRACT_REPO, {
          title: 'Export gizmos as CSV',
          description,
          status: 'completed',
          author: 'Ana Author',
          source: 'feature/export',
          threads: [
            { status: 'fixed', filePath: 'src/export.ts', line: 12, comments: [{ author: 'Ben Reviewer', text: 'Quote the fields.' }, { author: 'Ana Author', text: 'Done.' }] },
            { status: 'closed', comments: [{ author: 'Ben Reviewer', text: 'Tab separated next time?' }] },
          ],
        });
        const open = world.publishPullRequest(CONTRACT_REPO, { title: 'Import gizmos', description: 'Reads CSV.', status: 'active', author: 'Ana Author', source: 'feature/import' });
        const ids = async (status: 'active' | 'completed' | 'abandoned' | 'all', title: string | null = null) => (await world.discovery.listPullRequests({ project: CONTRACT_PROJECT, repo: CONTRACT_REPO, status, title, top: 10 })).map((pull) => pull.id);

        expect(await ids('all')).toEqual([open, done]);
        expect(await ids('active')).toEqual([open]);
        expect(await ids('completed')).toEqual([done]);
        // Any one of the words, whole, in any case and order: a part of a word finds nothing.
        expect(await ids('all', 'EXPORT')).toEqual([done]);
        expect(await ids('all', 'csv gizmos')).toEqual([open, done]);
        expect(await ids('all', 'nothing export')).toEqual([done]);
        expect(await ids('all', 'expo')).toEqual([]);
        expect(await ids('all', 'nothing like it')).toEqual([]);

        const read = await world.discovery.readPullRequest({ project: CONTRACT_PROJECT, repo: CONTRACT_REPO, id: done });
        expect(read).toMatchObject({ id: done, project: CONTRACT_PROJECT, repo: CONTRACT_REPO, title: 'Export gizmos as CSV', status: 'completed', isDraft: false, author: 'Ana Author', source: 'feature/export', target: 'main', description });
        expect(read.closed).not.toBeNull();
        expect(read.threads.map(({ id: _id, ...thread }) => thread)).toEqual([
          { status: 'fixed', filePath: '/src/export.ts', line: 12, comments: [{ author: 'Ben Reviewer', text: 'Quote the fields.' }, { author: 'Ana Author', text: 'Done.' }] },
          { status: 'closed', filePath: null, line: null, comments: [{ author: 'Ben Reviewer', text: 'Tab separated next time?' }] },
        ]);
        const refused = await failure(world.discovery.readPullRequest({ project: CONTRACT_PROJECT, repo: CONTRACT_REPO, id: 999 }));
        expect(isGone(refused)).toBe(true);
      });

      it("reads a work item's comments by its ID alone, newest first, the factory's and people's, as many as asked, with how many it has (story 994, seen live 12 December 2026)", async () => {
        const world = makeWorld();
        const item = world.addWorkItem([], 'owner@example.com');
        world.commentOn(item, 'Ana Author', 'Rows are **comma** separated.');
        world.commentOn(item, 'Ben Reviewer', 'Decided: tab separated.');
        await world.workItems.addComment(CONTRACT_PROJECT, item, 'The plan is ready.');

        const read = await world.discovery.readWorkItemComments(item, 2);

        expect(read).toMatchObject({ id: item, project: CONTRACT_PROJECT, total: 3 });
        expect(read.comments.map((comment) => comment.author)).toEqual(['Sigil Factory', 'Ben Reviewer']);
        expect(read.comments[0]!.text).toContain('The plan is ready.');
        expect(read.comments[1]!.text).toBe('Decided: tab separated.');
        expect((await world.discovery.readWorkItemComments(item, 10)).comments.at(-1)!.text).toBe('Rows are **comma** separated.');
        world.deleteWorkItem(item);
        expect(isGone(await failure(world.discovery.readWorkItemComments(item, 10)))).toBe(true);
      });

      it('reads a work item as it was at an earlier revision and at its latest, and refuses a revision it never had (404) (story 898)', async () => {
        const world = makeWorld();
        const spec = world.addWorkItem([], 'owner@example.com');
        world.editStory(spec, { description: ['Rows are comma separated'] }, 'ana@example.com');
        const first = await world.discovery.readWorkItem(spec);
        world.editStory(spec, { description: ['Rows are tab separated'] }, 'ana@example.com');
        world.moveTo(spec, 'Active', 'ana@example.com');
        const now = await world.discovery.readWorkItem(spec);

        expect(now.rev).toBeGreaterThan(first.rev);
        expect(await world.discovery.readWorkItemAt(spec, first.rev)).toMatchObject({ id: spec, rev: first.rev, project: CONTRACT_PROJECT, title: first.title, state: 'New', fields: [{ name: 'Description', text: 'Rows are comma separated' }] });
        expect(await world.discovery.readWorkItemAt(spec, now.rev)).toMatchObject({ id: spec, rev: now.rev, state: 'Active', fields: [{ name: 'Description', text: 'Rows are tab separated' }] });
        expect(isGone(await failure(world.discovery.readWorkItemAt(spec, now.rev + 1)))).toBe(true);
      });
    });
  });
}
