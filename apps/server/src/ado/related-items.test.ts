// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { fieldsAnswer, PROCESS_TYPES, typeAnswer, type TypeDefinition } from './process-shapes.js';
import { chooseRelated, DEFAULT_RELATED, fieldInfoOf, linkedWorkItemId, relatedContent, relatedLinks, shorten, typeInfoOf, type Candidate, type TypeInfo } from './related-items.js';

const url = (id: number) => `https://dev.azure.com/example/_apis/wit/workItems/${id}`;
const FIELDS = fieldInfoOf(fieldsAnswer());
const info = (types: readonly TypeDefinition[], name: string) => typeInfoOf(typeAnswer(types, name))!;
const candidate = (id: number, type: string, state: string, relation = 'Related'): Candidate => ({ id, relation, item: { type, state, title: `${type} ${id}` } });

describe('linkedWorkItemId', () => {
  it("reads a work item's ID at the end of a relation's address, in any case", () => {
    expect(linkedWorkItemId(url(42))).toBe(42);
    expect(linkedWorkItemId('https://dev.azure.com/example/_apis/wit/WORKITEMS/7')).toBe(7);
    expect(linkedWorkItemId('vstfs:///Git/Commit/abc')).toBeNull();
    expect(linkedWorkItemId(undefined)).toBeNull();
  });
});

describe('relatedLinks', () => {
  it('takes every link to a work item but the parent and the children, each work item once, in link order', () => {
    expect(
      relatedLinks(
        [
          { rel: 'System.LinkTypes.Hierarchy-Reverse', url: url(7), attributes: { name: 'Parent' } },
          { rel: 'System.LinkTypes.Hierarchy-Forward', url: url(8), attributes: { name: 'Child' } },
          { rel: 'System.LinkTypes.Related', url: url(564), attributes: { name: 'Related' } },
          { rel: 'System.LinkTypes.Dependency-Reverse', url: url(12), attributes: { name: 'Predecessor' } },
          { rel: 'Microsoft.VSTS.Common.TestedBy-Forward', url: url(13), attributes: { name: 'Tested By' } },
          { rel: 'System.LinkTypes.Related', url: url(12), attributes: { name: 'Related' } },
          { rel: 'Custom.LinkTypes.Satisfies-Forward', url: url(14) },
          { rel: 'ArtifactLink', url: 'vstfs:///Git/Commit/abc', attributes: { name: 'Fixed in Commit' } },
          { rel: 'Hyperlink', url: 'https://example.com/spec' },
          { rel: 'System.LinkTypes.Remote.Related', url: 'https://dev.azure.com/other/_apis/wit/workItems/15', attributes: { name: 'Remote Related' } },
          { url: url(16) },
        ],
        42,
      ),
    ).toEqual([
      { relation: 'Related', id: 564 },
      { relation: 'Predecessor', id: 12 },
      { relation: 'Tested By', id: 13 },
      // A link with no name is called by its type, and one with neither, Related.
      { relation: 'Custom.LinkTypes.Satisfies-Forward', id: 14 },
      { relation: 'Related', id: 16 },
    ]);
  });

  it('leaves out a link to the work item itself', () => {
    expect(relatedLinks([{ rel: 'System.LinkTypes.Related', url: url(42) }], 42)).toEqual([]);
  });
});

describe('typeInfoOf', () => {
  it("reads a type's fields in order and its states' categories, by lower-case name", () => {
    expect(info(PROCESS_TYPES.sigil, 'Requirement')).toEqual({
      fields: expect.arrayContaining(['system.description', 'custom.requirementid']),
      states: { draft: 'Proposed', agreed: 'InProgress', deferred: 'InProgress', superseded: 'Completed' },
    });
  });

  it('is null for an answer with neither, and ignores what is not a field or a state', () => {
    expect(typeInfoOf(null)).toBeNull();
    expect(typeInfoOf('Requirement')).toBeNull();
    expect(typeInfoOf({ name: 'Requirement' })).toBeNull();
    expect(typeInfoOf({ fields: [null, 7, { name: 'No reference name' }], states: [{ name: 'Draft' }, 'Open'] })).toBeNull();
    expect(typeInfoOf({ states: [{ name: 'Open', category: 'Proposed' }] })).toEqual({ fields: [], states: { open: 'Proposed' } });
  });
});

describe('fieldInfoOf', () => {
  it('reads each field by lower-case reference name, with its type in lower case', () => {
    expect(FIELDS.get('custom.verificationnotes')).toEqual({ name: 'Verification Notes', type: 'plaintext', readOnly: false, identity: false });
    expect(FIELDS.get('system.assignedto')).toMatchObject({ identity: true });
  });

  it('is empty for an answer with no fields, and skips one with no reference name', () => {
    expect(fieldInfoOf(null).size).toBe(0);
    expect(fieldInfoOf({ value: 'none' }).size).toBe(0);
    expect([...fieldInfoOf({ value: [null, { name: 'Nameless' }, { referenceName: 'Custom.X' }] })]).toEqual([['custom.x', { name: 'Custom.X', type: '', readOnly: false, identity: false }]]);
  });
});

describe('chooseRelated', () => {
  const types = new Map<string, TypeInfo | null>([
    ['user story', info(PROCESS_TYPES.agile, 'User Story')],
    ['requirement', info(PROCESS_TYPES.sigil, 'Requirement')],
    ['spec', info(PROCESS_TYPES.custom, 'Spec')],
    ['regulatory requirement', info(PROCESS_TYPES.custom, 'Regulatory Requirement')],
    ['mystery', null],
  ]);

  it('reads requirements first, then the rest, each in link order, within the limit', () => {
    const { chosen, notRead } = chooseRelated(
      [candidate(1, 'User Story', 'Active'), candidate(2, 'Requirement', 'Agreed'), candidate(3, 'User Story', 'New'), candidate(4, 'Regulatory Requirement', 'In Force'), candidate(5, 'Mystery', 'Odd')],
      types,
      { limit: 4, requirementTypes: DEFAULT_RELATED.requirementTypes },
    );
    expect(chosen.map((each) => [each.id, each.requirement, each.stateCategory])).toEqual([
      [2, true, 'InProgress'],
      [4, true, 'InProgress'],
      [1, false, 'InProgress'],
      [3, false, 'Proposed'],
    ]);
    // A type that could not be read leaves its state with no category, and the item is read all the same.
    expect(notRead).toEqual([{ id: 5, reason: 'limit' }]);
  });

  it('takes a type for a requirement only as the patterns say: a Spec once listed, and nothing with none', () => {
    const links = [candidate(1, 'Spec', 'Open'), candidate(2, 'Requirement', 'Draft')];
    expect(chooseRelated(links, types, { limit: 10, requirementTypes: ['Spec'] }).chosen.map((each) => [each.id, each.requirement])).toEqual([
      [1, true],
      [2, false],
    ]);
    expect(chooseRelated(links, types, { limit: 10, requirementTypes: [] }).chosen.every((each) => !each.requirement)).toBe(true);
  });

  it('does not read an item that could not be read, nor one in a removed state, and reads none with a limit of 0', () => {
    const links: Candidate[] = [{ id: 1, relation: 'Related', item: null }, candidate(2, 'User Story', 'Removed'), candidate(3, 'Spec', 'withdrawn'), candidate(4, 'User Story', 'New')];
    expect(chooseRelated(links, types, DEFAULT_RELATED)).toEqual({
      chosen: [expect.objectContaining({ id: 4 })],
      notRead: [
        { id: 1, reason: 'unreadable', error: 'Work item 1 was not returned: deleted, or not readable by the factory' },
        { id: 2, reason: 'removed' },
        { id: 3, reason: 'removed' },
      ],
    });
    expect(chooseRelated(links, types, { ...DEFAULT_RELATED, limit: 0 }).notRead).toContainEqual({ id: 4, reason: 'limit' });
  });

  it("reads the settings' defaults when none are given: 10 items, and *requirement* types", () => {
    expect(DEFAULT_RELATED).toEqual({ limit: 10, requirementTypes: ['*requirement*'] });
  });
});

describe('relatedContent, process by process', () => {
  it("Agile: a User Story's Description and Acceptance Criteria, and none of Azure DevOps's own short fields", () => {
    const raw = {
      multilineFieldsFormat: { 'System.Description': 'markdown' },
      fields: {
        'System.Title': 'Export',
        'System.Description': 'Keep `Map&lt;string, number&gt;` as it is.',
        'Microsoft.VSTS.Common.AcceptanceCriteria': '<ul><li>Has a button</li></ul>',
        'System.History': '<div>Said in passing</div>',
        'Microsoft.VSTS.Common.ValueArea': 'Business',
        'Microsoft.VSTS.Common.Priority': 2,
        'WEF_4E8F60D14EC0432199E922915748998F_Kanban.Column': 'New',
        'System.AssignedTo': { displayName: 'Ana' },
      },
    };
    expect(relatedContent(raw, FIELDS, info(PROCESS_TYPES.agile, 'User Story'))).toEqual({
      fields: [
        { name: 'Description', text: 'Keep `Map<string, number>` as it is.' },
        { name: 'Acceptance Criteria', text: '- Has a button' },
      ],
      attributes: [],
    });
  });

  it("Basic: an Issue's Description alone", () => {
    expect(relatedContent({ fields: { 'System.Description': '<p>Fix the header</p>' } }, FIELDS, info(PROCESS_TYPES.basic, 'Issue'))).toEqual({ fields: [{ name: 'Description', text: 'Fix the header' }], attributes: [] });
  });

  it("Agile: a Bug's Repro Steps, and nothing of a Test Case's steps, which are not prose", () => {
    expect(relatedContent({ fields: { 'Microsoft.VSTS.TCM.ReproSteps': '<p>Open it</p>' } }, FIELDS, info(PROCESS_TYPES.agile, 'Bug')).fields).toEqual([{ name: 'Repro Steps', text: 'Open it' }]);
    expect(relatedContent({ fields: { 'Microsoft.VSTS.TCM.Steps': '<steps id="0"><step id="2"/></steps>', 'System.Description': 'Checks export' } }, FIELDS, info(PROCESS_TYPES.agile, 'Test Case')).fields).toEqual([
      { name: 'Description', text: 'Checks export' },
    ]);
  });

  it("CMMI: a Requirement's Impact Assessment after its Description and Acceptance Criteria, in its type's order", () => {
    const raw = {
      fields: {
        'Microsoft.VSTS.CMMI.ImpactAssessmentHtml': '<p>Touches billing</p>',
        'Microsoft.VSTS.Common.AcceptanceCriteria': '<p>Totals match</p>',
        'System.Description': '<p>Show totals</p>',
        'Microsoft.VSTS.CMMI.RequirementType': 'Functional',
      },
    };
    expect(relatedContent(raw, FIELDS, info(PROCESS_TYPES.cmmi, 'Requirement'))).toEqual({
      fields: [
        { name: 'Description', text: 'Show totals' },
        { name: 'Acceptance Criteria', text: 'Totals match' },
        { name: 'Impact Assessment', text: 'Touches billing' },
      ],
      // Azure DevOps's own fields are not a process's own, even CMMI's.
      attributes: [],
    });
  });

  it("Sigil: a custom Requirement's custom fields as attributes, in its type's order, with a long value cut", () => {
    const raw = {
      fields: {
        'System.Description': '<p><b>Broken-reference checker</b></p>',
        'Microsoft.VSTS.Common.AcceptanceCriteria': '<pre><code>Feature: UIDs\n  @req-6.3\n  Scenario: lists missing targets</code></pre>',
        'Custom.IntroducedIn': 'Contoso App Version 1',
        'Custom.RequirementSource': 'x'.repeat(300),
        'Custom.RequirementID': '6.3',
        'Custom.RetiredIn': '',
      },
    };
    const content = relatedContent(raw, FIELDS, info(PROCESS_TYPES.sigil, 'Requirement'));
    expect(content.fields.map((each) => each.name)).toEqual(['Description', 'Acceptance Criteria']);
    expect(content.fields[1]!.text).toContain('@req-6.3');
    expect(content.attributes).toEqual([
      { name: 'Requirement ID', value: '6.3' },
      { name: 'Source', value: `${'x'.repeat(199)}…` },
      { name: 'Introduced In', value: 'Contoso App Version 1' },
    ]);
  });

  it('a custom Spec: a custom HTML field before the Description where its type puts it, a plain-text field as written, and its short fields but no identity', () => {
    const raw = {
      fields: {
        'System.Description': '<p>The export format</p>',
        'Custom.Rationale': '<p>Auditors ask for it</p>',
        'Custom.VerificationNotes': '  Checked by hand <not HTML>  ',
        'Custom.Clause': '4.2',
        'Custom.Verified': false,
        'Custom.Approver': { displayName: 'Ana' },
      },
    };
    expect(relatedContent(raw, FIELDS, info(PROCESS_TYPES.custom, 'Spec'))).toEqual({
      fields: [
        { name: 'Description', text: 'The export format' },
        { name: 'Rationale', text: 'Auditors ask for it' },
        { name: 'Verification Notes', text: 'Checked by hand <not HTML>' },
      ],
      attributes: [
        { name: 'Clause', value: '4.2' },
        { name: 'Verified', value: 'false' },
      ],
    });
  });

  it("with no type, a custom field the type would list goes after the stock ones, by its name", () => {
    const raw = { fields: { 'Custom.Rationale': '<p>Why</p>', 'System.Description': 'What', 'Custom.VerificationNotes': 'How' } };
    expect(relatedContent(raw, FIELDS, null).fields.map((each) => each.name)).toEqual(['Description', 'Rationale', 'Verification Notes']);
  });

  it("with no fields, the stock multi-line fields and those the item says how it keeps, by the last part of their name, and no attributes", () => {
    const raw = {
      multilineFieldsFormat: { 'Custom.Rationale': 'html', 'System.Description': 'markdown' },
      fields: { 'System.Description': '**What**', 'Custom.Rationale': '<p>Why</p>', 'Microsoft.VSTS.TCM.SystemInfo': '<p>Linux</p>', 'Custom.Clause': '4.2', 'System.History': '<p>chat</p>' },
    };
    expect(relatedContent(raw, null, null)).toEqual({
      fields: [
        { name: 'Description', text: '**What**' },
        { name: 'Rationale', text: 'Why' },
        { name: 'System Info', text: 'Linux' },
      ],
      attributes: [],
    });
  });

  it('gives no field that is empty once read, and nothing for an item with no fields', () => {
    expect(relatedContent({ fields: { 'System.Description': '<p> </p>' } }, FIELDS, null).fields).toEqual([]);
    expect(relatedContent({}, FIELDS, null)).toEqual({ fields: [], attributes: [] });
  });

  it('keeps at most 10 attributes', () => {
    const many = new Map([...FIELDS, ...Array.from({ length: 12 }, (_, at) => [`custom.a${at}`, { name: `A${at}`, type: 'integer', readOnly: false, identity: false }] as const)]);
    const raw = { fields: Object.fromEntries(Array.from({ length: 12 }, (_, at) => [`Custom.A${at}`, at])) };
    expect(relatedContent(raw, many, null).attributes).toHaveLength(10);
  });
});

describe('shorten', () => {
  it('cuts a text to the length with an ellipsis, and leaves a short one whole', () => {
    expect(shorten('abcdef', 4)).toBe('abc…');
    expect(shorten('abc', 4)).toBe('abc');
  });
});
