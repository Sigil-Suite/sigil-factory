// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * How the dashboard and the notifications name a work item: by its type and its number,
 * such as `User Story #240` or `Bug #241`. A job queued before the factory kept the type has
 * none, and its work item is `Work item #240`.
 */
export const workItemLabel = (type: string | null | undefined, id: number): string => `${type?.trim() || 'Work item'} #${id}`;

/** `workItemLabel` inside a sentence: the type as Azure DevOps spells it, or `work item #240` when there is none. */
export const workItemInSentence = (type: string | null | undefined, id: number): string => `${type?.trim() || 'work item'} #${id}`;

/**
 * The patterns of work item type names that a related work item is taken for a requirement by,
 * when no level sets its own: every type whose name has the word in it, as CMMI's Requirement
 * has, and an inherited process's "Regulatory Requirement" or "System Requirement". The stock
 * Basic, Agile and Scrum processes have no such type, so their related items are background.
 */
export const DEFAULT_REQUIREMENT_TYPES: readonly string[] = ['*requirement*'];

/** The most patterns one level may list. */
export const MAX_REQUIREMENT_TYPES = 50;

/** The characters Azure DevOps does not allow in a work item type's name, `*` aside, which a pattern uses for any characters. */
const NOT_IN_TYPE_PATTERNS = /[.,;'`:~\\/|?"&%$!+=()[\]{}<>#]/;
/** The longest name of a work item type Azure DevOps takes, and so the longest pattern. */
const MAX_TYPE_PATTERN = 128;

/** A pattern as the setting keeps it: without the spaces around it, and with any run of spaces in it as one. */
export const tidyTypePattern = (text: string) => text.trim().replace(/\s+/g, ' ');

/** Why the text is not a pattern of work item type names, as a sentence, or null when it is one. It is read as tidied. */
export function typePatternProblem(text: string): string | null {
  const pattern = tidyTypePattern(text);
  if (pattern === '') {
    return 'Give the name of a work item type, such as Requirement, or a pattern such as *Requirement*.';
  }
  if (pattern.length > MAX_TYPE_PATTERN) {
    return `A work item type's name is at most ${MAX_TYPE_PATTERN} characters.`;
  }
  return NOT_IN_TYPE_PATTERNS.test(pattern)
    ? `"${pattern}" cannot match the name of a work item type: Azure DevOps does not allow . , ; ' \` : ~ \\ / | ? " & % $ ! + = ( ) [ ] { } < > or # in one. Use * for any characters.`
    : null;
}

/** Whether the type's name is the pattern's, in any case, where `*` in the pattern stands for any characters, none included. */
export function typeMatches(pattern: string, type: string): boolean {
  const source = tidyTypePattern(pattern)
    .split('*')
    .map((part) => part.replace(/[\\^$.|?+()[\]{}]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}$`, 'i').test(tidyTypePattern(type));
}

/** Whether a work item of the type is taken for a requirement: its name matches one of the patterns. */
export const isRequirementType = (type: string, patterns: readonly string[]): boolean => type.trim() !== '' && patterns.some((pattern) => typeMatches(pattern, type));
