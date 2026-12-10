// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ALL_RUNNING_TAGS, TRIGGER_TAGS, parseTags } from '../orchestrator/tags.js';
import {
  RevisionConflictError,
  type ChildWorkItemSource,
  type NewPlanItem,
  type ParentWorkItem,
  type ReferenceLink,
  type PlanItem,
  type PlanItemChange,
  type PlanItemGateway,
  type RelatedNotRead,
  type RelatedOptions,
  type RelatedWorkItem,
  type RunningTagSource,
  type RunningWorkItem,
  type StateAndOwner,
  type StoryText,
  type StoryTextGateway,
  type TagAdder,
  type TriggerSource,
  type WorkItemContext,
  type WorkItemContextSource,
  type WorkItemFamily,
  type WorkItemGateway,
  type WorkItemPerson,
  type WorkItemSnapshot,
  type WorkItemStateGateway,
  type WorkItemText,
  type WorkItemTypeState,
  type WorkItemWithState,
} from '../orchestrator/ports.js';
import { AdoHttpError, type AdoClient } from './client.js';
import { markFactoryComment } from '../stages/feedback.js';
import { decodeEntities, htmlToText } from './html.js';
import { referenceLinks, type RawRelation } from './reference-links.js';
import { identityKind } from './identity.js';
import { ownerChange, stateChange, typeStatesOf } from './type-states.js';
import { CHILD_LINK, chooseRelated, DEFAULT_RELATED, fieldInfoOf, linkedWorkItemId, PARENT_LINK, relatedContent, relatedLinks, typeInfoOf, type FieldInfo, type RelatedLink, type TypeInfo } from './related-items.js';

const API_VERSION = '7.1';
const REPRO_STEPS = 'Microsoft.VSTS.TCM.ReproSteps';
const COMMENTS_API_VERSION = '7.1-preview.4';
/**
 * The fields a snapshot is read with. Repro Steps are asked for of every type: one whose type
 * does not have the field reads without it, and no error (seen live on 30 November 2026).
 */
const SNAPSHOT_FIELDS = ['System.Title', 'System.WorkItemType', 'System.Tags', 'System.Description', REPRO_STEPS, 'System.AssignedTo'];
/** Azure DevOps returns at most 200 work items, and 200 updates, per call. */
const PAGE_SIZE = 200;

/** How many of the latest comments a stage is given. */
const RECENT_COMMENTS = 20;

interface RawWorkItem {
  id: number;
  rev: number;
  fields?: Record<string, unknown>;
  relations?: RawRelation[];
  /** How each multi-line field is kept, by field: `markdown` or `html`. A field it leaves out is HTML. */
  multilineFieldsFormat?: Record<string, unknown>;
}

interface RawComment {
  text?: string;
  createdDate?: string;
  createdBy?: { displayName?: string };
}

interface RawUpdate {
  rev?: number;
  revisedBy?: { id?: string; uniqueName?: string; displayName?: string; descriptor?: string };
  fields?: Record<string, { oldValue?: unknown; newValue?: unknown } | undefined>;
}

interface Page<T> {
  count?: number;
  value: T[];
}

/** Marks a Task the plan stage created. Not a trigger: it starts nothing. */
export const PLAN_TASK_TAG = 'factory:plan-task';

/** The field the plan is written into, and the operation that keeps it as Markdown. */
const DESCRIPTION = 'System.Description';
const ACCEPTANCE_CRITERIA = 'Microsoft.VSTS.Common.AcceptanceCriteria';
/** The operation that keeps a multi-line field as Markdown. */
const markdownFormat = (field: string) => ({ op: 'add', path: `/multilineFieldsFormat/${field}`, value: 'Markdown' });
const MARKDOWN_FORMAT = markdownFormat(DESCRIPTION);

/** A value for a WIQL query, quoted, with a quote in it doubled. */
const wiqlText = (value: string) => `'${value.replace(/'/g, `''`)}'`;

/** Work items in Azure DevOps, as the orchestrator needs them. */
export class AdoWorkItemGateway implements WorkItemGateway, TriggerSource, RunningTagSource, WorkItemContextSource, PlanItemGateway, WorkItemStateGateway, ChildWorkItemSource, StoryTextGateway {
  constructor(private readonly client: AdoClient) {}

  async getWorkItem(project: string, id: number): Promise<WorkItemSnapshot> {
    const raw = await this.client.get<RawWorkItem>(`wit/workitems/${id}`, {
      project,
      query: { fields: SNAPSHOT_FIELDS.join(','), 'api-version': API_VERSION },
    });
    return toSnapshot(project, raw);
  }

  async setTags(project: string, id: number, rev: number, tags: string[]): Promise<WorkItemSnapshot> {
    try {
      const raw = await this.client.patch<RawWorkItem>(`wit/workitems/${id}`, {
        project,
        query: { 'api-version': API_VERSION },
        contentType: 'application/json-patch+json',
        body: [
          // Azure DevOps rejects the whole patch if the work item has moved past `rev`.
          { op: 'test', path: '/rev', value: rev },
          // `replace`, not `add`: for System.Tags, `add` merges into the existing tags, so a
          // trigger tag would never be removed. Seen on the live service.
          { op: 'replace', path: '/fields/System.Tags', value: tags.join('; ') },
        ],
      });
      return toSnapshot(project, raw);
    } catch (error) {
      if (isRevisionConflict(error)) {
        throw new RevisionConflictError(project, id);
      }
      throw error;
    }
  }

  async addComment(project: string, id: number, markdown: string): Promise<void> {
    await this.client.post<unknown>(`wit/workItems/${id}/comments`, {
      project,
      query: { format: 'markdown', 'api-version': COMMENTS_API_VERSION },
      // Every comment the factory posts ends with its marker, so that it can tell its own comments from people's.
      body: { text: escapeForComment(markFactoryComment(markdown)) },
    });
  }

  async whoAddedTag(project: string, id: number, tag: string): Promise<TagAdder | null> {
    const wanted = normalise(tag);
    let latest: TagAdder | null = null;
    // An update lists only the fields it changed, so AuthorizedAs appears only when the identity
    // differs from the change before. The identity at each change is the last one listed so far.
    let authorized: RawUpdate['revisedBy'] | null = null;
    for (let skip = 0; ; skip += PAGE_SIZE) {
      const page = await this.client.get<Page<RawUpdate>>(`wit/workItems/${id}/updates`, {
        project,
        query: { $top: PAGE_SIZE, $skip: skip, 'api-version': API_VERSION },
      });
      // Updates come oldest first, so the last match is the most recent time the tag was added.
      for (const update of page.value) {
        authorized = authorizedAs(update) ?? authorized;
        const change = update.fields?.['System.Tags'];
        if (change && hasTag(change.newValue, wanted) && !hasTag(change.oldValue, wanted)) {
          // Carried forward, it is still this change's: an update leaves AuthorizedAs out only when it is unchanged.
          latest = tagAdder(authorized ?? update.revisedBy);
        }
      }
      if (page.value.length < PAGE_SIZE) {
        return latest;
      }
    }
  }

  /**
   * Creates a Task as a child of `parentId`, in the parent's area and iteration, tagged so
   * it is plain that the factory made it.
   */
  async createChildTask(project: string, parentId: number, title: string): Promise<number> {
    const parent = await this.client.get<RawWorkItem & { url?: string }>(`wit/workitems/${parentId}`, {
      project,
      query: { fields: 'System.AreaPath,System.IterationPath', 'api-version': API_VERSION },
    });
    if (!parent.url) {
      throw new Error(`Work item ${parentId} has no address to link a child to`);
    }
    const fields = parent.fields ?? {};
    const operations = [
      { op: 'add', path: '/fields/System.Title', value: title },
      { op: 'add', path: '/fields/System.Tags', value: PLAN_TASK_TAG },
      ...(text(fields['System.AreaPath']) ? [{ op: 'add', path: '/fields/System.AreaPath', value: text(fields['System.AreaPath']) }] : []),
      ...(text(fields['System.IterationPath']) ? [{ op: 'add', path: '/fields/System.IterationPath', value: text(fields['System.IterationPath']) }] : []),
      { op: 'add', path: '/relations/-', value: { rel: 'System.LinkTypes.Hierarchy-Reverse', url: parent.url } },
    ];
    const created = await this.client.post<{ id: number }>('wit/workitems/$Task', {
      project,
      query: { 'api-version': API_VERSION },
      contentType: 'application/json-patch+json',
      body: operations,
    });
    return created.id;
  }

  /** The names of the work item types the project's process has, as `GET wit/workitemtypes` lists them. */
  async workItemTypes(project: string): Promise<string[]> {
    const found = await this.client.get<{ value?: { name?: unknown }[] }>('wit/workitemtypes', { project, query: { 'api-version': API_VERSION } });
    return (found.value ?? []).map((type) => type.name).filter((name): name is string => typeof name === 'string');
  }

  /**
   * The children of `parentId` of the type, oldest first: the parent's child links, the
   * children's types read in one batch, and each child of the type read whole, for its
   * Description and the format it is kept in.
   */
  async childrenOfType(project: string, parentId: number, type: string): Promise<PlanItem[]> {
    const parent = await this.client.get<RawWorkItem>(`wit/workitems/${parentId}`, { project, query: { $expand: 'relations', 'api-version': API_VERSION } });
    const ids = [...new Set((parent.relations ?? []).filter((relation) => relation.rel === CHILD_LINK).map((relation) => linkedWorkItemId(relation.url)))].filter((id): id is number => id !== null);
    if (ids.length === 0) {
      return [];
    }
    const batch = await this.client.post<Page<RawWorkItem | null>>('wit/workitemsbatch', {
      project,
      query: { 'api-version': API_VERSION },
      body: { ids: ids.slice(0, PAGE_SIZE), fields: ['System.WorkItemType'], errorPolicy: 'omit' },
    });
    const wanted = batch.value
      .filter((item): item is RawWorkItem => item !== null && text(item.fields?.['System.WorkItemType']).toLowerCase() === type.toLowerCase())
      .map((item) => item.id)
      .sort((a, b) => a - b);
    const children: PlanItem[] = [];
    for (const id of wanted) {
      children.push(this.toPlanItem(project, await this.client.get<RawWorkItem>(`wit/workitems/${id}`, { project, query: { 'api-version': API_VERSION } })));
    }
    return children;
  }

  /**
   * Creates a child of `parentId` of the item's type, in the parent's area and iteration, with
   * its Description kept as Markdown (`multilineFieldsFormat`), and assigned to the person given
   * by their sign-in name, as `setAssignedTo` does (nobody when none is given). It starts in its
   * type's first state, which Azure DevOps sets: Draft for a Plan.
   */
  async createChild(project: string, parentId: number, item: NewPlanItem): Promise<PlanItem> {
    const parent = await this.client.get<RawWorkItem & { url?: string }>(`wit/workitems/${parentId}`, {
      project,
      query: { fields: 'System.AreaPath,System.IterationPath', 'api-version': API_VERSION },
    });
    if (!parent.url) {
      throw new Error(`Work item ${parentId} has no address to link a child to`);
    }
    const fields = parent.fields ?? {};
    const created = await this.client.post<RawWorkItem>(`wit/workitems/$${encodeURIComponent(item.type)}`, {
      project,
      query: { 'api-version': API_VERSION },
      contentType: 'application/json-patch+json',
      body: [
        { op: 'add', path: '/fields/System.Title', value: item.title },
        { op: 'add', path: `/fields/${DESCRIPTION}`, value: escapeForMarkdownField(item.markdown) },
        MARKDOWN_FORMAT,
        ...(item.tags.length > 0 ? [{ op: 'add', path: '/fields/System.Tags', value: item.tags.join('; ') }] : []),
        ...(item.assignedTo ? ownerChange(item.assignedTo) : []),
        ...(text(fields['System.AreaPath']) ? [{ op: 'add', path: '/fields/System.AreaPath', value: text(fields['System.AreaPath']) }] : []),
        ...(text(fields['System.IterationPath']) ? [{ op: 'add', path: '/fields/System.IterationPath', value: text(fields['System.IterationPath']) }] : []),
        { op: 'add', path: '/relations/-', value: { rel: PARENT_LINK, url: parent.url } },
      ],
    });
    return this.toPlanItem(project, created);
  }

  /** Replaces the Description, kept as Markdown. */
  async setDescription(project: string, id: number, markdown: string): Promise<PlanItem> {
    return this.patchPlan(project, id, [{ op: 'add', path: `/fields/${DESCRIPTION}`, value: escapeForMarkdownField(markdown) }, MARKDOWN_FORMAT]);
  }

  /** Moves the work item to the state; Azure DevOps refuses one its type does not have. */
  async setState(project: string, id: number, state: string): Promise<PlanItem> {
    return this.patchPlan(project, id, [{ op: 'add', path: '/fields/System.State', value: state }]);
  }

  /**
   * Every change in the work item's history, oldest first: its revision, when it was made,
   * who made it (from `System.AuthorizedAs`, carried forward as for a tag: see `whoAddedTag`),
   * the state it moved to, whether it changed the Description or the Title, and whether it
   * changed the Acceptance Criteria.
   */
  async changes(project: string, id: number): Promise<PlanItemChange[]> {
    const changes: PlanItemChange[] = [];
    let authorized: RawUpdate['revisedBy'] | null = null;
    for (let skip = 0; ; skip += PAGE_SIZE) {
      const page = await this.client.get<Page<RawUpdate>>(`wit/workItems/${id}/updates`, {
        project,
        query: { $top: PAGE_SIZE, $skip: skip, 'api-version': API_VERSION },
      });
      for (const update of page.value) {
        authorized = authorizedAs(update) ?? authorized;
        const fields = update.fields ?? {};
        const state = fields['System.State'];
        changes.push({
          rev: typeof update.rev === 'number' ? update.rev : changes.length + 1,
          at: text(fields['System.ChangedDate']?.newValue),
          by: tagAdder(authorized ?? update.revisedBy),
          state: state && text(state.newValue) ? { from: text(state.oldValue) || null, to: text(state.newValue) } : null,
          edited: fields[DESCRIPTION] !== undefined || fields['System.Title'] !== undefined,
          ...(fields[ACCEPTANCE_CRITERIA] !== undefined ? { criteria: true } : {}),
        });
      }
      if (page.value.length < PAGE_SIZE) {
        return changes;
      }
    }
  }

  /**
   * The work items in the project tagged `tag` with a child of the type in the state, by one
   * WIQL query of links, whatever the number of items.
   */
  async parentsWithChildIn(project: string, tag: string, child: { type: string; state: string }): Promise<number[]> {
    const query = [
      'SELECT [System.Id] FROM WorkItemLinks WHERE',
      `([Source].[System.TeamProject] = @project AND [Source].[System.Tags] CONTAINS ${wiqlText(tag)})`,
      `AND ([System.Links.LinkType] = '${CHILD_LINK}')`,
      `AND ([Target].[System.WorkItemType] = ${wiqlText(child.type)} AND [Target].[System.State] = ${wiqlText(child.state)})`,
      'MODE (MustContain)',
    ].join(' ');
    const result = await this.client.post<{ workItemRelations?: { rel?: string | null; source?: { id?: number } | null; target?: { id?: number } | null }[] }>('wit/wiql', {
      project,
      query: { $top: PAGE_SIZE, 'api-version': API_VERSION },
      body: { query },
    });
    // A row with no link is the top of a tree, the source item itself; the linked rows name it as their source.
    const sources = (result.workItemRelations ?? []).filter((row) => row.rel === CHILD_LINK && typeof row.source?.id === 'number').map((row) => row.source!.id!);
    return [...new Set(sources)].sort((a, b) => a - b);
  }

  /** The States of a work item type of the project's process, in the order `GET wit/workitemtypes/{type}` lists them, each with its category. */
  async typeStates(project: string, type: string): Promise<WorkItemTypeState[]> {
    return typeStatesOf(await this.client.get<unknown>(`wit/workitemtypes/${encodeURIComponent(type)}`, { project, query: { 'api-version': API_VERSION } }));
  }

  /**
   * Moves a work item of any type to the State, at whatever revision it is. Azure DevOps refuses
   * a State the type does not have, or one its rules do not allow from where the item is, with an
   * HTTP error, which is thrown as it is: `moveWorkItem` (`orchestrator/work-item-states.ts`) is
   * what reports it and carries on.
   */
  async setWorkItemState(project: string, id: number, state: string): Promise<StateAndOwner> {
    return this.patchStateAndOwner(project, id, stateChange(state));
  }

  /** Assigns a work item of any type to the person, by their sign-in name, or to nobody, at whatever revision it is. */
  async setAssignedTo(project: string, id: number, person: WorkItemPerson | null): Promise<StateAndOwner> {
    return this.patchStateAndOwner(project, id, ownerChange(person));
  }

  /**
   * A work item with its State, and its children of every type, by ID: the parent read whole
   * for its child links, then the children in batches of 200, each with the fields of a
   * snapshot, its State, its Acceptance Criteria and its Predecessor and Successor links. A child
   * deleted between the two calls, or one the factory may not read, is left out instead of
   * failing the read (`errorPolicy: omit`). The batch reads every field with the relations,
   * since Azure DevOps refuses `$expand` beside a field list; a text kept as Markdown is read as
   * its HTML would be: good enough to read, and never written back.
   */
  async withChildren(project: string, id: number): Promise<WorkItemFamily> {
    // `$expand` cannot be combined with a field list, so this reads every field.
    const parent = await this.client.get<RawWorkItem>(`wit/workitems/${id}`, { project, query: { $expand: 'relations', 'api-version': API_VERSION } });
    const ids = [...new Set((parent.relations ?? []).filter((relation) => relation.rel === CHILD_LINK).map((relation) => linkedWorkItemId(relation.url)))].filter((child): child is number => child !== null).sort((a, b) => a - b);
    const children: WorkItemWithState[] = [];
    for (let from = 0; from < ids.length; from += PAGE_SIZE) {
      const batch = await this.client.post<Page<RawWorkItem | null>>('wit/workitemsbatch', {
        project,
        query: { 'api-version': API_VERSION },
        body: { ids: ids.slice(from, from + PAGE_SIZE), $expand: 'relations', errorPolicy: 'omit' },
      });
      children.push(...batch.value.filter((raw): raw is RawWorkItem => raw !== null).map((raw) => ({ ...withState(project, raw), ...dependencies(raw) })));
    }
    return { parent: withState(project, parent), children: children.sort((a, b) => a.id - b.id) };
  }

  /**
   * Writes a story's Description, its Acceptance Criteria, or both, each escaped and kept as
   * Markdown as a plan's Description is (`setDescription`), in one change made only to the
   * revision given: Azure DevOps rejects the whole patch when the work item has moved past it,
   * as for `setTags`. A text given as null is not in the patch.
   */
  async setStoryText(project: string, id: number, rev: number, story: StoryText): Promise<StateAndOwner> {
    const written: [field: string, markdown: string | null][] = [[DESCRIPTION, story.description], [ACCEPTANCE_CRITERIA, story.acceptanceCriteria]];
    try {
      return await this.patchStateAndOwner(project, id, [
        { op: 'test', path: '/rev', value: rev },
        ...written.flatMap(([field, markdown]) => (markdown === null ? [] : [{ op: 'add', path: `/fields/${field}`, value: escapeForMarkdownField(markdown) }, markdownFormat(field)])),
      ]);
    } catch (error) {
      if (isRevisionConflict(error)) {
        throw new RevisionConflictError(project, id);
      }
      throw error;
    }
  }

  /** One change to a work item, read back from the answer, which is the work item whole. */
  private async patchStateAndOwner(project: string, id: number, body: unknown[]): Promise<StateAndOwner> {
    const raw = await this.client.patch<RawWorkItem>(`wit/workitems/${id}`, { project, query: { 'api-version': API_VERSION }, contentType: 'application/json-patch+json', body });
    const fields = raw.fields ?? {};
    return { project, id: raw.id, rev: raw.rev, type: text(fields['System.WorkItemType']), state: text(fields['System.State']), assignedTo: personOf(fields['System.AssignedTo']) };
  }

  private async patchPlan(project: string, id: number, body: unknown[]): Promise<PlanItem> {
    const raw = await this.client.patch<RawWorkItem>(`wit/workitems/${id}`, { project, query: { 'api-version': API_VERSION }, contentType: 'application/json-patch+json', body });
    return this.toPlanItem(project, raw);
  }

  /** A work item read whole as a plan's: its Description as Markdown when it is kept so, its entities decoded, and as text from its HTML when not. */
  private toPlanItem(project: string, raw: RawWorkItem): PlanItem {
    const fields = raw.fields ?? {};
    const markdown = text(raw.multilineFieldsFormat?.[DESCRIPTION]).toLowerCase() === 'markdown';
    const description = text(fields[DESCRIPTION]);
    return {
      project,
      id: raw.id,
      rev: raw.rev,
      type: text(fields['System.WorkItemType']),
      title: text(fields['System.Title']),
      state: text(fields['System.State']),
      tags: parseTags(text(fields['System.Tags']) || null),
      description: markdown ? decodeEntities(description) : htmlToText(description),
      markdown,
      url: `${this.client.organizationUrl}/${encodeURIComponent(project)}/_workitems/edit/${raw.id}`,
    };
  }

  async getContext(project: string, id: number, options: RelatedOptions = DEFAULT_RELATED): Promise<WorkItemContext> {
    const [raw, recent] = await Promise.all([
      // `$expand` cannot be combined with a field list, so this reads every field.
      this.client.get<RawWorkItem>(`wit/workitems/${id}`, {
        project,
        query: { $expand: 'relations', 'api-version': API_VERSION },
      }),
      this.listComments(project, id, RECENT_COMMENTS),
    ]);
    const fields = raw.fields ?? {};

    const linked = (raw.relations ?? [])
      .map((relation) => ({ relation: text(relation.attributes?.name) || relation.rel || 'Related', id: linkedWorkItemId(relation.url) }))
      .filter((link): link is { relation: string; id: number } => link.id !== null)
      .slice(0, PAGE_SIZE);
    const parentId = (raw.relations ?? []).filter((relation) => relation.rel === PARENT_LINK).map((relation) => linkedWorkItemId(relation.url)).find((id) => id !== null) ?? null;
    const details = new Map<number, RawWorkItem>();
    const [, parent] = await Promise.all([
      linked.length > 0
        ? this.client
            .post<Page<RawWorkItem | null>>('wit/workitemsbatch', {
              project,
              query: { 'api-version': API_VERSION },
              body: {
                ids: [...new Set(linked.map((link) => link.id))],
                fields: ['System.Title', 'System.WorkItemType', 'System.State'],
                errorPolicy: 'omit',
              },
            })
            .then((batch) => {
              for (const item of batch.value) {
                if (item) {
                  details.set(item.id, item);
                }
              }
            })
        : Promise.resolve(),
      parentId === null ? Promise.resolve(null) : this.readParent(project, parentId),
    ]);
    const related = await this.readRelated(project, relatedLinks((raw.relations ?? []).slice(0, PAGE_SIZE), id), details, options);

    return {
      workItem: toSnapshot(project, raw),
      state: text(fields['System.State']),
      assignedTo: identityOf(fields['System.AssignedTo']),
      description: fieldText(raw, DESCRIPTION),
      acceptanceCriteria: fieldText(raw, ACCEPTANCE_CRITERIA),
      reproSteps: htmlToText(text(fields[REPRO_STEPS])),
      systemInfo: htmlToText(text(fields['Microsoft.VSTS.TCM.SystemInfo'])),
      severity: text(fields['Microsoft.VSTS.Common.Severity']).trim(),
      priority: numberOf(fields['Microsoft.VSTS.Common.Priority']),
      ...recent,
      links: linked.map((link) => {
        const detail = details.get(link.id)?.fields ?? {};
        return {
          relation: link.relation,
          id: link.id,
          title: text(detail['System.Title']),
          type: text(detail['System.WorkItemType']),
          state: text(detail['System.State']),
        };
      }),
      ...(parent === null ? {} : 'error' in parent ? { parent: null, parentUnreadable: parent } : { parent: parent.parent }),
      ...(related.items.length > 0 ? { related: related.items } : {}),
      ...(related.notRead.length > 0 ? { relatedNotRead: related.notRead } : {}),
      ...(related.warnings.length > 0 ? { relatedWarnings: related.warnings } : {}),
      ...withReferences([...this.referencesOf('item', raw), ...(parent && !('error' in parent) ? parent.references : [])]),
    };
  }

  /**
   * The related work items read whole (`related-items.ts`): the types of the linked items and
   * the organization's fields are read first, to tell which links to read and where each item's
   * text is, then each chosen item whole, every field and how each is kept. Nothing here fails
   * the job: an item that cannot be read is left one line, and a type or the fields that cannot
   * be read leave the stock fields to read the text from, with a warning for the job's log.
   */
  private async readRelated(
    project: string,
    links: RelatedLink[],
    details: ReadonlyMap<number, RawWorkItem>,
    options: RelatedOptions,
  ): Promise<{ items: RelatedWorkItem[]; notRead: RelatedNotRead[]; warnings: string[] }> {
    if (links.length === 0 || options.limit <= 0) {
      return { items: [], notRead: [], warnings: [] };
    }
    const candidates = links.map((link) => {
      const found = details.get(link.id)?.fields;
      return { ...link, item: found ? { type: text(found['System.WorkItemType']), state: text(found['System.State']), title: text(found['System.Title']) } : null };
    });
    const warnings: string[] = [];
    const typeNames = [...new Set(candidates.flatMap((candidate) => (candidate.item?.type ? [candidate.item.type] : [])))];
    const [types, fieldInfo] = await Promise.all([
      Promise.all(typeNames.map(async (name) => [name.toLowerCase(), await this.typeInfo(project, name, warnings)] as const)).then((entries) => new Map(entries)),
      this.fieldInfo(project, warnings),
    ]);
    const { chosen, notRead } = chooseRelated(candidates, types, options);
    const read = await Promise.all(
      chosen.map(async (link): Promise<{ item: RelatedWorkItem } | { failed: RelatedNotRead }> => {
        try {
          const raw = await this.client.get<RawWorkItem>(`wit/workitems/${link.id}`, { project, query: { 'api-version': API_VERSION } });
          const found = raw.fields ?? {};
          const item: RelatedWorkItem = {
            relation: link.relation,
            id: link.id,
            type: text(found['System.WorkItemType']) || link.item.type,
            state: text(found['System.State']) || link.item.state,
            stateCategory: link.stateCategory,
            title: text(found['System.Title']) || link.item.title,
            requirement: link.requirement,
            ...relatedContent(raw, fieldInfo, types.get(link.item.type.toLowerCase()) ?? null),
          };
          return { item };
        } catch (error) {
          if (error instanceof AdoHttpError) {
            return { failed: { id: link.id, reason: 'unreadable', error: error.message } };
          }
          throw error;
        }
      }),
    );
    return {
      items: read.flatMap((each) => ('item' in each ? [each.item] : [])),
      notRead: [...notRead, ...read.flatMap((each) => ('failed' in each ? [each.failed] : []))],
      warnings,
    };
  }

  /** A work item type's fields and the categories of its states, or null with a warning when it cannot be read. */
  private async typeInfo(project: string, name: string, warnings: string[]): Promise<TypeInfo | null> {
    try {
      const info = typeInfoOf(await this.client.get<unknown>(`wit/workitemtypes/${encodeURIComponent(name)}`, { project, query: { 'api-version': API_VERSION } }));
      if (!info) {
        warnings.push(`The work item type "${name}" was read with no fields or states; its related items' text is taken from the stock fields' order and their states have no category`);
      }
      return info;
    } catch (error) {
      if (error instanceof AdoHttpError) {
        warnings.push(`The work item type "${name}" could not be read (${error.message}); its related items' text is taken in the stock fields' order and their states have no category`);
        return null;
      }
      throw error;
    }
  }

  /** The organization's fields with their data types, or null with a warning when they cannot be read. */
  private async fieldInfo(project: string, warnings: string[]): Promise<Map<string, FieldInfo> | null> {
    try {
      const info = fieldInfoOf(await this.client.get<unknown>('wit/fields', { project, query: { 'api-version': API_VERSION } }));
      if (info.size === 0) {
        warnings.push("The organization's fields were read as none; related items' text is taken from the stock fields and the fields each item says how it keeps");
        return null;
      }
      return info;
    } catch (error) {
      if (error instanceof AdoHttpError) {
        warnings.push(`The organization's fields could not be read (${error.message}); related items' text is taken from the stock fields and the fields each item says how it keeps`);
        return null;
      }
      throw error;
    }
  }

  /** The files a work item read whole points at that a stage may be given (`ado/reference-links.ts`). */
  private referencesOf(owner: ReferenceLink['owner'], raw: RawWorkItem): ReferenceLink[] {
    const fields = raw.fields ?? {};
    return referenceLinks(owner, raw.id, raw.relations ?? [], [text(fields[DESCRIPTION]), text(fields[ACCEPTANCE_CRITERIA])], this.client.organizationUrl);
  }

  /**
   * A work item's parent read whole, every field and its relations, with no field list (which
   * would leave out how each field is kept), and the files it points at. One the factory may
   * not read, or that was deleted, is not an error: the stage runs without it, and says why.
   */
  private async readParent(project: string, id: number): Promise<{ parent: ParentWorkItem; references: ReferenceLink[] } | { id: number; error: string }> {
    try {
      const raw = await this.client.get<RawWorkItem>(`wit/workitems/${id}`, { project, query: { $expand: 'relations', 'api-version': API_VERSION } });
      const fields = raw.fields ?? {};
      return {
        parent: {
          id,
          type: text(fields['System.WorkItemType']),
          state: text(fields['System.State']),
          title: text(fields['System.Title']),
          description: fieldText(raw, DESCRIPTION),
          acceptanceCriteria: fieldText(raw, ACCEPTANCE_CRITERIA),
        },
        references: this.referencesOf('parent', { ...raw, id }),
      };
    } catch (error) {
      if (error instanceof AdoHttpError) {
        return { id, error: error.message };
      }
      throw error;
    }
  }

  /** One page of the work item's newest comments. Azure DevOps gives at most 200 comments in a page. */
  async listComments(project: string, id: number, max: number): Promise<Pick<WorkItemContext, 'comments' | 'totalComments'>> {
    const page = await this.client.get<{ totalCount?: number; comments?: RawComment[] }>(`wit/workItems/${id}/comments`, {
      project,
      query: { $top: Math.min(Math.max(max, 1), PAGE_SIZE), order: 'desc', 'api-version': COMMENTS_API_VERSION },
    });
    const comments = page.comments ?? [];
    return {
      comments: comments
        .map((comment) => ({
          author: comment.createdBy?.displayName ?? 'Unknown',
          createdAt: comment.createdDate ?? '',
          text: htmlToText(comment.text),
        }))
        .reverse(),
      totalComments: page.totalCount ?? comments.length,
    };
  }

  /**
   * The work item as it was at `at`, by Azure DevOps' `asOf`, which answers with the revision in
   * force then: its Title, and its Description and Acceptance Criteria as `getContext` reads
   * them, Markdown or text from HTML by the format that revision kept them in.
   */
  async textAsOf(project: string, id: number, at: string): Promise<WorkItemText> {
    const raw = await this.client.get<RawWorkItem>(`wit/workitems/${id}`, { project, query: { asOf: at, 'api-version': API_VERSION } });
    return { title: text(raw.fields?.['System.Title']), description: fieldText(raw, DESCRIPTION), acceptanceCriteria: fieldText(raw, ACCEPTANCE_CRITERIA) };
  }

  async findTriggered(project: string): Promise<WorkItemSnapshot[]> {
    const anyTrigger = Object.values(TRIGGER_TAGS)
      .map((tag) => `[System.Tags] CONTAINS '${tag}'`)
      .join(' OR ');
    // An item the factory is working on carries a stage's running tag, or the one older versions set.
    const notRunning = ALL_RUNNING_TAGS.map((tag) => `NOT [System.Tags] CONTAINS '${tag}'`).join(' AND ');
    const raws = await this.search(project, `(${anyTrigger}) AND ${notRunning}`, SNAPSHOT_FIELDS);
    return raws.map((raw) => toSnapshot(project, raw));
  }

  /**
   * Work items carrying a running tag, for the stuck-tag repair, oldest change first. It is
   * the same WIQL query as `findTriggered`'s, asking for the running tags instead of
   * excluding them, and it also reads when each item last changed.
   */
  async findRunning(project: string): Promise<RunningWorkItem[]> {
    const anyRunning = ALL_RUNNING_TAGS.map((tag) => `[System.Tags] CONTAINS '${tag}'`).join(' OR ');
    const raws = await this.search(project, `(${anyRunning})`, [...SNAPSHOT_FIELDS, 'System.ChangedDate']);
    return raws.map((raw) => ({ ...toSnapshot(project, raw), changedAt: timeOf(raw.fields?.['System.ChangedDate']) }));
  }

  /** The first page of work items in the project that match `condition`, read with `fields`, oldest change first. */
  private async search(project: string, condition: string, fields: string[]): Promise<RawWorkItem[]> {
    const query = `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND ${condition} ORDER BY [System.ChangedDate] ASC`;
    const result = await this.client.post<{ workItems?: { id: number }[] }>('wit/wiql', {
      project,
      query: { $top: PAGE_SIZE, 'api-version': API_VERSION },
      body: { query },
    });
    const ids = (result.workItems ?? []).map((item) => item.id);
    if (ids.length === 0) {
      return [];
    }
    const batch = await this.client.post<Page<RawWorkItem | null>>('wit/workitemsbatch', {
      project,
      query: { 'api-version': API_VERSION },
      // A work item deleted between the two calls is left out instead of failing the poll.
      body: { ids, fields, errorPolicy: 'omit' },
    });
    return batch.value.filter((raw): raw is RawWorkItem => raw !== null);
  }
}

/** A date field as Unix milliseconds, or null when it is missing or cannot be read. */
function timeOf(value: unknown): number | null {
  const time = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? time : null;
}

/**
 * Azure DevOps runs comment text through an HTML sanitiser before rendering the
 * Markdown, which strips attributes from any tag it finds, even inside a code block:
 * `<button class="x">` is stored as `<button class=x>`, and `Map<string, List<int>>` as
 * `Map>`. The web page decodes entities before it renders, so escaping `&` and `<` keeps
 * code samples intact. `>` is left alone so block quotes work. Seen on the live service.
 *
 * The API's `renderedText` does not decode inside code and shows `&lt;` there; that is not
 * what a person sees. The web page also drops ` class=…` from a code sample, which no
 * escaping avoids. Both are described in docs/internals.md, "How Azure DevOps treats a
 * comment's text".
 */
export function escapeForComment(markdown: string): string {
  return markdown.replace(/&/g, '&amp;').replace(/</g, '&lt;');
}

/**
 * Markdown for a field kept as Markdown, escaped as a comment's is. Azure DevOps sanitises such
 * a field as HTML when it is written: `Map<string, number>` is taken for a tag and dropped, and
 * a bare `&` is stored as `&amp;` (seen live on 27 November 2026). Text written escaped is kept
 * as written, and is read back whole with its entities decoded (`decodeEntities`).
 */
export function escapeForMarkdownField(markdown: string): string {
  return escapeForComment(markdown);
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** `references` for a context, left out when there are none. */
const withReferences = (references: ReferenceLink[]) => (references.length > 0 ? { references } : {});

/**
 * A multi-line field as a stage is given it: the Markdown when it is kept as Markdown, its
 * entities decoded (see `decodeEntities`), and as text from its HTML when not.
 */
function fieldText(raw: RawWorkItem, field: string): string {
  const value = text(raw.fields?.[field]);
  return text(raw.multilineFieldsFormat?.[field]).toLowerCase() === 'markdown' ? decodeEntities(value).trim() : htmlToText(value);
}

/** An integer field such as Priority, or null when it is empty or not a number. */
const numberOf = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * Who made an update, as the history's `revisedBy` names them, or null when it gives no
 * name. The list of people allowed to start jobs is matched against the sign-in name; the
 * ID and the kind are what tell the factory's own app (see `orchestrator/trigger-permission.ts`).
 */
/**
 * Who made a change, from the change's own `System.AuthorizedAs` field: the identity whose
 * credential made it, with its ID, sign-in name and descriptor. The update's `revisedBy` says
 * the same for a person, but for a service principal it carries only a name such as
 * "Sigil Factory <object id>", with no ID (seen live on 25 November 2026), so the factory
 * could not tell its own app from anyone else. `AuthorizedAs`, unlike `ChangedBy`, cannot be
 * set by a request that bypasses rules. Null when the change does not carry it.
 */
function authorizedAs(update: RawUpdate): RawUpdate['revisedBy'] | null {
  const value = update.fields?.['System.AuthorizedAs']?.newValue;
  if (!value || typeof value !== 'object') {
    return null;
  }
  const { id, uniqueName, displayName, descriptor } = value as Record<string, unknown>;
  return typeof id === 'string' && id.length > 0
    ? { id, uniqueName: text(uniqueName) || undefined, displayName: text(displayName) || undefined, descriptor: text(descriptor) || undefined }
    : null;
}

function tagAdder(by: RawUpdate['revisedBy']): TagAdder | null {
  const name = by?.uniqueName || by?.displayName;
  if (!by || !name) {
    return null;
  }
  return { id: by.id ?? '', name, displayName: by.displayName ?? '', kind: identityKind(undefined, by.descriptor) };
}

/** The identity in a person field such as Assigned To, or null when it is empty or has no ID. */
function identityOf(value: unknown): { id: string; name: string } | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const { id, displayName, uniqueName } = value as { id?: unknown; displayName?: unknown; uniqueName?: unknown };
  return typeof id === 'string' && id.length > 0 ? { id, name: text(displayName) || text(uniqueName) || 'the assignee' } : null;
}

function toSnapshot(project: string, raw: RawWorkItem): WorkItemSnapshot {
  const fields = raw.fields ?? {};
  return {
    project,
    id: raw.id,
    rev: raw.rev,
    title: typeof fields['System.Title'] === 'string' ? fields['System.Title'] : '',
    type: typeof fields['System.WorkItemType'] === 'string' ? fields['System.WorkItemType'] : '',
    tags: parseTags(typeof fields['System.Tags'] === 'string' ? fields['System.Tags'] : null),
    description: htmlToText(text(fields['System.Description'])),
    reproSteps: htmlToText(text(fields[REPRO_STEPS])),
    assignedTo: personOf(fields['System.AssignedTo']),
  };
}

/** A snapshot with the work item's State and its Acceptance Criteria as text. */
/** A Predecessor link, and its other end: the work item it names is done before (after) this one. */
const PREDECESSOR_LINK = 'System.LinkTypes.Dependency-Reverse';
const SUCCESSOR_LINK = 'System.LinkTypes.Dependency-Forward';

/** The work items a work item's Predecessor and Successor links name, by ID, from its relations. */
const dependencies = (raw: RawWorkItem): { predecessors: number[]; successors: number[] } => {
  const named = (rel: string) => [...new Set((raw.relations ?? []).filter((relation) => relation.rel === rel).map((relation) => linkedWorkItemId(relation.url)))].filter((id): id is number => id !== null).sort((a, b) => a - b);
  return { predecessors: named(PREDECESSOR_LINK), successors: named(SUCCESSOR_LINK) };
};

const withState = (project: string, raw: RawWorkItem): WorkItemWithState => ({ ...toSnapshot(project, raw), state: text(raw.fields?.['System.State']), acceptanceCriteria: htmlToText(text(raw.fields?.[ACCEPTANCE_CRITERIA])) });

/** The person in a field such as Assigned To, with their sign-in name; null when it is empty, or names nobody with an ID and a sign-in name. */
function personOf(value: unknown): WorkItemPerson | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const { id, displayName, uniqueName } = value as { id?: unknown; displayName?: unknown; uniqueName?: unknown };
  const signIn = text(uniqueName);
  return typeof id === 'string' && id.length > 0 && signIn ? { id, name: text(displayName) || signIn, signIn } : null;
}

const normalise = (tag: string) => tag.trim().toLowerCase();

function hasTag(rawTags: unknown, wanted: string): boolean {
  return typeof rawTags === 'string' && parseTags(rawTags).some((tag) => normalise(tag) === wanted);
}

/**
 * A failed `test` on `/rev`. The status is 412; the error type and message are checked
 * as well because the REST reference does not document which status this case returns.
 */
function isRevisionConflict(error: unknown): boolean {
  if (!(error instanceof AdoHttpError)) {
    return false;
  }
  return (
    error.status === 412 ||
    (error.typeKey?.includes('TestOperationFailed') ?? false) ||
    error.message.includes('VS403351') ||
    /test operation.*\/rev/i.test(error.message)
  );
}
