// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { PROCESS_TYPES, typeAnswer } from './process-shapes.js';
import { ownerChange, stateChange, typeStatesOf } from './type-states.js';

describe('typeStatesOf', () => {
  it("lists a type's States in the order Azure DevOps gives them, each with its category and its name as written", () => {
    expect(typeStatesOf(typeAnswer(PROCESS_TYPES.scrum, 'Product Backlog Item'))).toEqual([
      { name: 'New', category: 'Proposed' },
      { name: 'Approved', category: 'Proposed' },
      { name: 'Committed', category: 'InProgress' },
      { name: 'Done', category: 'Completed' },
      { name: 'Removed', category: 'Removed' },
    ]);
  });

  it('leaves out a state with no name or no category, and anything that is not a state', () => {
    expect(typeStatesOf({ states: [{ name: ' Active ', category: 'InProgress' }, { name: 'Odd' }, { category: 'Proposed' }, null, 'New', { name: 7, category: 'Proposed' }] })).toEqual([{ name: 'Active', category: 'InProgress' }]);
  });

  it('gives none for an answer without states', () => {
    expect(typeStatesOf(null)).toEqual([]);
    expect(typeStatesOf('Bug')).toEqual([]);
    expect(typeStatesOf({ name: 'Bug' })).toEqual([]);
    expect(typeStatesOf({ states: 'New' })).toEqual([]);
  });
});

describe('the changes', () => {
  it('moves a work item to a State by its name', () => {
    expect(stateChange('Active')).toEqual([{ op: 'add', path: '/fields/System.State', value: 'Active' }]);
  });

  it('assigns a work item by sign-in name, and to nobody by an empty value', () => {
    expect(ownerChange({ signIn: 'olga@example.com' })).toEqual([{ op: 'add', path: '/fields/System.AssignedTo', value: 'olga@example.com' }]);
    expect(ownerChange(null)).toEqual([{ op: 'add', path: '/fields/System.AssignedTo', value: '' }]);
  });
});
