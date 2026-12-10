// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { messageOf } from '../../errors.js';
import { adoForSuite } from '../../reference/azure-devops.js';
import { DEFAULT_REQUIREMENT_TYPES, isRequirementType } from '@sigil-factory/shared';
import { REQUIREMENT_TYPES } from '../../reference/plan.js';
import { withJobLink } from '../../orchestrator/notices.js';
import { RevisionConflictError } from '../../orchestrator/ports.js';
import { isGone } from '../../orchestrator/pull-request-watch.js';
import { findWorkItemRepo } from '../../orchestrator/repo-reference.js';
import { signedWorkItems } from '../../orchestrator/signed.js';
import { stageComment, stageFooter } from '../../stages/wording.js';
import { FACTORY_COMMENT_MARKER, isFactoryComment, MAX_SCANNED_COMMENTS, stageResultComment } from '../../stages/feedback.js';
import { approvingChange, editAfter, FALLBACK_TYPE, PLAN_ITEM_TAG, PLAN_STATES } from '../../stages/plan-items.js';
import { Skip, type Check } from '../runner.js';
import { API, service, TAG, type AdoLiveContext } from './context.js';

/** The work item types the reference suite chooses its cases' types from, read as it reads them. */

export const workItemTypes = ({ client, target, project }: AdoLiveContext): Check => ({
  id: 'work-item-types',
  service,
  title: "The project's work item types are listed, with a requirement type the reference suite can create its story as",
  run: async () => {
    const types = await adoForSuite(client, target.organizationUrl).workItemTypes(project);
    const requirement = REQUIREMENT_TYPES.find((type) => types.includes(type));
    if (!requirement) {
      throw new Error(`none of ${REQUIREMENT_TYPES.join(', ')} is among the ${types.length} types listed: ${types.join(', ')}`);
    }
    return `${types.length} types; the story is a ${requirement}, and a bug is ${types.includes('Bug') ? 'a Bug' : 'not covered (no Bug type)'}`;
  },
});

/** The test work item: created, read back, tagged, commented on, given a child, and a second one deleted. */

export const workItem = ({ client, project, repo, runId, found, removeWorkItem }: AdoLiveContext): Check => ({
  id: 'work-item',
  service,
  title: 'A work item is created to test with, assigned to the token owner (to nobody when the suite runs as the app)',
  creates: 'a User Story, and under it a child Task, a Plan (where the process has the type) and a Task holding a plan',
  needs: ['identity'],
  run: async (context) => {
    const { me } = found;
    const created = await client.post<{ id: number }>('wit/workitems/$User%20Story', {
      project,
      query: { 'api-version': API },
      contentType: 'application/json-patch+json',
      body: [
        { op: 'add', path: '/fields/System.Title', value: `Sigil Factory live check ${runId}` },
        { op: 'add', path: '/fields/System.Description', value: `Repo: ${repo}\n\nCreated by the factory's live checks. Safe to delete.` },
        { op: 'add', path: '/fields/System.Tags', value: 'live-check' },
        // A work item is assigned to a person; an app stands in for none, so nothing is assigned when the suite runs as one.
        ...(me?.signIn && me.kind !== 'app' ? [{ op: 'add', path: '/fields/System.AssignedTo', value: me.signIn }] : []),
      ],
    });
    found.itemId = created.id;
    context.cleanup(`work item ${found.itemId} in ${project}`, removeWorkItem(found.itemId));
    return `work item ${found.itemId}`;
  },
});

export const workItemContext = ({ project, repo, runId, gateway, found }: AdoLiveContext): Check => ({
  id: 'context',
  service,
  title: "The work item's title, description, tags and owner are read back",
  needs: ['work-item'],
  run: async () => {
    const { me } = found;
    const context = await gateway.getContext(project, found.itemId);
    if (!context.workItem.title.includes(runId) || !context.description.includes(`Repo: ${repo}`)) {
      throw new Error(`the context read back does not match what was written (title "${context.workItem.title}")`);
    }
    if (!context.workItem.tags.includes('live-check')) {
      throw new Error(`the tag written at creation was not read back (tags: ${context.workItem.tags.join(', ') || 'none'})`);
    }
    if (me?.signIn && me.kind !== 'app' && !context.assignedTo) {
      throw new Error('the work item was assigned to the token owner, but no owner was read back');
    }
    found.owner = context.assignedTo ?? null;
    return context.assignedTo ? `owner ${context.assignedTo.name}` : 'no owner set';
  },
});

/** Who the work item is assigned to, read with the work item as the notifier reads it, with the sign-in name a Slack mention looks the owner up by. */
export const workItemOwner = ({ project, gateway, found }: AdoLiveContext): Check => ({
  id: 'work-item-owner',
  service,
  title: "The work item's owner is read with the work item, with their sign-in name, as a mention in Slack looks them up by",
  needs: ['work-item'],
  run: async () => {
    const { me } = found;
    const owner = (await gateway.getWorkItem(project, found.itemId)).assignedTo ?? null;
    if (!me?.signIn || me.kind === 'app') {
      if (owner) {
        throw new Error(`nobody was assigned, but ${owner.signIn} was read back`);
      }
      throw new Skip('nothing is assigned when the checks run as the app');
    }
    if (!owner) {
      throw new Error('the work item was assigned to the token owner, but nobody was read back');
    }
    if (owner.signIn.toLowerCase() !== me.signIn.toLowerCase()) {
      throw new Error(`the owner was read back as ${owner.signIn}, not ${me.signIn}`);
    }
    return `owner ${owner.name}, signing in as ${owner.signIn}`;
  },
});

export const bugFields = ({ client, project, repo, runId, gateway, removeWorkItem }: AdoLiveContext): Check => ({
  id: 'bug-fields',
  service,
  title: "A Bug's Repro Steps and System Info are read back as text, and its Severity as written; the short read names the repo its Repro Steps name",
  creates: 'a Bug, deleted again by the check itself',
  run: async (context) => {
    const steps = `1. Open the orders page for live check ${runId}`;
    const system = `Windows 11, Edge, live check ${runId}`;
    const severity = '2 - High';
    // Repro Steps and System Info are rich-text fields: written as HTML, as the editor writes them,
    // with a non-breaking space after `Repo:` as the editor writes one (Bug 413, 30 November 2026).
    const created = await client.post<{ id: number }>('wit/workitems/$Bug', {
      project,
      query: { 'api-version': API },
      contentType: 'application/json-patch+json',
      body: [
        { op: 'add', path: '/fields/System.Title', value: `Sigil Factory live check ${runId}, a Bug` },
        { op: 'add', path: '/fields/Microsoft.VSTS.TCM.ReproSteps', value: `<div>Repo:&nbsp;${repo} </div><div>${steps}</div><div>2. Export &amp; save</div>` },
        { op: 'add', path: '/fields/Microsoft.VSTS.TCM.SystemInfo', value: `<div>${system}</div>` },
        { op: 'add', path: '/fields/Microsoft.VSTS.Common.Severity', value: severity },
      ],
    });
    let deleted = false;
    // Registered at once, in case the delete below fails; it does nothing once the check has deleted the item.
    context.cleanup(`Bug ${created.id} in ${project}`, async () => {
      if (!deleted) {
        await removeWorkItem(created.id)();
      }
    });
    const read = await gateway.getContext(project, created.id);
    // The short read intake is given, with the field list: the repo is found in the Repro Steps.
    const short = await gateway.getWorkItem(project, created.id);
    await removeWorkItem(created.id)();
    deleted = true;
    if (read.workItem.type !== 'Bug') {
      throw new Error(`the work item was created as a Bug, and read back as "${read.workItem.type}"`);
    }
    if (read.reproSteps !== `Repo: ${repo}\n${steps}\n2. Export & save`) {
      throw new Error(`the Repro Steps were not read back as the text written: "${read.reproSteps}"`);
    }
    if (short.reproSteps !== read.reproSteps || findWorkItemRepo(short)?.name !== repo) {
      throw new Error(`the short read of the Bug did not name the repo its Repro Steps name: "${short.reproSteps ?? ''}"`);
    }
    if (read.systemInfo !== system) {
      throw new Error(`the System Info was not read back as the text written: "${read.systemInfo}"`);
    }
    if (read.severity !== severity) {
      throw new Error(`the Severity was written as "${severity}", and read back as "${read.severity}"`);
    }
    return `Bug ${created.id}, severity ${read.severity}, priority ${read.priority ?? 'none'}`;
  },
});

/**
 * A work item's parent as a stage is given it: a User Story with its Description kept as
 * Markdown and its Acceptance Criteria as HTML, and a child Task under it, whose context names
 * the parent and gives the two fields as text, each as it is kept. Azure DevOps sanitises a
 * Markdown field as HTML when it is written (a bare `&` is stored as `&amp;`, and
 * `<string, number>` is taken for a tag and dropped), so the Markdown is written with `&` and
 * `<` escaped, and must be read back as the text before escaping.
 */
export const parentContext = ({ client, project, runId, gateway, removeWorkItem }: AdoLiveContext): Check => ({
  id: 'parent-context',
  service,
  title: "A work item's parent is read with its context: its Description as the Markdown kept, and its Acceptance Criteria as text from HTML",
  creates: 'a User Story and a child Task under it, both deleted again by the check itself',
  run: async (context) => {
    const markdown = `## Design ${runId}\n\nUse \`Map<string, number>\` & the tokens in \`site.css\`.`;
    const parent = await client.post<{ id: number }>('wit/workitems/$User%20Story', {
      project,
      query: { 'api-version': API },
      contentType: 'application/json-patch+json',
      body: [
        { op: 'add', path: '/fields/System.Title', value: `Sigil Factory live check ${runId}, a parent` },
        { op: 'add', path: '/fields/System.Description', value: markdown.replace(/&/g, '&amp;').replace(/</g, '&lt;') },
        { op: 'add', path: '/multilineFieldsFormat/System.Description', value: 'Markdown' },
        // Acceptance Criteria as the editor writes it, as HTML.
        { op: 'add', path: '/fields/Microsoft.VSTS.Common.AcceptanceCriteria', value: `<ul><li>Every page has the header, ${runId}</li><li>Links &amp; buttons</li></ul>` },
      ],
    });
    const removed = new Set<number>();
    const remove = async (id: number) => {
      if (!removed.has(id)) {
        await removeWorkItem(id)();
        removed.add(id);
      }
    };
    context.cleanup(`User Story ${parent.id} in ${project}`, () => remove(parent.id));
    const child = await gateway.createChildTask(project, parent.id, `Live check child of a parent ${runId}`);
    context.cleanup(`child task ${child} in ${project}`, () => remove(child));
    const read = await gateway.getContext(project, child);
    await remove(child);
    await remove(parent.id);
    if (!read.parent) {
      throw new Error(`the parent ${parent.id} was not read with its child's context${read.parentUnreadable ? `: ${read.parentUnreadable.error}` : ''}`);
    }
    if (read.parent.id !== parent.id || read.parent.type !== 'User Story' || !read.parent.title.includes(runId)) {
      throw new Error(`the parent was read back as #${read.parent.id} [${read.parent.type}] "${read.parent.title}"`);
    }
    if (read.parent.description !== markdown) {
      throw new Error(`the parent's Description was not read back as the Markdown written: "${read.parent.description}"`);
    }
    if (read.parent.acceptanceCriteria !== `- Every page has the header, ${runId}\n- Links & buttons`) {
      throw new Error(`the parent's Acceptance Criteria were not read back as text: "${read.parent.acceptanceCriteria}"`);
    }
    return `User Story ${parent.id} [${read.parent.state}], read from Task ${child}`;
  },
});

/**
 * A rerun is told what changed in its work item since its earlier result was posted, from the
 * work item as it was then (bug 749): `asOf` must give back the revision in force at a time,
 * its text read as `getContext` reads it, before and after the format changes to Markdown.
 */
export const workItemAsOf = ({ client, project, runId, gateway, removeWorkItem }: AdoLiveContext): Check => ({
  id: 'work-item-as-of',
  service,
  title: "A work item's title, description and acceptance criteria are read as they were at a time before an edit, by asOf, and as they are after it",
  creates: 'a User Story, deleted again at the end',
  needs: ['work-item'],
  run: async (context) => {
    const created = await client.post<{ id: number }>('wit/workitems/$User%20Story', {
      project,
      query: { 'api-version': API },
      contentType: 'application/json-patch+json',
      body: [
        { op: 'add', path: '/fields/System.Title', value: `Sigil Factory live check ${runId}, as of` },
        { op: 'add', path: '/fields/System.Description', value: '<div>Add a "Source on GitHub" link.</div>' },
      ],
    });
    context.cleanup(`work item ${created.id} in ${project}`, removeWorkItem(created.id));
    const changedAt = async () => {
      const read = await client.get<{ rev?: number; fields?: Record<string, unknown> }>(`wit/workitems/${created.id}`, { project, query: { 'api-version': API } });
      return { rev: read.rev ?? 0, at: String(read.fields?.['System.ChangedDate'] ?? '') };
    };
    const first = await changedAt();
    const before = await gateway.getContext(project, created.id);
    // The edit a person makes: the Description reworded, Acceptance Criteria added, both kept as Markdown as the factory writes a story's.
    await gateway.setStoryText(project, created.id, first.rev, { description: 'Add a **View on GitHub** button matching `/factory/`.', acceptanceCriteria: '- The button reads "View on GitHub".' });
    const second = await changedAt();
    const after = await gateway.getContext(project, created.id);

    const then = await gateway.textAsOf(project, created.id, first.at);
    const expectedThen = { title: before.workItem.title, description: before.description, acceptanceCriteria: before.acceptanceCriteria };
    if (JSON.stringify(then) !== JSON.stringify(expectedThen)) {
      throw new Error(`as of ${first.at} (revision ${first.rev}) the work item read as ${JSON.stringify(then)}, not as it was then: ${JSON.stringify(expectedThen)}`);
    }
    const now = await gateway.textAsOf(project, created.id, second.at);
    const expectedNow = { title: after.workItem.title, description: after.description, acceptanceCriteria: after.acceptanceCriteria };
    if (JSON.stringify(now) !== JSON.stringify(expectedNow)) {
      throw new Error(`as of ${second.at} (revision ${second.rev}) the work item read as ${JSON.stringify(now)}, not as getContext reads it: ${JSON.stringify(expectedNow)}`);
    }
    if (now.description === then.description || now.acceptanceCriteria === then.acceptanceCriteria) {
      throw new Error(`the edit at revision ${second.rev} did not change what was read: ${JSON.stringify({ then, now })}`);
    }
    return `as of revision ${first.rev}: ${JSON.stringify(then.description)}; as of revision ${second.rev}: ${JSON.stringify(now.description)}`;
  },
});

/**
 * A work item's related work items as a stage is given them: a User Story (or the project's
 * story type) with two links, one to a work item of the first type the default requirement
 * patterns match (Sigil's Requirement, CMMI's), with its required fields filled in, and one to
 * another story. The context must read both whole, from what the organization reports of their
 * types and fields: the requirement as one, with its state's category, its Description and
 * Acceptance Criteria as text from HTML and a custom field as an attribute; the story as
 * background, its Description as the Markdown kept. A project with no such type has only the
 * story checked, and says so.
 */
export const relatedContext = ({ client, project, runId, gateway, removeWorkItem }: AdoLiveContext): Check => ({
  id: 'related-context',
  service,
  title: "A work item's related work items are read whole with its context, a requirement as one, from their types' fields",
  creates: 'a User Story, a requirement and a second story linked to it, all deleted again by the check itself',
  run: async (context) => {
    const types = await gateway.workItemTypes(project);
    const storyType = REQUIREMENT_TYPES.find((type) => types.includes(type) && !isRequirementType(type, DEFAULT_REQUIREMENT_TYPES)) ?? 'User Story';
    const requirementType = types.find((type) => isRequirementType(type, DEFAULT_REQUIREMENT_TYPES)) ?? null;
    const gone = new Set<number>();
    const deleteOnce = async (id: number) => {
      if (!gone.has(id)) {
        await removeWorkItem(id)();
        gone.add(id);
      }
    };
    const create = async (type: string, fields: [string, unknown][], markdown = false) => {
      const made = await client.post<{ id: number; url: string }>(`wit/workitems/$${encodeURIComponent(type)}`, {
        project,
        query: { 'api-version': API },
        contentType: 'application/json-patch+json',
        body: [
          ...fields.map(([field, value]) => ({ op: 'add', path: `/fields/${field}`, value })),
          ...(markdown ? [{ op: 'add', path: '/multilineFieldsFormat/System.Description', value: 'Markdown' }] : []),
        ],
      });
      context.cleanup(`${type} ${made.id} in ${project}`, () => deleteOnce(made.id));
      return made;
    };

    const background = await create(
      storyType,
      [
        ['System.Title', `Sigil Factory live check ${runId}, a related story`],
        ['System.Description', `**Load** the references, ${runId}`],
      ],
      true,
    );
    let requirement: { id: number; url: string } | null = null;
    let custom: RequiredValue | null = null;
    let required: RequiredValue[] = [];
    if (requirementType) {
      // Its required fields of the process's own: Sigil's Requirement ID with the run's ID, and Introduced In with one of its listed versions.
      const definition = await client.get<{ value?: TypeField[] }>(`wit/workitemtypes/${encodeURIComponent(requirementType)}/fields`, { project, query: { 'api-version': API, $expand: 'allowedValues' } });
      required = requiredValues(definition.value ?? [], runId);
      custom = required.find((field) => !field.listed) ?? required[0] ?? null;
      requirement = await create(requirementType, [
        ['System.Title', `Sigil Factory live check ${runId}, a requirement`],
        ['System.Description', `<p><b>Checker</b> ${runId}</p>`],
        ['Microsoft.VSTS.Common.AcceptanceCriteria', `<ul><li>Lists missing targets, ${runId}</li></ul>`],
        ...required.map((field): [string, unknown] => [field.field, field.value]),
      ]);
    }
    const story = await create(storyType, [['System.Title', `Sigil Factory live check ${runId}, with related work items`]]);
    await client.patch<unknown>(`wit/workitems/${story.id}`, {
      project,
      query: { 'api-version': API },
      contentType: 'application/json-patch+json',
      body: [
        ...(requirement ? [{ op: 'add', path: '/relations/-', value: { rel: 'System.LinkTypes.Related', url: requirement.url } }] : []),
        { op: 'add', path: '/relations/-', value: { rel: 'System.LinkTypes.Dependency-Reverse', url: background.url } },
      ],
    });

    const read = await gateway.getContext(project, story.id);
    for (const id of [story.id, background.id, ...(requirement ? [requirement.id] : [])]) {
      await deleteOnce(id);
    }
    if (read.relatedWarnings?.length) {
      throw new Error(`the types or fields could not be learnt: ${read.relatedWarnings.join('; ')}`);
    }
    const other = read.related?.find((each) => each.id === background.id);
    if (!other || other.requirement || other.relation !== 'Predecessor' || !other.stateCategory) {
      throw new Error(`the related story ${background.id} was not read whole as background with a Predecessor link and a state category: ${JSON.stringify(other ?? read.relatedNotRead ?? null)}`);
    }
    if (other.fields[0]?.name !== 'Description' || other.fields[0].text !== `**Load** the references, ${runId}`) {
      throw new Error(`the related story's Description was not read as the Markdown kept: ${JSON.stringify(other.fields)}`);
    }
    if (!requirement) {
      return `no type of ${types.length} matches *requirement*; the related ${storyType} ${background.id} was read whole as background`;
    }
    const found = read.related?.find((each) => each.id === requirement.id);
    if (!found || !found.requirement || found.relation !== 'Related' || !found.stateCategory) {
      throw new Error(`the ${requirementType} ${requirement.id} was not read whole as a requirement with a state category: ${JSON.stringify(found ?? read.relatedNotRead ?? null)}`);
    }
    const text = found.fields.map((field) => `${field.name}: ${field.text}`);
    if (text[0] !== `Description: Checker ${runId}` || text[1] !== `Acceptance Criteria: - Lists missing targets, ${runId}`) {
      throw new Error(`the ${requirementType}'s fields were not read as text from HTML, Description first: ${JSON.stringify(text)}`);
    }
    if (custom && !found.attributes.some((attribute) => attribute.value === String(custom.value))) {
      throw new Error(`the ${requirementType}'s field ${custom.field} was not given as an attribute: ${JSON.stringify(found.attributes)}`);
    }
    if (read.related?.[0]?.id !== requirement.id) {
      throw new Error('the requirement was not read before the story');
    }
    const listed = required.filter((field) => field.listed).map((field) => `${field.field} from its list, ${JSON.stringify(field.value)}`);
    return `${requirementType} ${requirement.id} [${found.state} (${found.stateCategory})] as a requirement with ${found.attributes.length} attributes${listed.length > 0 ? ` (${listed.join('; ')})` : ''}, and ${storyType} ${background.id} as background, from ${storyType} ${read.workItem.id}`;
  },
});

/** A field of a work item type as `workitemtypes/{type}/fields?$expand=allowedValues` gives it. */
export interface TypeField {
  referenceName?: string;
  alwaysRequired?: boolean;
  allowedValues?: unknown[];
}

/** A required field and what a check creating the type fills it with. */
export interface RequiredValue {
  field: string;
  value: unknown;
  /** Whether the value is one of the field's allowed values. */
  listed: boolean;
}

/**
 * What a check fills a type's required fields of the process's own with (not `System.` or
 * `Microsoft.`, which Azure DevOps fills itself): the first of a field's allowed values where it
 * has a list of them, which refuses anything else (bug 793: Sigil's Introduced In), and
 * otherwise `live <run ID>`.
 */
export function requiredValues(fields: readonly TypeField[], runId: string): RequiredValue[] {
  return fields
    .filter((field): field is TypeField & { referenceName: string } => field.alwaysRequired === true && typeof field.referenceName === 'string' && !/^(System|Microsoft)\./i.test(field.referenceName))
    .map((field) => {
      const allowed = field.allowedValues ?? [];
      return allowed.length > 0 ? { field: field.referenceName, value: allowed[0], listed: true } : { field: field.referenceName, value: `live ${runId}`, listed: false };
    });
}

export const tags = ({ project, gateway, found }: AdoLiveContext): Check => ({
  id: 'tags',
  service,
  title: 'Tags are replaced, not merged, and only at the revision that was read',
  needs: ['work-item'],
  run: async () => {
    const before = await gateway.getWorkItem(project, found.itemId);
    const after = await gateway.setTags(project, found.itemId, before.rev, [TAG]);
    if (after.tags.join(',') !== TAG) {
      throw new Error(`setting the tags to "${TAG}" left "${after.tags.join(', ')}": tags were merged, not replaced`);
    }
    // The revision read before the change is now stale, and must be refused.
    try {
      await gateway.setTags(project, found.itemId, before.rev, ['factory:should-not-be-written']);
    } catch (error) {
      if (error instanceof RevisionConflictError) {
        return `revision ${before.rev} to ${after.rev}`;
      }
      throw error;
    }
    throw new Error('a change at a stale revision was accepted; the revision check does not protect the work item');
  },
});

export const whoTagged = ({ target, project, gateway, found }: AdoLiveContext): Check => ({
  id: 'who-tagged',
  service,
  title:
    target.credential === 'service-principal'
      ? "Who added a tag is found in the work item history: the app, under the same identity ID that connectionData gives it, which is how the factory trusts the tags it adds itself"
      : 'The person who added a tag is found in the work item history',
  needs: ['tags', 'identity'],
  run: async () => {
    const { me } = found;
    const who = await gateway.whoAddedTag(project, found.itemId, TAG);
    if (!who) {
      throw new Error('nobody was found to have added the tag');
    }
    // A person is matched to the allowed list by sign-in name, so the names must agree. The app is
    // known by identity ID instead: the history names it "<tenant>\<object id>" where connectionData
    // gives the object id alone (seen live on 25 November 2026), and that difference does not matter.
    if (me?.signIn && me.kind !== 'app' && who.name.toLowerCase() !== me.signIn.toLowerCase()) {
      throw new Error(`the tag was attributed to "${who.name}", not the token owner`);
    }
    if (target.credential === 'service-principal') {
      // Intake trusts a trigger tag the app added by this match alone (orchestrator/trigger-permission.ts), so it must hold live.
      if (!me || who.id.toLowerCase() !== me.id.toLowerCase()) {
        throw new Error(`the history gives the tag's adder the identity ID "${who.id || '(none)'}", not the app's "${me?.id ?? '(unknown)'}" from connectionData: the factory would not know a tag it added itself`);
      }
      if (who.kind === 'person') {
        throw new Error(`the history's descriptor marks the app as a person, so the factory would not trust a tag it added itself`);
      }
      return `${who.name} (${who.displayName || 'no display name'}), ID ${who.id} as connectionData gives it, read as ${who.kind === 'app' ? 'an app' : 'neither a person nor an app'}`;
    }
    return who.name;
  },
});

export const runningQuery = ({ project, gateway, found }: AdoLiveContext): Check => ({
  id: 'running-query',
  service,
  title: "The stuck-tag repair's WIQL query finds a work item by its running tag, with when it last changed",
  needs: ['who-tagged'],
  run: async () => {
    const itemId = found.itemId;
    // A running tag no job stands behind is what the repair looks for; it is taken off again at once.
    const before = await gateway.getWorkItem(project, itemId);
    const tagged = await gateway.setTags(project, itemId, before.rev, [...before.tags, 'factory:implementing']);
    try {
      const running = (await gateway.findRunning(project)).find((item) => item.id === itemId);
      if (!running) {
        throw new Error(`work item ${itemId} carries factory:implementing, but the query for running tags did not find it`);
      }
      if (running.changedAt === null || Math.abs(Date.now() - running.changedAt) > 60 * 60_000) {
        throw new Error(`System.ChangedDate was not read as a time near now (read ${running.changedAt === null ? 'nothing' : new Date(running.changedAt).toISOString()})`);
      }
      return `found, last changed ${new Date(running.changedAt).toISOString()}`;
    } finally {
      await gateway.setTags(project, itemId, tagged.rev, before.tags);
    }
  },
});

export const comment = ({ project, runId, gateway, found }: AdoLiveContext): Check => ({
  id: 'comment',
  service,
  title: 'A Markdown comment is posted and read back',
  needs: ['work-item'],
  run: async () => {
    const marker = `live check ${runId}`;
    await gateway.addComment(project, found.itemId, `## Live check\n\nThis is the ${marker}. A list:\n\n- one\n- two`);
    const context = await gateway.getContext(project, found.itemId);
    if (!context.comments.some((posted) => posted.text.includes(marker))) {
      throw new Error(`the comment was posted but not read back (${context.totalComments} comments on the item)`);
    }
  },
});

export const feedbackComments = ({ client, project, runId, gateway, found }: AdoLiveContext): Check => ({
  id: 'feedback-comments',
  service,
  title: "A work item's comments are read back up to 200 at once, and the factory's own are told from a person's",
  needs: ['comment'],
  run: async () => {
    const itemId = found.itemId;
    // A stage's result as the factory posts it, with text an HTML sanitiser would change if it were not escaped.
    const body = `1. A step for live check ${runId}, with \`<code>\` & an ampersand.`;
    await gateway.addComment(project, itemId, stageComment('Implementation plan', [body], stageFooter('plan', 'live-check', '0'.repeat(40))));
    // A person's answer: posted without the gateway, so it carries no marker. It quotes the factory.
    const answer = `> ## Implementation plan\n\nA person's answer to live check ${runId}.`;
    await client.post<unknown>(`wit/workItems/${itemId}/comments`, { project, query: { format: 'markdown', 'api-version': '7.1-preview.4' }, body: { text: answer } });

    const { comments, totalComments } = await gateway.listComments(project, itemId, MAX_SCANNED_COMMENTS);
    if (totalComments < 3 || comments.length !== totalComments) {
      throw new Error(`three comments were posted, but ${comments.length} were read back of ${totalComments} counted`);
    }
    const notice = comments.findIndex((posted) => posted.text.includes(`This is the live check ${runId}`));
    const result = comments.findIndex((posted) => posted.text.includes(`A step for live check ${runId}`));
    const personal = comments.findIndex((posted) => posted.text.includes(`A person's answer to live check ${runId}`));
    if (notice < 0 || result < 0 || personal < 0) {
      throw new Error('a comment that was posted was not read back');
    }
    if (!(notice < result && result < personal)) {
      throw new Error(`the comments were not read back oldest first (positions ${notice}, ${result}, ${personal})`);
    }
    if (comments.some((posted) => Number.isNaN(Date.parse(posted.createdAt)))) {
      throw new Error('a comment was read back without a time that can be read');
    }
    // The marker is what makes a comment the factory's when nothing else about it says so.
    if (!comments[notice]!.text.trimEnd().endsWith(FACTORY_COMMENT_MARKER) || !isFactoryComment(comments[notice]!.text)) {
      throw new Error(`the factory's marker did not survive being posted and read back; the comment ends: "${comments[notice]!.text.slice(-60)}"`);
    }
    const read = stageResultComment(comments[result]!.text);
    if (read?.stage !== 'plan' || read.body !== body) {
      throw new Error(`a stage's result was not read back as it was posted: ${read ? `"${read.body}"` : 'it was not recognised as a result'}`);
    }
    if (isFactoryComment(comments[personal]!.text)) {
      throw new Error("a person's comment that quotes the factory was taken for one of the factory's own");
    }
    return `${comments.length} comments, marker kept`;
  },
});

export const brandedComments = ({ project, runId, gateway, quiet, found }: AdoLiveContext): Check => ({
  id: 'branded-comments',
  service,
  title: "A result posted under a deployment's own name and signature is read back as a result, without either",
  needs: ['comment'],
  run: async () => {
    // A name and a signature with the marks Azure DevOps or Markdown would act on: a link, a tag,
    // emphasis, and its own mentions of a work item (#), a person (@) and a pull request (!).
    const name = `R&D <Forge> *v2* [x](y) !9 ${runId}`;
    const signature = 'Posted by _the_ **factory**. See #123, @someone, PR !7 & <b>more</b>';
    const body = `1. A step under another name, for live check ${runId}.`;
    const result = withJobLink(stageComment('Implementation plan', [body], stageFooter('plan', 'live-check', '0'.repeat(40), name)), 'https://factory.example.com/#/jobs/live-check', name);
    await signedWorkItems(gateway, () => signature, quiet).addComment(project, found.itemId, result);

    const { comments } = await gateway.listComments(project, found.itemId, MAX_SCANNED_COMMENTS);
    const posted = comments.find((entry) => entry.text.includes(`A step under another name, for live check ${runId}`));
    if (!posted) {
      throw new Error('the comment was posted but not read back');
    }
    if (!posted.text.trimEnd().endsWith(FACTORY_COMMENT_MARKER)) {
      throw new Error(`the marker is not the last line of the signed comment; it ends: "${posted.text.slice(-60)}"`);
    }
    const read = stageResultComment(posted.text);
    if (read?.stage !== 'plan' || read.body !== body) {
      throw new Error(`a result under another name and a signature was not read back as it was posted: ${read ? `"${read.body}"` : 'it was not recognised as a result'}`);
    }
    // How it looks is a person's to check, on the work item's page: the API's rendered text is not what the page shows.
    return 'recognised, with the name, the link and the signature left out of its body';
  },
});

export const deletedWorkItem = ({ client, project, runId, gateway, removeWorkItem }: AdoLiveContext): Check => ({
  id: 'deleted-work-item',
  service,
  title: 'A work item that was deleted is read as not found (404), which is how the factory stops watching its pull request',
  creates: 'a second User Story, deleted again by the check itself',
  run: async (context) => {
    const created = await client.post<{ id: number }>('wit/workitems/$User%20Story', {
      project,
      query: { 'api-version': API },
      contentType: 'application/json-patch+json',
      body: [{ op: 'add', path: '/fields/System.Title', value: `Sigil Factory live check ${runId}, to be deleted` }],
    });
    let deleted = false;
    // Registered at once, in case the delete below fails; it does nothing once the check has deleted the item.
    context.cleanup(`work item ${created.id} in ${project}`, async () => {
      if (!deleted) {
        await removeWorkItem(created.id)();
      }
    });
    await gateway.getWorkItem(project, created.id);
    await removeWorkItem(created.id)();
    deleted = true;
    const read = await gateway.getWorkItem(project, created.id).then(
      () => null,
      (error: unknown) => error,
    );
    if (read === null) {
      throw new Error(`work item ${created.id} was deleted, and can still be read`);
    }
    if (!isGone(read)) {
      throw new Error(`reading the deleted work item ${created.id} did not fail with 404: ${messageOf(read)}`);
    }
    return `work item ${created.id}`;
  },
});

export const childTask = ({ project, runId, gateway, found, removeWorkItem }: AdoLiveContext): Check => ({
  id: 'child-task',
  service,
  title: 'A child Task is created under the work item and shows as its child',
  needs: ['work-item'],
  run: async (context) => {
    const title = `Live check child ${runId}`;
    const childId = await gateway.createChildTask(project, found.itemId, title);
    context.cleanup(`child task ${childId} in ${project}`, removeWorkItem(childId));
    const links = (await gateway.getContext(project, found.itemId)).links;
    if (!links.some((link) => link.relation.toLowerCase() === 'child' && link.id === childId && link.title === title)) {
      throw new Error(`task ${childId} was created but is not listed as a child (links: ${links.map((link) => `${link.relation} #${link.id}`).join(', ') || 'none'})`);
    }
    return `task ${childId}`;
  },
});

/**
 * A plan kept in its own work item, through the factory's gateway: a child of the plan type is
 * created in its first state with its Description kept as Markdown, read back as Markdown,
 * revised, approved by its state, and its history read for who approved it at which revision; a
 * comment on it is noted for whether it moves the revision on; the parent is found by its child
 * in Approved; and an edit after the approval shows in the history before it is moved to
 * Superseded. Skipped where the project's process has no Plan type.
 */
export const planItem = ({ project, runId, gateway, found, removeWorkItem }: AdoLiveContext): Check => ({
  id: 'plan-item',
  service,
  title: 'A plan is kept in a child Plan work item: created as a Draft in Markdown, edited, approved by its state, its approver and revisions read from its history, and moved to Superseded',
  needs: ['work-item'],
  run: async (context) => {
    const types = await gateway.workItemTypes(project);
    const type = types.find((each) => each.toLowerCase() === 'plan');
    if (!type) {
      throw new Skip(`the process of ${project} has no Plan work item type (see docs/playbooks/plans.md); plans there fall back to a child Task, which the plan-task check covers`);
    }
    // `<…>` and `&`, which Azure DevOps drops or changes in a Markdown field unless they are written escaped.
    const markdown = `## Plan ${runId}\n\n1. **Add** the \`export\` button, returning \`Map<string, number>\` & a count.\n2. Test it.`;
    const plan = await gateway.createChild(project, found.itemId, { type, title: `Plan: live check ${runId}`, markdown, tags: [PLAN_ITEM_TAG] });
    context.cleanup(`plan ${plan.id} in ${project}`, removeWorkItem(plan.id));
    if (plan.state !== PLAN_STATES.draft) {
      throw new Error(`plan ${plan.id} was created in the state ${plan.state}, not ${PLAN_STATES.draft}: the type's first state must be ${PLAN_STATES.draft}`);
    }
    const [listed] = (await gateway.childrenOfType(project, found.itemId, type)).filter((child) => child.id === plan.id);
    if (!listed) {
      throw new Error(`plan ${plan.id} was created but is not listed among the children of ${found.itemId} of the type ${type}`);
    }
    if (!listed.markdown || listed.description !== markdown) {
      throw new Error(`plan ${plan.id} did not read back as the Markdown written (markdown: ${listed.markdown}): ${JSON.stringify(listed.description.slice(0, 200))}`);
    }
    const edited = await gateway.setDescription(project, plan.id, `${markdown}\n3. Document it.`);
    const approved = await gateway.setState(project, plan.id, PLAN_STATES.approved);
    if (approved.state !== PLAN_STATES.approved || approved.rev <= edited.rev) {
      throw new Error(`plan ${plan.id} was moved to ${PLAN_STATES.approved} and reads as ${approved.state} at revision ${approved.rev}, after revision ${edited.rev}`);
    }
    const approval = approvingChange(await gateway.changes(project, plan.id));
    if (!approval || approval.rev !== approved.rev || !approval.by) {
      throw new Error(`the history of plan ${plan.id} does not name who moved it to ${PLAN_STATES.approved} at revision ${approved.rev}: ${JSON.stringify(approval)}`);
    }
    const me = found.me?.signIn;
    if (me && approval.by.name.toLowerCase() !== me.toLowerCase() && approval.by.id.toLowerCase() !== (found.me?.id ?? '').toLowerCase()) {
      throw new Error(`the history names ${approval.by.name} as the approver of plan ${plan.id}, not ${me}, who moved it`);
    }
    // Whether a comment moves the revision on: the gate counts only a change to the Description or Title as an edit.
    await gateway.addComment(project, plan.id, `Live check ${runId}: a comment on the plan.`);
    const commented = (await gateway.childrenOfType(project, found.itemId, type)).find((child) => child.id === plan.id)!;
    const commentNote = commented.rev === approved.rev ? 'a comment leaves the revision as it is' : `a comment moved the revision from ${approved.rev} to ${commented.rev}`;
    // Query by a tag the work item has now: the tags check replaces the one it was created with.
    const [tag] = (await gateway.getWorkItem(project, found.itemId)).tags;
    if (!tag) {
      throw new Error(`work item ${found.itemId} has no tag to find it by`);
    }
    const parents = await gateway.parentsWithChildIn(project, tag, { type, state: PLAN_STATES.approved });
    if (!parents.includes(found.itemId)) {
      throw new Error(`work item ${found.itemId}, tagged ${tag}, is not found by its child in ${PLAN_STATES.approved} (found: ${parents.join(', ') || 'none'})`);
    }
    const after = await gateway.setDescription(project, plan.id, `${markdown}\n3. Document it, and the release notes.`);
    const changes = await gateway.changes(project, plan.id);
    const edit = editAfter(changes, approval.rev);
    if (!edit || edit.rev !== after.rev) {
      throw new Error(`the edit of plan ${plan.id} at revision ${after.rev}, after its approval at revision ${approval.rev}, is not in its history as an edit (${JSON.stringify(changes.slice(-3))})`);
    }
    const superseded = await gateway.setState(project, plan.id, PLAN_STATES.superseded);
    if (superseded.state !== PLAN_STATES.superseded) {
      throw new Error(`plan ${plan.id} was moved to ${PLAN_STATES.superseded} and reads as ${superseded.state}`);
    }
    return `plan ${plan.id}: approved by ${approval.by.name} at revision ${approval.rev}, edited after at ${edit.rev}, superseded at ${superseded.rev}; ${commentNote}`;
  },
});

/** A plan where the process has no plan type: a child Task tagged as the plan, with its Description kept as Markdown, read back as Markdown. */
export const planTask = ({ project, runId, gateway, found, removeWorkItem }: AdoLiveContext): Check => ({
  id: 'plan-task',
  service,
  title: "A plan falls back to a child Task tagged factory:plan-item, its Description kept as Markdown, where the process has no Plan type",
  needs: ['work-item'],
  run: async (context) => {
    const markdown = `## Plan ${runId}\n\n- In a **Task**.`;
    const task = await gateway.createChild(project, found.itemId, { type: FALLBACK_TYPE, title: `Plan: live check ${runId}`, markdown, tags: [PLAN_ITEM_TAG] });
    context.cleanup(`plan task ${task.id} in ${project}`, removeWorkItem(task.id));
    const listed = (await gateway.childrenOfType(project, found.itemId, FALLBACK_TYPE)).find((child) => child.id === task.id);
    if (!listed) {
      throw new Error(`task ${task.id} was created but is not listed among the Task children of ${found.itemId}`);
    }
    if (!listed.markdown || listed.description !== markdown || !listed.tags.some((tag) => tag.toLowerCase() === PLAN_ITEM_TAG)) {
      throw new Error(`task ${task.id} did not read back as the Markdown and tag written (markdown: ${listed.markdown}, tags: ${listed.tags.join(', ')}): ${JSON.stringify(listed.description.slice(0, 200))}`);
    }
    return `task ${task.id}, in ${listed.state}, at revision ${listed.rev}`;
  },
});
