// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { DEFAULT_REQUIREMENT_TYPES, isRequirementType, tidyTypePattern, typeMatches, typePatternProblem, workItemInSentence, workItemLabel } from './work-items.js';

describe('workItemLabel', () => {
  it('names a work item by its type and its number', () => {
    expect(workItemLabel('User Story', 240)).toBe('User Story #240');
    expect(workItemLabel('Bug', 241)).toBe('Bug #241');
    expect(workItemLabel('Task', 7)).toBe('Task #7');
  });

  it('calls it a work item when the type is not known, as for a job from before types were kept', () => {
    expect(workItemLabel(null, 240)).toBe('Work item #240');
    expect(workItemLabel(undefined, 240)).toBe('Work item #240');
    expect(workItemLabel('  ', 240)).toBe('Work item #240');
  });
});

describe('workItemInSentence', () => {
  it('names a work item by its type inside a sentence, and in lower case when the type is not known', () => {
    expect(workItemInSentence('User Story', 240)).toBe('User Story #240');
    expect(workItemInSentence(null, 7)).toBe('work item #7');
    expect(workItemInSentence(' ', 7)).toBe('work item #7');
  });
});

describe('typeMatches', () => {
  it.each([
    ['Requirement', 'Requirement', true],
    ['requirement', 'Requirement', true],
    ['Requirement', 'Requirements', false],
    ['*requirement*', 'Requirement', true],
    ['*requirement*', 'Regulatory Requirement', true],
    ['*requirement*', 'Requirement Spec', true],
    ['*requirement*', 'User Story', false],
    ['Product Backlog Item', 'product backlog item', true],
    ['Spec*', 'Specification', true],
    ['Spec*', 'Tech Spec', false],
    ['*', 'Anything', true],
    ['  System   Requirement ', 'System Requirement', true],
    // Characters a regular expression gives a meaning to stand for themselves.
    ['C^ Item', 'C^ Item', true],
    ['C^ Item', 'C Item', false],
  ])('%j matches %j: %s', (pattern, type, matches) => {
    expect(typeMatches(pattern, type)).toBe(matches);
  });
});

describe('isRequirementType', () => {
  it('takes the stock processes\' types for requirements only where the name says so, by default', () => {
    expect(isRequirementType('Requirement', DEFAULT_REQUIREMENT_TYPES)).toBe(true);
    for (const type of ['User Story', 'Product Backlog Item', 'Issue', 'Bug', 'Task', 'Feature', 'Epic', 'Change Request']) {
      expect(isRequirementType(type, DEFAULT_REQUIREMENT_TYPES)).toBe(false);
    }
  });

  it('takes no type for a requirement when there are no patterns, nor a type with no name', () => {
    expect(isRequirementType('Requirement', [])).toBe(false);
    expect(isRequirementType(' ', ['*'])).toBe(false);
  });

  it('matches any one of the patterns', () => {
    expect(isRequirementType('Spec', ['*requirement*', 'Spec'])).toBe(true);
  });
});

describe('typePatternProblem', () => {
  it('takes a name or a pattern with *', () => {
    expect(typePatternProblem('Requirement')).toBeNull();
    expect(typePatternProblem(' *Requirement* ')).toBeNull();
    expect(typePatternProblem('Product Backlog Item')).toBeNull();
  });

  it('refuses an empty one, a long one, and one with a character no type name has', () => {
    expect(typePatternProblem('  ')).toMatch(/Give the name of a work item type/);
    expect(typePatternProblem('a'.repeat(129))).toMatch(/at most 128 characters/);
    expect(typePatternProblem('Spec?')).toMatch(/"Spec\?" cannot match the name of a work item type/);
  });

  it('tidies the spaces around and in a pattern', () => {
    expect(tidyTypePattern('  System   Requirement ')).toBe('System Requirement');
  });
});
