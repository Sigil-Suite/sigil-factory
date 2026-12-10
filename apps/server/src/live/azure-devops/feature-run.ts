// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { workItemsQueryUrl } from '../../ado/addresses.js';
import { decodeEntities } from '../../ado/html.js';
import { escapeForMarkdownField } from '../../ado/work-items.js';
import { messageOf } from '../../errors.js';
import { featureBranchName } from '../../orchestrator/feature-branch.js';
import { BUILD_ORDER_HEADING, predecessorLinks, readBuildOrder } from '../../orchestrator/feature-plan.js';
import { refinedStories } from '../../orchestrator/feature-refine.js';
import { completionRefusal } from '../../orchestrator/feature-review.js';
import { guardCompletions } from '../../orchestrator/feature-reviewer.js';
import { runChildren, type FeatureRunChild } from '../../orchestrator/feature-runs.js';
import { RevisionConflictError, type PullRequestLocation, type WorkItemStateGateway, type WorkItemTypeState } from '../../orchestrator/ports.js';
import { goalStateOf, type StateGoal } from '../../orchestrator/work-item-states.js';
import { mergeWorkedOut } from '../../stages/merge.js';
import { PLAN_ITEM_TAG, PLAN_STATES } from '../../stages/plan-items.js';
import { filedTitle, type ReferenceItem } from '../reference-feature.js';
import { Skip, type Check, type CheckContext } from '../runner.js';
import { API, service, type AdoLiveContext } from './context.js';

/**
 * The steps of a Feature run on the real Azure DevOps, through the factory's own classes, on the
 * reference Feature (`../reference-feature/`, filed afresh by the first check and deleted at the
 * end). No agent runs: where the factory would run a job, the check makes the change itself (a
 * file a story adds), so that what Azure DevOps and Azure Repos do is seen without spending on
 * Claude. What a whole run looks like with the agents is done by hand (docs/live-checks.md).
 *
 * Each check names the factory's call it is about; together they cover every call a Feature run
 * makes that the checks above do not (docs/internals.md, "Every call a Feature run makes").
 */

const FIELDS = {
  description: 'System.Description',
  criteria: 'Microsoft.VSTS.Common.AcceptanceCriteria',
  reproSteps: 'Microsoft.VSTS.TCM.ReproSteps',
  systemInfo: 'Microsoft.VSTS.TCM.SystemInfo',
  severity: 'Microsoft.VSTS.Common.Severity',
} as const;
const PARENT_LINK = 'System.LinkTypes.Hierarchy-Reverse';
const PREDECESSOR_LINK = 'System.LinkTypes.Dependency-Reverse';

/** A Markdown field as the factory writes one: escaped, and kept as Markdown. */
const markdownField = (field: string, markdown: string) => [
  { op: 'add', path: `/fields/${field}`, value: escapeForMarkdownField(markdown) },
  { op: 'add', path: `/multilineFieldsFormat/${field}`, value: 'Markdown' },
];

/** How long a completed pull request may still read as active, and how often it is read meanwhile. */
const MERGE_WAIT_MS = 120_000;
const MERGE_POLL_MS = 3_000;

/** The reference Feature, or why the checks cannot use it. */
const reference = ({ target }: AdoLiveContext) => {
  if (!target.referenceFeature) {
    throw new Error('the reference Feature was not given to the checks');
  }
  if ('problems' in target.referenceFeature) {
    throw new Error(`the reference Feature cannot be read: ${target.referenceFeature.problems.join(' ')}`);
  }
  return target.referenceFeature.feature;
};

/** The run's work items as filed: the Feature, its stories by their place in the Feature's list, and its bug. */
const filed = ({ found }: Pick<AdoLiveContext, 'found'>) => {
  const run = found.featureRun;
  if (!run) {
    throw new Error('the reference Feature was not filed');
  }
  return run;
};

/** A story's ID by its place in the Feature's list, from 1. */
const storyAt = (context: Pick<AdoLiveContext, 'found'>, position: number) => filed(context).stories[position - 1]!;

/** What the checks of States use of the context: the work item gateway's States, and what the checks before them filed. */
type StatesContext = Pick<AdoLiveContext, 'project' | 'found'> & { gateway: Pick<WorkItemStateGateway, 'typeStates' | 'setWorkItemState'> };

/**
 * The State the factory moves an item of a type to for a goal (`goalStateOf`: in progress, its
 * Resolved State, its Completed State), with the type's States read through the factory's
 * gateway, or a failure that names the type and its States.
 */
const stateFor = async ({ gateway, project }: StatesContext, type: string, goal: StateGoal) => {
  const states = await gateway.typeStates(project, type);
  const state = goalStateOf(states, goal);
  if (state === null) {
    throw new Error(`the type ${type} has no State to move to for ${goal} (its States: ${states.map((each) => `${each.name} (${each.category})`).join(', ')})`);
  }
  return { state, category: states.find((each) => each.name === state)?.category ?? '' };
};

/** The branch name and the work item a story's job would push, as the factory names them. */
const storyBranch = (id: number) => `factory/wi-${id}`;

export const featureRunFile = (context: AdoLiveContext): Check => ({
  id: 'feature-run-file',
  service,
  title: 'The reference Feature is filed from its files: a Feature, three User Stories and a Bug under it, with Markdown fields and a Predecessor link between two stories',
  creates: 'a Feature with three User Stories and a Bug under it, filed from apps/server/src/live/reference-feature, deleted at the end',
  needs: ['identity'],
  run: async (check) => {
    const { client, project, runId, found, removeWorkItem } = context;
    const feature = reference(context);
    const create = async (type: string, item: ReferenceItem, fields: unknown[], relations: { rel: string; url: string }[]) => {
      const created = await client.post<{ id: number; url: string }>(`wit/workitems/$${encodeURIComponent(type)}`, {
        project,
        query: { 'api-version': API },
        contentType: 'application/json-patch+json',
        body: [
          { op: 'add', path: '/fields/System.Title', value: filedTitle(item.title, runId) },
          { op: 'add', path: '/fields/System.Tags', value: 'live-check' },
          ...fields,
          ...(item.acceptanceCriteria ? markdownField(FIELDS.criteria, item.acceptanceCriteria) : []),
          ...relations.map((value) => ({ op: 'add', path: '/relations/-', value })),
        ],
      });
      check.cleanup(`${type} ${created.id} in ${project}`, removeWorkItem(created.id));
      return created;
    };
    const parent = await create('Feature', feature.feature, markdownField(FIELDS.description, feature.feature.description), []);
    const under = { rel: PARENT_LINK, url: parent.url };
    const stories: { id: number; url: string }[] = [];
    for (const story of feature.stories) {
      // A Predecessor link to each story it needs, filed before it: the Feature lists a story's needs before the story.
      const needs = story.needs.map((position) => ({ rel: PREDECESSOR_LINK, url: stories[position - 1]!.url }));
      stories.push(await create('User Story', story, markdownField(FIELDS.description, story.description), [under, ...needs]));
    }
    const { bug } = feature;
    const filedBug = await create(
      'Bug',
      bug,
      [
        ...markdownField(FIELDS.reproSteps, bug.reproSteps),
        ...(bug.systemInfo ? markdownField(FIELDS.systemInfo, bug.systemInfo) : []),
        ...(bug.severity ? [{ op: 'add', path: `/fields/${FIELDS.severity}`, value: bug.severity.split(':')[0]!.trim() }] : []),
      ],
      [under],
    );
    found.featureRun = { featureId: parent.id, stories: stories.map((story) => story.id), bugId: filedBug.id, branch: '', defaultBranch: '', merged: null, pullRequestId: null };
    return `Feature ${parent.id}, stories ${stories.map((story) => story.id).join(', ')}, bug ${filedBug.id}`;
  },
});

export const featureRunChildren = (context: AdoLiveContext): Check => ({
  id: 'feature-run-children',
  service,
  title: "The Feature's children are read with their State, Acceptance Criteria, repo and Predecessor and Successor links, as a Feature run reads them",
  needs: ['feature-run-file'],
  run: async () => {
    const { gateway, project, repo } = context;
    const run = filed(context);
    const family = await gateway.withChildren(project, run.featureId);
    const ids = family.children.map((child) => child.id);
    const wanted = [...run.stories, run.bugId].sort((a, b) => a - b);
    if (JSON.stringify(ids) !== JSON.stringify(wanted)) {
      throw new Error(`the Feature's children were read as ${ids.join(', ') || 'none'}, not ${wanted.join(', ')}`);
    }
    const states = new Map<string, WorkItemTypeState[]>();
    for (const type of new Set(family.children.map((child) => child.type))) {
      states.set(type, await gateway.typeStates(project, type));
    }
    const children = runChildren(family.children, (type) => states.get(type) ?? []);
    const wrong = children.filter((child) => child.repo?.toLowerCase() !== repo.toLowerCase() || !child.open);
    if (wrong.length > 0) {
      throw new Error(`these children were not read as open and naming ${repo}: ${wrong.map((child) => `#${child.id} (${child.type}, ${child.state}, repo ${child.repo ?? 'none'})`).join('; ')}`);
    }
    const [first, second] = [run.stories[0]!, run.stories[1]!];
    const byId = (id: number) => family.children.find((child) => child.id === id)!;
    if (!byId(second).predecessors?.includes(first) || !byId(first).successors?.includes(second)) {
      throw new Error(`the Predecessor link from #${second} to #${first} was read as predecessors ${JSON.stringify(byId(second).predecessors)} and successors ${JSON.stringify(byId(first).successors)}`);
    }
    const links = predecessorLinks(family.children, run.stories);
    if (JSON.stringify(links) !== JSON.stringify([{ before: first, after: second }])) {
      throw new Error(`the run would take the links between the stories to be ${JSON.stringify(links)}`);
    }
    const noCriteria = family.children.filter((child) => !child.acceptanceCriteria?.trim());
    if (noCriteria.length > 0) {
      throw new Error(`no Acceptance Criteria were read for ${noCriteria.map((child) => `#${child.id}`).join(', ')}`);
    }
    return `${children.map((child: FeatureRunChild) => `#${child.id} ${child.kind} in ${child.state}`).join(', ')}; #${second} after #${first}`;
  },
});

export const featureRunStateAndOwner = (context: AdoLiveContext): Check => ({
  id: 'feature-run-state-and-owner',
  service,
  title: "The Feature moves to its first In Progress State and a story is assigned to the run's owner, at whatever revision they are; a State its type does not have is refused",
  needs: ['feature-run-file'],
  run: async () => {
    const { gateway, project, found } = context;
    const run = filed(context);
    const { state: active } = await stateFor(context, 'Feature', 'active');
    const moved = await gateway.setWorkItemState(project, run.featureId, active);
    if (moved.state !== active) {
      throw new Error(`Feature ${run.featureId} was moved to ${active} and reads as ${moved.state}`);
    }
    const refused = await gateway.setWorkItemState(project, storyAt(context, 1), `No such State ${context.runId}`).then(
      () => null,
      (error: unknown) => messageOf(error),
    );
    if (refused === null) {
      throw new Error('a State the type does not have was accepted');
    }
    const { me } = found;
    if (!me?.signIn || me.kind === 'app') {
      return `Feature in ${moved.state}; a State the type lacks was refused (${refused.split('\n')[0]}); nobody assigned, as the checks run as the app`;
    }
    const owner = { id: me.id, name: me.name, signIn: me.signIn };
    const assigned = await gateway.setAssignedTo(project, storyAt(context, 3), owner);
    if (assigned.assignedTo?.signIn.toLowerCase() !== me.signIn.toLowerCase()) {
      throw new Error(`story ${storyAt(context, 3)} was assigned to ${me.signIn} and reads as assigned to ${assigned.assignedTo?.signIn ?? 'nobody'}`);
    }
    const unassigned = await gateway.setAssignedTo(project, storyAt(context, 3), null);
    if (unassigned.assignedTo !== null) {
      throw new Error(`story ${storyAt(context, 3)} was assigned to nobody and reads as assigned to ${unassigned.assignedTo.signIn}`);
    }
    return `Feature in ${moved.state}; a State the type lacks was refused (${refused.split('\n')[0]}); a story assigned to ${me.signIn}, then to nobody`;
  },
});

export const featureRunStoryText = (context: AdoLiveContext): Check => ({
  id: 'feature-run-story-text',
  service,
  title: "A story's Description and Acceptance Criteria are written as Markdown at the revision read, read back as written, and refused at a revision that has moved on",
  needs: ['feature-run-children'],
  run: async () => {
    const { client, gateway, project, runId } = context;
    const id = storyAt(context, 3);
    const story = reference(context).stories[2]!;
    const before = await client.get<{ rev: number }>(`wit/workitems/${id}`, { project, query: { 'api-version': API } });
    // A refined text, as plan writes refine's proposal, with what Azure DevOps changes in a Markdown field unless it is escaped.
    const text = { description: `${story.description}\n\nRefined by live check ${runId}: \`<line>\` & more.`, acceptanceCriteria: `${story.acceptanceCriteria}\n- Live check ${runId}.` };
    const written = await gateway.setStoryText(project, id, before.rev, text);
    const read = await client.get<{ fields?: Record<string, string>; multilineFieldsFormat?: Record<string, string> }>(`wit/workitems/${id}`, { project, query: { 'api-version': API } });
    for (const [field, value] of [[FIELDS.description, text.description], [FIELDS.criteria, text.acceptanceCriteria]] as const) {
      if (read.multilineFieldsFormat?.[field]?.toLowerCase() !== 'markdown' || decodeEntities(read.fields?.[field] ?? '') !== value) {
        throw new Error(`${field} did not read back as the Markdown written (format ${read.multilineFieldsFormat?.[field] ?? 'none'}): ${JSON.stringify((read.fields?.[field] ?? '').slice(0, 200))}`);
      }
    }
    const changes = await gateway.changes(project, id);
    const change = changes.find((each) => each.rev === written.rev);
    if (!change?.edited || !change.criteria) {
      throw new Error(`the write at revision ${written.rev} is not in the story's history as a change to its Description and Acceptance Criteria: ${JSON.stringify(change)}`);
    }
    const stale = await gateway.setStoryText(project, id, before.rev, { description: 'Not written.', acceptanceCriteria: null }).then(
      () => null,
      (error: unknown) => error,
    );
    if (!(stale instanceof RevisionConflictError)) {
      throw new Error(stale === null ? `a write at revision ${before.rev}, after the story moved to ${written.rev}, was accepted` : `a write at an old revision failed otherwise than as a revision conflict: ${messageOf(stale)}`);
    }
    return `written at revision ${before.rev}, now ${written.rev}; a second write at ${before.rev} was refused`;
  },
});

export const featureRunQueryLink = (context: AdoLiveContext): Check => ({
  id: 'feature-run-query-link',
  service,
  title: "The link to a query of the refined stories, as refine's comment on the Feature carries it, survives the comment and its query lists those stories",
  needs: ['feature-run-file'],
  run: async () => {
    const { client, gateway, project, runId, target } = context;
    const run = filed(context);
    const link = workItemsQueryUrl(target.organizationUrl, project, run.stories, run.featureId);
    if (!link.exact) {
      throw new Error(`the link lists the Feature's children instead of the ${run.stories.length} stories`);
    }
    await gateway.addComment(project, run.featureId, `Live check ${runId}: [List the stories](${link.url}).`);
    const { comments } = await gateway.listComments(project, run.featureId, 20);
    const posted = comments.find((comment) => comment.text.includes(`Live check ${runId}`));
    if (!posted || !decodeEntities(posted.text).includes(link.url)) {
      throw new Error(`the comment did not keep the link as written: ${JSON.stringify(posted?.text.slice(0, 400) ?? null)}`);
    }
    const wiql = new URL(link.url).searchParams.get('wiql') ?? '';
    const answer = await client.post<{ workItems?: { id: number }[] }>('wit/wiql', { project, query: { 'api-version': API }, body: { query: wiql } });
    const listed = (answer.workItems ?? []).map((item) => item.id).sort((a, b) => a - b);
    if (JSON.stringify(listed) !== JSON.stringify([...run.stories].sort((a, b) => a - b))) {
      throw new Error(`the link's query lists ${listed.join(', ') || 'nothing'}, not the stories ${run.stories.join(', ')}`);
    }
    return `${link.url.length} characters; its query lists ${listed.join(', ')}. Opening it in a browser is done by hand`;
  },
});

export const featureRunPlan = (context: AdoLiveContext): Check => ({
  id: 'feature-run-plan',
  service,
  title: "The Feature's Plan is a Plan work item under the Feature, in Draft, assigned to the Feature's owner, whose Build order the factory reads back against the stories and their links, then Approved",
  needs: ['feature-run-children'],
  run: async (check) => {
    const { gateway, project, runId, removeWorkItem } = context;
    const run = filed(context);
    const type = (await gateway.workItemTypes(project)).find((each) => each.toLowerCase() === 'plan');
    if (!type) {
      throw new Skip(`the process of ${project} has no Plan work item type, and a Feature's plan needs one (docs/playbooks/plans.md)`);
    }
    // The order a plan would choose: each story after the one it needs.
    const order = [storyAt(context, 1), storyAt(context, 3), storyAt(context, 2)];
    const markdown = [`## Summary`, '', `The reference Feature, live check ${runId}.`, '', `## ${BUILD_ORDER_HEADING}`, '', ...order.map((id, index) => `${index + 1}. #${id}`), '', '## If a story gets stuck', '', 'skip, retries: 1'].join('\n');
    // The Plan goes to the Feature's owner, as the plan stage gives it; as the app, the checks have no person to give it to.
    const { me } = context.found;
    const owner = me?.signIn && me.kind !== 'app' ? { id: me.id, name: me.name, signIn: me.signIn } : null;
    const plan = await gateway.createChild(project, run.featureId, { type, title: `Plan: reference Feature (live check ${runId})`, markdown, tags: [PLAN_ITEM_TAG], assignedTo: owner });
    check.cleanup(`plan ${plan.id} in ${project}`, removeWorkItem(plan.id));
    const ownedBy = (await gateway.getWorkItem(project, plan.id)).assignedTo ?? null;
    if ((ownedBy?.signIn.toLowerCase() ?? null) !== (owner?.signIn.toLowerCase() ?? null)) {
      throw new Error(`plan ${plan.id} was created assigned to ${owner?.signIn ?? 'nobody'} and reads as assigned to ${ownedBy?.signIn ?? 'nobody'}`);
    }
    const listed = (await gateway.childrenOfType(project, run.featureId, type)).find((child) => child.id === plan.id);
    if (!listed || listed.state !== PLAN_STATES.draft || listed.description !== markdown) {
      throw new Error(`plan ${plan.id} was not read back under Feature ${run.featureId} as a Draft with the Markdown written: ${JSON.stringify(listed ?? null).slice(0, 300)}`);
    }
    const family = await gateway.withChildren(project, run.featureId);
    const children = runChildren(family.children, () => []);
    const stories = refinedStories(children);
    const reading = readBuildOrder(listed.description, { stories, links: predecessorLinks(family.children, stories.map((story) => story.id)) });
    if (!reading.ok || JSON.stringify(reading.order) !== JSON.stringify(order)) {
      throw new Error(`the Build order was read as ${JSON.stringify(reading)}`);
    }
    if (children.some((child) => child.id === plan.id)) {
      throw new Error(`plan ${plan.id} was taken for one of the run's stories or bugs`);
    }
    const approved = await gateway.setState(project, plan.id, PLAN_STATES.approved);
    if (approved.state !== PLAN_STATES.approved) {
      throw new Error(`plan ${plan.id} was moved to ${PLAN_STATES.approved} and reads as ${approved.state}`);
    }
    return `plan ${plan.id}, assigned to ${owner?.signIn ?? 'nobody'}: Build order ${order.map((id) => `#${id}`).join(', ')}, stuck ${JSON.stringify(reading.stuck)}, approved at revision ${approved.rev}`;
  },
});

export const featureRunBranch = (context: AdoLiveContext): Check => ({
  id: 'feature-run-branch',
  service,
  title: "The Feature branch is made under feature/ from the default branch by a push with an empty lease, which leaves it alone the second time; ls-remote names it and the default branch",
  creates: "a branch under feature/ in the repo (if the repo's pipeline builds feature/* branches, it starts a run of it)",
  needs: ['feature-run-file'],
  run: async (check) => {
    const { target, project, repo, runId, found } = context;
    const run = filed(context);
    const branch = featureBranchName(run.featureId, filedTitle(reference(context).feature.title, runId));
    const at = { jobId: `live-check-${runId}-feature`, project, repo };
    const made = await target.workspaces.ensureBranch(at, branch);
    if (!made.created) {
      throw new Error(`the branch ${branch} was already in ${repo}, for a Feature filed a moment ago`);
    }
    check.cleanup(`the branch ${branch} in ${repo}`, async () => {
      const { head } = await target.workspaces.remoteHeads(project, repo, branch);
      if (head !== null && !(await target.workspaces.deleteBranch(project, repo, branch, head))) {
        throw new Error(`the branch ${branch} could not be deleted at ${head}`);
      }
    });
    const again = await target.workspaces.ensureBranch(at, branch);
    if (again.created) {
      throw new Error(`asking for the branch ${branch} again made it again`);
    }
    const heads = await target.workspaces.remoteHeads(project, repo, branch);
    if (heads.head !== made.commit || heads.defaultBranch !== made.from) {
      throw new Error(`ls-remote names ${branch} at ${heads.head ?? 'nothing'} and the default branch ${heads.defaultBranch ?? 'none'}, after it was made from ${made.from} at ${made.commit}`);
    }
    // Azure Repos keeps one case for a folder of branches: one that has a Feature/ folder may name the new branch under it. The factory looks the branch up by its exact name, and its completion guard wants feature/ in lower case.
    const refs = await context.client.get<{ value?: { name?: string }[] }>(`git/repositories/${encodeURIComponent(repo)}/refs`, { project, query: { filter: 'heads/', 'api-version': API } });
    const names = (refs.value ?? []).map((ref) => ref.name ?? '');
    const folders = [...new Set(names.filter((name) => name.toLowerCase().startsWith('refs/heads/feature/')).map((name) => name.slice('refs/heads/'.length, 'refs/heads/feature/'.length)))];
    if (!names.includes(`refs/heads/${branch}`)) {
      throw new Error(`the refs API does not list refs/heads/${branch} by that exact name; it lists the folders ${folders.join(', ') || 'none'} for it`);
    }
    run.branch = branch;
    run.defaultBranch = made.from;
    found.featureRun = run;
    return `${branch}, made from ${made.from} at ${made.commit.slice(0, 12)}; the refs API lists it by that exact name (folders of branches named so: ${folders.join(', ')})`;
  },
});

/** A story's change as the check makes it in place of its agent: one file, named after the story. */
const storyChange = async (context: AdoLiveContext, check: CheckContext, position: number) => {
  const { target, project, repo, runId } = context;
  const run = filed(context);
  const id = storyAt(context, position);
  const workspace = { jobId: `live-check-${runId}-story-${position}`, project, repo };
  const prepared = await target.workspaces.prepare(workspace, { branch: storyBranch(id), targetBranch: run.branch });
  check.cleanup(`the local workspace of story ${id}`, () => target.workspaces.remove(workspace));
  return { id, workspace, prepared, file: `live-check-${runId}/story-${position}.md` };
};

export const featureRunStoryMerge = (context: AdoLiveContext): Check => ({
  id: 'feature-run-story-merge',
  service,
  title: "A story's pull request into the Feature branch is opened as a draft, refused completion as one, published, refused completion at a commit its branch has moved on from, and completed at its head without closing its work item; its branch is deleted",
  creates: 'a commit merged into the Feature branch, through a pull request into it',
  needs: ['feature-run-branch', 'feature-run-state-and-owner'],
  run: async (check) => {
    const { target, client, gateway, project, repo, runId, pullRequests, found } = context;
    const run = filed(context);
    const { id, workspace, prepared, file } = await storyChange(context, check, 1);
    if (prepared.baseBranch !== run.branch) {
      throw new Error(`story ${id}'s workspace started from ${prepared.baseBranch}, not the Feature branch ${run.branch}`);
    }
    fs.mkdirSync(path.dirname(path.join(prepared.path, file)), { recursive: true });
    fs.writeFileSync(path.join(prepared.path, file), `Story ${id}, written by the Sigil Factory live checks, run ${runId}. Safe to delete.\n`);
    const committed = await target.workspaces.commitAll(workspace, prepared.baseBranch, `Live check ${runId}: story ${id}`);
    await target.workspaces.push(workspace, storyBranch(id));
    check.cleanup(`the branch ${storyBranch(id)} in ${repo}`, async () => {
      const { head } = await target.workspaces.remoteHeads(project, repo, storyBranch(id));
      if (head !== null) {
        await target.workspaces.deleteBranch(project, repo, storyBranch(id), head);
      }
    });
    const stateBefore = (await gateway.withChildren(project, run.featureId)).children.find((child) => child.id === id)!.state;
    const opened = await pullRequests.ensureOpen({ project, repo, sourceBranch: storyBranch(id), targetBranch: run.branch, title: `Live check ${runId}: story ${id}`, description: 'Opened by the factory live checks, into the Feature branch.', workItemId: id, draft: true });
    const location: PullRequestLocation = { project, repo, pullRequestId: opened.id };
    let completed = false;
    check.cleanup(`pull request ${opened.id} in ${repo}`, async () => {
      if (!completed) {
        await client.patch<unknown>(`git/repositories/${encodeURIComponent(repo)}/pullrequests/${opened.id}`, { project, query: { 'api-version': API }, body: { status: 'abandoned' } });
      }
    });
    const draft = await pullRequests.getState(location);
    if (draft.targetBranch !== run.branch || draft.isDraft !== true) {
      throw new Error(`pull request ${opened.id} reads as into ${draft.targetBranch}, draft ${String(draft.isDraft)}`);
    }
    // The factory never completes one into the default branch; this one is into a Feature branch, so the guard lets it through.
    const guard = guardCompletions(pullRequests, async () => (await target.workspaces.remoteHeads(project, repo, run.branch)).defaultBranch);
    const completion = { sourceCommit: committed.commit, transitionWorkItems: false, deleteSourceBranch: true } as const;
    const draftRefusal = await guard.complete(location, completion).then(
      () => null,
      (error: unknown) => messageOf(error),
    );
    if (draftRefusal === null) {
      completed = true;
      throw new Error(`a draft pull request (${opened.id}) was completed; the factory publishes one first, and the fakes refuse it`);
    }
    await pullRequests.publish(location);
    await pullRequests.publish(location);
    if ((await pullRequests.getState(location)).isDraft !== false) {
      throw new Error(`pull request ${opened.id} still reads as a draft once published`);
    }
    // Someone pushes to the story's branch after its review: completing at the reviewed commit must be refused, which the factory relies on and the fakes do not do.
    fs.writeFileSync(path.join(prepared.path, file), `Story ${id}, changed after its review, live check ${runId}. Safe to delete.\n`);
    const pushedAfter = await target.workspaces.commitAll(workspace, prepared.baseBranch, `Live check ${runId}: story ${id}, after its review`);
    await target.workspaces.push(workspace, storyBranch(id));
    const tryStale = () =>
      guard.complete(location, completion).then(
        (answer) => `accepted (${answer.status} at ${answer.sourceCommit ?? 'no commit'})`,
        (error: unknown) => `refused: ${messageOf(error).split('\n')[0]}`,
      );
    // At once, Azure DevOps may not have taken the push into the pull request yet (bug 793): what it read then, and what came of it.
    const readAtOnce = (await pullRequests.getState(location)).sourceCommit;
    const atOnce = await tryStale();
    const seen = Date.now();
    let caughtUp = await pullRequests.getState(location);
    while (caughtUp.status === 'active' && (caughtUp.sourceCommit !== pushedAfter.commit || !mergeWorkedOut(caughtUp.mergeStatus)) && Date.now() - seen < MERGE_WAIT_MS) {
      await new Promise((resolve) => setTimeout(resolve, MERGE_POLL_MS));
      caughtUp = await pullRequests.getState(location);
    }
    if (caughtUp.status !== 'active') {
      completed = caughtUp.status === 'completed';
      throw new Error(`completing pull request ${opened.id} at ${committed.commit} straight after ${pushedAfter.commit} was pushed was ${atOnce}, with the pull request reading ${readAtOnce ?? 'no commit'}; it then read as ${caughtUp.status} at ${caughtUp.sourceCommit ?? 'no commit'}, merge ${caughtUp.mergeCommit ?? 'unknown'}: the fakes and the contract must do what this shows, and the factory may not rely on a refusal`);
    }
    if (caughtUp.sourceCommit !== pushedAfter.commit) {
      throw new Error(`pull request ${opened.id} still reads ${caughtUp.sourceCommit ?? 'no commit'} ${Math.round((Date.now() - seen) / 1000)} seconds after ${pushedAfter.commit} was pushed`);
    }
    const staleAnswer = await tryStale();
    if (!staleAnswer.startsWith('refused')) {
      const after = await pullRequests.getState(location);
      completed = after.status === 'completed';
      throw new Error(`completing pull request ${opened.id} at ${committed.commit}, once it read ${pushedAfter.commit}, was ${staleAnswer}, and it reads as ${after.status} at ${after.sourceCommit ?? 'no commit'}: the fakes and the contract must do what this shows, and the factory may not rely on a refusal`);
    }
    const raced = `straight after the push, with the pull request reading ${readAtOnce === pushedAfter.commit ? 'the pushed commit' : readAtOnce === committed.commit ? 'the commit before it' : (readAtOnce ?? 'no commit')}, ${atOnce}, and nothing merged`;
    await guard.complete(location, { ...completion, sourceCommit: pushedAfter.commit });
    completed = true;
    const started = Date.now();
    let state = await pullRequests.getState(location);
    while (state.status === 'active' && Date.now() - started < MERGE_WAIT_MS) {
      await new Promise((resolve) => setTimeout(resolve, MERGE_POLL_MS));
      state = await pullRequests.getState(location);
    }
    if (state.status !== 'completed') {
      throw new Error(`pull request ${opened.id} reads as ${state.status} ${Math.round((Date.now() - started) / 1000)} seconds after it was completed`);
    }
    const stateAfter = (await gateway.withChildren(project, run.featureId)).children.find((child) => child.id === id)!.state;
    if (stateAfter !== stateBefore) {
      throw new Error(`completing the pull request moved story ${id} from ${stateBefore} to ${stateAfter}: transitionWorkItems false did not keep its State`);
    }
    const heads = await target.workspaces.remoteHeads(project, repo, run.branch);
    const left = await target.workspaces.remoteHeads(project, repo, storyBranch(id));
    run.merged = { storyId: id, file, featureHead: heads.head ?? '' };
    found.featureRun = run;
    return `pull request ${opened.id}: a draft was refused (${draftRefusal.split('\n')[0]}); at a commit older than its branch's head, ${raced}; once it read the pushed commit, ${staleAnswer}; completed ${Math.round((Date.now() - started) / 1000)} seconds after asking; story ${id} still ${stateAfter}; the story's branch ${left.head === null ? 'deleted' : 'left'}; the Feature branch now at ${(heads.head ?? 'nothing').slice(0, 12)}`;
  },
});

export const featureRunBuiltOnMerged = (context: AdoLiveContext): Check => ({
  id: 'feature-run-built-on-merged',
  service,
  title: "A later story's workspace starts from the Feature branch with the earlier story's merged change in it",
  needs: ['feature-run-story-merge'],
  run: async (check) => {
    const run = filed(context);
    const merged = run.merged!;
    const { id, prepared } = await storyChange(context, check, 2);
    if (prepared.baseBranch !== run.branch || prepared.commit !== merged.featureHead) {
      throw new Error(`story ${id}'s workspace started from ${prepared.baseBranch} at ${prepared.commit}, not the Feature branch ${run.branch} at ${merged.featureHead}`);
    }
    if (!fs.existsSync(path.join(prepared.path, merged.file))) {
      throw new Error(`story ${id}'s workspace has no ${merged.file}, which story ${merged.storyId} merged into the Feature branch`);
    }
    return `story ${id} starts at ${prepared.commit.slice(0, 12)}, with ${merged.file} from story ${merged.storyId}`;
  },
});

export const featureRunPullRequest = (context: AdoLiveContext): Check => ({
  id: 'feature-run-pull-request',
  service,
  title: "The pull request from the Feature branch into the default branch is opened for the Feature, its description is written again and read back, and the guard refuses to complete it",
  creates: 'a draft pull request from the Feature branch into the default branch, abandoned at the end',
  needs: ['feature-run-built-on-merged'],
  run: async (check) => {
    const { target, client, project, repo, runId, pullRequests } = context;
    const run = filed(context);
    const heads = await target.workspaces.remoteHeads(project, repo, run.branch);
    if (heads.defaultBranch === null || heads.defaultBranch !== run.defaultBranch) {
      throw new Error(`ls-remote names the default branch ${heads.defaultBranch ?? 'none'}, and the Feature branch was made from ${run.defaultBranch}`);
    }
    // A draft, unlike the factory's: one ready for review would notify its reviewers and start a pipeline, which a check must not.
    const opened = await pullRequests.ensureOpen({ project, repo, sourceBranch: run.branch, targetBranch: heads.defaultBranch, title: `Live check ${runId}: the reference Feature`, description: 'Opened by the factory live checks.', workItemId: run.featureId, draft: true });
    run.pullRequestId = opened.id;
    check.cleanup(`pull request ${opened.id} in ${repo}`, async () => {
      const state = await pullRequests.getState({ project, repo, pullRequestId: opened.id });
      if (state.status === 'active') {
        await client.patch<unknown>(`git/repositories/${encodeURIComponent(repo)}/pullrequests/${opened.id}`, { project, query: { 'api-version': API }, body: { status: 'abandoned' } });
      }
    });
    const location = { project, repo, pullRequestId: opened.id };
    const description = `Feature #${run.featureId}, live check ${runId}: written again, with \`<code>\` & an ampersand.`;
    await pullRequests.updateDescription(location, description);
    const read = await client.get<{ description?: string }>(`git/repositories/${encodeURIComponent(repo)}/pullrequests/${opened.id}`, { project, query: { 'api-version': API } });
    if (read.description !== description) {
      throw new Error(`the description was read back as ${JSON.stringify(read.description ?? null)}`);
    }
    const refusal = completionRefusal({ targetBranch: (await pullRequests.getState(location)).targetBranch, defaultBranch: heads.defaultBranch });
    if (refusal === null) {
      throw new Error(`the guard would let the factory complete pull request ${opened.id} into the default branch`);
    }
    return `pull request ${opened.id} into ${heads.defaultBranch}; its description written again and read back`;
  },
});

export const featureRunStates = (context: StatesContext): Check => ({
  id: 'feature-run-states',
  service,
  title: "A merged story, a fixed bug and the Feature move to their type's Resolved State (the first of the Resolved category, else the State named Resolved), then to their Closed State",
  needs: ['feature-run-state-and-owner'],
  run: async () => {
    const { gateway, project } = context;
    const run = filed(context);
    const items = [
      { id: storyAt(context, 1), type: 'User Story' },
      { id: run.bugId, type: 'Bug' },
      { id: run.featureId, type: 'Feature' },
    ];
    const said: string[] = [];
    for (const goal of ['resolved', 'closed'] as const) {
      for (const item of items) {
        const { state, category } = await stateFor(context, item.type, goal);
        const moved = await gateway.setWorkItemState(project, item.id, state);
        if (moved.state !== state) {
          throw new Error(`${item.type} ${item.id} was moved to ${state} and reads as ${moved.state}`);
        }
        said.push(`${item.type} ${item.id} ${state} (${category})`);
      }
    }
    return said.join(', ');
  },
});

export const featureRunBranchDelete = (context: AdoLiveContext): Check => ({
  id: 'feature-run-branch-delete',
  service,
  title: 'The Feature branch is deleted by a push with a lease on its head: refused at another commit, done at its head',
  needs: ['feature-run-pull-request'],
  run: async () => {
    const { target, client, project, repo } = context;
    const run = filed(context);
    // The factory deletes the branch once a person completed the pull request; a check cannot complete one into the default branch, so it abandons it first.
    await client.patch<unknown>(`git/repositories/${encodeURIComponent(repo)}/pullrequests/${run.pullRequestId}`, { project, query: { 'api-version': API }, body: { status: 'abandoned' } });
    const { head } = await target.workspaces.remoteHeads(project, repo, run.branch);
    if (head === null) {
      throw new Error(`the Feature branch ${run.branch} is not in ${repo}`);
    }
    if (await target.workspaces.deleteBranch(project, repo, run.branch, '1'.repeat(40))) {
      throw new Error(`the Feature branch ${run.branch} was deleted with a lease on a commit it is not at`);
    }
    if (!(await target.workspaces.deleteBranch(project, repo, run.branch, head))) {
      throw new Error(`the Feature branch ${run.branch} could not be deleted at its head ${head}`);
    }
    const after = await target.workspaces.remoteHeads(project, repo, run.branch);
    if (after.head !== null) {
      throw new Error(`the Feature branch ${run.branch} is still listed, at ${after.head}`);
    }
    return `${run.branch} deleted at ${head.slice(0, 12)}; the lease on another commit was refused`;
  },
});

/** The checks of a Feature run, in the order they run. */
export const FEATURE_RUN_CHECKS: readonly ((context: AdoLiveContext) => Check)[] = [
  featureRunFile,
  featureRunChildren,
  featureRunStateAndOwner,
  featureRunStoryText,
  featureRunQueryLink,
  featureRunPlan,
  featureRunBranch,
  featureRunStoryMerge,
  featureRunBuiltOnMerged,
  featureRunPullRequest,
  featureRunStates,
  featureRunBranchDelete,
];
