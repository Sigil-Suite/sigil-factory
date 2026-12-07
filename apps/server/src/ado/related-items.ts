// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { isRequirementType, SIMPLE_SETTINGS } from '@sigil-factory/shared';
import type { RelatedNotRead, RelatedOptions, RelatedWorkItem } from '../orchestrator/ports.js';
import { decodeEntities, htmlToText } from './html.js';
import type { RawRelation } from './reference-links.js';

/**
 * Which of a work item's links are read whole for a stage, and what of each is given, as
 * functions with no I/O: `work-items.ts` reads the items, their types and the organization's
 * fields, and hands them here. Nothing here names a type, a field, a state or a link of one
 * process: the text of an item is in whichever of its fields Azure DevOps reports as multi-line
 * (`html` or `plainText`), and a state is judged by the category its type gives it. Only Azure
 * DevOps's own names are known: the parent and child links, the remote links, and the stock
 * fields used when the factory cannot learn a type's.
 */

/** What `getContext` reads when the job's settings are not given: the settings' built-in defaults. */
export const DEFAULT_RELATED: RelatedOptions = {
  limit: SIMPLE_SETTINGS.relatedWorkItems.default,
  requirementTypes: SIMPLE_SETTINGS.requirementTypes.default,
};

/** The child-to-parent link: the parent is read whole on its own. */
export const PARENT_LINK = 'System.LinkTypes.Hierarchy-Reverse';
/** The parent-to-child link: children are work under this one, not what it is built from. */
export const CHILD_LINK = 'System.LinkTypes.Hierarchy-Forward';
/** A link to a work item of another organization, which the factory cannot read. */
const REMOTE_LINK = /^System\.LinkTypes\.Remote\./i;

const DESCRIPTION = 'System.Description';
const ACCEPTANCE_CRITERIA = 'Microsoft.VSTS.Common.AcceptanceCriteria';
/** The multi-line fields of the stock processes, by the names they show, for when the organization's fields cannot be read. */
const STOCK_TEXT_FIELDS: Record<string, string> = {
  [DESCRIPTION.toLowerCase()]: 'Description',
  [ACCEPTANCE_CRITERIA.toLowerCase()]: 'Acceptance Criteria',
  'microsoft.vsts.tcm.reprosteps': 'Repro Steps',
  'microsoft.vsts.tcm.systeminfo': 'System Info',
};
/** Azure DevOps's multi-line fields that are not prose: the discussion log, and a Test Case's steps and parameters, kept as XML. */
const NOT_PROSE = new Set(['system.history', 'microsoft.vsts.tcm.steps', 'microsoft.vsts.tcm.parameters', 'microsoft.vsts.tcm.localdatasource']);
/** The field types Azure DevOps reports for a multi-line field. */
const TEXT_TYPES = new Set(['html', 'plaintext']);
/** The field types of a short field given as an attribute. */
const ATTRIBUTE_TYPES = new Set(['string', 'integer', 'double', 'datetime', 'boolean', 'pickliststring', 'picklistinteger', 'picklistdouble']);
/** Field names of Azure DevOps itself, and of its boards, which are not a process's own. */
const AZURE_DEVOPS_FIELDS = /^(system\.|microsoft\.|wef_)/i;
/** The most attributes an item is given, and the longest value of one. */
export const MAX_ATTRIBUTES = 10;
export const MAX_ATTRIBUTE_CHARS = 200;
/** The state category of a state that is not in force at all. */
const REMOVED = 'removed';

/** `.../_apis/wit/workItems/123` at the end of a relation URL. */
export function linkedWorkItemId(url: string | undefined): number | null {
  const match = /\/workitems\/(\d+)$/i.exec(url ?? '');
  return match ? Number(match[1]) : null;
}

/** A link to a work item, by its name as Azure DevOps gives it. */
export interface RelatedLink {
  relation: string;
  id: number;
}

/**
 * The links that may be read whole, in the order the work item lists them, each work item once:
 * every link to a work item of this organization other than to its parent and its children.
 */
export function relatedLinks(relations: readonly RawRelation[], self: number): RelatedLink[] {
  const seen = new Set<number>([self]);
  const links: RelatedLink[] = [];
  for (const relation of relations) {
    const id = linkedWorkItemId(relation.url);
    const rel = relation.rel ?? '';
    if (id === null || seen.has(id) || rel === PARENT_LINK || rel === CHILD_LINK || REMOTE_LINK.test(rel)) {
      continue;
    }
    seen.add(id);
    links.push({ relation: (typeof relation.attributes?.name === 'string' && relation.attributes.name) || rel || 'Related', id });
  }
  return links;
}

/** What Azure DevOps reports about a work item type that is used here: its fields in order, and the category of each state. */
export interface TypeInfo {
  /** Reference names of its fields, in the order `GET wit/workitemtypes/{type}` lists them, in lower case. */
  fields: string[];
  /** The category of each state, by the state's name in lower case. */
  states: Record<string, string>;
}

/** A type as `GET wit/workitemtypes/{type}` gives it, or null when the answer has none of what is used. */
export function typeInfoOf(raw: unknown): TypeInfo | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const { fields, states } = raw as { fields?: unknown; states?: unknown };
  const list = (value: unknown) => (Array.isArray(value) ? value.filter((each): each is Record<string, unknown> => !!each && typeof each === 'object') : []);
  const info: TypeInfo = {
    fields: list(fields).map((field) => text(field.referenceName).toLowerCase()).filter((name) => name !== ''),
    states: Object.fromEntries(list(states).filter((state) => text(state.name) && text(state.category)).map((state) => [text(state.name).toLowerCase(), text(state.category)])),
  };
  return info.fields.length > 0 || Object.keys(info.states).length > 0 ? info : null;
}

/** A field as `GET wit/fields` gives it. */
export interface FieldInfo {
  name: string;
  /** Its data type in lower case: `html`, `plaintext`, `string`, `picklistString` and so on. */
  type: string;
  readOnly: boolean;
  identity: boolean;
}

/** The organization's fields, by reference name in lower case, from `GET wit/fields`. */
export function fieldInfoOf(raw: unknown): Map<string, FieldInfo> {
  const value = raw && typeof raw === 'object' ? (raw as { value?: unknown }).value : undefined;
  const fields = new Map<string, FieldInfo>();
  for (const field of Array.isArray(value) ? value : []) {
    if (!field || typeof field !== 'object') {
      continue;
    }
    const { referenceName, name, type, readOnly, isIdentity } = field as Record<string, unknown>;
    if (text(referenceName)) {
      fields.set(text(referenceName).toLowerCase(), { name: text(name) || text(referenceName), type: text(type).toLowerCase(), readOnly: readOnly === true, identity: isIdentity === true });
    }
  }
  return fields;
}

/** A link with what the batch read of its work item: null when the work item could not be read. */
export interface Candidate extends RelatedLink {
  item: { type: string; state: string; title: string } | null;
}

/** A link chosen to be read whole. */
export interface Chosen extends Candidate {
  item: { type: string; state: string; title: string };
  requirement: boolean;
  stateCategory: string;
}

/**
 * Which links are read whole: requirements first, then the rest, each in link order, at most
 * `limit` of them. A link whose work item could not be read, or whose state is in its type's
 * Removed category, is not read, and nor is one past the limit; each says why.
 */
export function chooseRelated(candidates: readonly Candidate[], types: ReadonlyMap<string, TypeInfo | null>, options: RelatedOptions): { chosen: Chosen[]; notRead: RelatedNotRead[] } {
  const notRead: RelatedNotRead[] = [];
  const eligible: Chosen[] = [];
  for (const candidate of candidates) {
    if (!candidate.item) {
      notRead.push({ id: candidate.id, reason: 'unreadable', error: `Work item ${candidate.id} was not returned: deleted, or not readable by the factory` });
      continue;
    }
    const stateCategory = types.get(candidate.item.type.toLowerCase())?.states[candidate.item.state.toLowerCase()] ?? '';
    if (stateCategory.toLowerCase() === REMOVED) {
      notRead.push({ id: candidate.id, reason: 'removed' });
      continue;
    }
    eligible.push({ ...candidate, item: candidate.item, requirement: isRequirementType(candidate.item.type, options.requirementTypes), stateCategory });
  }
  const ordered = [...eligible.filter((each) => each.requirement), ...eligible.filter((each) => !each.requirement)];
  const limit = Math.max(0, Math.floor(options.limit));
  for (const over of ordered.slice(limit)) {
    notRead.push({ id: over.id, reason: 'limit' });
  }
  return { chosen: ordered.slice(0, limit), notRead };
}

/** A work item read whole, as `GET wit/workitems/{id}` gives it. */
export interface RawItem {
  fields?: Record<string, unknown>;
  multilineFieldsFormat?: Record<string, unknown>;
}

/**
 * What of a related work item a stage is given. Its text is each field with a value that the
 * organization's fields say is multi-line (`html` or `plainText`), Azure DevOps's own non-prose
 * ones aside; when the fields could not be read, it is each field the item says how it keeps
 * (`multilineFieldsFormat`) and the stock multi-line fields. Description and Acceptance Criteria
 * come first, then the rest in the type's order, and any the type does not list by name. Its
 * attributes are its short fields that are the process's own, not Azure DevOps's, with a value.
 */
export function relatedContent(raw: RawItem, fieldInfo: ReadonlyMap<string, FieldInfo> | null, type: TypeInfo | null): Pick<RelatedWorkItem, 'fields' | 'attributes'> {
  const values = Object.entries(raw.fields ?? {}).map(([reference, value]) => ({ reference, key: reference.toLowerCase(), value }));
  const formats = new Map(Object.entries(raw.multilineFieldsFormat ?? {}).map(([reference, format]) => [reference.toLowerCase(), text(format).toLowerCase()]));
  const order = (key: string) => {
    const first = [DESCRIPTION.toLowerCase(), ACCEPTANCE_CRITERIA.toLowerCase()].indexOf(key);
    if (first >= 0) {
      return first;
    }
    const at = type?.fields.indexOf(key) ?? -1;
    return at >= 0 ? 2 + at : Number.MAX_SAFE_INTEGER;
  };
  const byOrder = <T extends { key: string; name: string }>(a: T, b: T) => order(a.key) - order(b.key) || a.name.localeCompare(b.name);

  const isText = (key: string) => {
    if (NOT_PROSE.has(key)) {
      return false;
    }
    const info = fieldInfo?.get(key);
    return info ? TEXT_TYPES.has(info.type) : fieldInfo === null && (formats.has(key) || key in STOCK_TEXT_FIELDS);
  };
  const nameOf = (key: string, reference: string) => fieldInfo?.get(key)?.name || STOCK_TEXT_FIELDS[key] || reference.split('.').pop() || reference;

  const fields = values
    .filter(({ key, value }) => typeof value === 'string' && isText(key))
    .map(({ key, reference, value }) => {
      const raw = value as string;
      const kept = fieldInfo?.get(key)?.type === 'plaintext' ? raw.trim() : formats.get(key) === 'markdown' ? decodeEntities(raw).trim() : htmlToText(raw);
      return { key, name: nameOf(key, reference), text: kept };
    })
    .filter((field) => field.text !== '')
    .sort(byOrder)
    .map(({ name, text }) => ({ name, text }));

  const attributes = fieldInfo
    ? values
        .filter(({ key, value }) => {
          const info = fieldInfo.get(key);
          return info && ATTRIBUTE_TYPES.has(info.type) && !info.readOnly && !info.identity && !AZURE_DEVOPS_FIELDS.test(key) && scalar(value) !== '';
        })
        .map(({ key, reference, value }) => ({ key, name: nameOf(key, reference), value: shorten(scalar(value), MAX_ATTRIBUTE_CHARS) }))
        .sort(byOrder)
        .slice(0, MAX_ATTRIBUTES)
        .map(({ name, value }) => ({ name, value }))
    : [];
  return { fields, attributes };
}

/** A short field's value as one line of text, or empty when it has none. */
function scalar(value: unknown): string {
  if (typeof value === 'string') {
    return value.replace(/\s+/g, ' ').trim();
  }
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** The text cut to `length` characters, marked with an ellipsis where it was cut. */
export function shorten(value: string, length: number): string {
  return length >= value.length ? value : `${value.slice(0, Math.max(0, length - 1)).trimEnd()}…`;
}
