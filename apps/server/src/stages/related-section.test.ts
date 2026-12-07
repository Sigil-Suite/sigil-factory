// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { RelatedWorkItem, WorkItemContext } from '../orchestrator/ports.js';
import { fairShares, RELATED_ITEM_CAP, RELATED_TOTAL_CAP, relatedSections } from './related-section.js';

const item = (id: number, more: Partial<RelatedWorkItem> = {}): RelatedWorkItem => ({
  relation: 'Related',
  id,
  type: 'User Story',
  state: 'Active',
  stateCategory: 'InProgress',
  title: `Story ${id}`,
  requirement: false,
  attributes: [],
  fields: [{ name: 'Description', text: `What ${id} does` }],
  ...more,
});
const link = (entry: RelatedWorkItem | { id: number; relation?: string; type?: string; state?: string; title?: string }) => ({
  relation: entry.relation ?? 'Related',
  id: entry.id,
  type: entry.type ?? '',
  state: entry.state ?? '',
  title: entry.title ?? '',
});
const context = (related: RelatedWorkItem[], more: Partial<Pick<WorkItemContext, 'links' | 'relatedNotRead'>> = {}) => ({ links: related.map(link), related, ...more });

describe('relatedSections', () => {
  it('gives requirements a section of their own, as what the change must satisfy, and the rest as background', () => {
    const requirement = item(564, {
      type: 'Requirement',
      state: 'Agreed',
      title: 'ContosoApp 6.3 – Broken-reference checker',
      requirement: true,
      attributes: [{ name: 'Requirement ID', value: '6.3' }],
      fields: [
        { name: 'Description', text: 'Broken-reference checker' },
        { name: 'Acceptance Criteria', text: '@req-6.3 Scenario: lists missing targets' },
      ],
    });
    const sections = relatedSections(context([item(12, { relation: 'Predecessor' }), requirement]));

    expect(sections.requirements).toBe(
      [
        '## Requirements this work item must satisfy',
        "Work items linked to this one whose type makes them requirements. The change must satisfy each one that is still in force; one whose state or fields say it is retired, superseded or deferred is background only. Where a requirement disagrees with this work item's own Description or Acceptance criteria, those decide what to build: say where they disagree in your answer.",
        '',
        '### #564 [Requirement, Agreed (InProgress)] ContosoApp 6.3 – Broken-reference checker',
        'Link: Related',
        'Requirement ID: 6.3',
        '',
        '#### Description',
        'Broken-reference checker',
        '',
        '#### Acceptance Criteria',
        '@req-6.3 Scenario: lists missing targets',
      ].join('\n'),
    );
    expect(sections.related).toBe(
      [
        '## Related work items',
        "Background for this work item: other work items it links to, read whole. Where one disagrees with this work item's own Description or Acceptance criteria, those decide what to build.",
        '',
        '### #12 [User Story, Active (InProgress)] Story 12',
        'Link: Predecessor',
        '',
        '#### Description',
        'What 12 does',
      ].join('\n'),
    );
    expect(sections.links).toBe(
      [
        '- Predecessor: #12 [User Story, Active] Story 12 (given above)',
        '- Related: #564 [Requirement, Agreed] ContosoApp 6.3 – Broken-reference checker (given above, as a requirement)',
      ].join('\n'),
    );
  });

  it('has neither section with nothing read, and says of each link what became of it', () => {
    const sections = relatedSections({
      links: [
        { relation: 'Parent', id: 7, type: 'Feature', state: 'Active', title: 'Reports' },
        { relation: 'Related', id: 8, type: '', state: '', title: '' },
        { relation: 'Related', id: 9, type: 'Spec', state: 'Withdrawn', title: 'Old' },
        { relation: 'Related', id: 10, type: 'User Story', state: 'New', title: 'Later' },
      ],
      relatedNotRead: [
        { id: 8, reason: 'unreadable', error: 'gone' },
        { id: 9, reason: 'removed' },
        { id: 10, reason: 'limit' },
      ],
    });
    expect(sections).toEqual({
      requirements: null,
      related: null,
      links: [
        '- Parent: #7 [Feature, Active] Reports',
        '- Related: #8 [, ] (could not be read)',
        '- Related: #9 [Spec, Withdrawn] Old (not read whole: removed)',
        '- Related: #10 [User Story, New] Later (not read whole: over the limit)',
      ].join('\n'),
    });
    expect(relatedSections({ links: [] }).links).toBe('');
  });

  it('shows a state with no known category as it is, and says so of an item with no text', () => {
    const sections = relatedSections(context([item(3, { stateCategory: '', fields: [] })]));
    expect(sections.related).toContain('### #3 [User Story, Active] Story 3\nLink: Related\n\n(No text.)');
  });

  it("cuts an item's fields to its cap together, each a fair share, and says where the rest is", () => {
    const long = item(5, {
      fields: [
        { name: 'Description', text: 'd'.repeat(5_000) },
        { name: 'Acceptance Criteria', text: 'a'.repeat(500) },
      ],
    });
    const body = relatedSections(context([long])).related!;
    expect(body).toContain(`#### Description\n${'d'.repeat(RELATED_ITEM_CAP - 500)}…`);
    expect(body).toContain(`#### Acceptance Criteria\n${'a'.repeat(500)}\n`);
    expect(body).toContain('(Its text is cut to 4,000 characters; the rest is on work item #5.)');
  });

  it('gives requirements the room first, and leaves out an item there is too little room left for, saying so on its link', () => {
    const big = (id: number, requirement: boolean) => item(id, { requirement, fields: [{ name: 'Description', text: 'x'.repeat(2_000) }] });
    const items = [big(1, false), big(2, false), big(3, true), big(4, true)];
    const sections = relatedSections(context(items), 2_000, 4_100);
    expect(sections.requirements).toContain('#3 ');
    expect(sections.requirements).toContain('#4 ');
    // 100 characters are left for the first story: too few to be worth giving.
    expect(sections.related).toBeNull();
    expect(sections.links.split('\n')).toEqual([
      '- Related: #1 [User Story, Active] Story 1 (not read whole: over the limit)',
      '- Related: #2 [User Story, Active] Story 2 (not read whole: over the limit)',
      '- Related: #3 [User Story, Active] Story 3 (given above, as a requirement)',
      '- Related: #4 [User Story, Active] Story 4 (given above, as a requirement)',
    ]);
  });

  it('gives an item shorter than the room left all of it, however little room is left', () => {
    const sections = relatedSections(context([item(1, { fields: [{ name: 'Description', text: 'x'.repeat(990) }] }), item(2, { fields: [{ name: 'Description', text: 'short' }] })]), 4_000, 1_000);
    expect(sections.related).toContain('#### Description\nshort');
  });

  it('holds to 24,000 characters in all by default', () => {
    expect([RELATED_ITEM_CAP, RELATED_TOTAL_CAP]).toEqual([4_000, 24_000]);
    const many = Array.from({ length: 10 }, (_, at) => item(at + 1, { fields: [{ name: 'Description', text: 'x'.repeat(5_000) }] }));
    const sections = relatedSections(context(many));
    expect(sections.related!.match(/^### #/gm)).toHaveLength(6);
    expect(sections.links.match(/over the limit/g)).toHaveLength(4);
  });
});

describe('fairShares', () => {
  it('gives each text all of itself when they fit', () => {
    expect(fairShares([10, 20], 100)).toEqual([10, 20]);
  });

  it('gives each an equal share when all are long, the first ones what does not divide', () => {
    expect(fairShares([100, 100, 100], 100)).toEqual([34, 33, 33]);
  });

  it('gives a short text all of itself, and the room it leaves to the others', () => {
    expect(fairShares([10, 100, 100], 100)).toEqual([10, 45, 45]);
    expect(fairShares([10, 30, 100], 100)).toEqual([10, 30, 60]);
  });

  it('gives nothing to an empty text, and nothing at all with no room', () => {
    expect(fairShares([0, 50], 20)).toEqual([0, 20]);
    expect(fairShares([50, 50], 0)).toEqual([0, 0]);
    expect(fairShares([], 100)).toEqual([]);
  });
});
