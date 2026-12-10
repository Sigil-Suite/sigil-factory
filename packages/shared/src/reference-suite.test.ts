// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  isReferenceSuiteJob,
  noReferenceFields,
  parseReferenceField,
  parseReferenceFieldLines,
  readReferenceFields,
  referenceFieldLines,
  referenceFieldProblem,
  referenceRunHref,
  SUITE_JOBS_PARAM,
  suiteJobsShown,
} from './reference-suite.js';

describe('isReferenceSuiteJob', () => {
  it("counts a job as the suite's when it carries a run's ID, and as real work otherwise", () => {
    expect(isReferenceSuiteJob({ referenceRunId: 'gywjx' })).toBe(true);
    expect(isReferenceSuiteJob({ referenceRunId: null })).toBe(false);
    expect(isReferenceSuiteJob({ referenceRunId: undefined })).toBe(false);
    expect(isReferenceSuiteJob({ referenceRunId: '' })).toBe(false);
  });
});

describe('the Jobs list filter', () => {
  it("shows the suite's jobs only when asked for by its one value, as in #/jobs?suite=shown", () => {
    expect(SUITE_JOBS_PARAM).toBe('suite');
    expect(suiteJobsShown('shown')).toBe(true);
    expect(suiteJobsShown('true')).toBe(false);
    expect(suiteJobsShown(null)).toBe(false);
    expect(suiteJobsShown(undefined)).toBe(false);
  });
});

describe('referenceRunHref', () => {
  it('gives the address of a run on the Validation screen', () => {
    expect(referenceRunHref('gywjx')).toBe('#/validation/gywjx');
    expect(referenceRunHref('a b')).toBe('#/validation/a%20b');
  });
});

describe('the fields a run sets on its work items', () => {
  it('reads <field>=<value>, the spaces around each part left out, and a value with = in it whole', () => {
    expect(parseReferenceField(' Custom.Team = Platform ')).toEqual({ ok: true, value: { field: 'Custom.Team', value: 'Platform' } });
    expect(parseReferenceField('Custom.Formula=a=b')).toEqual({ ok: true, value: { field: 'Custom.Formula', value: 'a=b' } });
    expect(parseReferenceField('Microsoft.VSTS.Common.Severity=2 - High')).toEqual({ ok: true, value: { field: 'Microsoft.VSTS.Common.Severity', value: '2 - High' } });
  });

  it("takes a reference name that ends in #, as an organization's field for a number can, and still refuses # anywhere else (bug 755)", () => {
    expect(parseReferenceField('Custom.Ticket#=4711')).toEqual({ ok: true, value: { field: 'Custom.Ticket#', value: '4711' } });
    expect(parseReferenceField('Contoso.Support.Case#=CS-12')).toEqual({ ok: true, value: { field: 'Contoso.Support.Case#', value: 'CS-12' } });
    for (const name of ['Custom#.Ticket', 'Custom.Ti#cket', 'Custom.Ticket##', '#Custom.Ticket', 'Ticket#', 'Custom.#']) {
      expect(parseReferenceField(`${name}=1`)).toEqual({ ok: false, problem: expect.stringContaining(`"${name}" is not a field's reference name`) });
    }
  });

  it('refuses text with no =, a name that is not a reference name, a field the suite sets, an empty value and a long one', () => {
    expect(parseReferenceField('Custom.Team')).toEqual({ ok: false, problem: '"Custom.Team" is not <field>=<value>, such as Custom.Team=Platform.' });
    expect(parseReferenceField('Team=Platform')).toEqual({ ok: false, problem: expect.stringContaining('"Team" is not a field\'s reference name') });
    expect(parseReferenceField('Custom Team.X=1')).toMatchObject({ ok: false });
    expect(parseReferenceField('system.title=Mine')).toEqual({ ok: false, problem: 'system.title is set by the suite itself, so a run cannot set it.' });
    expect(parseReferenceField('Microsoft.VSTS.TCM.ReproSteps=1. Go')).toMatchObject({ ok: false });
    expect(parseReferenceField('Custom.Team= ')).toEqual({ ok: false, problem: 'Custom.Team needs a value.' });
    expect(referenceFieldProblem({ field: 'Custom.Notes', value: 'x'.repeat(1_001) })).toBe('The value of Custom.Notes is longer than 1,000 characters.');
    expect(referenceFieldProblem({ field: `Custom.${'x'.repeat(130)}`, value: '1' })).toMatch(/is not a field's reference name/);
  });

  it("reads the dashboard's box a line each, leaving out blank lines, and refuses a field twice or too many", () => {
    expect(parseReferenceFieldLines('bug', 'Custom.Team=Platform\r\n\n  \nCustom.Found=Field')).toEqual({
      ok: true,
      values: [
        { field: 'Custom.Team', value: 'Platform' },
        { field: 'Custom.Found', value: 'Field' },
      ],
    });
    expect(parseReferenceFieldLines('bug', '')).toEqual({ ok: true, values: [] });
    expect(parseReferenceFieldLines('bug', 'Custom.Team=A\ncustom.team=B')).toEqual({ ok: false, problem: 'custom.team is given twice for the bug.' });
    expect(parseReferenceFieldLines('requirement', 'Team')).toMatchObject({ ok: false });
    const many = Array.from({ length: 21 }, (_, at) => `Custom.F${at}=1`).join('\n');
    expect(parseReferenceFieldLines('requirement', many)).toEqual({ ok: false, problem: 'A run sets at most 20 fields on each story.' });
    expect(parseReferenceFieldLines('requirement', 'Custom.A=1\nCustom.B=bad\nnope')).toMatchObject({ ok: false, problem: expect.stringContaining('"nope"') });
  });

  it("reads a request's fields, either kind left out, and refuses anything else", () => {
    expect(readReferenceFields(undefined)).toEqual({ ok: true, fields: noReferenceFields() });
    expect(readReferenceFields(null)).toEqual({ ok: true, fields: { requirement: [], bug: [] } });
    expect(readReferenceFields({ bug: [{ field: ' Custom.Team ', value: ' Platform ' }] })).toEqual({ ok: true, fields: { requirement: [], bug: [{ field: 'Custom.Team', value: 'Platform' }] } });
    expect(readReferenceFields('Custom.Team=Platform')).toMatchObject({ ok: false });
    expect(readReferenceFields([])).toMatchObject({ ok: false });
    expect(readReferenceFields({ task: [] })).toEqual({ ok: false, problem: '"task" is not a kind of work item the suite creates: give requirement or bug.' });
    expect(readReferenceFields({ bug: 'Custom.Team=Platform' })).toMatchObject({ ok: false });
    expect(readReferenceFields({ bug: [{ field: 'Custom.Team', value: 7 }] })).toMatchObject({ ok: false });
    expect(readReferenceFields({ bug: [null] })).toMatchObject({ ok: false });
    expect(readReferenceFields({ requirement: [{ field: 'System.Tags', value: 'x' }] })).toEqual({ ok: false, problem: 'System.Tags is set by the suite itself, so a run cannot set it.' });
  });

  it('shows the fields as the box holds them', () => {
    expect(referenceFieldLines([{ field: 'Custom.Team', value: 'Platform' }, { field: 'Custom.Found', value: 'Field' }])).toBe('Custom.Team=Platform\nCustom.Found=Field');
    expect(referenceFieldLines([])).toBe('');
  });
});
