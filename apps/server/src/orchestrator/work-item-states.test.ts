// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { PROCESS_TYPES, typeAnswer, type TypeDefinition } from '../ado/process-shapes.js';
import { typeStatesOf } from '../ado/type-states.js';
import { createLogger } from '../logger.js';
import { FakeWorkItemGateway } from './fakes.js';
import { activeStateOf, AGILE_STATES, categoryOf, firstStateIn, goalStateOf, isResolvedState, markStarted, moveWorkItem, resolvedStateOf, STATE_CATEGORIES, stateNotSetComment, stateOnStart, stateToward } from './work-item-states.js';

const PROJECT = 'Contoso Labs';
const statesOf = (process: readonly TypeDefinition[], type: string) => typeStatesOf(typeAnswer(process, type));

describe('categoryOf and firstStateIn', () => {
  it("reads a State's category from its type, without regard to case, and none for a State the type does not have", () => {
    const story = statesOf(PROCESS_TYPES.agile, 'User Story');

    expect(categoryOf(story, 'New')).toBe('Proposed');
    expect(categoryOf(story, ' resolved ')).toBe('InProgress');
    expect(categoryOf(statesOf(PROCESS_TYPES.agile, 'Bug'), 'Resolved')).toBe('Resolved');
    expect(categoryOf(story, 'Committed')).toBeNull();
    expect(categoryOf(story, '')).toBeNull();
  });

  it("names the first State of a category as the process writes it, and none where the type has no State there", () => {
    const item = statesOf(PROCESS_TYPES.scrum, 'Product Backlog Item');

    expect(firstStateIn(item, STATE_CATEGORIES.proposed)).toBe('New');
    expect(firstStateIn(item, STATE_CATEGORIES.inProgress)).toBe('Committed');
    expect(firstStateIn(item, STATE_CATEGORIES.completed)).toBe('Done');
    expect(firstStateIn(item, STATE_CATEGORIES.resolved)).toBeNull();
    expect(firstStateIn(statesOf(PROCESS_TYPES.agile, 'Task'), STATE_CATEGORIES.resolved)).toBeNull();
    expect(firstStateIn(statesOf(PROCESS_TYPES.agile, 'Feature'), STATE_CATEGORIES.completed)).toBe('Closed');
  });

  it("judges a type whose States are not known by the Agile process's", () => {
    expect(AGILE_STATES.map((state) => state.name)).toEqual(['New', 'Active', 'Resolved', 'Closed', 'Removed']);
    expect(categoryOf([], 'Active')).toBe('InProgress');
    expect(categoryOf([], 'Resolved')).toBe('InProgress');
    expect(firstStateIn([], STATE_CATEGORIES.resolved)).toBeNull();
    expect(resolvedStateOf([])).toBe('Resolved');
    expect(firstStateIn([], STATE_CATEGORIES.completed)).toBe('Closed');
  });
});

describe("a type's Resolved State (bug 690)", () => {
  it.each([
    ['an Agile User Story, whose Resolved is in the InProgress category', PROCESS_TYPES.agile, 'User Story', 'Resolved'],
    ['an Agile Feature, likewise', PROCESS_TYPES.agile, 'Feature', 'Resolved'],
    ['an Agile Bug, whose Resolved is in the Resolved category', PROCESS_TYPES.agile, 'Bug', 'Resolved'],
    ['a CMMI Requirement', PROCESS_TYPES.cmmi, 'Requirement', 'Resolved'],
  ] as const)('is found for %s', (_what, process, type, wanted) => {
    expect(resolvedStateOf(statesOf(process, type))).toBe(wanted);
  });

  it.each([
    ['a Scrum Product Backlog Item', PROCESS_TYPES.scrum, 'Product Backlog Item'],
    ['an Agile Task', PROCESS_TYPES.agile, 'Task'],
    ['a Basic Issue', PROCESS_TYPES.basic, 'Issue'],
    ["Sigil's Requirement", PROCESS_TYPES.sigil, 'Requirement'],
  ] as const)('is none for %s, which has no such State', (_what, process, type) => {
    expect(resolvedStateOf(statesOf(process, type))).toBeNull();
  });

  it('takes the first State of the Resolved category over one named Resolved, as the process writes it', () => {
    const states = [
      { name: 'New', category: 'Proposed' },
      { name: 'Resolved', category: 'InProgress' },
      { name: 'Fixed', category: 'Resolved' },
      { name: 'Verified', category: 'Resolved' },
      { name: 'Closed', category: 'Completed' },
    ];
    expect(resolvedStateOf(states)).toBe('Fixed');
    expect(resolvedStateOf([{ name: 'RESOLVED', category: 'InProgress' }])).toBe('RESOLVED');
  });

  it.each(['Proposed', 'Completed', 'Removed'])('does not take a State named Resolved in the %s category', (category) => {
    expect(resolvedStateOf([{ name: 'Active', category: 'InProgress' }, { name: 'Resolved', category }])).toBeNull();
  });

  it("tells whether a work item is Resolved now by its type's Resolved State, without regard to case", () => {
    const story = statesOf(PROCESS_TYPES.agile, 'User Story');
    expect(isResolvedState(story, 'Resolved')).toBe(true);
    expect(isResolvedState(story, ' resolved ')).toBe(true);
    expect(['New', 'Active', 'Closed', 'Removed'].map((state) => isResolvedState(story, state))).toEqual([false, false, false, false]);
    expect(isResolvedState(statesOf(PROCESS_TYPES.agile, 'Bug'), 'Resolved')).toBe(true);
    expect(isResolvedState(statesOf(PROCESS_TYPES.scrum, 'Product Backlog Item'), 'Committed')).toBe(false);
    expect(isResolvedState([], 'Resolved')).toBe(true);
  });

  it('takes an item in any State of the Resolved category for Resolved, while the State to move to stays the first of them', () => {
    const states = [
      { name: 'New', category: 'Proposed' },
      { name: 'Active', category: 'InProgress' },
      { name: 'Fixed', category: 'Resolved' },
      { name: 'Verified', category: 'Resolved' },
      { name: 'Closed', category: 'Completed' },
    ];
    expect(resolvedStateOf(states)).toBe('Fixed');
    expect(['Fixed', 'Verified', 'verified'].map((state) => isResolvedState(states, state))).toEqual([true, true, true]);
    expect(['New', 'Active', 'Closed'].map((state) => isResolvedState(states, state))).toEqual([false, false, false]);
    expect(stateToward(states, 'Verified', 'resolved')).toEqual({ already: 'Verified' });
    expect(stateToward(states, 'Verified', 'active')).toEqual({ to: 'Active' });
  });

  it("names the State in progress a work item goes back to, which is never the type's Resolved State", () => {
    expect(activeStateOf(statesOf(PROCESS_TYPES.agile, 'Feature'))).toBe('Active');
    expect(activeStateOf(statesOf(PROCESS_TYPES.scrum, 'Product Backlog Item'))).toBe('Committed');
    expect(activeStateOf([{ name: 'Resolved', category: 'InProgress' }, { name: 'Doing', category: 'InProgress' }])).toBe('Doing');
    expect(activeStateOf(statesOf(PROCESS_TYPES.custom, 'Spec'))).toBeNull();
  });
});

describe('stateToward', () => {
  const feature = statesOf(PROCESS_TYPES.agile, 'Feature');

  it('moves an Agile Feature that is Active to Resolved, and one that is Resolved back to Active', () => {
    expect(stateToward(feature, 'Active', 'resolved')).toEqual({ to: 'Resolved' });
    expect(stateToward(feature, 'Resolved', 'active')).toEqual({ to: 'Active' });
    expect(stateToward(feature, 'Resolved', 'closed')).toEqual({ to: 'Closed' });
  });

  it('leaves one that is there already, as it is written', () => {
    expect(stateToward(feature, 'resolved', 'resolved')).toEqual({ already: 'resolved' });
    expect(stateToward(feature, 'Active', 'active')).toEqual({ already: 'Active' });
    expect(stateToward(feature, 'Closed', 'closed')).toEqual({ already: 'Closed' });
  });

  it('names the State each goal moves to', () => {
    expect((['active', 'resolved', 'closed'] as const).map((goal) => goalStateOf(feature, goal))).toEqual(['Active', 'Resolved', 'Closed']);
    expect((['active', 'resolved', 'closed'] as const).map((goal) => goalStateOf(statesOf(PROCESS_TYPES.scrum, 'Product Backlog Item'), goal))).toEqual(['Committed', null, 'Done']);
  });

  it('says a type has no State to move to', () => {
    expect(stateToward(statesOf(PROCESS_TYPES.scrum, 'Product Backlog Item'), 'Committed', 'resolved')).toEqual({ none: true });
    expect(stateToward(statesOf(PROCESS_TYPES.custom, 'Spec'), 'Open', 'active')).toEqual({ none: true });
    expect(stateToward([{ name: 'Open', category: 'Proposed' }], 'Open', 'closed')).toEqual({ none: true });
  });
});

describe('stateOnStart', () => {
  it.each([
    ['a New User Story', PROCESS_TYPES.agile, 'User Story', 'New', 'Active'],
    ['a New Bug', PROCESS_TYPES.agile, 'Bug', 'New', 'Active'],
    ['a New Feature', PROCESS_TYPES.agile, 'Feature', 'New', 'Active'],
    ['a Basic Issue still to do', PROCESS_TYPES.basic, 'Issue', 'To Do', 'Doing'],
    ['a New Product Backlog Item', PROCESS_TYPES.scrum, 'Product Backlog Item', 'New', 'Committed'],
    ['an Approved Product Backlog Item, which is still proposed', PROCESS_TYPES.scrum, 'Product Backlog Item', 'Approved', 'Committed'],
    ['a Proposed CMMI Requirement', PROCESS_TYPES.cmmi, 'Requirement', 'Proposed', 'Active'],
    ["a Draft Requirement of Sigil's process", PROCESS_TYPES.sigil, 'Requirement', 'draft', 'Agreed'],
  ] as const)("moves %s to its type's first State in progress", (_what, process, type, current, wanted) => {
    expect(stateOnStart(current, statesOf(process, type))).toBe(wanted);
  });

  it.each(['Active', 'Resolved', 'Closed', 'Removed'])('leaves a User Story that is %s alone', (current) => {
    expect(stateOnStart(current, statesOf(PROCESS_TYPES.agile, 'User Story'))).toBeNull();
  });

  it('leaves alone a work item in a State its type does not list, and one whose type has no State in progress', () => {
    expect(stateOnStart('Triaged', statesOf(PROCESS_TYPES.agile, 'Bug'))).toBeNull();
    expect(stateOnStart('', statesOf(PROCESS_TYPES.agile, 'Bug'))).toBeNull();
    // A Spec is Open, Signed Off or Withdrawn: nothing in progress.
    expect(stateOnStart('Open', statesOf(PROCESS_TYPES.custom, 'Spec'))).toBeNull();
  });

  it("goes by Agile's names for a type whose States are not known: New to Active, and anything else left alone", () => {
    expect(stateOnStart('New', [])).toBe('Active');
    expect(stateOnStart('new', [])).toBe('Active');
    expect(stateOnStart('To Do', [])).toBeNull();
    expect(stateOnStart('Active', [])).toBeNull();
  });
});

describe('stateNotSetComment', () => {
  it("says which State was not set, under the deployment's name, with what Azure DevOps answered and what to do", () => {
    expect(stateNotSetComment('Sigil Factory', 'Active', 'Azure DevOps PATCH wit/workitems/42 failed with 400: TF401320: Rule Error for field State.')).toBe(
      'Sigil Factory could not move this work item to **Active**, and went on with its work without that.\n\nAzure DevOps PATCH wit/workitems/42 failed with 400: TF401320: Rule Error for field State.\n\nIf the work item should be Active, set its State by hand.',
    );
  });

  it("writes a name and a State with Markdown's characters in them as text", () => {
    expect(stateNotSetComment('Acme *Bot*', 'In_Review', 'No.')).toContain('Acme \\*Bot\\* could not move this work item to **In\\_Review**');
  });
});

describe('moveWorkItem', () => {
  const logged = () => {
    const lines: Record<string, unknown>[] = [];
    return { lines, log: createLogger('info', { write: (line: string) => lines.push(JSON.parse(line) as Record<string, unknown>) }) };
  };
  const world = (type = 'User Story') => {
    const gateway = new FakeWorkItemGateway();
    gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:implementing'], type });
    return gateway;
  };

  it('moves the work item, and says where it left it', async () => {
    const gateway = world('Feature');
    const { lines, log } = logged();

    const outcome = await moveWorkItem(gateway, { project: PROJECT, id: 42, state: 'Active', name: 'Sigil Factory' }, log);

    expect(outcome).toEqual({ moved: true, state: 'Active', rev: 2 });
    expect(gateway.stateOf(PROJECT, 42)).toBe('Active');
    expect(gateway.comments).toEqual([]);
    expect(lines.map((line) => line.msg)).toEqual(['moved the work item to the State']);
  });

  it("comments on a State the type does not have, leaves the work item as it was, and does not throw", async () => {
    const gateway = world();
    const { lines, log } = logged();

    const outcome = await moveWorkItem(gateway, { project: PROJECT, id: 42, state: 'Committed', name: 'Acme Bot' }, log);

    const refusal = 'TF401320: Rule Error for field State. Error code: Required, InvalidListValue. The value Committed is not a state of User Story.';
    expect(outcome).toEqual({ moved: false, error: refusal });
    expect(gateway.stateOf(PROJECT, 42)).toBe('New');
    expect(gateway.comments).toEqual([{ id: 42, markdown: stateNotSetComment('Acme Bot', 'Committed', refusal) }]);
    expect(lines.map((line) => [line.level, line.msg])).toEqual([[40, 'the work item could not be moved to the State; the work goes on without it']]);
  });

  it('comments on a move that fails any other way, as on one refused', async () => {
    const gateway = world();
    gateway.setWorkItemState = async () => {
      throw new Error('Azure DevOps PATCH wit/workitems/42 timed out: no answer within 60 seconds');
    };

    const outcome = await moveWorkItem(gateway, { project: PROJECT, id: 42, state: 'Active', name: 'Sigil Factory' }, logged().log);

    expect(outcome).toEqual({ moved: false, error: 'Azure DevOps PATCH wit/workitems/42 timed out: no answer within 60 seconds' });
    expect(gateway.comments.map((comment) => comment.markdown)).toEqual([expect.stringContaining('timed out: no answer within 60 seconds')]);
  });

  it('logs a comment that cannot be posted either, and still does not throw', async () => {
    const gateway = world();
    gateway.refuseStateChanges = 'A rule of the process refused the change.';
    gateway.addComment = async () => {
      throw new Error('Azure DevOps is unavailable');
    };
    const { lines, log } = logged();

    const outcome = await moveWorkItem(gateway, { project: PROJECT, id: 42, state: 'Active', name: 'Sigil Factory' }, log);

    expect(outcome).toEqual({ moved: false, error: 'A rule of the process refused the change.' });
    expect(lines.map((line) => line.msg)).toEqual(['the work item could not be moved to the State; the work goes on without it', 'could not post the comment saying the State was not set']);
  });
});

describe('markStarted', () => {
  const log = createLogger('silent');
  const world = (item: { type?: string; state?: string } = {}) => {
    const gateway = new FakeWorkItemGateway();
    gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:implementing'], ...item });
    return gateway;
  };
  const start = (gateway: FakeWorkItemGateway, type = 'User Story') => markStarted(gateway, { project: PROJECT, id: 42, type, state: gateway.stateOf(PROJECT, 42) }, 'Sigil Factory', log);

  it('moves a New User Story to Active once: the second time it is no longer New, and is left alone', async () => {
    const gateway = world();

    expect(await start(gateway)).toEqual({ moved: true, state: 'Active', rev: 2 });
    expect(await start(gateway)).toBeNull();

    expect(gateway.stateOf(PROJECT, 42)).toBe('Active');
    expect((await gateway.changes(PROJECT, 42)).filter((change) => change.state !== null).map((change) => change.state)).toEqual([
      { from: null, to: 'New' },
      { from: 'New', to: 'Active' },
    ]);
  });

  it('moves a New Bug to Active', async () => {
    const gateway = world({ type: 'Bug' });

    expect(await start(gateway, 'Bug')).toMatchObject({ moved: true, state: 'Active' });
  });

  it.each(['Active', 'Resolved', 'Closed'])('leaves a work item that is %s alone, and changes nothing', async (state) => {
    const gateway = world({ state });

    expect(await start(gateway)).toBeNull();
    expect(gateway.stateOf(PROJECT, 42)).toBe(state);
    expect((await gateway.getWorkItem(PROJECT, 42)).rev).toBe(1);
  });

  it("moves a work item of another process to that process's State in progress", async () => {
    const gateway = world({ type: 'Product Backlog Item' });

    expect(await start(gateway, 'Product Backlog Item')).toMatchObject({ moved: true, state: 'Committed' });
  });

  it("goes by Agile's names when the type's States cannot be read, and comments when Azure DevOps then refuses Active", async () => {
    const readable = world();
    readable.failTypeStates = true;
    expect(await start(readable)).toMatchObject({ moved: true, state: 'Active' });

    // A Product Backlog Item has no Active: with its States unreadable the factory asks for it, is refused, and says so.
    const refused = world({ type: 'Product Backlog Item' });
    refused.failTypeStates = true;
    expect(await start(refused, 'Product Backlog Item')).toMatchObject({ moved: false });
    expect(refused.stateOf(PROJECT, 42)).toBe('New');
    expect(refused.comments.map((comment) => comment.markdown)).toEqual([expect.stringContaining('could not move this work item to **Active**')]);
  });

  it('judges a type the process does not report, such as one read as gone, the same way', async () => {
    const gateway = world({ type: 'Change Request' });

    expect(await start(gateway, 'Change Request')).toMatchObject({ moved: true, state: 'Active' });
  });
});
