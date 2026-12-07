// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { WorkItemPerson, WorkItemTypeState } from '../orchestrator/ports.js';

/**
 * A work item type's States as Azure DevOps reports them, and the changes that set a work
 * item's State and its owner, as functions with no I/O: `work-items.ts` makes the calls.
 */

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/**
 * The States of a type as `GET wit/workitemtypes/{type}` lists them, in its order, each with
 * its category, by the name Azure DevOps writes it with. A state without a name or a category
 * is left out; an answer with no states gives none.
 */
export function typeStatesOf(raw: unknown): WorkItemTypeState[] {
  const states = raw && typeof raw === 'object' ? (raw as { states?: unknown }).states : undefined;
  return (Array.isArray(states) ? states : [])
    .filter((each): each is Record<string, unknown> => !!each && typeof each === 'object')
    .map((each) => ({ name: text(each.name), category: text(each.category) }))
    .filter((each) => each.name !== '' && each.category !== '');
}

/** The change that moves a work item to a State. */
export const stateChange = (state: string) => [{ op: 'add', path: '/fields/System.State', value: state }];

/**
 * The change that assigns a work item: to a person by their sign-in name, which Azure DevOps
 * finds the identity by, or to nobody, by an empty value.
 */
export const ownerChange = (person: Pick<WorkItemPerson, 'signIn'> | null) => [{ op: 'add', path: '/fields/System.AssignedTo', value: person?.signIn ?? '' }];
