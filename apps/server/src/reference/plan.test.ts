// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { NOT_COVERED, REFERENCE_CASES } from './cases.js';
import { caseTypes, dashboardProblems, fieldProblems, fieldsToGive, parseSuiteArgs, planCases, planSuite, planText, repoPreparation, REFERENCE_SUITE_USAGE, type SuiteOptions, type SuiteState, type TypeField } from './plan.js';

const options = (over: Partial<SuiteOptions> = {}): SuiteOptions => ({ project: 'Contoso Labs', repo: 'Reference', out: 'reports', timeoutMinutes: 60, keep: false, fields: { requirement: [], bug: [] }, yes: false, ...over });

/** A User Story's and a Bug's fields as Azure DevOps lists them: the area and the title required, which the suite or Azure DevOps fills in. */
const COMMON: TypeField[] = [
  { field: 'System.Title', name: 'Title', required: true },
  { field: 'System.AreaId', name: 'Area ID', required: true },
  { field: 'System.Description', name: 'Description', required: false },
];
const STORY_FIELDS: TypeField[] = [...COMMON, { field: 'Microsoft.VSTS.Common.AcceptanceCriteria', name: 'Acceptance Criteria', required: false }];
const BUG_FIELDS: TypeField[] = [...COMMON, { field: 'Microsoft.VSTS.TCM.ReproSteps', name: 'Repro Steps', required: true }, { field: 'Microsoft.VSTS.Common.Severity', name: 'Severity', required: false }];

const state = (over: Partial<SuiteState> = {}): SuiteState => ({
  options: options(),
  organizationUrl: 'https://dev.azure.com/example',
  credential: 'pat',
  credentialStored: true,
  serviceUrl: 'http://127.0.0.1:8787/healthz',
  queuePaused: false,
  project: { known: true, enabled: true },
  repo: { known: true, enabled: true, setupCommands: ['npm ci'], verifyCommands: ['npm test'] },
  inForce: { allowFactoryAuto: true, planApproval: false },
  tagger: { name: 'ana@example.com', allowed: true },
  types: { available: ['Bug', 'Epic', 'Feature', 'Task', 'User Story'] },
  typeFields: { requirement: { type: 'User Story', fields: STORY_FIELDS }, bug: { type: 'Bug', fields: BUG_FIELDS } },
  found: { use: 'as-it-is', branch: 'main' },
  ...over,
});

describe('parseSuiteArgs', () => {
  it('reads the project, the repo, the folder, the time limit and the switches', () => {
    expect(parseSuiteArgs(['--project', 'Contoso Labs', '--repo', 'Reference', '--out', 'reports', '--timeout', '30', '--keep', '--yes'])).toEqual({
      ok: true,
      options: { project: 'Contoso Labs', repo: 'Reference', out: 'reports', timeoutMinutes: 30, keep: true, fields: { requirement: [], bug: [] }, yes: true },
    });
    expect(parseSuiteArgs(['--project', 'Contoso Labs', '--repo', 'Reference', '--out', 'reports'])).toEqual({ ok: true, options: options() });
  });

  it('refuses an unknown option, a missing value, a bad time limit, and a missing part', () => {
    expect(parseSuiteArgs(['--force'])).toEqual({ ok: false, problem: `Unknown option "--force".\n${REFERENCE_SUITE_USAGE}` });
    expect(parseSuiteArgs(['--project'])).toEqual({ ok: false, problem: `--project needs a value.\n${REFERENCE_SUITE_USAGE}` });
    expect(parseSuiteArgs(['--repo', '  '])).toEqual({ ok: false, problem: `--repo needs a value.\n${REFERENCE_SUITE_USAGE}` });
    for (const minutes of ['0', '1.5', 'soon', '1441']) {
      expect(parseSuiteArgs(['--timeout', minutes])).toEqual({ ok: false, problem: '--timeout is a whole number of minutes, from 1 to 1440.' });
    }
    expect(parseSuiteArgs(['--project', 'Contoso Labs', '--repo', 'Reference'])).toMatchObject({ ok: false, problem: expect.stringContaining('the folder for the report') });
  });
});

describe('caseTypes', () => {
  it('takes the requirement type of each common process, and a Bug where there is one', () => {
    expect(caseTypes(['Bug', 'User Story', 'Task'])).toEqual({ requirement: 'User Story', bug: 'Bug' });
    expect(caseTypes(['Bug', 'Product Backlog Item', 'Task'])).toEqual({ requirement: 'Product Backlog Item', bug: 'Bug' });
    expect(caseTypes(['bug', 'requirement'])).toEqual({ requirement: 'requirement', bug: 'bug' });
    expect(caseTypes(['Epic', 'Issue', 'Task'])).toEqual({ requirement: 'Issue', bug: null });
    expect(caseTypes(['Epic'])).toEqual({ requirement: null, bug: null });
  });
});

describe('parseSuiteArgs, the fields a run sets', () => {
  const base = ['--project', 'Contoso Labs', '--repo', 'Reference', '--out', 'reports'];

  it('reads each --bug-field and --requirement-field, as many as given, in order', () => {
    expect(parseSuiteArgs([...base, '--bug-field', 'Custom.Team=Platform', '--requirement-field', 'Custom.Team=Web', '--bug-field', 'Microsoft.VSTS.Common.Severity = 2 - High'])).toEqual({
      ok: true,
      options: options({
        fields: {
          requirement: [{ field: 'Custom.Team', value: 'Web' }],
          bug: [
            { field: 'Custom.Team', value: 'Platform' },
            { field: 'Microsoft.VSTS.Common.Severity', value: '2 - High' },
          ],
        },
      }),
    });
    expect(REFERENCE_SUITE_USAGE).toContain('[--bug-field <field>=<value>]...');
  });

  it('refuses a field that is not <field>=<value>, one the suite sets, one with no value, and one given twice, naming the option', () => {
    expect(parseSuiteArgs([...base, '--bug-field', 'Platform'])).toEqual({ ok: false, problem: '--bug-field: "Platform" is not <field>=<value>, such as Custom.Team=Platform.' });
    expect(parseSuiteArgs([...base, '--requirement-field', 'System.Title=Mine'])).toEqual({ ok: false, problem: '--requirement-field: System.Title is set by the suite itself, so a run cannot set it.' });
    expect(parseSuiteArgs([...base, '--bug-field', 'Custom.Team='])).toEqual({ ok: false, problem: '--bug-field: Custom.Team needs a value.' });
    expect(parseSuiteArgs([...base, '--bug-field'])).toEqual({ ok: false, problem: `--bug-field needs a value.\n${REFERENCE_SUITE_USAGE}` });
    expect(parseSuiteArgs([...base, '--bug-field', 'Custom.Team=A', '--bug-field', 'Custom.Team=B'])).toEqual({ ok: false, problem: '--bug-field: Custom.Team is given twice for the bug.' });
  });
});

describe('the fields each type requires', () => {
  const required = (field: string, name = field): TypeField => ({ field, name, required: true });

  it("leaves out Azure DevOps's own fields and the suite's, and one that is not required", () => {
    expect(fieldsToGive([required('System.AreaId'), required('System.Title'), required('Microsoft.VSTS.TCM.ReproSteps'), required('Custom.Team', 'Team'), { field: 'Custom.Notes', name: 'Notes', required: false }])).toEqual([
      required('Custom.Team', 'Team'),
    ]);
  });

  it("names a required field the run does not set, with the option and the dashboard's box that set it, for a kind a case creates", () => {
    const bug = { type: 'Bug', fields: [...BUG_FIELDS, required('Custom.Team', 'Team')] };
    const planned = planCases(REFERENCE_CASES, { requirement: 'User Story', bug: 'Bug' });
    expect(fieldProblems({ requirement: [], bug: [] }, { requirement: { type: 'User Story', fields: STORY_FIELDS }, bug }, planned)).toEqual([
      'The Bug type requires Team (Custom.Team), which the suite does not set: give it with --bug-field Custom.Team=<value>, or under Fields for each bug on the dashboard.',
    ]);
    // Set, in any case: nothing in the way.
    expect(fieldProblems({ requirement: [], bug: [{ field: 'custom.team', value: 'Platform' }] }, { bug }, planned)).toEqual([]);
    // Without a Bug type, no case creates one, and the Bug's fields are not asked for.
    expect(fieldProblems({ requirement: [], bug: [] }, { bug }, planCases(REFERENCE_CASES, { requirement: 'User Story', bug: null }))).toEqual([]);
  });

  it("names a field the run sets that the type does not have, and says nothing of a type whose fields could not be read", () => {
    const planned = planCases(REFERENCE_CASES, { requirement: 'User Story', bug: 'Bug' });
    const fields = { requirement: [{ field: 'Custom.Typo', value: 'x' }], bug: [{ field: 'Custom.Team', value: 'x' }] };
    expect(fieldProblems(fields, { requirement: { type: 'User Story', fields: STORY_FIELDS }, bug: { type: 'Bug', error: 'TF400813: not authorized' } }, planned)).toEqual([
      'The User Story type has no field Custom.Typo, which the run sets on each story: check its reference name.',
    ]);
    expect(fieldProblems(fields, {}, planned)).toEqual([]);
  });

  it('puts the problems in the plan, and the fields each type is created with, or that they could not be read, in its text', () => {
    const asked = state({
      options: options({ fields: { requirement: [], bug: [{ field: 'Custom.Found', value: 'Field' }] } }),
      typeFields: { requirement: { type: 'User Story', error: 'TF400813: not authorized' }, bug: { type: 'Bug', fields: [...BUG_FIELDS, required('Custom.Found', 'Found In'), required('Custom.Team', 'Team')] } },
    });
    const plan = planSuite(asked, REFERENCE_CASES);
    expect(plan.problems).toEqual([expect.stringContaining('The Bug type requires Team (Custom.Team)')]);
    const text = planText(asked, plan, NOT_COVERED);
    expect(text).toContain('  Each Bug is created with Custom.Found = "Field", besides the suite\'s own fields.');
    expect(text).toContain('  The fields the User Story type requires could not be read (TF400813: not authorized): a field it requires that the run does not set fails its cases.');
    expect(planText(state(), planSuite(state(), REFERENCE_CASES), NOT_COVERED)).not.toContain('is created with');
  });
});

describe('planCases', () => {
  it("creates each case's work item as the project's type, and carries the others on", () => {
    const planned = planCases(REFERENCE_CASES, { requirement: 'User Story', bug: 'Bug' });
    expect(planned.map((entry) => [entry.id, entry.type, entry.notCovered])).toEqual([
      ['chain', 'User Story', null],
      ['tests', null, null],
      ['address', null, null],
      ['release-notes', null, null],
      ['triage', 'Bug', null],
    ]);
    expect(planned[0]!.stages).toEqual(['refine', 'plan', 'implement', 'review']);
  });

  it('says a bug case is not covered where the process has no Bug, and so is everything carried on from a case that cannot run', () => {
    const planned = planCases(REFERENCE_CASES, { requirement: 'Issue', bug: null });
    expect(planned.find((entry) => entry.id === 'triage')!.notCovered).toContain('has no Bug type');
    const none = planCases(REFERENCE_CASES, { requirement: null, bug: null });
    expect(none.find((entry) => entry.id === 'tests')!.notCovered).toContain('it carries on from "chain", which cannot run here');
  });
});

describe('planCases, for a case that carries on from none', () => {
  it('takes the work item it would carry on with as a requirement', () => {
    const orphan = { ...REFERENCE_CASES[1]!, workItem: { from: 'gone' } };
    expect(planCases([orphan], { requirement: 'User Story', bug: null })).toEqual([{ id: 'tests', title: orphan.title, stages: ['test'], own: true, kind: 'requirement', type: 'User Story', notCovered: null }]);
  });
});

describe('repoPreparation', () => {
  it('changes nothing for a repo that is on and set up', () => {
    expect(repoPreparation(state().repo)).toBeNull();
  });

  it("records the repo, switches it on, and sets the fixture's commands, as far as each is needed", () => {
    expect(repoPreparation({ known: false, enabled: false, setupCommands: [], verifyCommands: [] })).toEqual({ add: true, enable: true, setupCommands: ['npm ci'], verifyCommands: ['npm test'], planApprovalOff: false });
    expect(repoPreparation({ known: true, enabled: true, setupCommands: ['npm ci'], verifyCommands: ['npm test', 'npm run lint'] })).toEqual({ add: false, enable: false, setupCommands: null, verifyCommands: ['npm test'], planApprovalOff: false });
  });

  it('switches plan approval off for the repo when asked, even when nothing else needs changing', () => {
    expect(repoPreparation(state().repo, true)).toEqual({ add: false, enable: false, setupCommands: null, verifyCommands: null, planApprovalOff: true });
  });
});

describe('planSuite', () => {
  it('finds nothing in the way of a ready factory and repo', () => {
    expect(planSuite(state(), REFERENCE_CASES)).toMatchObject({ problems: [], preparation: null, seed: false });
    expect(planSuite(state({ found: { use: 'seed' } }), REFERENCE_CASES).seed).toBe(true);
  });

  it('says each thing in the way', () => {
    const problems = planSuite(
      state({
        organizationUrl: null,
        credentialStored: false,
        serviceUrl: null,
        queuePaused: true,
        project: { known: true, enabled: false },
        inForce: { allowFactoryAuto: false, planApproval: false },
        tagger: { name: 'ana@example.com', allowed: false },
        types: { error: 'HTTP 401' },
        found: { error: 'TF401019: the repo does not exist' },
      }),
      REFERENCE_CASES,
    ).problems;
    expect(problems).toEqual([
      'The organization URL is not set (factory set-organization <url>).',
      'The factory signs in to Azure DevOps with a personal access token, and none is stored.',
      'The factory is not running on this machine, or does not answer: the suite runs against the running factory. Start the service first.',
      'The queue is paused, so no job would start. Resume it first (factory resume).',
      'The project "Contoso Labs" is switched off. Switching a project on is a decision about all of it, so the suite leaves it to you: factory enable-project "Contoso Labs".',
      'Work items tagged factory:auto are refused in "Reference", and the suite chains its first case with it. Allow factory:auto there first.',
      'The suite adds its tags with the factory\'s credential, as ana@example.com, who may not start jobs in "Reference". Allow them first (factory allow-user ana@example.com).',
      "The project's work item types could not be read: HTTP 401",
      'The repo "Reference" could not be read: TF401019: the repo does not exist',
    ]);
  });

  it('says why a project, a tagger, a principal and a repo cannot be used', () => {
    const problems = planSuite(
      state({
        credential: 'service-principal',
        credentialStored: false,
        project: { known: false, enabled: false },
        tagger: null,
        taggerProblem: 'HTTP 401',
        types: { available: ['Epic', 'Task'] },
        found: { use: 'refused', why: 'It is not the fixture.' },
      }),
      REFERENCE_CASES,
    ).problems;
    expect(problems).toEqual([
      'The factory signs in to Azure DevOps with the service principal, and none is stored.',
      'The project "Contoso Labs" is not known to the factory. Check its name, or wait until the factory has found it, then switch it on: factory enable-project "Contoso Labs".',
      'Who the suite\'s tags would be added as could not be found out: HTTP 401.',
      'It is not the fixture.',
      'The project "Contoso Labs" has none of the types the suite creates a story as (User Story, Product Backlog Item, Requirement, Issue): its work item types are Epic, Task.',
    ]);
    expect(planSuite(state({ tagger: null }), REFERENCE_CASES).problems).toEqual(["Who the suite's tags would be added as could not be found out."]);
    expect(planSuite(state({ types: { available: [] } }), REFERENCE_CASES).problems[0]).toContain('its work item types are none');
  });
});

describe('dashboardProblems', () => {
  it('refuses a repo that is switched off, which the admin command would switch on', () => {
    const off = state({ repo: { known: true, enabled: false, setupCommands: [], verifyCommands: [] } });
    expect(dashboardProblems(off)).toEqual(['The repo "Reference" is switched off. From the dashboard the suite runs only in a repo the factory has switched on: switch it on in Settings first.']);
    expect(planSuite(off, REFERENCE_CASES).problems).toEqual([]);
  });

  it('leaves a repo switched on, and one the factory does not know, to the plan', () => {
    expect(dashboardProblems(state())).toEqual([]);
    expect(dashboardProblems(state({ repo: { known: false, enabled: false, setupCommands: [], verifyCommands: [] } }))).toEqual([]);
  });
});

describe('planText', () => {
  it('says what the suite will do and touch, case by case, and what it does not cover', () => {
    const text = planText(state(), planSuite(state(), REFERENCE_CASES), NOT_COVERED);
    expect(text).toContain('in "Contoso Labs", in the repo "Reference", through the running factory (http://127.0.0.1:8787/healthz)');
    expect(text).toContain("with the factory's own Azure DevOps credential (the personal access token), as ana@example.com");
    expect(text).toContain("It holds this factory's fixture on main, as seeded. It is not changed.");
    expect(text).toContain("Nothing to change: it is on, set up with the fixture's commands.");
    expect(text).toContain('  1. chain: A story is refined, planned, implemented with a pull request, and reviewed, chained by factory:auto. a new User Story; refine, plan, implement, review.');
    expect(text).toContain('  2. tests: Tests are added on the story\'s pull request. the same work item; test.');
    expect(text).toContain('  - fix: it starts from a failed pipeline run');
    expect(text).toContain('At the end the pull request is abandoned, never merged, its branch deleted, and the work items closed, with their plans and tasks (--keep leaves them).');
    expect(text).toContain('Each case waits at most 60 minutes for its jobs.');
    expect(text).toContain('Report: a Markdown file and a JSON file, written to reports.');
    expect(text).not.toContain('Plan approval');
    expect(text).not.toContain('cannot run');
  });

  it('says a run from the dashboard keeps its report with the run', () => {
    const fromDashboard = state({ options: options({ out: null }) });
    expect(planText(fromDashboard, planSuite(fromDashboard, REFERENCE_CASES), NOT_COVERED)).toContain('Report: kept with the run, and shown on the Validation screen.');
  });

  it('says it seeds an empty repo, how it prepares the repo, that it approves plans, and that --keep keeps', () => {
    // With a personal access token the suite's approval is the token owner's, a person's.
    const asked = state({ options: options({ keep: true }), found: { use: 'seed' }, repo: { known: false, enabled: false, setupCommands: [], verifyCommands: [] }, inForce: { allowFactoryAuto: true, planApproval: true }, credential: 'pat', types: { available: ['Issue'] } });
    const text = planText(asked, planSuite(asked, REFERENCE_CASES), NOT_COVERED);
    expect(text).toContain('It is empty: the fixture that ships with the factory is pushed as the first commit of its default branch, main.');
    expect(text).toContain('  - record the repo\n  - switch it on\n  - set its setup commands to "npm ci"\n  - set its verification commands to "npm test"\n  Each change is recorded in the audit log');
    expect(text).not.toContain('plan approval override off');
    expect(text).toContain('Plan approval is in force for the repo: the suite approves the plan as a person would, by moving its Plan work item to Approved, or by adding factory:implement where the plan is not a work item of its own.');
    expect(text).toContain('5. triage: A bug report is triaged. a new work item; triage. Not covered here: the project has no Bug type');
    expect(text).toContain('With --keep the pull request is left open, its branch in place and the work items open.');
  });

  it("switches plan approval off for its repo when it signs in as the service principal, since the factory's own approval is not a person's, and says what that leaves out", () => {
    const asked = state({ inForce: { allowFactoryAuto: true, planApproval: true }, credential: 'service-principal', tagger: { name: "the factory's own app (Sigil)", allowed: true } });
    const plan = planSuite(asked, REFERENCE_CASES);
    expect(plan.preparation).toEqual({ add: false, enable: false, setupCommands: null, verifyCommands: null, planApprovalOff: true });
    const text = planText(asked, plan, NOT_COVERED);
    expect(text).toContain("(the service principal), as the factory's own app (Sigil)");
    expect(text).toMatch(/:\n {2}- switch its plan approval override off: the suite approves a plan with the factory's own credential[^\n]*A person's approval of a plan is therefore not covered by this run\n {2}Each change is recorded/);
    expect(text).not.toContain('Plan approval is in force');
    // Without plan approval in force there is nothing to switch off.
    expect(planSuite({ ...asked, inForce: { allowFactoryAuto: true, planApproval: false } }, REFERENCE_CASES).preparation).toBeNull();
  });

  it('names only the changes the repo needs', () => {
    const asked = state({ repo: { known: true, enabled: false, setupCommands: ['npm ci'], verifyCommands: [] } });
    const text = planText(asked, planSuite(asked, REFERENCE_CASES), NOT_COVERED);
    expect(text).toContain(':\n  - switch it on\n  - set its verification commands to "npm test"\n  Each change');
    expect(text).not.toContain('record the repo');
    expect(text).not.toContain('set its setup commands');
  });

  it('ends with what is in the way, and says a repo it cannot use cannot be used', () => {
    const asked = state({ serviceUrl: null, tagger: null, found: { use: 'refused', why: 'It is not the fixture.' } });
    const text = planText(asked, planSuite(asked, REFERENCE_CASES), NOT_COVERED);
    expect(text).toContain('through the running factory.\nIt adds their tags with the factory\'s own Azure DevOps credential (the personal access token), as a person adds them.');
    expect(text).toContain('  It cannot be used; see below.');
    expect(text).toMatch(/It cannot run as things are:\n {2}- The factory is not running[^\n]*\n {2}- Who the suite's tags[^\n]*\n {2}- It is not the fixture\.$/);
  });
});
