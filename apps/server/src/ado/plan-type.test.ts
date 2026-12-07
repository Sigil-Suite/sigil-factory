// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { CREATE_PLAN_TYPE_USAGE, changeProcessLines, parsePlanTypeArgs, planTypePlan, planTypePlanLines, type FoundProcess, type PlanTypeAsk } from './plan-type.js';

const AGILE: FoundProcess = { typeId: 'adcc42ab-9882-485e-a3ed-7678f01f66bc', name: 'Agile', customizationType: 'system' };
const SCRUM: FoundProcess = { typeId: '6b724908-ef14-45cf-84f8-768b5384da45', name: 'Scrum', customizationType: 'system' };
const OURS: FoundProcess = { typeId: '5c3e7a91-2b4d-4f86-a1e0-8d6b9c2f4e37', name: 'Contoso Labs Agile', parentProcessTypeId: AGILE.typeId, customizationType: 'inherited' };
const ask = (over: Partial<PlanTypeAsk> = {}): PlanTypeAsk => ({ base: 'Agile', name: 'Contoso Labs Agile', yes: false, ...over });
const THREE = [
  { id: 's1', name: 'Draft' },
  { id: 's2', name: 'Approved' },
  { id: 's3', name: 'Superseded' },
];

describe('the arguments of create-plan-type', () => {
  it('takes the base, a name and --yes, in any order, and names the process after the base without one', () => {
    expect(parsePlanTypeArgs(['--base', 'agile'])).toEqual({ ok: true, ask: { base: 'Agile', name: 'Agile with Plans', yes: false } });
    expect(parsePlanTypeArgs(['--yes', '--name', ' Contoso Labs Agile ', '--base', 'CMMI'])).toEqual({ ok: true, ask: { base: 'CMMI', name: 'Contoso Labs Agile', yes: true } });
  });

  it('refuses anything else, with the usage', () => {
    for (const args of [[], ['--name', 'X'], ['--base'], ['--base', '--yes'], ['--base', 'Agile', '--base', 'Scrum'], ['--base', 'Agile', '--yes', '--yes'], ['--base', 'Agile', 'extra'], ['--base', 'Agile', '--name', ' ']]) {
      expect(parsePlanTypeArgs(args), args.join(' ')).toEqual({ ok: false, problem: CREATE_PLAN_TYPE_USAGE });
    }
    expect(parsePlanTypeArgs(['--base', 'Kanban'])).toEqual({ ok: false, problem: `There is no base process "Kanban". Give one of Agile, Scrum, Basic, CMMI. ${CREATE_PLAN_TYPE_USAGE}` });
  });
});

describe('what create-plan-type would do', () => {
  it('makes everything where there is nothing yet, and says so without changing anything until --yes', () => {
    const plan = planTypePlan(ask(), { processes: [AGILE, SCRUM], planType: null, states: [] });
    expect(plan).toMatchObject({ ok: true, base: AGILE, process: null, leftAlone: [] });
    expect(planTypePlanLines(ask(), plan as Extract<typeof plan, { ok: true }>)).toEqual([
      'This would make, through the Work Item Tracking Process REST API:',
      '  - the inherited process "Contoso Labs Agile", made from Agile',
      '  - the work item type Plan in it (colour #5C2D91)',
      '  - the state Draft of Plan, in the category Proposed',
      '  - the state Approved of Plan, in the category InProgress',
      '  - the state Superseded of Plan, in the category Completed',
      '  - the states a new type starts with (New, Active, Resolved, Closed, as it has them), removed from Plan',
      '',
      'Nothing was changed. Run it again with --yes to make it.',
    ]);
  });

  it('reports "already there" for a process that has the type and its three states, as Contoso Labs Agile has', () => {
    const plan = planTypePlan(ask({ yes: true }), { processes: [AGILE, OURS], planType: { referenceName: 'ContosoLabsAgile.Plan' }, states: THREE });
    expect(planTypePlanLines(ask({ yes: true }), plan as Extract<typeof plan, { ok: true }>)).toEqual(['Already there: the process "Contoso Labs Agile", made from Agile, with the work item type Plan and its states Draft, Approved, Superseded. Nothing to do.']);
  });

  it('adds what a type made before lacks, removes the defaults it kept, and leaves any other state alone', () => {
    const found = { processes: [AGILE, OURS], planType: { referenceName: 'ContosoLabsAgile.Plan' }, states: [{ id: 's1', name: 'Draft' }, { id: 'n', name: 'New' }, { id: 'r', name: 'Review' }] };
    const plan = planTypePlan(ask({ yes: true }), found);
    expect(plan).toMatchObject({ ok: true, leftAlone: ['Review'] });
    expect(planTypePlanLines(ask({ yes: true }), plan as Extract<typeof plan, { ok: true }>)).toEqual([
      'Making:',
      '  - the state Approved of Plan, in the category InProgress',
      '  - the state Superseded of Plan, in the category Completed',
      '  - the state New, removed from Plan',
      'Already there:',
      '  - the inherited process "Contoso Labs Agile", made from Agile',
      '  - the work item type Plan in it (colour #5C2D91)',
      '  - the state Draft of Plan, in the category Proposed',
      'Left as they are: the states Review of Plan, which the factory does not use. Remove them in the web UI if nothing is in them.',
    ]);
  });

  it('refuses a base the organization does not have, a system process, and a process made from another base', () => {
    expect(planTypePlan(ask(), { processes: [SCRUM], planType: null, states: [] })).toEqual({ ok: false, problem: 'The organization has no system process called Agile, which the process would be made from.' });
    expect(planTypePlan(ask({ name: 'scrum' }), { processes: [AGILE, SCRUM], planType: null, states: [] })).toEqual({ ok: false, problem: '"Scrum" is a system process, which cannot be changed. Give the name of an inherited process with --name.' });
    expect(planTypePlan(ask(), { processes: [AGILE, SCRUM, { ...OURS, parentProcessTypeId: SCRUM.typeId }], planType: null, states: [] })).toEqual({
      ok: false,
      problem: 'The process "Contoso Labs Agile" is made from Scrum, not Agile. Give --base Scrum, or another name with --name.',
    });
    expect(planTypePlan(ask(), { processes: [AGILE, { ...OURS, parentProcessTypeId: 'gone' }], planType: null, states: [] })).toEqual({
      ok: false,
      problem: 'The process "Contoso Labs Agile" is made from another process, not Agile. Give --base <its base>, or another name with --name.',
    });
  });

  it('ends by saying that a project is moved onto the process in the web UI, and where', () => {
    expect(changeProcessLines(ask())).toEqual([
      '',
      'To use it, move each project onto "Contoso Labs Agile". Only the web UI does that: Microsoft documents no REST API or command line way. In Azure DevOps, go to',
      'Organization settings > Boards > Process > Agile > Projects, open the ... menu of the project, choose Change process, and choose "Contoso Labs Agile".',
      'Then the factory writes the project\'s plans into a Plan (the setting plan-work-item-type), and the Health screen says so. See the playbook "Plans as work items" (docs/playbooks/plans.md).',
    ]);
  });
});
