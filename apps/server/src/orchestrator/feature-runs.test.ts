// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { PROCESS_TYPES, typeAnswer } from '../ado/process-shapes.js';
import { typeStatesOf } from '../ado/type-states.js';
import {
  childKind,
  childrenByRepo,
  decideStart,
  FEATURE_PHASES,
  featureTags,
  featureTrigger,
  isFeature,
  namedRepos,
  ownerAssignments,
  ownerNotSetComment,
  phaseNotAvailableComment,
  repoKey,
  repoRefusalComment,
  runChildren,
  runOwner,
  runRepo,
  tagsOnPhaseNotAvailable,
  type FeatureRunChild,
  type RunRepo,
} from './feature-runs.js';
import type { TagAdder, WorkItemPerson, WorkItemWithState } from './ports.js';
import { TRIGGER_TAGS } from './tags.js';
import type { TriggerPermission } from './trigger-permission.js';

const PROJECT = 'Contoso Labs';
const agile = (type: string) => typeStatesOf(typeAnswer(PROCESS_TYPES.agile, type));

const item = (id: number, over: Partial<WorkItemWithState> = {}): WorkItemWithState => ({ project: PROJECT, id, rev: 1, title: `Story ${id}`, type: 'User Story', tags: [], description: 'Repo: Contoso Web', reproSteps: '', assignedTo: null, state: 'New', ...over });
const child = (id: number, over: Partial<FeatureRunChild> = {}): FeatureRunChild => ({ id, type: 'User Story', kind: 'story', title: `Story ${id}`, state: 'New', open: true, repo: 'Contoso Web', assignedTo: null, ...over });
const resolvedTo = (entries: Record<string, string | null>) => new Map(Object.entries(entries).map(([name, stored]) => [repoKey(name), stored]));
const olga: WorkItemPerson = { id: 'id-olga', name: 'Olga Owner', signIn: 'olga@example.com' };
const ana: TagAdder = { id: 'id-ana', name: 'ana@example.com', displayName: 'Ana Adder', kind: 'person' };

describe('isFeature', () => {
  it('knows a Feature by its type, whatever its case, and nothing else', () => {
    expect(isFeature('Feature')).toBe(true);
    expect(isFeature(' feature ')).toBe(true);
    expect(isFeature('User Story')).toBe(false);
    expect(isFeature('Epic')).toBe(false);
    expect(isFeature('')).toBe(false);
  });
});

describe('featureTrigger', () => {
  it.each(FEATURE_PHASES)('reads %s from its stage tag', (phase) => {
    expect(featureTrigger(['mvp', TRIGGER_TAGS[phase]])).toEqual({ phase, tag: TRIGGER_TAGS[phase], auto: false });
  });

  it('keeps the tag as written, and says when factory:auto is beside it', () => {
    expect(featureTrigger([' Factory:Plan ', 'Factory:Auto'])).toEqual({ phase: 'plan', tag: ' Factory:Plan ', auto: true });
  });

  it('takes the earliest phase of a run when several are asked for', () => {
    expect(featureTrigger(['factory:release-notes', 'factory:fix', 'factory:address', 'factory:implement'])?.phase).toBe('implement');
    // Address comes before fix in a run, though fix is the earlier stage of a story.
    expect(featureTrigger(['factory:fix', 'factory:address'])?.phase).toBe('address');
  });

  it('asks for nothing with no phase tag: factory:auto alone, triage, test, or the team\'s own tags', () => {
    expect(featureTrigger(['factory:auto'])).toBeNull();
    expect(featureTrigger(['factory:triage', 'factory:test'])).toBeNull();
    expect(featureTrigger(['mvp'])).toBeNull();
    expect(featureTrigger([])).toBeNull();
  });

  it('asks for nothing while the Feature carries a running tag', () => {
    expect(featureTrigger(['factory:plan', 'factory:refining'])).toBeNull();
    expect(featureTrigger(['factory:plan', 'factory:running'])).toBeNull();
  });
});

describe('childKind', () => {
  it("takes each stock process's story type for a story, a Bug for a bug, and nothing else for either", () => {
    expect(['User Story', 'Product Backlog Item', 'Requirement', 'Issue', ' user story '].map(childKind)).toEqual(['story', 'story', 'story', 'story', 'story']);
    expect(childKind('Bug')).toBe('bug');
    expect(['Task', 'Plan', 'Test Case', 'Feature', 'Epic', ''].map(childKind)).toEqual([null, null, null, null, null, null]);
  });
});

describe('runChildren', () => {
  it('keeps the stories and bugs, by ID, each with the repo it names and who it is assigned to', () => {
    const children = runChildren(
      [
        item(13, { type: 'Bug', title: 'A bug', description: '', reproSteps: 'Open it.\nRepo: Contoso Web', state: 'Active', assignedTo: olga }),
        item(11, { title: 'A story' }),
        item(12, { type: 'Task', title: 'A task' }),
        item(14, { type: 'Plan', title: 'Plan: Feature runs', state: 'Draft' }),
        item(15, { title: 'No repo', description: 'Just words.' }),
      ],
      agile,
    );

    expect(children).toEqual([
      { id: 11, type: 'User Story', kind: 'story', title: 'A story', state: 'New', open: true, repo: 'Contoso Web', assignedTo: null },
      { id: 13, type: 'Bug', kind: 'bug', title: 'A bug', state: 'Active', open: true, repo: 'Contoso Web', assignedTo: 'olga@example.com' },
      { id: 15, type: 'User Story', kind: 'story', title: 'No repo', state: 'New', open: true, repo: null, assignedTo: null },
    ]);
  });

  it('takes a child for open by the category of its State: not one that is Closed or Removed, in any process', () => {
    const open = (state: string, type = 'User Story', statesOf = agile) => runChildren([item(1, { type, state })], statesOf)[0]!.open;

    expect(['New', 'Active', 'Resolved'].map((state) => open(state))).toEqual([true, true, true]);
    expect(['Closed', 'Removed', 'closed'].map((state) => open(state))).toEqual([false, false, false]);
    const scrum = (type: string) => typeStatesOf(typeAnswer(PROCESS_TYPES.scrum, type));
    expect(['Committed', 'Done', 'Removed'].map((state) => open(state, 'Product Backlog Item', scrum))).toEqual([true, false, false]);
  });

  it("marks a child Resolved when its State is its type's Resolved State, whatever category the process gives it (bug 690)", () => {
    const resolved = (state: string, type = 'User Story', statesOf = agile) => runChildren([item(1, { type, state })], statesOf)[0]!.resolved === true;

    // An Agile User Story's Resolved is in the InProgress category, a Bug's in Resolved: both are Resolved.
    expect(['New', 'Active', 'Resolved', 'Closed'].map((state) => resolved(state))).toEqual([false, false, true, false]);
    expect(['Active', 'Resolved'].map((state) => resolved(state, 'Bug'))).toEqual([false, true]);
    const scrum = (type: string) => typeStatesOf(typeAnswer(PROCESS_TYPES.scrum, type));
    expect(['Committed', 'Done'].map((state) => resolved(state, 'Product Backlog Item', scrum))).toEqual([false, false]);
    expect(resolved('Resolved', 'User Story', () => [])).toBe(true);
    // A custom type with two States in the Resolved category: an item in either is Resolved, and refine, plan and the Build order skip it.
    const twoResolved = () => [
      { name: 'Active', category: 'InProgress' },
      { name: 'Fixed', category: 'Resolved' },
      { name: 'Verified', category: 'Resolved' },
    ];
    expect(['Active', 'Fixed', 'Verified'].map((state) => resolved(state, 'User Story', twoResolved))).toEqual([false, true, true]);
  });

  it("judges a type whose States are not known by Agile's, and takes a State the type does not list for open", () => {
    const unknown = () => [];

    expect(runChildren([item(1, { state: 'Closed' }), item(2, { state: 'Active' }), item(3, { state: 'Waiting on legal' })], unknown).map((each) => each.open)).toEqual([false, true, true]);
  });
});

describe('the one-repo rule', () => {
  it('names the repos of the open children, each once, as first written', () => {
    expect(namedRepos([child(1), child(2, { repo: 'contoso web' }), child(3, { repo: 'Other' }), child(4, { repo: null }), child(5, { repo: 'Closed Repo', open: false })])).toEqual(['Contoso Web', 'Other']);
  });

  it('gives the one repo the open children name, as the settings store its name', () => {
    const children = [child(1), child(2, { repo: 'contoso web' }), child(3, { repo: null }), child(4, { repo: 'Other', open: false })];

    expect(runRepo(children, resolvedTo({ 'Contoso Web': 'Contoso Web' }))).toEqual({ kind: 'one', repo: 'Contoso Web' });
  });

  it('takes two names the settings resolve to the same repo for one repo', () => {
    // A repo that was renamed is still found by its former name.
    const resolved = new Map([
      [repoKey('Sandbox'), 'Contoso Web'],
      [repoKey('Contoso Web'), 'Contoso Web'],
    ]);

    expect(runRepo([child(1, { repo: 'Sandbox' }), child(2)], resolved)).toEqual({ kind: 'one', repo: 'Contoso Web' });
  });

  it('finds none when no open child names a repo, and when there is no open child', () => {
    expect(runRepo([child(1, { repo: null }), child(2, { open: false })], resolvedTo({}))).toEqual({ kind: 'none' });
    expect(runRepo([], resolvedTo({}))).toEqual({ kind: 'none' });
  });

  it('finds several when they name more than one, switched on or not', () => {
    expect(runRepo([child(1), child(2, { repo: 'Other' })], resolvedTo({ 'Contoso Web': 'Contoso Web', Other: 'Other' }))).toEqual({ kind: 'several' });
    expect(runRepo([child(1), child(2, { repo: 'Elsewhere' })], resolvedTo({ 'Contoso Web': 'Contoso Web', Elsewhere: null }))).toEqual({ kind: 'several' });
    expect(runRepo([child(1, { repo: 'Nowhere' }), child(2, { repo: 'Elsewhere' })], resolvedTo({}))).toEqual({ kind: 'several' });
  });

  it('says when the one repo they name is not switched on', () => {
    expect(runRepo([child(1, { repo: 'Elsewhere' }), child(2, { repo: 'elsewhere' })], resolvedTo({ Elsewhere: null }))).toEqual({ kind: 'not-enabled', named: 'Elsewhere' });
    expect(runRepo([child(1, { repo: 'Elsewhere' })], resolvedTo({}))).toEqual({ kind: 'not-enabled', named: 'Elsewhere' });
  });

  it('groups the open children by repo in the order the repos are first named, those that name none last', () => {
    const groups = childrenByRepo([child(1, { repo: null }), child(2, { repo: 'Other' }), child(3), child(4, { repo: 'other' }), child(5, { open: false }), child(6, { repo: null })], resolvedTo({ 'Contoso Web': 'Contoso Web' }));

    expect(groups.map((group) => [group.repo, group.children.map((each) => each.id)])).toEqual([
      ['Other', [2, 4]],
      ['Contoso Web', [3]],
      [null, [1, 6]],
    ]);
  });
});

describe('decideStart', () => {
  const allowed: TriggerPermission = { allowed: true, why: 'on-the-list', startedBy: 'ana@example.com' };
  const one: RunRepo = { kind: 'one', repo: 'Contoso Web' };

  it('starts in the one repo, under the name the permission gives', () => {
    expect(decideStart({ permission: allowed, repo: one, auto: false, autoAllowed: true })).toEqual({ start: true, repo: 'Contoso Web', startedBy: 'ana@example.com', allowedBy: 'on-the-list' });
    expect(decideStart({ permission: { allowed: true, why: 'the-factory-itself', startedBy: 'Sigil Factory' }, repo: one, auto: true, autoAllowed: true })).toEqual({ start: true, repo: 'Contoso Web', startedBy: 'Sigil Factory', allowedBy: 'the-factory-itself' });
  });

  it('refuses a tag from someone not allowed before anything else', () => {
    expect(decideStart({ permission: { allowed: false, why: 'not-on-the-list' }, repo: { kind: 'several' }, auto: true, autoAllowed: false })).toEqual({ start: false, reason: 'not-allowed' });
    expect(decideStart({ permission: { allowed: false, why: 'nobody-found' }, repo: one, auto: false, autoAllowed: true })).toEqual({ start: false, reason: 'not-allowed' });
  });

  it.each([
    [{ kind: 'none' }, 'no-repo-reference'],
    [{ kind: 'several' }, 'several-repos'],
    [{ kind: 'not-enabled', named: 'Elsewhere' }, 'repo-not-enabled'],
  ] as [RunRepo, string][])('refuses children whose repo is %j as %s', (repo, reason) => {
    expect(decideStart({ permission: allowed, repo, auto: false, autoAllowed: true })).toEqual({ start: false, reason });
  });

  it('refuses factory:auto where the repo does not allow it, and looks at that only for a Feature tagged so', () => {
    expect(decideStart({ permission: allowed, repo: one, auto: true, autoAllowed: false })).toEqual({ start: false, reason: 'auto-not-allowed' });
    expect(decideStart({ permission: allowed, repo: one, auto: false, autoAllowed: false })).toMatchObject({ start: true });
  });
});

describe('runOwner', () => {
  it("is whoever the Feature is assigned to, whoever started the run", () => {
    expect(runOwner({ assignedTo: olga }, ana)).toEqual(olga);
    expect(runOwner({ assignedTo: olga }, null)).toEqual(olga);
  });

  it('is the person who started the run for a Feature assigned to nobody, by their sign-in name', () => {
    expect(runOwner({ assignedTo: null }, ana)).toEqual({ id: 'id-ana', name: 'Ana Adder', signIn: 'ana@example.com' });
    expect(runOwner({}, { ...ana, displayName: '', kind: 'unknown' })).toEqual({ id: 'id-ana', name: 'ana@example.com', signIn: 'ana@example.com' });
  });

  it("is nobody when the starter is not known, or is an app: the factory's own tag", () => {
    expect(runOwner({ assignedTo: null }, null)).toBeNull();
    expect(runOwner({ assignedTo: null }, { id: 'app-id', name: 'tenant\\object', displayName: 'tenant\\object', kind: 'app' })).toBeNull();
  });
});

describe('ownerAssignments', () => {
  const children = [child(1), child(2, { assignedTo: 'ben@example.com' }), child(3, { assignedTo: 'Olga@Example.com' }), child(4, { open: false, assignedTo: 'ben@example.com' })];

  it('gives the owner every open child that is not theirs at the start of a run, whoever it was assigned to', () => {
    expect(ownerAssignments({ feature: { id: 10, assignedTo: olga }, children, owner: olga, known: null })).toEqual([1, 2]);
  });

  it('gives the owner the Feature too when it is assigned to nobody', () => {
    expect(ownerAssignments({ feature: { id: 10, assignedTo: null }, children, owner: olga, known: null })).toEqual([10, 1, 2]);
    expect(ownerAssignments({ feature: { id: 10 }, children: [], owner: olga, known: null })).toEqual([10]);
  });

  it('gives the owner only a child it has not read before once the run is on record', () => {
    const later = [...children, child(5), child(6, { assignedTo: 'olga@example.com' })];

    // 2 was read before: whoever it is assigned to now, a person made it so.
    expect(ownerAssignments({ feature: { id: 10, assignedTo: olga }, children: later, owner: olga, known: [1, 2, 3, 4] })).toEqual([5]);
  });

  it('assigns nothing without an owner', () => {
    expect(ownerAssignments({ feature: { id: 10, assignedTo: null }, children, owner: null, known: null })).toEqual([]);
  });
});

describe('what the factory says on the Feature', () => {
  const resolved = resolvedTo({ 'Contoso Web': 'Contoso Web', Other: 'Other' });
  const reposSentence = 'Repos switched on for this project: `Contoso Web`.';

  it('lists the stories by repo when they name more than one, with those that name none', () => {
    const comment = repoRefusalComment({
      name: 'Sigil Factory',
      phase: 'refine',
      tag: 'factory:refine',
      repo: { kind: 'several' },
      children: [child(11, { title: 'Add export' }), child(12, { title: 'Fix *import*', repo: 'Other', kind: 'bug', type: 'Bug' }), child(13, { title: 'Tidy up', repo: 'contoso web' }), child(14, { title: 'Undecided', repo: null }), child(15, { title: 'Done long ago', repo: 'Third', open: false })],
      resolved,
      reposSentence,
    });

    expect(comment).toBe(
      [
        'Sigil Factory did not start **refine**: the stories and bugs under this Feature name more than one repo, and a Feature run works in one repo.',
        '',
        '- `Contoso Web`: #11 Add export; #13 Tidy up',
        '- `Other`: #12 Fix \\*import\\*',
        '- No repo named: #14 Undecided',
        '',
        'Make them all name the same repo, or move the ones for another repo to a Feature of their own, then re-add the `factory:refine` tag.',
      ].join('\n'),
    );
  });

  it('lists the stories when none names a repo, and says which repos are switched on', () => {
    const comment = repoRefusalComment({ name: 'Acme Robot', phase: 'plan', tag: 'factory:plan', repo: { kind: 'none' }, children: [child(11, { repo: null }), child(12, { repo: null })], resolved, reposSentence });

    expect(comment).toBe(
      [
        'Acme Robot did not start **plan**: none of the stories and bugs under this Feature says which repo it is for, and a Feature run takes its repo from them.',
        '',
        '- No repo named: #11 Story 11; #12 Story 12',
        '',
        'Give each a line such as `Repo: <name>` in the description (on a bug, in the Repro Steps), or a link to the repo, then re-add the `factory:plan` tag.',
        reposSentence,
      ].join('\n'),
    );
  });

  it('says when the Feature has no open story or bug at all', () => {
    const comment = repoRefusalComment({ name: 'Sigil Factory', phase: 'refine', tag: 'factory:refine', repo: { kind: 'none' }, children: [child(11, { open: false })], resolved, reposSentence });

    expect(comment).toBe(
      [
        'Sigil Factory did not start **refine**: this Feature has no child story or bug that is still open, and a Feature run takes its repo from them.',
        '',
        "Add the Feature's stories as its children, each with a line such as `Repo: <name>` in the description (on a bug, in the Repro Steps), or a link to the repo, then re-add the `factory:refine` tag.",
        reposSentence,
      ].join('\n'),
    );
  });

  it('names the repo that is not switched on, with the stories that name it', () => {
    const comment = repoRefusalComment({ name: 'Sigil Factory', phase: 'implement', tag: 'factory:implement', repo: { kind: 'not-enabled', named: 'Elsewhere' }, children: [child(11, { repo: 'Elsewhere' }), child(12, { repo: null })], resolved, reposSentence });

    expect(comment).toBe(
      [
        'Sigil Factory did not start **implement**: the stories and bugs under this Feature name the repo "Elsewhere", which is not switched on in the factory\'s settings for this project.',
        '',
        '- `Elsewhere`: #11 Story 11',
        '- No repo named: #12 Story 12',
        '',
        'Correct the name in their descriptions (on a bug, in the Repro Steps), or have the repo switched on, then re-add the `factory:implement` tag.',
        reposSentence,
      ].join('\n'),
    );
  });

  it('answers a phase that is not built yet, under the name the deployment has', () => {
    expect(phaseNotAvailableComment('Acme Robot', 'release-notes', 'factory:release-notes', 'Contoso Web')).toBe(
      [
        'Acme Robot did not start **release-notes**: on a Feature, this phase is not available yet.',
        '',
        'The Feature\'s run is on record, for the repo "Contoso Web", and the `factory:release-notes` tag was taken off. The phase itself did nothing: no job was started. On a story or a bug the tag works as before.',
      ].join('\n'),
    );
  });

  it('says which work items could not be assigned to the owner, with each answer once', () => {
    expect(
      ownerNotSetComment('Sigil Factory', olga, [
        { id: 11, error: 'TF401320: Rule Error for field Assigned To.' },
        { id: 12, error: 'TF401320: Rule Error for field Assigned To.' },
        { id: 13, error: 'The request timed out.' },
      ]),
    ).toBe(['Sigil Factory could not assign #11, #12, #13 to Olga Owner, and went on without that.', '', 'TF401320: Rule Error for field Assigned To.', 'The request timed out.', '', 'Assign them by hand if Olga Owner should own them.'].join('\n'));
    expect(ownerNotSetComment('Sigil Factory', olga, [{ id: 11, error: 'Refused.' }])).toContain('Assign it by hand if Olga Owner should own it.');
  });
});

describe("the Feature's tags", () => {
  it('takes only the tag that was answered off when its phase is not built', () => {
    expect(tagsOnPhaseNotAvailable(['mvp', ' Factory:Refine ', 'factory:plan', 'factory:auto', 'factory:awaiting-review'], ' Factory:Refine ')).toEqual(['mvp', 'factory:plan', 'factory:auto', 'factory:awaiting-review']);
  });

  it("follows a story's tags for where the run stands", () => {
    const tags = ['mvp', 'factory:plan', 'factory:auto', 'factory:failed'];

    expect(featureTags(tags, 'plan', 'running')).toEqual(['mvp', 'factory:auto', 'factory:planning']);
    expect(featureTags(['mvp', 'factory:planning'], 'plan', 'waiting')).toEqual(['mvp', 'factory:awaiting-review']);
    expect(featureTags(['mvp', 'factory:implementing', 'factory:conflict'], 'implement', 'stopped')).toEqual(['mvp', 'factory:conflict', 'factory:failed']);
    expect(featureTags(['mvp', 'factory:awaiting-review'], 'review', 'finished')).toEqual(['mvp', 'factory:done']);
  });
});
